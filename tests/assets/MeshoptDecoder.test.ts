import { describe, it, expect, beforeAll } from "vitest";
import { MeshoptEncoder } from "meshoptimizer/encoder";
import { MeshoptDecoder } from "meshoptimizer/decoder";
import {
    decodeMeshoptGltfBuffer,
    decodeMeshoptIndexBuffer,
    decodeMeshoptIndexSequence,
    decodeMeshoptVertexBuffer,
    type MeshoptFilter,
} from "../../src/assets/plugins/meshoptDecoder";
import { canonicalTriangles } from "../helpers/meshopt";

/** Deterministic pseudo-random numbers (mulberry32), so a failure can be replayed. */
function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Vertex-like data: smooth runs (what the codec is built for) mixed with noise and constants. */
function vertexData(count: number, stride: number, seed: number): Uint8Array {
    const next = random(seed);
    const bytes = new Uint8Array(count * stride);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i++) {
        for (let k = 0; k < stride; k += 4) {
            const lane = (k / 4) % 4;
            const at = i * stride + k;
            if (lane === 0) view.setFloat32(at, Math.sin(i * 0.01) * 10, true);
            else if (lane === 1) view.setUint32(at, (next() * 2 ** 32) >>> 0, true);
            else if (lane === 2) view.setUint32(at, 0x3f800000, true);
            else view.setUint16(at, i & 0xffff, true);
        }
    }
    return bytes;
}

/** A grid of triangles: the kind of index stream real meshes have. */
function gridIndices(side: number): Uint32Array {
    const out: number[] = [];
    for (let y = 0; y < side - 1; y++) {
        for (let x = 0; x < side - 1; x++) {
            const a = y * side + x;
            out.push(a, a + 1, a + side, a + 1, a + side + 1, a + side);
        }
    }
    return new Uint32Array(out);
}

/** Index of the first differing byte, or -1: deep equality on megabyte arrays is too slow. */
function firstDifference(a: Uint8Array, b: Uint8Array): number {
    if (a.length !== b.length) return Math.min(a.length, b.length);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i;
    return -1;
}

