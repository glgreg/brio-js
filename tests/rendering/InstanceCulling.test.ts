import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
    BrioInstancedMesh,
    CELL_IN_VIEW,
    CELL_SHADOW,
    INSTANCES_PER_CELL,
    MAX_INSTANCE_CELLS,
} from "../../src/objects/BrioInstancedMesh";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioViewport } from "../../src/core/BrioViewport";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import { INSTANCE_FLOATS } from "../../src/rendering/gpu/RenderSubmission";
import type { RenderBackend, SubmittedDraw } from "../../src/index";
import type { LegacyRenderBackend } from "../../src/rendering/contracts/RenderBackend";
import { Matrix4, type Mat4 } from "../../src/math/index";
import { createRecordingContext } from "../helpers/recordingContext";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";

// Grid culling of instanced meshes (R-08 slice 4): instances grouped by position into cells, each cell culled against
// the view and the shadow box, and only the chosen cells packed into the instance data.

function translation(x: number, y: number, z: number): Mat4 {
    return Matrix4.translate(Matrix4.create(), Matrix4.create(), { x, y, z });
}

/** A row of `count` instances along x, `step` apart, centered on the origin. */
function row(count: number, step: number, name = "row"): BrioInstancedMesh {
    const set = new BrioInstancedMesh(name, "mesh_box", "", count);
    for (let i = 0; i < count; i++)
        set.setMatrixAt(i, translation((i - (count - 1) / 2) * step, 0, 0));
    return set;
}

/** x of every instance packed in `data` (front-facing and mirrored). */
function packedX(data: { data: Float32Array; count: number }): number[] {
    const xs: number[] = [];
    for (let i = 0; i < data.count; i++) xs.push(data.data[i * INSTANCE_FLOATS + 12]);
    return xs.sort((a, b) => a - b);
}

