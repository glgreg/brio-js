import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioInstancedMesh } from "../../src/objects/BrioInstancedMesh";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import { Canvas2DBackend } from "../../src/rendering/Canvas2DBackend";
import { RenderSubmission } from "../../src/rendering/gpu/RenderSubmission";
import type {
    LegacyRenderBackend,
    RenderBackend,
    RenderPassParameters,
} from "../../src/rendering/contracts/RenderBackend";
import { adaptRenderBackend } from "../../src/rendering/LegacyBackendAdapter";
import { Matrix4, type Mat4 } from "../../src/math/index";
import { createRecordingContext } from "../helpers/recordingContext";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";

// BrioInstancedMesh (R-08 slice 2): instance transforms and tints, the world-space data handed to the backends,
// culling by the sphere around all instances, and the backends that draw instances one by one.

function translation(x: number, y: number, z: number): Mat4 {
    return Matrix4.translate(Matrix4.create(), Matrix4.create(), { x, y, z });
}

describe("BrioInstancedMesh", () => {
    it("holds capacity identity transforms and clamps its count", () => {
        const set = new BrioInstancedMesh("rocks", "mesh_rock", "mat_rock", 3);
        expect(set).toBeInstanceOf(BrioObject3D);
        expect(set.capacity).toBe(3);
        expect(set.count).toBe(3);
        expect(Array.from(set.getMatrixAt(2, new Float32Array(16)))).toEqual(
            Array.from(Matrix4.create()),
        );
        set.count = 10;
        expect(set.count).toBe(3);
        set.count = -1;
        expect(set.count).toBe(0);
        set.count = 1.7;
        expect(set.count).toBe(1);
        expect(() => new BrioInstancedMesh("bad", "m", "m", 0)).toThrow(RangeError);
        expect(() => new BrioInstancedMesh("bad", "m", "m", 2.5)).toThrow(RangeError);
        expect(() => set.setMatrixAt(3, Matrix4.create())).toThrow(RangeError);
        expect(() => set.getMatrixAt(-1, Matrix4.create())).toThrow(RangeError);
        expect(() => set.setColorAt(0, "chartreuse")).toThrow(TypeError);
    });

    it("places the instances in world space with their normal matrices, rebuilding only on change", () => {
        const set = new BrioInstancedMesh("rocks", "mesh_rock", "mat_rock", 2);
        set.setMatrixAt(0, translation(1, 0, 0));
        const scaled = translation(0, 2, 0);
        Matrix4.scale(scaled, scaled, { x: 2, y: 2, z: 2 });
        set.setMatrixAt(1, scaled);
        const world = translation(10, 0, 0);
        const data = set.prepareInstances(world, { x: 0, y: 0, z: 0, radius: 1 });
        expect(data.count).toBe(2);
        expect(data.mirroredStart).toBe(2);
        expect(data.colors).toBeUndefined();
        expect([data.data[12], data.data[13]]).toEqual([11, 0]);
        expect([data.data[25 + 12], data.data[25 + 13], data.data[25]]).toEqual([10, 2, 2]);
        // Inverse-transpose of a uniform scale of 2
        expect(data.data[25 + 16]).toBeCloseTo(0.5);
        expect(data.data[25 + 20]).toBeCloseTo(0.5);
        const version = data.version;

        // Same instances, same matrix: the data is kept
        expect(
            set.prepareInstances(translation(10, 0, 0), { x: 0, y: 0, z: 0, radius: 1 }).version,
        ).toBe(version);
        // The object moved: rebuilt
        expect(
            set.prepareInstances(translation(20, 0, 0), { x: 0, y: 0, z: 0, radius: 1 }).version,
        ).toBe(version + 1);
        expect(data.data[12]).toBe(21);
        // An instance changed: rebuilt
        set.setMatrixAt(0, translation(5, 0, 0));
        expect(
            set.prepareInstances(translation(20, 0, 0), { x: 0, y: 0, z: 0, radius: 1 }).version,
        ).toBe(version + 2);
        expect(data.data[12]).toBe(25);
        // Bounds a float32 cannot hold exactly (a box's sqrt(0.75)) still match on the next frame
        const radius = Math.sqrt(0.75);
        const rebuilt = set.prepareInstances(translation(20, 0, 0), {
            x: 0.1,
            y: 0,
            z: 0,
            radius: radius,
        }).version;
        expect(rebuilt).toBe(version + 3);
        expect(
            set.prepareInstances(translation(20, 0, 0), { x: 0.1, y: 0, z: 0, radius: radius })
                .version,
        ).toBe(rebuilt);
    });

    it("moves mirrored instances last with their tints, and mirrors all of them under a mirrored object", () => {
        const set = new BrioInstancedMesh("rocks", "mesh_rock", "mat_rock", 3);
        const flipped = translation(1, 0, 0);
        Matrix4.scale(flipped, flipped, { x: -1, y: 1, z: 1 });
        set.setMatrixAt(0, flipped);
        set.setMatrixAt(1, translation(2, 0, 0));
        set.setMatrixAt(2, translation(3, 0, 0));
        set.setColorAt(0, "#ff0000");
        set.setColorAt(2, "rgb(0, 0, 255)");
        const data = set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 });
        expect(data.mirroredStart).toBe(2);
        expect([data.data[12], data.data[25 + 12], data.data[50 + 12]]).toEqual([2, 3, 1]);
        expect(Array.from(must(data.colors))).toEqual([1, 1, 1, 0, 0, 1, 1, 0, 0]);

        // A mirrored object mirrors the instances that did not, and unmirrors the one that did
        const mirror = Matrix4.create();
        mirror[0] = -1;
        const again = set.prepareInstances(mirror, { x: 0, y: 0, z: 0, radius: 1 });
        expect(again.mirroredStart).toBe(1);
        expect(again.data[12]).toBe(-1);

        // sRGB tints are stored linear; mirrored instances keep their order after the front-facing one
        set.setColorAt(1, "#808080");
        expect(
            set.prepareInstances(mirror, { x: 0, y: 0, z: 0, radius: 1 }).colors?.[3 * 1],
        ).toBeCloseTo(0.2159, 3);
        set.clearColors();
        expect(
            set.prepareInstances(mirror, { x: 0, y: 0, z: 0, radius: 1 }).colors,
        ).toBeUndefined();
    });

    it("bounds every instance with one world-space sphere", () => {
        const set = new BrioInstancedMesh("rocks", "mesh_rock", "mat_rock", 2);
        set.setMatrixAt(0, translation(-10, 0, 0));
        set.setMatrixAt(1, translation(10, 0, 0));
        set.prepareInstances(translation(0, 0, -5), { x: 0, y: 0, z: 0, radius: 1 });
        expect([set.boundsX, set.boundsY, set.boundsZ]).toEqual([0, 0, -5]);
        expect(set.boundsRadius).toBeCloseTo(11);
        // A mesh without vertices is never culled
        set.prepareInstances(translation(0, 0, -5), { x: 0, y: 0, z: 0, radius: -1 });
        expect(set.boundsRadius).toBe(-1);
    });

    it("bounds sheared instances (a non-uniformly scaled object over rotated instances) without cutting them", () => {
        const set = new BrioInstancedMesh("rocks", "mesh_rock", "mat_rock", 1);
        const turned = Matrix4.create();
        const c = Math.cos(Math.PI / 4);
        turned[0] = c;
        turned[1] = c;
        turned[4] = -c;
        turned[5] = c;
        set.setMatrixAt(0, turned);
        const stretched = Matrix4.create();
        stretched[0] = 2;
        set.prepareInstances(stretched, { x: 0, y: 0, z: 0, radius: 1 });
        // The unit sphere reaches 2 along x after the stretch; each column alone is only about 1.58 long
        expect(set.boundsRadius).toBeGreaterThanOrEqual(2);
        // Rotation and scale alone keep the tight bound
        set.setMatrixAt(0, Matrix4.create());
        set.prepareInstances(stretched, { x: 0, y: 0, z: 0, radius: 1 });
        expect(set.boundsRadius).toBeCloseTo(2);
    });

    it("takes tints as sRGB channels, rejects a NaN count, and accepts tints again after clearColors()", () => {
        const set = new BrioInstancedMesh("rocks", "mesh_rock", "mat_rock", 2);
        set.setColorAt(0, 1, 0.5, 0);
        const colors = must(
            set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 }).colors,
        );
        expect(colors[0]).toBe(1);
        expect(colors[1]).toBeCloseTo(0.214, 3);
        expect(colors[2]).toBe(0);
        expect(colors[3]).toBe(1);
        set.setColorAt(1, "#FF0000");
        expect(
            Array.from(
                must(
                    set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 }).colors,
                ).subarray(3),
            ),
        ).toEqual([1, 0, 0]);
        set.clearColors();
        expect(
            set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 }).colors,
        ).toBeUndefined();
        set.setColorAt(1, "#00ff00");
        expect(
            Array.from(
                must(
                    set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 }).colors,
                ),
            ),
        ).toEqual([1, 1, 1, 0, 1, 0]);
        expect(() => {
            set.count = Number.NaN;
        }).toThrow(RangeError);
        expect(set.count).toBe(2);
    });

    it("is copied with its instances by BrioObject3D.clone()", () => {
        const set = new BrioInstancedMesh("rocks", "mesh_rock", "mat_rock", 2);
        set.setMatrixAt(1, translation(4, 0, 0));
        set.setColorAt(1, "#00ff00");
        set.count = 1;
        const parent = new BrioObject3D("pile");
        parent.addChild(set);
        const copy = BrioObject3D.clone(parent, "pile_2");
        const child = copy.children[0];
        expect(child).toBeInstanceOf(BrioInstancedMesh);
        const twin = child as BrioInstancedMesh;
        expect(twin.name).toBe("rocks");
        expect(twin.count).toBe(1);
        expect(twin.getMatrixAt(1, Matrix4.create())[12]).toBe(4);
        twin.count = 2;
        expect(
            twin.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 }).colors?.[4],
        ).toBe(1);
        // Independent copies
        twin.setMatrixAt(1, translation(9, 0, 0));
        expect(set.getMatrixAt(1, Matrix4.create())[12]).toBe(4);
    });
});

