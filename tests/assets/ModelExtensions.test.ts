import { describe, it, expect, vi, afterEach } from "vitest";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { GLTFLoader } from "../../src/assets/loaders/GLTFLoader";
import { BrioModel } from "../../src/assets/BrioModel";
import { configureModelLoaderLimits, BrioModelLimitError } from "../../src/assets/loaders/limits";
import { buildGLB, packBuffers, type GLTFFixture, type GLTFItem } from "../helpers/glb";
import type {
    BrioModelDocument,
    BrioModelExtensionHandler,
} from "../../src/assets/loaders/extensions";
import { must } from "../helpers/fake";

/** One triangle; the position accessor is given by the caller (quantized or not). */
function triangle(
    positions: ArrayBufferView,
    positionAccessor: Partial<GLTFItem<"accessors">> & { componentType: number },
    extra: Partial<GLTFFixture> = {},
): { json: GLTFFixture; bin: Uint8Array } {
    const indices = new Uint16Array([0, 1, 2, 0]); // padded to 4 bytes
    const { bin, views } = packBuffers([positions, indices]);
    const json: GLTFFixture = {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
            { bufferView: 0, count: 3, type: "VEC3", ...positionAccessor },
            { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
        ],
        meshes: [{ name: "tri", primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
        nodes: [{ mesh: 0 }],
        scenes: [{ nodes: [0] }],
        ...extra,
    };
    return { json, bin };
}

/** XOR-scrambles bytes: the "compression" of the test extension below. */
function xor(bytes: Uint8Array): Uint8Array {
    return bytes.map((b) => b ^ 0x5a);
}

/** The `EXT_test_xor` data of a buffer view: where its scrambled bytes are. */
interface XorView {
    buffer: number;
    byteOffset: number;
    byteLength: number;
}

/** Reads `EXT_test_xor` data from the file, as a real handler must: it is `unknown` until checked. */
function xorView(value: unknown): XorView | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    if (!("buffer" in value) || !("byteOffset" in value) || !("byteLength" in value))
        return undefined;
    const { buffer, byteOffset, byteLength } = value;
    return typeof buffer === "number" &&
        typeof byteOffset === "number" &&
        typeof byteLength === "number"
        ? { buffer, byteOffset, byteLength }
        : undefined;
}

/** Rewrites every buffer view carrying `EXT_test_xor` into a decoded buffer. */
function decodeXorViews(document: BrioModelDocument): void {
    for (const view of document.json.bufferViews ?? []) {
        const ext = xorView(view.extensions?.EXT_test_xor);
        if (!ext) continue;
        const source = new Uint8Array(document.buffers[ext.buffer], ext.byteOffset, ext.byteLength);
        const index = document.addBuffer(xor(source));
        view.buffer = index;
        view.byteOffset = 0;
        view.byteLength = ext.byteLength;
        delete view.extensions;
    }
}

function scrambled() {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const { json, bin } = triangle(positions, { componentType: 5126 });
    const scrambledBin = bin.slice();
    scrambledBin.set(xor(bin.subarray(0, positions.byteLength)), 0);
    json.extensionsUsed = ["EXT_test_xor"];
    json.extensionsRequired = ["EXT_test_xor"];
    json.bufferViews[0] = {
        buffer: 0,
        byteOffset: 0,
        byteLength: positions.byteLength,
        extensions: {
            EXT_test_xor: { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
        },
    };
    return { json, bin: scrambledBin };
}

describe("glTF extensions (R-11)", () => {
    afterEach(() => {
        BrioModel.registerExtension("EXT_test_xor", undefined);
        configureModelLoaderLimits();
        vi.restoreAllMocks();
    });

    it("reads KHR_mesh_quantization positions, dequantized by the node transform", () => {
        // Unnormalized UNSIGNED_SHORT positions; the node scale maps 1000 units to 1
        const { json, bin } = triangle(new Uint16Array([0, 0, 0, 1000, 0, 0, 0, 2000, 0, 0]), {
            componentType: 5123,
        });
        json.extensionsUsed = ["KHR_mesh_quantization"];
        json.extensionsRequired = ["KHR_mesh_quantization"];
        json.nodes[0].scale = [0.001, 0.001, 0.001];
        // The scene tree keeps the integer positions and carries the dequantizing scale on the node
        const tree = GLBLoader.parse(buildGLB(json, bin), "quant");
        expect(Array.from(tree.meshes[0].positions)).toEqual([0, 0, 0, 1000, 0, 0, 0, 2000, 0]);
        expect(must(tree.nodes)[0].scale).toEqual({ x: 0.001, y: 0.001, z: 0.001 });
        // Baked, the node transform dequantizes the vertices
        const baked = GLBLoader.parse(buildGLB(json, bin), "quant", [], { bake: true });
        const positions = Array.from(baked.meshes[0].positions);
        expect(positions.map((v) => Math.round(v * 1000) / 1000)).toEqual([
            0, 0, 0, 1, 0, 0, 0, 2, 0,
        ]);
    });

    it("rejects a required extension that is neither built in nor registered, and names it", () => {
        const { json, bin } = scrambled();
        expect(() => GLBLoader.parse(buildGLB(json, bin))).toThrow(
            /requires extension 'EXT_test_xor'.*BrioModel\.registerExtension/,
        );
        // Only used, not required: the document stays readable through its fallback data
        json.extensionsRequired = [];
        expect(() => GLBLoader.parse(buildGLB(json, bin))).not.toThrow(/requires extension/);
    });

    it("runs a registered handler before reading, and checks what it produced against the limits", () => {
        const handler = vi.fn<BrioModelExtensionHandler>(decodeXorViews);
        BrioModel.registerExtension("EXT_test_xor", handler);
        expect(BrioModel.extensions).toEqual(["KHR_mesh_quantization", "EXT_test_xor"]);

        const { json, bin } = scrambled();
        const data = GLBLoader.parse(buildGLB(json, bin), "xor");
        expect(handler).toHaveBeenCalledTimes(1);
        const [document, name] = must(handler.mock.calls[0]);
        expect(document.json.extensionsUsed).toEqual(["EXT_test_xor"]);
        expect(name).toBe("EXT_test_xor");
        expect(Array.from(data.meshes[0].positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);

        // A handler that points a view past its decoded buffer is caught by the normal bounds checks
        BrioModel.registerExtension("EXT_test_xor", (document) => {
            decodeXorViews(document);
            must(document.json.bufferViews?.[0]).byteLength = 4096;
        });
        const bad = scrambled();
        expect(() => GLBLoader.parse(buildGLB(bad.json, bad.bin))).toThrow(BrioModelLimitError);

        // maxDecodedBytes caps the bytes handlers may add for one model
        BrioModel.registerExtension("EXT_test_xor", decodeXorViews);
        configureModelLoaderLimits({ maxDecodedBytes: 16 });
        const big = scrambled();
        expect(() => GLBLoader.parse(buildGLB(big.json, big.bin))).toThrow(
            /Data decoded by glTF extensions/,
        );
    });

    it("waits for asynchronous handlers in load(), and refuses them in parse()", async () => {
        BrioModel.registerExtension("EXT_test_xor", async (document) => {
            await Promise.resolve();
            decodeXorViews(document);
        });
        const { json, bin } = scrambled();
        expect(() => GLBLoader.parse(buildGLB(json, bin))).toThrow(/decodes asynchronously/);

        const glb = buildGLB(scrambled().json, bin);
        vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(glb));
        const data = await GLBLoader.load("./models/xor.glb");
        expect(Array.from(data.meshes[0].positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);

        // .gltf with an embedded buffer goes through the same step
        const text = JSON.stringify({
            ...scrambled().json,
            buffers: [
                {
                    byteLength: bin.byteLength,
                    uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString("base64")}`,
                },
            ],
        });
        vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(text));
        const fromGltf = await GLTFLoader.load("./models/xor.gltf");
        expect(Array.from(fromGltf.meshes[0].positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    });

    it("keeps built-in extensions out of the registry", () => {
        expect(() => BrioModel.registerExtension("KHR_mesh_quantization", () => {})).toThrow(
            /core loader/,
        );
    });
});
