import { describe, it, expect } from "vitest";
import {
    GLBLoader,
    extractGLTFAccessor,
    extractGLTFAccessorAsFloat,
} from "../../src/assets/loaders/GLBLoader";
import { BrioModelLimitError } from "../../src/assets/loaders/limits";
import { buildGLB, packBuffers } from "../helpers/glb";

/** One-accessor document over `data`, with optional accessor fields. */
function doc(
    data: ArrayBufferView,
    accessor: Record<string, unknown>,
    extraParts: ArrayBufferView[] = [],
) {
    const { bin, views } = packBuffers([data, ...extraParts]);
    const json = {
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [{ bufferView: 0, ...accessor }],
    };
    return { json, buffer: bin.buffer as ArrayBuffer };
}

describe("glTF accessor decoding (A-01, D-02)", () => {
    it("decodes all six component types with their sign", () => {
        const cases: [ArrayBufferView, number, number[]][] = [
            [new Int8Array([-128, -1, 0, 127]), 5120, [-128, -1, 0, 127]],
            [new Uint8Array([0, 1, 128, 255]), 5121, [0, 1, 128, 255]],
            [new Int16Array([-32768, -2, 0, 32767]), 5122, [-32768, -2, 0, 32767]],
            [new Uint16Array([0, 2, 40000, 65535]), 5123, [0, 2, 40000, 65535]],
            [new Uint32Array([0, 70000, 1, 4000000000]), 5125, [0, 70000, 1, 4000000000]],
            [new Float32Array([-1.5, 0, 0.25, 3]), 5126, [-1.5, 0, 0.25, 3]],
        ];
        for (const [data, componentType, expected] of cases) {
            const { json, buffer } = doc(data, { componentType, count: 4, type: "SCALAR" });
            expect(Array.from(extractGLTFAccessor(json, buffer, 0))).toEqual(expected);
            expect(Array.from(extractGLTFAccessorAsFloat(json, buffer, 0))).toEqual(expected);
        }
    });

    it("keeps unsigned integers as integer arrays and signed ones as floats", () => {
        const u8 = doc(new Uint8Array([1, 2, 3, 4]), {
            componentType: 5121,
            count: 4,
            type: "SCALAR",
        });
        expect(extractGLTFAccessor(u8.json, u8.buffer, 0)).toBeInstanceOf(Uint16Array);
        const i16 = doc(new Int16Array([1, -2]), { componentType: 5122, count: 2, type: "SCALAR" });
        expect(extractGLTFAccessor(i16.json, i16.buffer, 0)).toBeInstanceOf(Float32Array);
    });

    it("applies the glTF formulas to normalized components", () => {
        const expectNormalized = (
            data: ArrayBufferView,
            componentType: number,
            expected: number[],
        ) => {
            const { json, buffer } = doc(data, {
                componentType,
                count: expected.length,
                type: "SCALAR",
                normalized: true,
            });
            const out = extractGLTFAccessor(json, buffer, 0);
            expect(out).toBeInstanceOf(Float32Array);
            expected.forEach((value, i) => expect(out[i]).toBeCloseTo(value, 6));
        };
        expectNormalized(new Int8Array([-128, -127, 0, 127]), 5120, [-1, -1, 0, 1]);
        expectNormalized(new Uint8Array([0, 51, 255, 255]), 5121, [0, 0.2, 1, 1]);
        expectNormalized(new Int16Array([-32768, 0, 16384, 32767]), 5122, [
            -1,
            0,
            16384 / 32767,
            1,
        ]);
        expectNormalized(new Uint16Array([0, 65535, 13107, 0]), 5123, [0, 1, 0.2, 0]);
    });

    it("reads interleaved and unaligned signed data", () => {
        // Two VEC2 shorts per 8-byte vertex, the second at byte offset 2 (unaligned to 4)
        const bytes = new Uint8Array(16);
        const view = new DataView(bytes.buffer);
        view.setInt16(2, -300, true);
        view.setInt16(4, 300, true);
        view.setInt16(10, -7, true);
        view.setInt16(12, 7, true);
        const { bin, views } = packBuffers([bytes]);
        const json = {
            buffers: [{ byteLength: bin.byteLength }],
            bufferViews: [{ ...views[0], byteStride: 8 }],
            accessors: [
                { bufferView: 0, byteOffset: 2, componentType: 5122, count: 2, type: "VEC2" },
            ],
        };
        expect(Array.from(extractGLTFAccessor(json, bin.buffer as ArrayBuffer, 0))).toEqual([
            -300, 300, -7, 7,
        ]);
    });

    it("honors the 4-byte column alignment of byte matrices", () => {
        // MAT2 of signed bytes: each 2-byte column is padded to 4 bytes
        const data = new Int8Array([1, 2, 0, 0, 3, 4, 0, 0]);
        const { json, buffer } = doc(data, { componentType: 5120, count: 1, type: "MAT2" });
        expect(Array.from(extractGLTFAccessor(json, buffer, 0))).toEqual([1, 2, 3, 4]);
    });

    it("applies sparse substitutions, with and without a base bufferView", () => {
        const base = new Float32Array([0, 0, 0, 1, 1, 1, 2, 2, 2]);
        const indices = new Uint16Array([2, 0]);
        const values = new Float32Array([9, 9, 9, -1, -1, -1]);
        const sparse = {
            count: 2,
            indices: { bufferView: 1, componentType: 5123 },
            values: { bufferView: 2 },
        };
        const { json, buffer } = doc(
            base,
            { componentType: 5126, count: 3, type: "VEC3", sparse },
            [indices, values],
        );
        expect(Array.from(extractGLTFAccessor(json, buffer, 0))).toEqual([
            -1, -1, -1, 1, 1, 1, 9, 9, 9,
        ]);

        const zeros = structuredClone(json);
        delete (zeros.accessors[0] as Record<string, unknown>).bufferView;
        expect(Array.from(extractGLTFAccessor(zeros, buffer, 0))).toEqual([
            -1, -1, -1, 0, 0, 0, 9, 9, 9,
        ]);

        // A substituted index (2) past the accessor's 2 elements
        const outOfRange = doc(
            base,
            { componentType: 5126, count: 2, type: "VEC3", sparse: { ...sparse, count: 2 } },
            [indices, values],
        );
        expect(() => extractGLTFAccessor(outOfRange.json, outOfRange.buffer, 0)).toThrow(
            BrioModelLimitError,
        );

        // More substitutions (4) than the accessor has elements (3)
        const tooMany = doc(
            base,
            { componentType: 5126, count: 3, type: "VEC3", sparse: { ...sparse, count: 4 } },
            [indices, values],
        );
        expect(() => extractGLTFAccessor(tooMany.json, tooMany.buffer, 0)).toThrow(
            BrioModelLimitError,
        );
    });
});