describe("BrioInstancedMesh grid", () => {
    it("keeps small sets in one cell and splits large ones into cells of about INSTANCES_PER_CELL", () => {
        const small = row(2 * INSTANCES_PER_CELL - 1, 1);
        small.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        expect(small.cellCount).toBe(1);

        const large = row(1000, 0.5);
        large.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        expect(large.cellCount).toBeGreaterThanOrEqual(
            Math.floor((1000 / INSTANCES_PER_CELL) * 0.6),
        );
        expect(large.cellCount).toBeLessThanOrEqual(Math.floor(1000 / INSTANCES_PER_CELL));

        // Every instance sits inside the sphere of exactly one cell, and all cells together hold all of them
        const all = large.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        expect(all.count).toBe(1000);
        expect(new Set(packedX(all)).size).toBe(1000);
        let held = 0;
        const bounds = large.cellBounds;
        for (let c = 0; c < large.cellCount; c++) {
            large.cellFlags.fill(0);
            large.cellFlags[c] = CELL_IN_VIEW;
            const cell = large.selectInstances(CELL_IN_VIEW);
            held += cell.count;
            for (const x of packedX(cell)) {
                expect(Math.abs(x - bounds[c * 4])).toBeLessThanOrEqual(
                    bounds[c * 4 + 3] - 0.5 + 1e-4,
                );
            }
        }
        expect(held).toBe(1000);
    });

    it("keeps every other instance when one matrix holds NaN", () => {
        const set = row(100, 1);
        set.setMatrixAt(37, translation(Number.NaN, 0, 0));
        const data = set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        expect(set.cellCount).toBeGreaterThan(1);
        expect(data.count).toBe(100);
        const xs = packedX(data).filter((x) => !Number.isNaN(x));
        expect(new Set(xs).size).toBe(99);
    });

    it("packs every instance under a rotated parent, the ones on the edge of the grid included", () => {
        // Rotated, scaled and mirrored instances under a moved and turned set: centers whose rounding put them just
        // outside the box of the centers once fell in no cell and were never drawn
        const parent = new BrioObject3D("parent");
        const probe = new BrioObject3D("probe");
        parent.addChild(probe);
        for (const turn of [0.35, 1.1, 2.7, -0.8]) {
            const set = new BrioInstancedMesh("set", "mesh_box", "", 40);
            for (let i = 0; i < 40; i++) {
                probe.transform.position = { x: (i % 8) - 3.5, y: 0.35, z: Math.floor(i / 8) - 2 };
                probe.transform.rotation = { x: 0, y: i * 0.3, z: 0 };
                probe.transform.scale =
                    i % 5 === 0 ? { x: -1, y: 1.4, z: 1 } : { x: 1, y: 1, z: 1 };
                set.setMatrixAt(i, probe.transform.localMatrix);
            }
            set.transform.position = { x: 0.5, y: 0, z: -0.5 };
            set.transform.rotation = { x: 0, y: turn, z: 0 };
            const data = set.prepareInstances(set.transform.worldMatrix, {
                x: 0,
                y: 0,
                z: 0,
                radius: 0.61,
            });
            expect(set.cellCount).toBeGreaterThan(0);
            expect(data.count).toBe(40);
            expect(data.mirroredStart).toBe(32);
        }
    });

    it("never makes more than MAX_INSTANCE_CELLS cells, over flat and spread layouts", () => {
        const count = MAX_INSTANCE_CELLS * INSTANCES_PER_CELL * 2;
        const spread = new BrioInstancedMesh("spread", "mesh_box", "", count);
        for (let i = 0; i < count; i++) {
            spread.setMatrixAt(
                i,
                translation(i % 181, Math.floor(i / 181) % 7, Math.floor(i / 1267)),
            );
        }
        spread.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        expect(spread.cellCount).toBeGreaterThan(MAX_INSTANCE_CELLS / 2);
        expect(spread.cellCount).toBeLessThanOrEqual(MAX_INSTANCE_CELLS);

        // All instances at one point: one cell, however many there are
        const stacked = new BrioInstancedMesh("stacked", "mesh_box", "", 1000);
        stacked.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        expect(stacked.cellCount).toBe(1);
        // A mesh without vertices is never culled: one cell with a negative radius
        const empty = row(1000, 1);
        empty.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: -1 });
        expect(empty.cellCount).toBe(1);
        expect(empty.cellBounds[3]).toBeLessThan(0);
    });

    it("packs front-facing instances of the chosen cells first, then their mirrored ones", () => {
        const set = row(400, 1);
        // Every third instance mirrored
        for (let i = 0; i < 400; i += 3) {
            const m = translation(i - 199.5, 0, 0);
            Matrix4.scale(m, m, { x: -1, y: 1, z: 1 });
            set.setMatrixAt(i, m);
        }
        set.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        const flags = set.cellFlags;
        for (let c = 0; c < set.cellCount; c++) flags[c] = c % 2 === 0 ? CELL_IN_VIEW : 0;
        const data = set.selectInstances(CELL_IN_VIEW);
        expect(data.count).toBeGreaterThan(0);
        expect(data.count).toBeLessThan(400);
        for (let i = 0; i < data.count; i++) {
            // Sign of the x scale: front-facing before mirroredStart, mirrored after
            const mirrored = data.data[i * INSTANCE_FLOATS] < 0;
            expect(mirrored).toBe(i >= data.mirroredStart);
        }
        expect(data.mirroredStart).toBeLessThan(data.count);
    });

    it("packs again only when the chosen cells or the instances change", () => {
        const set = row(1000, 0.5);
        set.setColorAt(10, "#ff0000");
        set.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        set.cellFlags.fill(CELL_SHADOW, 0, 2);
        const first = set.selectInstances(CELL_SHADOW);
        const version = first.version;
        const count = first.count;
        // Same cells: nothing packed (no upload)
        set.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        expect(set.selectInstances(CELL_SHADOW).version).toBe(version);
        // Another cell joins: packed again with it
        set.cellFlags[2] = CELL_SHADOW;
        expect(set.selectInstances(CELL_SHADOW).version).toBe(version + 1);
        expect(first.count).toBeGreaterThan(count);
        // An instance moves: the data is rebuilt and packed again, with the same cells chosen
        set.setMatrixAt(0, translation(-249.75, 1, 0));
        set.updateInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 0.5 });
        set.cellFlags.fill(0);
        set.cellFlags.fill(CELL_SHADOW, 0, 3);
        expect(set.selectInstances(CELL_SHADOW).version).toBe(version + 2);
        // The tint follows its instance into the packed data (instance 10 sits in the first cell)
        const colors = must(first.colors);
        const red = packedRed(first, colors);
        expect(red).toEqual([-244.75]);
        // The second set is separate, with its own version
        const shadow = set.selectShadowInstances(CELL_SHADOW);
        expect(shadow).not.toBe(first);
        expect(shadow.count).toBe(first.count);
        expect(set.shadowInstanceData).toBe(shadow);
    });
});

