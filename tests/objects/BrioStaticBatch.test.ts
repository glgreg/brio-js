import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioStaticBatch } from "../../src/objects/BrioStaticBatch";
import { BrioInstancedMesh } from "../../src/objects/BrioInstancedMesh";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioTransform3D } from "../../src/objects/BrioTransform3D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type { RenderBackend } from "../../src/rendering/contracts/RenderBackend";
import { Matrix4, Quaternion, type Mat4 } from "../../src/math/index";
import { createRecordingContext } from "../helpers/recordingContext";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";

// BrioStaticBatch (R-08 slice 3, DL-09): copies of a template drawn as one instanced mesh per group of its nodes,
// taking one ECS entity per group instead of one per node and copy.

function matrix(set: BrioInstancedMesh, index: number): number[] {
    return Array.from(set.getMatrixAt(index, new Float32Array(16)));
}

function expectMatrix(actual: number[], expected: Mat4): void {
    expect(actual.length).toBe(16);
    for (let k = 0; k < 16; k++) expect(actual[k]).toBeCloseTo(expected[k], 5);
}

/** A cart: a body at the root, two wheels of one mesh, a hidden part and a faded glass. */
function cart(): { root: BrioObject3D; wheelLeft: BrioObject3D; glass: BrioObject3D } {
    const root = new BrioObject3D("cart", "mesh_body", "mat_body");
    // The root's own transform is replaced by each placement
    root.transform.position = { x: 100, y: 100, z: 100 };
    root.transform.scale = { x: 3, y: 3, z: 3 };
    const wheelLeft = new BrioObject3D("cart/wheel_l", "mesh_wheel", "mat_wheel");
    wheelLeft.transform.position = { x: -1, y: -0.5, z: 0 };
    wheelLeft.transform.rotation = { x: 0, y: 0, z: Math.PI / 2 };
    const wheelRight = new BrioObject3D("cart/wheel_r", "mesh_wheel", "mat_wheel");
    wheelRight.transform.position = { x: 1, y: -0.5, z: 0 };
    const hidden = new BrioObject3D("cart/hidden", "mesh_flag", "mat_flag");
    hidden.transform.visibility = false;
    const axle = new BrioObject3D("cart/axle");
    axle.transform.position = { x: 0, y: 1, z: 0 };
    axle.transform.opacity = 0.5;
    const glass = new BrioObject3D("cart/glass", "mesh_glass", "mat_glass");
    glass.transform.position = { x: 0, y: 0.5, z: 0 };
    glass.castShadow = false;
    axle.addChild(glass);
    root.addChild(wheelLeft);
    root.addChild(wheelRight);
    root.addChild(hidden);
    root.addChild(axle);
    return { root, wheelLeft, glass };
}