describe("BrioInstancedMesh in a game", () => {
    beforeEach(() => {
        stubCanvasContext(() => createRecordingContext().ctx);
    });

    afterEach(() => vi.restoreAllMocks());

    function legacyBackend(): RenderBackend {
        return fake<RenderBackend>({
            backendType: "canvas2d",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            renderMesh3D: vi.fn(),
            endFrame: vi.fn(),
            dispose: vi.fn(),
            releaseMesh: vi.fn(),
            releaseTexture: vi.fn(),
        });
    }

    it("draws a visible set as one object, culls it by the sphere around all instances", async () => {
        const backend = legacyBackend();
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        let row: BrioInstancedMesh | undefined;
        game.preload(() => [BrioMesh.createBox("mesh_box")]).load(() => {
            const camera = new BrioCamera3D("cam", { position: { x: 0, y: 0, z: 10 } });
            row = new BrioInstancedMesh("row", "mesh_box", "", 3);
            // Only the first instance is in view: the set is drawn whole
            row.setMatrixAt(0, translation(0, 0, 0));
            row.setMatrixAt(1, translation(0, 0, 40));
            row.setMatrixAt(2, translation(0, 0, 60));
            const behind = new BrioInstancedMesh("behind", "mesh_box", "", 2);
            behind.transform.position.z = 50;
            return [camera, row, behind];
        });
        await game.ready();
        game.renderFrame();
        expect(game.renderStats.objects3DDrawn).toBe(1);
        expect(game.renderStats.objects3DCulled).toBe(1);
        // The legacy adapter expands the instances, each with its own matrix
        const render = vi.mocked(must(backend.renderMesh3D));
        expect(render).toHaveBeenCalledTimes(3);
        const worlds = render.mock.calls.map((call) => call[2]);
        expect(worlds.map((w) => w[14])).toEqual([0, 40, 60]);
        expect(new Set(worlds).size).toBe(3);

        // An empty set draws nothing
        must(row).count = 0;
        render.mockClear();
        game.renderFrame();
        expect(render).not.toHaveBeenCalled();
    });

    it("releases the GPU copy of a destroyed set", async () => {
        const release = vi.fn();
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            init: vi.fn(async () => true),
            beginPass: vi.fn(),
            submit: vi.fn(),
            endPass: vi.fn(),
            present: vi.fn(),
            finish: vi.fn(),
            release,
            capabilities: { gpu: true, shadows: false },
            stats: { drawCalls: 0, triangles: 0, programs: 0 },
            dispose: vi.fn(),
        });
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        const pile = new BrioObject3D("pile");
        const rocks = new BrioInstancedMesh("rocks", "mesh_box", "", 2);
        pile.addChild(rocks);
        game.preload(() => [BrioMesh.createBox("mesh_box")]).load(() => [pile]);
        await game.ready();
        game.destroy(pile);
        expect(release).toHaveBeenCalledWith(rocks.instanceData);
    });

    it("queues a culled set whose sphere reaches the shadow light's box as a shadow caster", async () => {
        const renderShadowCaster3D = vi.fn();
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            setLights: vi.fn(),
            setPassParameters: vi.fn(),
            renderMesh3D: vi.fn(),
            renderShadowCaster3D,
            endFrame: vi.fn(),
            dispose: vi.fn(),
        });
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        game.preload(() => [BrioMesh.createBox("mesh_box")]).load(() => {
            const sun = new BrioLight("sun", "directional", {
                direction: { x: -1, y: -2, z: -1 },
                castShadow: true,
                shadow: { size: 15, distance: 60 },
            });
            const camera = new BrioCamera3D("cam", { position: { x: 0, y: 0, z: 10 } });
            const aside = new BrioInstancedMesh("aside", "mesh_box", "", 2);
            aside.setMatrixAt(0, translation(12, 0, 0));
            aside.setMatrixAt(1, translation(13, 0, 0));
            const far = new BrioInstancedMesh("far", "mesh_box", "", 2);
            far.transform.position.x = 200;
            return [sun, camera, aside, far];
        });
        await game.ready();
        game.renderFrame();
        expect(game.renderStats.objects3DCulled).toBe(2);
        expect(game.renderStats.objects3DShadowOnly).toBe(1);
        expect(renderShadowCaster3D.mock.calls.map((call) => (call[2] as Mat4)[12])).toEqual([
            12, 13,
        ]);
    });
});

