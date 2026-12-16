import { describe, it, expect, afterEach } from "vitest";
import { OBJLoader } from "../../src/assets/loaders/OBJLoader";
import { configureModelLoaderLimits, BrioModelLimitError } from "../../src/assets/loaders/limits";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { packBuffers, type GLTFMeshFixture } from "../helpers/glb";
import { must } from "../helpers/fake";

/** A one-quad (two-triangle) glTF document whose JSON can be tampered with by each test. */
function quadDoc(): { json: GLTFMeshFixture; bin: ArrayBuffer } {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const { bin, views } = packBuffers([positions, indices]);
    const json: GLTFMeshFixture = {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
            { bufferView: 0, type: "VEC3", componentType: 5126, count: 4 },
            { bufferView: 1, type: "SCALAR", componentType: 5123, count: 6 },
        ],
        meshes: [{ name: "quad", primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    };
    return { json, bin: bin.buffer as ArrayBuffer };
}

describe("Model loader correctness", () => {
    afterEach(() => {
        configureModelLoaderLimits();
    });

    it("resolves the same relative OBJ face token to different vertices as the file grows", () => {
        // "-3 -2 -1" names the last three vertices read so far, which differ between the two faces
        const obj = [
            "v 0 0 0",
            "v 1 0 0",
            "v 0 1 0",
            "f -3 -2 -1",
            "v 5 0 0",
            "v 6 0 0",
            "v 5 1 0",
            "f -3 -2 -1",
        ].join("\n");
        const mesh = BrioMesh.fromOBJ("m", obj);
        expect(Array.from(mesh.positions)).toEqual([
            0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0,
        ]);
        expect(Array.from(mesh.indices)).toEqual([0, 1, 2, 3, 4, 5]);

        const { meshes } = OBJLoader.parse(obj, undefined, "m");
        expect(meshes[0].positions.length).toBe(18);
    });

    it("still shares a vertex between faces that name it with the same absolute index", () => {
        const obj = ["v 0 0 0", "v 1 0 0", "v 0 1 0", "v 1 1 0", "f 1 2 3", "f 2 4 3"].join("\n");
        const mesh = BrioMesh.fromOBJ("m", obj);
        expect(mesh.positions.length).toBe(12);
        expect(Array.from(mesh.indices)).toEqual([0, 1, 2, 1, 3, 2]);
    });

    it("shares a vertex named once by a relative and once by an absolute index", () => {
        const obj = ["v 0 0 0", "v 1 0 0", "v 0 1 0", "f 1 2 3", "f -3 -2 -1"].join("\n");
        const mesh = BrioMesh.fromOBJ("m", obj);
        expect(mesh.positions.length).toBe(9);
        expect(Array.from(mesh.indices)).toEqual([0, 1, 2, 0, 1, 2]);
    });

    it("skips a glTF primitive whose POSITION is not a VEC3 accessor", () => {
        // 4 VEC2 read as xyz give 2.67 vertices: indices 0..2 pass the range check, and the mesh used to
        // be built with a partial vertex
        const indexed = quadDoc();
        indexed.json.accessors[0] = { bufferView: 0, type: "VEC2", componentType: 5126, count: 4 };
        indexed.json.accessors[1].count = 3;
        const a = GLBLoader.extractModelData(indexed.json, indexed.bin, "m");
        expect(a.meshes).toHaveLength(0);
        expect(must(a.warnings)[0]).toMatch(/POSITION/);

        // Without indices the fractional vertex count used to throw a RangeError
        const plain = quadDoc();
        plain.json.accessors[0] = { bufferView: 0, type: "VEC2", componentType: 5126, count: 4 };
        delete plain.json.meshes[0].primitives[0].indices;
        const b = GLBLoader.extractModelData(plain.json, plain.bin, "m");
        expect(b.meshes).toHaveLength(0);
        expect(must(b.warnings)[0]).toMatch(/POSITION/);

        // A valid document still loads
        const valid = quadDoc();
        expect(GLBLoader.extractModelData(valid.json, valid.bin, "m").meshes).toHaveLength(1);
    });

    it("skips glTF point and line primitives instead of reading them as triangles", () => {
        for (const mode of [0, 1, 2, 3]) {
            const { json, bin } = quadDoc();
            json.meshes[0].primitives[0].mode = mode;
            const data = GLBLoader.extractModelData(json, bin, "m");
            expect(data.meshes).toHaveLength(0);
            expect(must(data.warnings)[0]).toMatch(/mode/);
        }
    });

    it("converts glTF triangle strips and fans into triangle lists", () => {
        // The quad's corners as a strip (0, 1, 3, 2) and as a fan (0, 1, 2, 3)
        const strip = quadDoc();
        strip.json.meshes[0].primitives[0].mode = 5;
        new Uint16Array(strip.bin, strip.json.bufferViews[1].byteOffset, 4).set([0, 1, 3, 2]);
        strip.json.accessors[1].count = 4;
        const s = GLBLoader.extractModelData(strip.json, strip.bin, "m");
        // Odd strip triangles swap their last two vertices to keep a consistent winding
        expect(Array.from(s.meshes[0].indices)).toEqual([0, 1, 3, 1, 2, 3]);

        const fan = quadDoc();
        fan.json.meshes[0].primitives[0].mode = 6;
        new Uint16Array(fan.bin, fan.json.bufferViews[1].byteOffset, 4).set([0, 1, 2, 3]);
        fan.json.accessors[1].count = 4;
        const f = GLBLoader.extractModelData(fan.json, fan.bin, "m");
        expect(Array.from(f.meshes[0].indices)).toEqual([1, 2, 0, 2, 3, 0]);

        // Non-indexed strips use the implicit 0..n-1 sequence
        const plain = quadDoc();
        plain.json.meshes[0].primitives[0].mode = 5;
        delete plain.json.meshes[0].primitives[0].indices;
        const p = GLBLoader.extractModelData(plain.json, plain.bin, "m");
        expect(Array.from(p.meshes[0].indices)).toEqual([0, 1, 2, 1, 3, 2]);
        expect(p.warnings).toEqual([]);
    });

    it("caps the triangle indices of an OBJ group, not only its vertices", () => {
        // Faces that reuse three vertices add indices without adding vertices: a polygon line such as
        // "f 1 2 3 1 2 3 ..." decodes three indices per two bytes of text
        configureModelLoaderLimits({ maxAccessorComponents: 30 });
        const faces = new Array(20).fill("f 1 2 3").join("\n");
        const obj = `v 0 0 0\nv 1 0 0\nv 0 1 0\n${faces}`;
        expect(() => BrioMesh.fromOBJ("m", obj)).toThrow(BrioModelLimitError);
        expect(() => OBJLoader.parse(obj, undefined, "m")).toThrow(/indices/);

        // Within the limit the same file loads
        configureModelLoaderLimits({ maxAccessorComponents: 60 });
        expect(BrioMesh.fromOBJ("m", obj).indices.length).toBe(60);
    });
});