describe("BrioStaticBatch", () => {
    it("groups the template's drawn nodes into one instanced mesh each, holding a copy per placement", () => {
        const { root, wheelLeft, glass } = cart();
        const placements = [
            { position: { x: 5, y: 0, z: 0 } },
            { position: { x: 0, y: 0, z: -5 }, rotation: { x: 0, y: Math.PI / 2, z: 0 } },
            { scale: 2 },
        ];
        const batch = new BrioStaticBatch("carts", root, placements, 3);
        expect(batch).toBeInstanceOf(BrioObject3D);
        expect(batch.mesh).toBe("");
        expect(batch.transform.depth).toBe(3);
        expect(batch.placementCount).toBe(3);

        const parts = batch.parts;
        expect(parts.map((p) => p.name)).toEqual(["carts_part_0", "carts_part_1", "carts_part_2"]);
        expect(parts.map((p) => [p.mesh, p.material])).toEqual([
            ["mesh_body", "mat_body"],
            ["mesh_wheel", "mat_wheel"],
            ["mesh_glass", "mat_glass"],
        ]);
        // Both wheels share a part: two instances per placement
        expect(parts.map((p) => p.capacity)).toEqual([3, 6, 3]);
        expect(parts.every((p) => p.parent === batch)).toBe(true);
        // Opacities multiply down the template; shadow flags come from each node
        expect(parts.map((p) => p.transform.opacity)).toEqual([1, 1, 0.5]);
        expect(parts[2].castShadow).toBe(false);
        expect(parts[2].receiveShadow).toBe(true);

        // Instance = placement * node relative to the root (the root's own transform is ignored)
        const place = new BrioTransform3D();
        place.position = { x: 0, y: 0, z: -5 };
        place.rotation = { x: 0, y: Math.PI / 2, z: 0 };
        const p1 = place.localMatrix;
        expectMatrix(matrix(parts[0], 1), p1);
        expectMatrix(
            matrix(parts[1], 1 * 2 + 0),
            Matrix4.multiply(Matrix4.create(), p1, wheelLeft.transform.localMatrix),
        );
        const glassRelative = Matrix4.multiply(
            Matrix4.create(),
            must(glass.parent).transform.localMatrix,
            glass.transform.localMatrix,
        );
        expectMatrix(matrix(parts[2], 1), Matrix4.multiply(Matrix4.create(), p1, glassRelative));
        // A uniform scale as a number
        expect(matrix(parts[0], 2)[0]).toBeCloseTo(2);
        expect(matrix(parts[0], 2)[10]).toBeCloseTo(2);

        // Shadow flags set on the batch reach every part
        batch.castShadow = false;
        expect(parts.map((p) => p.castShadow)).toEqual([false, false, false]);
        batch.receiveShadow = false;
        batch.castShadow = true;
        expect(parts.map((p) => [p.castShadow, p.receiveShadow])).toEqual([
            [true, false],
            [true, false],
            [true, false],
        ]);
    });

    it("takes placements as matrices, Euler angles or quaternions, built like an object's transform", () => {
        const q = Quaternion.fromEuler(Quaternion.create(), 0.3, 0.7, -0.2);
        const m = Matrix4.translate(Matrix4.create(), Matrix4.create(), { x: 1, y: 2, z: 3 });
        const batch = new BrioStaticBatch("rocks", { mesh: "mesh_rock", material: "mat_rock" }, [
            m,
            Array.from(m),
            Float64Array.from(m),
            {
                position: { x: 4, y: 5, z: 6 },
                rotation: { x: 0.3, y: 0.7, z: -0.2 },
                scale: { x: 1, y: 2, z: 3 },
            },
            // The quaternion wins over the rotation
            { quaternion: q, rotation: { x: 9, y: 9, z: 9 } },
        ]);
        const [rocks] = batch.parts;
        expect(rocks.capacity).toBe(5);
        expect(rocks.castShadow).toBe(true);
        expectMatrix(matrix(rocks, 0), m);
        expectMatrix(matrix(rocks, 1), m);
        expectMatrix(matrix(rocks, 2), m);
        const t = new BrioTransform3D(
            { x: 4, y: 5, z: 6 },
            { x: 1, y: 2, z: 3 },
            { x: 0.3, y: 0.7, z: -0.2 },
        );
        expectMatrix(matrix(rocks, 3), t.localMatrix);
        const tq = new BrioTransform3D();
        tq.quaternion = q;
        expectMatrix(matrix(rocks, 4), tq.localMatrix);
        // Placements are copied: changing the array afterwards changes nothing
        m[12] = 40;
        expect(matrix(rocks, 0)[12]).toBe(1);
    });

    it("builds nothing without placements or drawn nodes, and rejects what it cannot copy", () => {
        const empty = new BrioStaticBatch("none", { mesh: "mesh_rock", material: "mat_rock" }, []);
        expect(empty.parts).toEqual([]);
        expect(empty.placementCount).toBe(0);
        const groupOnly = new BrioStaticBatch("group", new BrioObject3D("g"), [{}]);
        expect(groupOnly.parts).toEqual([]);
        expect(groupOnly.placementCount).toBe(1);
        // A mesh-and-material source takes the batch's depth and its shadow flags
        const flat = new BrioStaticBatch(
            "flat",
            { mesh: "mesh_rock", material: "mat_rock", castShadow: false, receiveShadow: false },
            [{}],
            4,
        );
        expect(flat.parts[0].transform.depth).toBe(4);
        expect(flat.parts[0].castShadow).toBe(false);
        expect(flat.parts[0].receiveShadow).toBe(false);

        expect(
            () =>
                new BrioStaticBatch("bad", { mesh: "mesh_rock", material: "mat_rock" }, [
                    new Float32Array(15),
                ]),
        ).toThrow(TypeError);
        // Checked even when the template draws nothing
        expect(
            () => new BrioStaticBatch("bad", new BrioObject3D("g"), [new Float32Array(15)]),
        ).toThrow(TypeError);
        // A quaternion passed as Euler angles
        expect(
            () =>
                new BrioStaticBatch("bad", { mesh: "mesh_rock", material: "mat_rock" }, [
                    { rotation: { x: 0, y: 0, z: 0, w: 1 } as { x: number; y: number; z: number } },
                ]),
        ).toThrow(/quaternion/);
        const holder = new BrioObject3D("holder");
        holder.addChild(new BrioInstancedMesh("set", "mesh_rock", "mat_rock", 2));
        expect(() => new BrioStaticBatch("nested", holder, [{}])).toThrow(/BrioInstancedMesh/);
        // Checked even without placements
        expect(() => new BrioStaticBatch("nested", holder, [])).toThrow(/BrioInstancedMesh/);
        // Another batch as a template is refused the same way
        expect(() => new BrioStaticBatch("again", flat, [{}])).toThrow(TypeError);
    });

    it("is copied once, with its parts, by BrioObject3D.clone()", () => {
        const batch = new BrioStaticBatch("carts", cart().root, [
            {},
            { position: { x: 3, y: 0, z: 0 } },
        ]);
        batch.transform.position.y = 2;
        const copy = BrioObject3D.clone(batch, "carts-2");
        expect(copy).toBeInstanceOf(BrioStaticBatch);
        const copied = copy as BrioStaticBatch;
        expect(copied.placementCount).toBe(2);
        expect(copied.transform.position.y).toBe(2);
        expect(copied.children).toHaveLength(3);
        expect(copied.parts.map((p) => p.name)).toEqual([
            "carts-2_part_0",
            "carts-2_part_1",
            "carts-2_part_2",
        ]);
        expect(matrix(copied.parts[1], 3)).toEqual(matrix(batch.parts[1], 3));
        expect(copied.parts[2].transform.opacity).toBe(0.5);
    });
});