function packedRed(data: { data: Float32Array; count: number }, colors: Float32Array): number[] {
    const xs: number[] = [];
    for (let i = 0; i < data.count; i++) {
        if (colors[i * 3 + 1] === 0) xs.push(data.data[i * INSTANCE_FLOATS + 12]);
    }
    return xs;
}

describe("Grid culling in a game", () => {
    beforeEach(() => {
        stubCanvasContext(() => createRecordingContext().ctx);
    });

    afterEach(() => vi.restoreAllMocks());

    function legacyBackend(): LegacyRenderBackend & {
        renderMesh3D: ReturnType<typeof vi.fn>;
        renderShadowCaster3D: ReturnType<typeof vi.fn>;
    } {
        return fake({
            backendType: "webgl2",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            setLights: vi.fn(),
            setPassParameters: vi.fn(),
            renderMesh3D: vi.fn(),
            renderShadowCaster3D: vi.fn(),
            endFrame: vi.fn(),
            dispose: vi.fn(),
        });
    }

    /** Makes the next game use `backend` (a fake of either contract). */
    function useBackend(backend: unknown): void {
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend as RenderBackend);
    }

    async function field(backend: unknown, withSun: boolean) {
        useBackend(backend);
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        let set: BrioInstancedMesh | undefined;
        let camera: BrioCamera3D | undefined;
        game.preload(() => [BrioMesh.createBox("mesh_box")]).load(() => {
            camera = new BrioCamera3D("cam", { position: { x: 0, y: 0, z: 10 } });
            // 1,000 boxes over x in [-250, 250]: the view sees a few of them
            set = row(1000, 0.5, "field");
            const objects: (BrioObject3D | BrioCamera3D | BrioLight)[] = [camera, set];
            if (withSun) {
                objects.push(
                    new BrioLight("sun", "directional", {
                        direction: { x: 0, y: -1, z: -0.2 },
                        castShadow: true,
                        shadow: { size: 15, distance: 60 },
                    }),
                );
            }
            return objects;
        });
        await game.ready();
        return { game, set: must(set), camera: must(camera) };
    }

    it("draws only the cells in view, and packs nothing again while the camera stays", async () => {
        const backend = legacyBackend();
        const { game, set, camera } = await field(backend, false);
        game.renderFrame();
        expect(game.renderStats.objects3DDrawn).toBe(1);
        const drawn = backend.renderMesh3D.mock.calls.map((call) => (call[2] as Mat4)[12]);
        // The cell around the origin, not the whole row
        expect(drawn.length).toBeGreaterThan(0);
        expect(drawn.length).toBeLessThan(200);
        expect(drawn.some((x) => Math.abs(x) < 1)).toBe(true);
        expect(drawn.every((x) => Math.abs(x) < 60)).toBe(true);

        const version = set.instanceData.version;
        game.renderFrame();
        game.renderFrame();
        expect(set.instanceData.version).toBe(version);

        // The camera moves along the row: other cells are packed
        camera.position.x = 150;
        camera.target = { x: 150, y: 0, z: 0 };
        backend.renderMesh3D.mockClear();
        game.renderFrame();
        expect(set.instanceData.version).toBe(version + 1);
        const moved = backend.renderMesh3D.mock.calls.map((call) => (call[2] as Mat4)[12]);
        expect(moved.some((x) => Math.abs(x - 150) < 1)).toBe(true);
        expect(moved.every((x) => Math.abs(x - 150) < 60)).toBe(true);

        // Looking away from the row: the set is culled whole
        camera.position.y = 1000;
        camera.target = { x: 150, y: 2000, z: 0 };
        backend.renderMesh3D.mockClear();
        game.renderFrame();
        expect(game.renderStats.objects3DCulled).toBe(1);
        expect(backend.renderMesh3D).not.toHaveBeenCalled();
    });

    it("casts cells out of view that reach the shadow box, from a second instance data", async () => {
        const backend = legacyBackend();
        const { game, set } = await field(backend, true);
        game.renderFrame();
        expect(game.renderStats.objects3DDrawn).toBe(1);
        expect(game.renderStats.objects3DShadowOnly).toBe(1);
        const drawn = backend.renderMesh3D.mock.calls.map((call) => (call[2] as Mat4)[12]);
        const cast = backend.renderShadowCaster3D.mock.calls.map((call) => (call[2] as Mat4)[12]);
        // Shadow-only draws hold the cells beside the view, never the cells in view nor the far ends of the row
        expect(cast.length).toBeGreaterThan(0);
        expect(cast.every((x) => Math.abs(x) < 120)).toBe(true);
        expect(cast.some((x) => drawn.includes(x))).toBe(false);
        expect(must(set.shadowInstanceData).count).toBe(cast.length);
    });

    it("packs each camera's cells for its own pass when two cameras see one set", async () => {
        const backend = legacyBackend();
        useBackend(backend);
        const game = new BrioGame({
            width: 200,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        let set: BrioInstancedMesh | undefined;
        const passes = new Map<Mat4, number[]>();
        game.preload(() => [BrioMesh.createBox("mesh_box")]).load(() => {
            set = row(1000, 0.5, "field");
            // Split screen: the left half looks at one end of the row, the right half at the other
            const left = new BrioCamera3D("left", {
                position: { x: -200, y: 0, z: 10 },
                target: { x: -200, y: 0, z: 0 },
                viewport: new BrioViewport(0, 0, 0.5, 1),
            });
            const right = new BrioCamera3D("right", {
                position: { x: 200, y: 0, z: 10 },
                target: { x: 200, y: 0, z: 0 },
                viewport: new BrioViewport(0.5, 0, 0.5, 1),
            });
            return [left, right, set];
        });
        await game.ready();
        // Draws grouped by pass: each camera hands its own view-projection matrix to the backend
        backend.renderMesh3D.mockImplementation((_mesh, _material, world: Mat4, viewProj: Mat4) => {
            let pass = passes.get(viewProj);
            if (!pass) passes.set(viewProj, (pass = []));
            pass.push(world[12]);
        });
        game.renderFrame();
        expect(game.renderStats.objects3DDrawn).toBe(2);
        const [first, second] = [...passes.values()];
        expect(passes.size).toBe(2);
        expect(first.length).toBeGreaterThan(0);
        expect(second.length).toBeGreaterThan(0);
        expect(first.every((v) => Math.abs(v + 200) < 60)).toBe(true);
        expect(second.every((v) => Math.abs(v - 200) < 60)).toBe(true);
        // One instance data serves both passes: it is packed again for each camera, every frame
        const version = must(set).instanceData.version;
        game.renderFrame();
        expect(must(set).instanceData.version).toBe(version + 2);
    });

    it("releases both instance data of a destroyed set", async () => {
        const release = vi.fn();
        const submitted: SubmittedDraw[] = [];
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            init: vi.fn(async () => true),
            setLights: vi.fn(),
            beginPass: vi.fn(),
            submit: vi.fn((submission: { count: number; draws: readonly SubmittedDraw[] }) => {
                for (let i = 0; i < submission.count; i++) submitted.push(submission.draws[i]);
            }),
            endPass: vi.fn(),
            present: vi.fn(),
            finish: vi.fn(),
            release,
            capabilities: { gpu: true, shadows: true },
            stats: { drawCalls: 0, triangles: 0, programs: 0 },
            dispose: vi.fn(),
        });
        const { game, set } = await field(backend, true);
        game.renderFrame();
        const shadow = must(set.shadowInstanceData);
        game.destroy(set);
        expect(release).toHaveBeenCalledWith(set.instanceData);
        expect(release).toHaveBeenCalledWith(shadow);
    });
});