describe("quantized glTF meshes (A-01)", () => {
    // One triangle, as floats and as KHR_mesh_quantization data (short positions, normalized byte normals, normalized
    // unsigned short texture coordinates)
    const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 0]);
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);

    function glb(
        parts: ArrayBufferView[],
        accessors: Record<string, unknown>[],
        extensions?: string[],
        strides: (number | undefined)[] = [],
    ) {
        const packed = packBuffers(parts);
        const bin = packed.bin;
        const views = packed.views.map((v, i) =>
            strides[i] ? { ...v, byteStride: strides[i] } : v,
        );
        return buildGLB(
            {
                asset: { version: "2.0" },
                extensionsUsed: extensions,
                extensionsRequired: extensions,
                buffers: [{ byteLength: bin.byteLength }],
                bufferViews: views,
                accessors: accessors.map((a, i) => ({ bufferView: i, ...a })),
                meshes: [
                    { primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 } }] },
                ],
                nodes: [{ mesh: 0 }],
                scenes: [{ nodes: [0] }],
            },
            bin,
        );
    }

    it("loads the same vertex data as the float version", () => {
        const float = GLBLoader.parse(
            glb(
                [positions, normals, uvs],
                [
                    { componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [2, 3, 0] },
                    { componentType: 5126, count: 3, type: "VEC3" },
                    { componentType: 5126, count: 3, type: "VEC2" },
                ],
            ),
            "float",
        );
        // VEC3 of shorts and of bytes are padded to 4-byte vertices, as the extension requires
        const quantized = GLBLoader.parse(
            glb(
                [
                    new Int16Array([0, 0, 0, 0, 2, 0, 0, 0, 0, 3, 0, 0]),
                    new Int8Array([0, 0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0]),
                    new Uint16Array([0, 0, 65535, 0, 0, 65535]),
                ],
                [
                    { componentType: 5122, count: 3, type: "VEC3", min: [0, 0, 0], max: [2, 3, 0] },
                    { componentType: 5120, count: 3, type: "VEC3", normalized: true },
                    { componentType: 5123, count: 3, type: "VEC2", normalized: true },
                ],
                ["KHR_mesh_quantization"],
                [8, 4],
            ),
            "quantized",
        );
        expect(quantized.warnings).toEqual([]);
        const a = float.meshes[0];
        const b = quantized.meshes[0];
        expect(Array.from(b.positions)).toEqual(Array.from(a.positions));
        expect(Array.from(b.normals)).toEqual(Array.from(a.normals));
        expect(Array.from(b.uvs)).toEqual(Array.from(a.uvs));
    });
});