describe("BrioStaticBatch in a game", () => {
    beforeEach(() => {
        stubCanvasContext(() => createRecordingContext().ctx);
    });

    afterEach(() => vi.restoreAllMocks());

    it("draws thousands of copies with one entity per part, within a small entity budget", async () => {
        const backend = fake<RenderBackend>({
            backendType: "canvas2d",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            renderMesh3D: vi.fn(),
            endFrame: vi.fn(),
            dispose: vi.fn(),
            releaseMesh: vi.fn(),
            releaseTexture: vi.fn(),
        });
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
            // 2,000 trees of two nodes would need 4,000 entities as objects
            maxEntities: 8,
        });
        let forest: BrioStaticBatch | undefined;
        game.preload(() => [
            BrioMesh.createCylinder("mesh_trunk", 0.1, 0.1, 1, 6),
            BrioMesh.createSphere("mesh_crown", 0.5, 6),
        ]).load(() => {
            const tree = new BrioObject3D("tree", "mesh_trunk", "");
            const crown = new BrioObject3D("tree/crown", "mesh_crown", "");
            crown.transform.position.y = 1;
            tree.addChild(crown);
            const placements = [];
            for (let i = 0; i < 2000; i++) {
                placements.push({
                    position: { x: (i % 50) * 0.1 - 2.5, y: 0, z: -Math.floor(i / 50) * 0.1 },
                });
            }
            forest = new BrioStaticBatch("forest", tree, placements);
            return [new BrioCamera3D("cam", { position: { x: 0, y: 2, z: 10 } }), forest];
        });
        await game.ready();
        const batch = must(forest);
        expect(batch.entityId).toBeGreaterThanOrEqual(0);
        expect(batch.parts.every((p) => p.entityId >= 0)).toBe(true);
        // The batch and its two parts (the camera takes no entity)
        expect(game.ecsWorld.activeCount).toBe(3);

        game.renderFrame();
        expect(game.renderStats.objects3DDrawn).toBe(2);
        // The legacy adapter expands every instance: one call per tree and node
        expect(backend.renderMesh3D).toHaveBeenCalledTimes(4000);

        // Nothing moves: the instance data is built once, not every frame
        const versions = batch.parts.map((p) => p.instanceData.version);
        game.renderFrame();
        game.renderFrame();
        expect(batch.parts.map((p) => p.instanceData.version)).toEqual(versions);

        // Hiding the batch hides every copy
        batch.transform.visibility = false;
        vi.mocked(must(backend.renderMesh3D)).mockClear();
        game.renderFrame();
        expect(backend.renderMesh3D).not.toHaveBeenCalled();
    });
});
