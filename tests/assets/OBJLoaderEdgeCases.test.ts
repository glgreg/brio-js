import { afterEach, describe, expect, it, vi } from "vitest";
import { OBJLoader } from "../../src/assets/loaders/OBJLoader";
import { configureModelLoaderLimits, BrioModelLimitError } from "../../src/assets/loaders/limits";

/** Answers each fetched URL with the text in `files`, or HTTP 404 when absent; records the URLs asked. */
function stubFiles(files: Record<string, string>): string[] {
    const requested: string[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
            requested.push(url);
            const text = files[url];
            if (text === undefined) return { ok: false, status: 404, headers: new Headers() };
            const bytes = new TextEncoder().encode(text);
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                arrayBuffer: async () => bytes.buffer,
            };
        }),
    );
    return requested;
}

const TRIANGLE = ["v 0 0 0", "v 1 0 0", "v 0 1 0"];

describe("OBJLoader.parse on malformed or unusual geometry", () => {
    afterEach(() => configureModelLoaderLimits());

    it("keeps every decoded value finite when indices or coordinates are invalid", () => {
        const obj = [
            "v 0 0 0",
            "v nan 1 abc",
            "v 1 0 0",
            "vt x y",
            "vn 0 0 1",
            // Out of range, zero, negative past the start and non-numeric indices
            "f 1/1/1 2/9/9 99/1/1",
            "f 0 -10 x",
            "f 1/1/1 2//1 3",
        ].join("\n");
        const { meshes } = OBJLoader.parse(obj, undefined, "bad");
        expect(meshes).toHaveLength(1);
        const mesh = meshes[0];
        for (const array of [mesh.positions, mesh.normals, mesh.uvs]) {
            expect(Array.from(array).every(Number.isFinite)).toBe(true);
        }
        for (const index of mesh.indices) expect(index).toBeLessThan(mesh.vertexCount);
        expect(mesh.triangleCount).toBe(3);
    });

    it("skips faces with fewer than three vertices", () => {
        const obj = [...TRIANGLE, "f 1 2", "f 1", "f", "f 1 2 3"].join("\n");
        const { meshes } = OBJLoader.parse(obj, undefined, "m");
        expect(meshes[0].triangleCount).toBe(1);
    });

    it("fan-triangulates polygons with more than four vertices", () => {
        const obj = ["v 0 0 0", "v 1 0 0", "v 2 1 0", "v 1 2 0", "v 0 1 0", "f 1 2 3 4 5"].join(
            "\n",
        );
        const mesh = OBJLoader.parse(obj, undefined, "m").meshes[0];
        expect(Array.from(mesh.indices)).toEqual([0, 1, 2, 0, 2, 3, 0, 3, 4]);
    });

    it("reads position//normal references without texture coordinates", () => {
        const obj = [...TRIANGLE, "vn 0 0 -1", "f 1//1 2//1 3//1"].join("\n");
        const mesh = OBJLoader.parse(obj, undefined, "m").meshes[0];
        expect(Array.from(mesh.normals)).toEqual([0, 0, -1, 0, 0, -1, 0, 0, -1]);
        expect(Array.from(mesh.uvs)).toEqual([0, 0, 0, 0, 0, 0]);
    });

    it("accepts CRLF line endings, comments, indentation and repeated blanks", () => {
        const obj = [
            "# header",
            "  v   0 0 0  ",
            "\tv 1 0 0",
            "v 0 1 0 # trailing",
            "",
            "f 1 2 3",
        ].join("\r\n");
        const mesh = OBJLoader.parse(obj, undefined, "m").meshes[0];
        expect(Array.from(mesh.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
        expect(mesh.triangleCount).toBe(1);
    });

    it("returns one empty mesh for a file without faces", () => {
        for (const text of ["", "# only a comment", "v 1 2 3\nv 4 5 6"]) {
            const data = OBJLoader.parse(text, undefined, "empty");
            expect(data.meshes).toHaveLength(1);
            expect(data.meshes[0].name).toBe("empty/default");
            expect(data.meshes[0].triangleCount).toBe(0);
            expect(data.meshMaterials).toEqual([""]);
        }
    });

    it("drops groups that end up without faces and keeps names unique", () => {
        const obj = [
            ...TRIANGLE,
            "g empty",
            "g part",
            "f 1 2 3",
            "g part",
            "f 1 3 2",
            "g part",
            "f 2 1 3",
        ].join("\n");
        const names = OBJLoader.parse(obj, undefined, "m").meshes.map((m) => m.name);
        expect(names).toEqual(["m/part", "m/part_1", "m/part_2"]);
    });

    it("names faces written before any group after the model", () => {
        const obj = [...TRIANGLE, "f 1 2 3", "o Named", "f 1 3 2"].join("\n");
        const names = OBJLoader.parse(obj, undefined, "ship").meshes.map((m) => m.name);
        expect(names).toEqual(["ship/default", "ship/Named"]);
    });

    it("counts the component limit per group, so a model may exceed it across groups", () => {
        // Three vertices are nine position components
        configureModelLoaderLimits({ maxAccessorComponents: 9 });
        const twoGroups = [...TRIANGLE, "g a", "f 1 2 3", "g b", "f 1 3 2"].join("\n");
        expect(OBJLoader.parse(twoGroups, undefined, "m").meshes).toHaveLength(2);

        const oneGroup = [...TRIANGLE, "v 1 1 0", "g a", "f 1 2 3", "f 2 4 3"].join("\n");
        expect(() => OBJLoader.parse(oneGroup, undefined, "m")).toThrow(BrioModelLimitError);
        expect(() => OBJLoader.parse(oneGroup, undefined, "m")).toThrow(/group 'a'/);
    });

    it("enforces the file size limit on the MTL text as well", () => {
        configureModelLoaderLimits({ maxFileBytes: 40 });
        const mtl = "newmtl a\n" + "# padding\n".repeat(10);
        expect(() => OBJLoader.parse("v 0 0 0", mtl, "m")).toThrow(/MTL text/);
    });

    it("leaves degenerate triangles with a zero normal instead of NaN", () => {
        const normals = OBJLoader.computeFlatNormals(
            new Float32Array([0, 0, 0, 1, 1, 1, 2, 2, 2]),
            new Uint16Array([0, 1, 2]),
        );
        expect(Array.from(normals)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    });
});

describe("OBJLoader.parseMTL", () => {
    it("clamps diffuse colors to [0, 1] and reads both opacity forms", () => {
        const mtl = [
            "newmtl hot",
            "Kd 2 -1 0.5",
            "d 0.25",
            "newmtl glass",
            "Kd 0 0 0",
            "Tr 0.75",
        ].join("\n");
        const [hot, glass] = OBJLoader.parseMTL(mtl, "m/");
        expect(hot.name).toBe("m/hot");
        expect(hot.color).toBe("#ff0080");
        expect(hot.opacity).toBe(0.25);
        expect(glass.color).toBe("#000000");
        expect(glass.opacity).toBe(0.25);
    });

    it("defaults to white and opaque, and names a nameless material by its position", () => {
        const [first, second] = OBJLoader.parseMTL("newmtl first\nnewmtl\nKd 1 1");
        expect(first.color).toBe("#ffffff");
        expect(first.opacity).toBe(1);
        expect(second.name).toBe("mat_1");
        // A missing blue component defaults to 1
        expect(second.color).toBe("#ffffff");
    });

    it("uses the default for a value that is not a number and reports it", () => {
        const warnings: string[] = [];
        const [bad] = OBJLoader.parseMTL("newmtl bad\nKd x 0.5 abc\nd oops", "", warnings);
        expect(bad.color).toBe("#ff80ff");
        expect(bad.opacity).toBe(1);
        expect(warnings).toHaveLength(3);
        expect(warnings[0]).toMatch(/line 2 has 'x'/);

        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const [glass] = OBJLoader.parseMTL("newmtl glass\nTr NaN\nKd 1 1 nope");
        expect(glass.opacity).toBe(1);
        expect(glass.color).toBe("#ffffff");
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("passes MTL problems to the warnings of OBJLoader.parse", () => {
        const data = OBJLoader.parse("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3", "newmtl a\nd half", "m");
        expect(data.warnings?.some((w) => w.includes("'half'"))).toBe(true);
    });

    it("ignores statements before the first newmtl and keywords it does not know", () => {
        const materials = OBJLoader.parseMTL("Kd 1 0 0\nNs 10\nnewmtl a\nmap_Kd tex.png\nillum 2");
        expect(materials).toHaveLength(1);
        expect(materials[0].color).toBe("#ffffff");
    });
});

describe("OBJLoader.load", () => {
    afterEach(() => {
        configureModelLoaderLimits();
        vi.unstubAllGlobals();
    });

    const OBJ = [...TRIANGLE, "mtllib ship.mtl", "usemtl Hull", "f 1 2 3"].join("\n");

    it("fetches the mtllib next to the model and names the model after the file", async () => {
        const requested = stubFiles({
            "./models/ship.obj": OBJ,
            "./models/ship.mtl": "newmtl Hull\nKd 1 0 0",
        });
        const data = await OBJLoader.load("./models/ship.obj");
        expect(requested).toEqual(["./models/ship.obj", "./models/ship.mtl"]);
        expect(data.meshes[0].name).toBe("ship/default");
        expect(data.meshMaterials).toEqual(["ship/Hull"]);
        expect(data.materials[0].color).toBe("#ff0000");
    });

    it("loads without materials and warns when the mtllib is missing", async () => {
        stubFiles({ "./models/ship.obj": OBJ });
        const data = await OBJLoader.load("./models/ship.obj", { modelName: "s" });
        expect(data.materials).toEqual([]);
        expect(data.meshMaterials).toEqual([""]);
        expect(data.warnings?.[0]).toMatch(/Hull/);
    });

    it("takes inline MTL text, or a URL that wins over the mtllib", async () => {
        const requested = stubFiles({
            "./ship.obj": OBJ,
            "./other.mtl": "newmtl Hull\nKd 0 0 1",
        });
        const inline = await OBJLoader.load("./ship.obj", { mtlSource: "newmtl Hull\nKd 0 1 0" });
        expect(inline.materials[0].color).toBe("#00ff00");
        expect(requested).toEqual(["./ship.obj"]);

        const fromUrl = await OBJLoader.load("./ship.obj", { mtlSource: "./other.mtl" });
        expect(fromUrl.materials[0].color).toBe("#0000ff");
        expect(requested).toEqual(["./ship.obj", "./ship.obj", "./other.mtl"]);
    });

    it("rejects when the OBJ itself cannot be fetched or exceeds the size limit", async () => {
        stubFiles({ "./big.obj": "v 0 0 0\n".repeat(100) });
        await expect(OBJLoader.load("./missing.obj")).rejects.toThrow(/HTTP 404/);
        configureModelLoaderLimits({ maxFileBytes: 100 });
        await expect(OBJLoader.load("./big.obj")).rejects.toThrow(BrioModelLimitError);
    });
});
