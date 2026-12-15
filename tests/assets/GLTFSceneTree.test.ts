import { describe, it, expect, vi, afterEach } from "vitest";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { configureModelLoaderLimits, BrioModelLimitError } from "../../src/assets/loaders/limits";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioGame } from "../../src/game/BrioGame";
import { Canvas2DBackend } from "../../src/rendering/Canvas2DBackend";
import { Matrix4 } from "../../src/math/index";
import { buildGLB, packBuffers } from "../helpers/glb";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";

type Node = Record<string, unknown>;

/**
 * One single-sided triangle mesh (`tri`, counter-clockwise seen from +Z) and the given nodes. `meshes` adds
 * further meshes reusing the same accessors, so tests can name several.
 */
function documentWith(
    nodes: Node[],
    extra: { scenes?: unknown; skins?: unknown; meshes?: unknown[] } = {},
) {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const indices = new Uint16Array([0, 1, 2]);
    const { bin, views } = packBuffers([positions, normals, indices]);
    const primitive = { attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 };
    const json: Record<string, unknown> = {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
            { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
            { bufferView: 2, componentType: 5123, count: 3, type: "SCALAR" },
        ],
        meshes: [{ name: "tri", primitives: [primitive] }, ...(extra.meshes ?? [])],
        nodes,
        ...(extra.scenes !== undefined ? { scenes: extra.scenes, scene: 0 } : {}),
        ...(extra.skins !== undefined ? { skins: extra.skins } : {}),
    };
    return { json, bin, primitive };
}

function parse(nodes: Node[], extra: Parameters<typeof documentWith>[1] = {}, bake = false) {
    const { json, bin } = documentWith(nodes, extra);
    return GLBLoader.parse(buildGLB(json, bin), "m", [], { bake });
}

async function modelFrom(nodes: Node[], extra: Parameters<typeof documentWith>[1] = {}) {
    const { json, bin } = documentWith(nodes, extra);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(buildGLB(json, bin)));
    return new BrioModel("m", "m.glb").load();
}