describe("LegacyBackendAdapter instanced draws", () => {
    it("keeps a distinct matrix for every instance of the pass, across submits", () => {
        const worlds: Mat4[] = [];
        const inner = fake<LegacyRenderBackend>({
            backendType: "webgl2",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            renderMesh3D: vi.fn((_mesh: BrioMesh, _material: BrioMaterial, world: Mat4) => {
                worlds.push(world);
            }),
            endFrame: vi.fn(),
            dispose: vi.fn(),
        });
        const backend = adaptRenderBackend(inner);
        const set = new BrioInstancedMesh("set", "m", "m", 2);
        set.setMatrixAt(1, translation(3, 0, 0));
        const submission = new RenderSubmission();
        submission.add(
            BrioMesh.createBox("m"),
            new BrioMaterial("m"),
            Matrix4.create(),
            1,
            0,
            false,
            set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 }),
        );
        backend.beginPass({
            viewport: { x: 0, y: 0, width: 1, height: 1 },
            clearColor: "#000000",
            viewProjection: Matrix4.create(),
            parameters: fake<RenderPassParameters>({}),
        });
        backend.submit(submission);
        backend.submit(submission);
        backend.endPass();
        expect(worlds).toHaveLength(4);
        expect(new Set(worlds).size).toBe(4);
        expect(worlds.map((w) => w[12])).toEqual([0, 3, 0, 3]);
        // The next pass reuses the pool
        backend.beginPass({
            viewport: { x: 0, y: 0, width: 1, height: 1 },
            clearColor: "#000000",
            viewProjection: Matrix4.create(),
            parameters: fake<RenderPassParameters>({}),
        });
        backend.submit(submission);
        expect(worlds[4]).toBe(worlds[0]);
    });
});

describe("Canvas2DBackend instanced draws", () => {
    it("projects each instance with its world matrix", async () => {
        const rec = createRecordingContext();
        const surface = fake<HTMLCanvasElement>({
            width: 64,
            height: 64,
            getContext: () => rec.ctx,
        });
        const backend = new Canvas2DBackend();
        await backend.init(surface);
        const render = vi.spyOn(backend, "renderMesh3D");
        const seen: number[] = [];
        render.mockImplementation((_mesh, _material, world) => {
            seen.push(world[12]);
        });
        const set = new BrioInstancedMesh("set", "m", "m", 3);
        for (let i = 0; i < 3; i++) set.setMatrixAt(i, translation(i, 0, -5));
        set.setColorAt(1, "#ff0000");
        const submission = new RenderSubmission();
        submission.add(
            BrioMesh.createBox("m"),
            new BrioMaterial("m"),
            Matrix4.create(),
            1,
            0,
            false,
            set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 }),
        );
        backend.submit(submission);
        expect(seen).toEqual([0, 1, 2]);
    });
});