function bytesOf(view: ArrayBufferView): Uint8Array {
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

beforeAll(async () => {
    await MeshoptEncoder.ready;
    await MeshoptDecoder.ready;
});

describe("meshopt vertex codec", () => {
    const counts = [0, 1, 15, 16, 17, 255, 256, 257, 1000, 4097];
    const strides = [4, 8, 12, 16, 20, 32, 64, 256];

    it.each(strides)("round-trips v0 and v1 data at stride %i", { timeout: 30_000 }, (stride) => {
        for (const count of counts) {
            const source = vertexData(count, stride, count * 31 + stride);
            for (const version of [0, 1]) {
                for (const level of version === 0 ? [2] : [0, 1, 2, 3]) {
                    const encoded = MeshoptEncoder.encodeVertexBufferLevel(
                        source,
                        count,
                        stride,
                        level,
                        version,
                    );
                    const decoded = new Uint8Array(count * stride);
                    decodeMeshoptVertexBuffer(decoded, count, stride, encoded);
                    expect(
                        firstDifference(decoded, source),
                        `count ${count} v${version} level ${level}`,
                    ).toBe(-1);
                }
            }
        }
    });

    it("round-trips random noise, which takes the literal path", () => {
        const next = random(7);
        const source = Uint8Array.from({ length: 333 * 12 }, () => (next() * 256) | 0);
        for (const version of [0, 1]) {
            const encoded = MeshoptEncoder.encodeVertexBufferLevel(source, 333, 12, 3, version);
            const decoded = new Uint8Array(source.length);
            decodeMeshoptVertexBuffer(decoded, 333, 12, encoded);
            expect(decoded).toEqual(source);
        }
    });

    it("rejects truncated, corrupt and unknown data", () => {
        const source = vertexData(100, 16, 1);
        const encoded = MeshoptEncoder.encodeVertexBufferLevel(source, 100, 16, 2, 1);
        const target = new Uint8Array(1600);
        expect(() => decodeMeshoptVertexBuffer(target, 100, 16, encoded.subarray(0, 20))).toThrow(
            /meshopt/,
        );
        expect(() => decodeMeshoptVertexBuffer(target, 100, 16, new Uint8Array(0))).toThrow(
            /meshopt/,
        );
        const wrongVersion = encoded.slice();
        wrongVersion[0] = 0xa7;
        expect(() => decodeMeshoptVertexBuffer(target, 100, 16, wrongVersion)).toThrow(/meshopt/);
        expect(() => decodeMeshoptVertexBuffer(target, 100, 6, encoded)).toThrow(/meshopt/);
        expect(() => decodeMeshoptVertexBuffer(target, 200, 16, encoded)).toThrow(/meshopt/);
        // Random bytes after a valid header must fail cleanly or decode, never hang or read out of range.
        const next = random(99);
        for (let i = 0; i < 200; i++) {
            const junk = Uint8Array.from({ length: 64 + i }, () => (next() * 256) | 0);
            junk[0] = 0xa0 | (i & 1);
            try {
                decodeMeshoptVertexBuffer(target, 100, 16, junk);
            } catch (error) {
                expect(String(error)).toMatch(/meshopt/);
            }
        }
    });
});

/** What the reference decoder makes of an encoded triangle list (the encoder may rotate triangles). */
function referenceTriangles(encoded: Uint8Array, count: number): Uint32Array {
    const out = new Uint32Array(count);
    MeshoptDecoder.decodeIndexBuffer(bytesOf(out), count, 4, encoded);
    return out;
}

describe("meshopt index codecs", () => {
    it("round-trips triangle lists in 16 and 32 bits", () => {
        for (const side of [2, 3, 10, 60]) {
            const indices = gridIndices(side);
            const encoded = MeshoptEncoder.encodeIndexBuffer(bytesOf(indices), indices.length, 4);
            const wide = new Uint32Array(indices.length);
            decodeMeshoptIndexBuffer(wide, indices.length, encoded);
            expect(wide).toEqual(referenceTriangles(encoded, indices.length));
            expect(canonicalTriangles(wide)).toEqual(canonicalTriangles(indices));
            const narrow = new Uint16Array(indices.length);
            decodeMeshoptIndexBuffer(narrow, indices.length, encoded);
            expect(Array.from(narrow)).toEqual(Array.from(wide));
        }
    });

    it("round-trips shuffled and degenerate triangles", () => {
        const next = random(3);
        const indices = Uint32Array.from({ length: 3000 }, () => (next() * 70000) | 0);
        indices.set([5, 5, 5, 0, 0, 1], 0);
        const encoded = MeshoptEncoder.encodeIndexBuffer(bytesOf(indices), indices.length, 4);
        const decoded = new Uint32Array(indices.length);
        decodeMeshoptIndexBuffer(decoded, indices.length, encoded);
        expect(decoded).toEqual(referenceTriangles(encoded, indices.length));
        expect(canonicalTriangles(decoded)).toEqual(canonicalTriangles(indices));
    });

    it("round-trips index sequences", () => {
        const next = random(5);
        const indices = Uint32Array.from({ length: 1001 }, (_, i) =>
            i % 7 === 0 ? (next() * 1e6) | 0 : i,
        );
        const encoded = MeshoptEncoder.encodeIndexSequence(bytesOf(indices), indices.length, 4);
        const decoded = new Uint32Array(indices.length);
        decodeMeshoptIndexSequence(decoded, indices.length, encoded);
        expect(decoded).toEqual(indices);
    });

    it("rejects truncated and mismatched index data", () => {
        const indices = gridIndices(8);
        const encoded = MeshoptEncoder.encodeIndexBuffer(bytesOf(indices), indices.length, 4);
        const target = new Uint32Array(indices.length);
        expect(() =>
            decodeMeshoptIndexBuffer(target, indices.length, encoded.subarray(0, 10)),
        ).toThrow(/meshopt/);
        expect(() => decodeMeshoptIndexBuffer(target, indices.length - 1, encoded)).toThrow(
            /meshopt/,
        );
        expect(() => decodeMeshoptIndexSequence(target, indices.length, encoded)).toThrow(
            /meshopt/,
        );
        const sequence = MeshoptEncoder.encodeIndexSequence(bytesOf(indices), indices.length, 4);
        expect(() =>
            decodeMeshoptIndexSequence(target, indices.length, sequence.subarray(0, 3)),
        ).toThrow(/meshopt/);
    });
});

describe("meshopt filters", () => {
    /** Decodes with the reference decoder and with ours, and returns both outputs. */
    function both(
        encoded: Uint8Array,
        count: number,
        stride: number,
        filter: MeshoptFilter,
    ): [Uint8Array, Uint8Array] {
        const reference = new Uint8Array(count * stride);
        MeshoptDecoder.decodeGltfBuffer(reference, count, stride, encoded, "ATTRIBUTES", filter);
        const ours = decodeMeshoptGltfBuffer(encoded, count, stride, "ATTRIBUTES", filter);
        return [reference, ours];
    }

    function unitVectors(count: number, components: number, seed: number): Float32Array {
        const next = random(seed);
        const out = new Float32Array(count * components);
        for (let i = 0; i < count; i++) {
            const v = [next() - 0.5, next() - 0.5, next() - 0.5, next() - 0.5];
            const n = Math.hypot(...v.slice(0, components === 4 ? 4 : 3));
            for (let c = 0; c < components; c++) out[i * components + c] = (v[c] ?? 0) / n;
            if (components === 4 && n === 0) out[i * 4 + 3] = 1;
        }
        return out;
    }

    /** Signed components may differ by one unit: both sides round floats, in a slightly different order. */
    function expectClose(a: ArrayLike<number>, b: ArrayLike<number>, tolerance: number): void {
        expect(a.length).toBe(b.length);
        for (let i = 0; i < a.length; i++) {
            expect(Math.abs((a[i] ?? 0) - (b[i] ?? 0)), `index ${i}`).toBeLessThanOrEqual(
                tolerance,
            );
        }
    }

    it.each([
        [4, 8],
        [8, 12],
        [8, 16],
    ])("OCTAHEDRAL at stride %i with %i bits matches the reference", (stride, bits) => {
        const count = 500;
        const filtered = MeshoptEncoder.encodeFilterOct(
            unitVectors(count, 4, bits),
            count,
            stride,
            bits,
        );
        const encoded = MeshoptEncoder.encodeVertexBuffer(filtered, count, stride);
        const [reference, ours] = both(encoded, count, stride, "OCTAHEDRAL");
        if (stride === 4)
            expectClose(new Int8Array(ours.buffer), new Int8Array(reference.buffer), 1);
        else expectClose(new Int16Array(ours.buffer), new Int16Array(reference.buffer), 1);
    });

    it("QUATERNION matches the reference", () => {
        const count = 500;
        for (const bits of [4, 9, 12, 16]) {
            const filtered = MeshoptEncoder.encodeFilterQuat(
                unitVectors(count, 4, bits),
                count,
                8,
                bits,
            );
            const encoded = MeshoptEncoder.encodeVertexBuffer(filtered, count, 8);
            const [reference, ours] = both(encoded, count, 8, "QUATERNION");
            expectClose(new Int16Array(ours.buffer), new Int16Array(reference.buffer), 1);
        }
    });

    it("EXPONENTIAL matches the reference bit for bit", () => {
        const count = 300;
        const next = random(11);
        const values = Float32Array.from({ length: count * 3 }, () => (next() - 0.5) * 1e4);
        values.set([0, -0, 1e-30, -1e30], 0);
        for (const mode of ["Separate", "SharedVector", "SharedComponent", "Clamped"] as const) {
            const filtered = MeshoptEncoder.encodeFilterExp(values, count, 12, 15, mode);
            const encoded = MeshoptEncoder.encodeVertexBuffer(filtered, count, 12);
            const [reference, ours] = both(encoded, count, 12, "EXPONENTIAL");
            expect(ours, mode).toEqual(reference);
        }
    });

    it.each([4, 8])("COLOR at stride %i matches the reference", (stride) => {
        const count = 400;
        const next = random(stride);
        const colors = Float32Array.from({ length: count * 4 }, () => next());
        const bits = stride === 4 ? 8 : 12;
        const filtered = MeshoptEncoder.encodeFilterColor(colors, count, stride, bits);
        const encoded = MeshoptEncoder.encodeVertexBuffer(filtered, count, stride);
        const [reference, ours] = both(encoded, count, stride, "COLOR");
        if (stride === 4) expectClose(ours, reference, 1);
        else expectClose(new Uint16Array(ours.buffer), new Uint16Array(reference.buffer), 1);
    });

    it("rejects strides a filter does not support, and filters on index data", () => {
        const encoded = MeshoptEncoder.encodeVertexBuffer(new Uint8Array(12 * 4), 4, 12);
        expect(() => decodeMeshoptGltfBuffer(encoded, 4, 12, "ATTRIBUTES", "OCTAHEDRAL")).toThrow(
            /meshopt/,
        );
        expect(() => decodeMeshoptGltfBuffer(encoded, 4, 12, "ATTRIBUTES", "QUATERNION")).toThrow(
            /meshopt/,
        );
        expect(() => decodeMeshoptGltfBuffer(encoded, 4, 12, "ATTRIBUTES", "COLOR")).toThrow(
            /meshopt/,
        );
        expect(() => decodeMeshoptGltfBuffer(encoded, 3, 4, "TRIANGLES", "OCTAHEDRAL")).toThrow(
            /meshopt/,
        );
        expect(() => decodeMeshoptGltfBuffer(encoded, 3, 3, "TRIANGLES")).toThrow(/meshopt/);
    });
});

describe("decodeMeshoptGltfBuffer", () => {
    it("decodes the three modes like the reference decoder", () => {
        const indices = new Uint16Array(gridIndices(12));
        for (const mode of ["TRIANGLES", "INDICES"] as const) {
            const encoded = MeshoptEncoder.encodeGltfBuffer(
                bytesOf(indices),
                indices.length,
                2,
                mode,
            );
            const reference = new Uint8Array(indices.byteLength);
            MeshoptDecoder.decodeGltfBuffer(reference, indices.length, 2, encoded, mode);
            expect(decodeMeshoptGltfBuffer(encoded, indices.length, 2, mode)).toEqual(reference);
        }
        const vertices = vertexData(777, 24, 2);
        const encoded = MeshoptEncoder.encodeGltfBuffer(vertices, 777, 24, "ATTRIBUTES", 1);
        expect(decodeMeshoptGltfBuffer(encoded, 777, 24, "ATTRIBUTES")).toEqual(vertices);
    });
});
