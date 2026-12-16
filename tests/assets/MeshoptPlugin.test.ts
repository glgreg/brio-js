import { describe, it, expect, afterEach } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { GLTFLoader } from "../../src/assets/loaders/GLTFLoader";
import { GLBLoader, type GLTFDocument } from "../../src/assets/loaders/GLBLoader";
import { BrioModel } from "../../src/assets/BrioModel";
import { configureModelLoaderLimits, BrioModelLimitError } from "../../src/assets/loaders/limits";
import { registerMeshoptDecoder, unregisterMeshoptDecoder } from "../../src/assets/plugins/meshopt";
import type { BrioMesh } from "../../src/assets/BrioMesh";
import { buildGLB } from "../helpers/glb";
import { canonicalTriangles, compressGltf } from "../helpers/meshopt";
import { must } from "../helpers/fake";

/** KayKit Forest models (CC0) the showcase ships: real Blender exports, with positions, normals, UVs and indices. */
const MODELS = resolve(__dirname, "../../showcase/public/games/araucaria-run/assets/models");
const NAMES = readdirSync(MODELS)
    .filter((file) => file.endsWith(".gltf"))
    .map((file) => file.slice(0, -".gltf".length));

function isDocument(value: unknown): value is GLTFDocument {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readModel(name: string): { json: GLTFDocument; bin: Uint8Array } {
    const json: unknown = JSON.parse(readFileSync(resolve(MODELS, `${name}.gltf`), "utf8"));
    if (!isDocument(json)) throw new Error(`${name}.gltf is not a glTF document`);
    return { json, bin: new Uint8Array(readFileSync(resolve(MODELS, `${name}.bin`))) };
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
    return bytes.slice().buffer;
}

/** The meshes of the model as the loader reads them. */
function parse(json: GLTFDocument, bin: Uint8Array): BrioMesh[] {
    return GLTFLoader.parse(JSON.stringify(json), [arrayBuffer(bin)], "m").meshes;
}

function expectSameMesh(actual: BrioMesh, expected: BrioMesh): void {
    expect(actual.name).toBe(expected.name);
    expect(actual.positions).toEqual(expected.positions);
    expect(actual.uvs).toEqual(expected.uvs);
    // The index codec may rotate a triangle's corners (same winding), never change the triangle
    expect(canonicalTriangles(actual.indices)).toEqual(canonicalTriangles(expected.indices));
}

describe("meshopt plugin (EXT_meshopt_compression / KHR_meshopt_compression)", () => {
    afterEach(() => {
        unregisterMeshoptDecoder();
        configureModelLoaderLimits();
    });

    it("registers both extension names, and core alone rejects compressed files", async () => {
        const { json, bin } = readModel(must(NAMES[0]));
        const compressed = await compressGltf(json, bin);
        expect(() => parse(compressed.json, compressed.bin)).toThrow(
            /requires extension 'EXT_meshopt_compression'/,
        );
        registerMeshoptDecoder();
        expect(BrioModel.extensions).toContain("EXT_meshopt_compression");
        expect(BrioModel.extensions).toContain("KHR_meshopt_compression");
        unregisterMeshoptDecoder();
        expect(BrioModel.extensions).not.toContain("EXT_meshopt_compression");
    });

    it.each(NAMES)("reads %s compressed exactly as the original", async (name) => {
        registerMeshoptDecoder();
        const { json, bin } = readModel(name);
        const original = parse(json, bin);
        for (const version of [0, 1] as const) {
            const compressed = await compressGltf(json, bin, { version });
            expect(compressed.bin.byteLength).toBeLessThan(bin.byteLength);
            const meshes = parse(compressed.json, compressed.bin);
            expect(meshes).toHaveLength(original.length);
            meshes.forEach((mesh, i) => {
                const expected = must(original[i]);
                expectSameMesh(mesh, expected);
                expect(mesh.normals).toEqual(expected.normals);
            });
        }
    });

    it("reads KHR_meshopt_compression with octahedral 8-bit normals (KHR_mesh_quantization)", async () => {
        registerMeshoptDecoder();
        const { json, bin } = readModel(must(NAMES.find((n) => n.startsWith("Tree")) ?? NAMES[0]));
        const original = must(parse(json, bin)[0]);
        const compressed = await compressGltf(json, bin, {
            extension: "KHR_meshopt_compression",
            octahedralNormals: true,
        });
        const mesh = must(parse(compressed.json, compressed.bin)[0]);
        expectSameMesh(mesh, original);
        // 8-bit octahedral vectors keep a normal to within about a degree
        expect(mesh.normals).toHaveLength(original.normals.length);
        for (let i = 0; i < mesh.normals.length; i += 3) {
            const dot =
                (mesh.normals[i] ?? 0) * (original.normals[i] ?? 0) +
                (mesh.normals[i + 1] ?? 0) * (original.normals[i + 1] ?? 0) +
                (mesh.normals[i + 2] ?? 0) * (original.normals[i + 2] ?? 0);
            expect(dot, `normal ${i / 3}`).toBeGreaterThan(0.995);
        }
    });

    it("reads a GLB through the synchronous parse path, and leaves no extension behind", async () => {
        registerMeshoptDecoder();
        const { json, bin } = readModel(must(NAMES[0]));
        const compressed = await compressGltf(json, bin);
        // GLB: buffer 0 is the BIN chunk; the fallback buffer has no data at all
        const glb = buildGLB(
            { ...compressed.json, images: undefined, textures: undefined },
            compressed.bin,
        );
        const meshes = GLBLoader.parse(glb, "m").meshes;
        expectSameMesh(must(meshes[0]), must(parse(json, bin)[0]));
    });

    it("rejects malformed extension data and data outside its buffer", async () => {
        registerMeshoptDecoder();
        const { json, bin } = readModel(must(NAMES[0]));
        const base = await compressGltf(json, bin);
        const variants: [string, (ext: Record<string, unknown>) => void, RegExp][] = [
            ["unknown mode", (ext) => (ext.mode = "STRIPS"), /unknown mode/],
            ["unknown filter", (ext) => (ext.filter = "BLUR"), /unknown filter/],
            ["COLOR outside KHR", (ext) => (ext.filter = "COLOR"), /COLOR filter/],
            ["negative count", (ext) => (ext.count = -1), /byteStride or count/],
            ["missing buffer", (ext) => (ext.buffer = 9), /outside buffer 9/],
            ["past the end", (ext) => (ext.byteLength = 1e7), /outside buffer/],
            ["truncated", (ext) => (ext.byteLength = 8), /meshopt/],
        ];
        for (const [label, mutate, error] of variants) {
            const copy: GLTFDocument = structuredClone(base.json);
            const view = must(must(copy.bufferViews)[0]);
            const ext = view.extensions?.EXT_meshopt_compression;
            if (typeof ext !== "object" || ext === null) throw new Error("no extension data");
            const changed: Record<string, unknown> = { ...ext };
            mutate(changed);
            view.extensions = { EXT_meshopt_compression: changed };
            expect(() => parse(copy, base.bin), label).toThrow(error);
        }
    });

    it("checks the decoded size against maxDecodedBytes before allocating", async () => {
        registerMeshoptDecoder();
        const { json, bin } = readModel(must(NAMES[0]));
        const compressed = await compressGltf(json, bin);
        configureModelLoaderLimits({ maxDecodedBytes: 1024 });
        expect(() => parse(compressed.json, compressed.bin)).toThrow(BrioModelLimitError);
        const forged: GLTFDocument = structuredClone(compressed.json);
        const view = must(must(forged.bufferViews)[0]);
        const ext = view.extensions?.EXT_meshopt_compression;
        if (typeof ext !== "object" || ext === null) throw new Error("no extension data");
        view.extensions = { EXT_meshopt_compression: { ...ext, count: 2 ** 40 } };
        configureModelLoaderLimits();
        expect(() => parse(forged, compressed.bin)).toThrow(BrioModelLimitError);
    });
});

describe("meshopt plugin packaging", () => {
    it("is not reachable from the core entry point", () => {
        const sources = new Set<string>();
        const pending = [resolve(__dirname, "../../src/index.ts")];
        while (pending.length > 0) {
            const file = must(pending.pop());
            if (sources.has(file)) continue;
            sources.add(file);
            const text = readFileSync(file, "utf8");
            for (const match of text.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
                const target = resolve(file, "..", must(match[1]));
                const candidates = [target, `${target}.ts`, resolve(target, "index.ts")];
                pending.push(must(candidates.find((c) => c.endsWith(".ts") && existsSync(c))));
            }
        }
        const plugins = [...sources].filter((file) => file.includes("/assets/plugins/"));
        expect(plugins).toEqual([]);
        expect(sources.size).toBeGreaterThan(50);
    });

    it("is published as the @brio-js/core/meshopt entry point", () => {
        const pkg: unknown = JSON.parse(
            readFileSync(resolve(__dirname, "../../package.json"), "utf8"),
        );
        expect(pkg).toMatchObject({
            exports: {
                "./meshopt": {
                    types: "./dist/assets/plugins/meshopt.d.ts",
                    import: "./dist/assets/plugins/meshopt.js",
                },
            },
        });
    });
});