/** Triangles a Canvas2D backend rasterizes for `tri` drawn single-sided with `world`, seen from +Z. */
async function trianglesDrawn(world: Float32Array): Promise<number> {
    const rec = createRecordingContext();
    const backend = new Canvas2DBackend();
    await backend.init({ width: 100, height: 100, getContext: () => rec.ctx } as never);
    const proj = Matrix4.perspective(Matrix4.create(), Math.PI / 2, 1, 0.1, 100);
    const view = Matrix4.lookAt(
        Matrix4.create(),
        { x: 0, y: 0, z: 5 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
    );
    const { meshes } = parse([{ mesh: 0 }]);
    backend.beginFrame({ x: 0, y: 0, width: 1, height: 1 });
    backend.renderMesh3D(
        meshes[0],
        new BrioMaterial("single", {}),
        world,
        Matrix4.multiply(Matrix4.create(), proj, view),
    );
    backend.endFrame();
    return backend.trianglesRendered;
}

describe("glTF scene tree (A-02)", () => {
    afterEach(() => {
        configureModelLoaderLimits();
        vi.restoreAllMocks();
    });

    it("shares a mesh drawn by two nodes, and both instances render", async () => {
        const nodes = [
            { name: "left", mesh: 0, translation: [-2, 0, 0] },
            { name: "right", mesh: 0, translation: [2, 0, 0] },
        ];
        const data = parse(nodes);
        expect(data.meshes).toHaveLength(1);
        expect(must(data.nodes).map((n) => n.meshes)).toEqual([[0], [0]]);

        const { json, bin } = documentWith(nodes);
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(buildGLB(json, bin)));
        const game = new BrioGame({
            width: 64,
            height: 64,
            container: document.createElement("div"),
            dimension: "3d",
        });
        let model!: BrioModel;
        let root!: ReturnType<BrioModel["instantiate"]>;
        game.preload(() => [new BrioModel("m", "m.glb")]).load((assets) => {
            model = assets.getModel("m");
            root = model.instantiate("obj");
            return [new BrioCamera3D("cam", { position: { x: 0, y: 0, z: 8 } }), root];
        });
        await game.ready();

        expect(root.children.map((c) => [c.name, c.mesh])).toEqual([
            ["obj/left", "m/tri"],
            ["obj/right", "m/tri"],
        ]);
        expect(model.boundingBox.min.x).toBe(-2);
        expect(model.boundingBox.max.x).toBe(3);
        game.renderFrame();
        expect(game.renderStats.objects3DDrawn).toBe(2);
    });

    it("bakes one copy per node with bake: true", () => {
        const data = parse(
            [
                { mesh: 0, translation: [-2, 0, 0] },
                { mesh: 0, translation: [2, 0, 0] },
            ],
            {},
            true,
        );
        expect(data.nodes).toBeUndefined();
        expect(data.meshes.map((m) => m.name)).toEqual(["m/tri", "m/tri#1"]);
        expect(data.meshes[0].positions[0]).toBe(-2);
        expect(data.meshes[1].positions[0]).toBe(2);
    });

    it("keeps a negative scale on the node, and the mirrored triangle still renders single-sided", async () => {
        const data = parse([{ mesh: 0, scale: [-1, 1, 1] }]);
        expect(must(data.nodes)[0].scale).toEqual({ x: -1, y: 1, z: 1 });

        const model = await modelFrom([{ name: "mirror", mesh: 0, scale: [-1, 1, 1] }]);
        const root = model.instantiate("obj");
        const mirror = root.children[0];
        expect(mirror.transform.scale.x).toBe(-1);
        expect(await trianglesDrawn(mirror.transform.worldMatrix)).toBe(1);
        // Seen from behind, the mirrored triangle is still culled
        const behind = Matrix4.multiply(
            Matrix4.create(),
            Matrix4.fromRotationTranslationScale(
                Matrix4.create(),
                { x: 0, y: 1, z: 0, w: 0 },
                { x: 0, y: 0, z: 0 },
                { x: 1, y: 1, z: 1 },
            ),
            mirror.transform.worldMatrix,
        );
        expect(await trianglesDrawn(behind)).toBe(0);
    });

    it("decomposes a mirroring matrix node into a negative x scale, and bake reverses the winding", () => {
        // Mirror on x, then translate by (1, 2, 3); column-major
        const matrix = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1];
        const node = must(parse([{ mesh: 0, matrix }]).nodes)[0];
        expect(node.translation).toEqual({ x: 1, y: 2, z: 3 });
        expect(node.scale).toEqual({ x: -1, y: 1, z: 1 });
        expect(Math.abs(node.rotation.w)).toBeCloseTo(1);

        const baked = parse([{ mesh: 0, matrix }], {}, true).meshes[0];
        expect(Array.from(baked.indices)).toEqual([0, 2, 1]);
        expect(Array.from(baked.positions.slice(3, 6))).toEqual([0, 2, 3]);
    });

    it("decomposes a rotated, scaled matrix node into T * R * S", () => {
        const expected = Matrix4.fromRotationTranslationScale(
            Matrix4.create(),
            { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
            { x: 4, y: 5, z: 6 },
            { x: 2, y: 3, z: 4 },
        );
        const node = must(parse([{ mesh: 0, matrix: Array.from(expected) }]).nodes)[0];
        const rebuilt = Matrix4.fromRotationTranslationScale(
            Matrix4.create(),
            node.rotation,
            node.translation,
            node.scale,
        );
        for (let i = 0; i < 16; i++) expect(rebuilt[i]).toBeCloseTo(expected[i], 5);
    });

    it("ignores a skinned mesh node's transform but keeps its children where its transform put them", () => {
        const data = parse(
            [
                { name: "skinned", mesh: 0, skin: 0, translation: [0, 5, 0], children: [1] },
                { name: "hat", translation: [1, 0, 0] },
                { name: "bone" },
            ],
            { skins: [{ joints: [2] }], scenes: [{ nodes: [0, 2] }] },
        );
        const [skinned, hat, bone] = must(data.nodes);
        expect([skinned.parent, skinned.skin, skinned.translation]).toEqual([
            -1,
            0,
            { x: 0, y: 0, z: 0 },
        ]);
        expect([hat.parent, hat.translation]).toEqual([-1, { x: 1, y: 5, z: 0 }]);
        expect(bone.joint).toBe(true);
    });

    it("turns joints into objects only when they hold a mesh or lead to one or to a non-joint", async () => {
        const model = await modelFrom(
            [
                { name: "armature", children: [1] },
                { name: "hips", children: [2, 3] },
                { name: "hand", children: [4] },
                { name: "toe" },
                { name: "sword", mesh: 0 },
            ],
            { skins: [{ joints: [1, 2, 3] }] },
        );
        const root = model.instantiate("obj");
        const names: string[] = [];
        root.forEachDescendant((o) => names.push(o.name));
        // `toe` is a leaf joint without attachments
        expect(names).toEqual(["obj/armature", "obj/hips", "obj/hand", "obj/sword"]);
    });

    it("gives a node drawing several primitives one child per primitive", async () => {
        const { primitive } = documentWith([]);
        const model = await modelFrom([{ name: "multi", mesh: 1, translation: [1, 0, 0] }], {
            meshes: [{ name: "two", primitives: [primitive, primitive] }],
        });
        const root = model.instantiate("obj");
        const multi = root.children[0];
        expect(multi.mesh).toBe("");
        expect(multi.children.map((c) => [c.name, c.mesh])).toEqual([
            ["obj/multi_part_0", "m/mesh_1_0"],
            ["obj/multi_part_1", "m/mesh_1_1"],
        ]);
    });

    it("flattens a single identity root node into the root object", async () => {
        const root = (await modelFrom([{ name: "only", mesh: 0 }])).instantiate("obj");
        expect([root.mesh, root.children.length]).toEqual(["m/tri", 0]);
    });

    it("suffixes repeated node and mesh names instead of losing one", async () => {
        const { primitive } = documentWith([]);
        const model = await modelFrom(
            [
                { name: "dup", mesh: 0, translation: [1, 0, 0] },
                { name: "dup", mesh: 1 },
            ],
            { meshes: [{ name: "tri", primitives: [primitive] }] },
        );
        expect([...model.meshes.keys()]).toEqual(["m/tri", "m/tri_1"]);
        const root = model.instantiate("obj");
        expect(root.children.map((c) => [c.name, c.mesh])).toEqual([
            ["obj/dup", "m/tri"],
            ["obj/dup_1", "m/tri_1"],
        ]);
    });

    it("ignores a node reached twice (trees are disjoint) and survives cycles, with warnings", () => {
        const data = parse(
            [
                { name: "a", children: [2] },
                { name: "b", children: [2] },
                { name: "c", mesh: 0, children: [0] },
            ],
            { scenes: [{ nodes: [0, 1] }] },
        );
        expect(must(data.nodes).map((n) => [n.name, n.parent])).toEqual([
            ["a", -1],
            ["c", 0],
            ["b", -1],
        ]);
        expect(must(data.warnings).filter((w) => w.includes("more than once"))).toHaveLength(2);
    });

    it("uses every parentless node as a root when the file has no scene", () => {
        const data = parse([
            { name: "child", mesh: 0 },
            { name: "parent", children: [0] },
        ]);
        expect(must(data.nodes).map((n) => [n.name, n.parent])).toEqual([
            ["parent", -1],
            ["child", 0],
        ]);
    });

    it("enforces the node, skin and joint limits", () => {
        configureModelLoaderLimits({ maxNodes: 1 });
        expect(() => parse([{ mesh: 0 }, {}])).toThrow(BrioModelLimitError);
        configureModelLoaderLimits();
        configureModelLoaderLimits({ maxSkins: 1 });
        expect(() => parse([{ mesh: 0 }], { skins: [{ joints: [] }, { joints: [] }] })).toThrow(
            /2 skins/,
        );
        configureModelLoaderLimits();
        configureModelLoaderLimits({ maxJoints: 1 });
        expect(() => parse([{ mesh: 0 }, {}], { skins: [{ joints: [0, 1] }] })).toThrow(/2 joints/);
    });
});
