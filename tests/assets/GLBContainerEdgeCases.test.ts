import { afterEach, describe, expect, it } from "vitest";
import { decodeGLTFDataUri, GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { configureModelLoaderLimits, BrioModelLimitError } from "../../src/assets/loaders/limits";
import { buildGLB, packBuffers } from "../helpers/glb";
import { must } from "../helpers/fake";

const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

/** Builds a GLB container from arbitrary chunks, each padded to 4 bytes. */
function container(chunks: { type: number; data: Uint8Array }[], version = 2): ArrayBuffer {
    const padded = chunks.map((c) => ({ ...c, length: Math.ceil(c.data.byteLength / 4) * 4 }));
    const total = 12 + padded.reduce((sum, c) => sum + 8 + c.length, 0);
    const buffer = new ArrayBuffer(total);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, version, true);
    view.setUint32(8, total, true);
    let offset = 12;
    for (const c of padded) {
        view.setUint32(offset, c.length, true);
        view.setUint32(offset + 4, c.type, true);
        bytes.fill(0x20, offset + 8, offset + 8 + c.length);
        bytes.set(c.data, offset + 8);
        offset += 8 + c.length;
    }
    return buffer;
}

function jsonBytes(json: object): Uint8Array {
    return new TextEncoder().encode(JSON.stringify(json));
}

/** A one-triangle document and its binary chunk. */
function triangle() {
    const { bin, views } = packBuffers([
        new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        new Uint16Array([0, 1, 2]),
    ]);
    const json = {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
            { bufferView: 0, type: "VEC3", componentType: 5126, count: 3 },
            { bufferView: 1, type: "SCALAR", componentType: 5123, count: 3 },
        ],
        meshes: [{ name: "tri", primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    };
    return { json, bin };
}

describe("GLB container validation", () => {
    afterEach(() => configureModelLoaderLimits());

    it("rejects every buffer shorter than the 12-byte header", () => {
        for (let size = 0; size < 12; size++) {
            expect(() => GLBLoader.parse(new ArrayBuffer(size), "m")).toThrow(BrioModelLimitError);
        }
    });

    it("rejects glTF 1.0 and future container versions", () => {
        const { json } = triangle();
        for (const version of [1, 3]) {
            const glb = container([{ type: JSON_CHUNK, data: jsonBytes(json) }], version);
            expect(() => GLBLoader.parse(glb, "m")).toThrow(/Unsupported glTF version/);
        }
    });

    it("rejects a header that declares more bytes than the file holds", () => {
        const { json, bin } = triangle();
        const glb = buildGLB(json, bin);
        const cut = glb.slice(0, glb.byteLength - 4);
        expect(() => GLBLoader.parse(cut, "m")).toThrow(/Truncated GLB container/);
    });

    it("ignores bytes after the declared container length", () => {
        const { json, bin } = triangle();
        const glb = buildGLB(json, bin);
        const padded = new Uint8Array(glb.byteLength + 16);
        padded.set(new Uint8Array(glb), 0);
        padded.fill(0xff, glb.byteLength);
        const data = GLBLoader.parse(padded.buffer, "m");
        expect(data.meshes[0].triangleCount).toBe(1);
    });

    it("rejects a container without a JSON chunk", () => {
        expect(() =>
            GLBLoader.parse(container([{ type: BIN_CHUNK, data: new Uint8Array(4) }]), "m"),
        ).toThrow(/does not contain a JSON metadata chunk/);
        expect(() => GLBLoader.parse(container([]), "m")).toThrow(/JSON metadata chunk/);
    });

    it("rejects a JSON chunk that is not valid JSON", () => {
        const glb = container([{ type: JSON_CHUNK, data: new TextEncoder().encode("{oops") }]);
        expect(() => GLBLoader.parse(glb, "m")).toThrow(SyntaxError);
    });

    it("enforces maxJsonBytes on the JSON chunk of a GLB", () => {
        const { json, bin } = triangle();
        const glb = buildGLB(json, bin);
        configureModelLoaderLimits({ maxJsonBytes: 32 });
        expect(() => GLBLoader.parse(glb, "m")).toThrow(/GLB JSON chunk/);
    });

    it("skips chunks of unknown types", () => {
        const { json, bin } = triangle();
        const glb = container([
            { type: JSON_CHUNK, data: jsonBytes(json) },
            { type: 0x54534554, data: new Uint8Array([1, 2, 3, 4, 5]) },
            { type: BIN_CHUNK, data: bin },
        ]);
        expect(GLBLoader.parse(glb, "m").meshes[0].triangleCount).toBe(1);
    });

    it("fails with a range error when the document reads a BIN chunk that is missing", () => {
        const { json } = triangle();
        const glb = container([{ type: JSON_CHUNK, data: jsonBytes(json) }]);
        expect(() => GLBLoader.parse(glb, "m")).toThrow(BrioModelLimitError);
    });
});

describe("decodeGLTFDataUri", () => {
    afterEach(() => configureModelLoaderLimits());

    it("returns undefined for URIs that are not base64 data URIs", () => {
        expect(decodeGLTFDataUri("buffer.bin")).toBeUndefined();
        expect(decodeGLTFDataUri("data:text/plain,hello")).toBeUndefined();
        expect(decodeGLTFDataUri("https://example.com/data:;base64,AAAA")).toBeUndefined();
    });

    it("decodes the payload and checks its decoded size against maxFileBytes", () => {
        expect(
            Array.from(must(decodeGLTFDataUri("data:application/octet-stream;base64,AQID"))),
        ).toEqual([1, 2, 3]);
        expect(must(decodeGLTFDataUri("data:;base64,")).byteLength).toBe(0);
        configureModelLoaderLimits({ maxFileBytes: 2 });
        expect(() => decodeGLTFDataUri("data:;base64,AQID", "test image")).toThrow(/test image/);
    });
});
