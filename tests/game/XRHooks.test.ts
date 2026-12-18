import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioGame, type BrioFrameDriver } from "../../src/game/BrioGame";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioCamera3D, type BrioCameraView } from "../../src/cameras/BrioCamera3D";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type {
    RenderBackend,
    RenderPassParameters,
} from "../../src/rendering/contracts/RenderBackend";
import type { ViewportRect } from "../../src/core/BrioViewport";
import { Matrix4, type Mat4 } from "../../src/math/index";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake, must } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";

// The core hooks the XR package builds on (XR study, section 4): a frame driver, camera views given from outside,
// and per-view passes in the compositor. Each is useful without XR, so it is tested here without a headset.

beforeEach(() => {
    stubCanvasContext(() => createRecordingContext().ctx);
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

/** A frame scheduler that runs frames only when the test says so. */
function manualDriver(): BrioFrameDriver & {
    pending: Map<number, (time: number) => void>;
    run(time: number): void;
} {
    const pending = new Map<number, (time: number) => void>();
    let next = 1;
    return {
        pending,
        requestFrame: vi.fn((callback: (time: number) => void) => {
            pending.set(next, callback);
            return next++;
        }),
        cancelFrame: vi.fn((handle: number) => {
            pending.delete(handle);
        }),
        run(time: number) {
            const callbacks = [...pending.values()];
            pending.clear();
            for (const callback of callbacks) callback(time);
        },
    };
}

describe("game.frameDriver", () => {
    it("hands the running loop to another scheduler and back to requestAnimationFrame", async () => {
        const windowFrames: FrameRequestCallback[] = [];
        vi.stubGlobal(
            "requestAnimationFrame",
            vi.fn((cb: FrameRequestCallback) => windowFrames.push(cb)),
        );
        const cancelWindow = vi.fn();
        vi.stubGlobal("cancelAnimationFrame", cancelWindow);
        const game = new BrioGame({
            width: 10,
            height: 10,
            container: document.createElement("div"),
        });
        const deltas: number[] = [];
        game.update((_, dt) => deltas.push(dt));
        await game.ready();
        expect(windowFrames).toHaveLength(1);

        const driver = manualDriver();
        game.frameDriver = driver;
        expect(game.frameDriver).toBe(driver);
        // The window request is cancelled where it was made, and the driver now owns the loop
        expect(cancelWindow).toHaveBeenCalledTimes(1);
        expect(driver.requestFrame).toHaveBeenCalledTimes(1);
        driver.run(1000);
        driver.run(1011);
        expect(deltas).toEqual([0, 0.011]);
        expect(driver.pending.size).toBe(1);

        game.frameDriver = undefined;
        expect(driver.cancelFrame).toHaveBeenCalledTimes(1);
        expect(driver.pending.size).toBe(0);
        expect(windowFrames).toHaveLength(2);
        // The first frame after a change has no delta, whatever the clocks did
        must(windowFrames[1])(5000);
        expect(deltas.at(-1)).toBe(0);
    });

    it("is used by resume() and cancelled by pause()", async () => {
        vi.stubGlobal(
            "requestAnimationFrame",
            vi.fn(() => 1),
        );
        vi.stubGlobal("cancelAnimationFrame", vi.fn());
        const game = new BrioGame({
            width: 10,
            height: 10,
            container: document.createElement("div"),
        });
        game.update(() => {});
        await game.ready();
        const driver = manualDriver();
        game.frameDriver = driver;
        game.pause();
        expect(driver.pending.size).toBe(0);
        game.resume();
        expect(driver.pending.size).toBe(1);
    });

    it("can be set before the loop starts, and is then used from the first frame", async () => {
        const raf = vi.fn(() => 1);
        vi.stubGlobal("requestAnimationFrame", raf);
        const game = new BrioGame({
            width: 10,
            height: 10,
            container: document.createElement("div"),
        });
        const driver = manualDriver();
        game.frameDriver = driver;
        game.update(() => {});
        await game.ready();
        expect(raf).not.toHaveBeenCalled();
        expect(driver.pending.size).toBe(1);
    });
});

/** A backend that records the viewport, the view-projection matrix and the eye of every pass. */
function recordingBackend() {
    const passes: { viewport: ViewportRect; viewProj: number[]; eye: number[] }[] = [];
    let current: { viewport: ViewportRect; viewProj: number[]; eye: number[] } | undefined;
    const backend = fake<RenderBackend>({
        backendType: "canvas2d",
        init: vi.fn(async () => true),
        beginFrame: vi.fn((viewport: ViewportRect) => {
            current = { viewport: { ...viewport }, viewProj: [], eye: [] };
            passes.push(current);
        }),
        setPassParameters: vi.fn((p: Readonly<RenderPassParameters>) => {
            if (current) current.eye = [p.cameraX, p.cameraY, p.cameraZ];
        }),
        renderMesh3D: vi.fn((_mesh, _material, _world, viewProj: Mat4) => {
            if (current) current.viewProj = Array.from(viewProj);
        }),
        endFrame: vi.fn(),
        dispose: vi.fn(),
    });
    return { backend, passes };
}

/** An eye at `x` looking down -z, with an asymmetric frustum like a headset's. */
function eyeView(
    x: number,
    viewport: ViewportRect,
): BrioCameraView & { viewMatrix: Mat4; projectionMatrix: Mat4 } {
    const viewMatrix = Matrix4.create();
    Matrix4.lookAt(viewMatrix, { x, y: 1.6, z: 0 }, { x, y: 1.6, z: -1 }, { x: 0, y: 1, z: 0 });
    const projectionMatrix = Matrix4.create();
    Matrix4.perspective(projectionMatrix, 1.6, 0.9, 0.1, 100);
    projectionMatrix[8] = x > 0 ? -0.1 : 0.1; // off-axis, as eye frusta are
    return { viewMatrix, projectionMatrix, viewport };
}

async function stereoGame() {
    const { backend, passes } = recordingBackend();
    vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
    const game = new BrioGame({
        width: 200,
        height: 100,
        container: document.createElement("div"),
        dimension: "3d",
    });
    const camera = new BrioCamera3D("cam", {
        position: { x: 0, y: 2, z: 8 },
        target: { x: 0, y: 0, z: 0 },
    });
    game.preload(() => [BrioMesh.createBox("box")]).load(() => {
        const object = new BrioObject3D("cube", "box", "");
        object.transform.position = { x: 0, y: 1.6, z: -3 };
        return [camera, object];
    });
    await game.ready();
    return { game, camera, passes };
}

describe("BrioCamera3D.views", () => {
    it("renders one pass per view, with the view's matrices, viewport and eye", async () => {
        const { game, camera, passes } = await stereoGame();
        const left = eyeView(-0.032, { x: 0, y: 0, width: 0.5, height: 1 });
        const right = eyeView(0.032, { x: 0.5, y: 0, width: 0.5, height: 1 });
        camera.views.push(left, right);
        game.renderFrame();

        expect(passes.map((p) => p.viewport)).toEqual([left.viewport, right.viewport]);
        for (const [pass, view] of [
            [passes[0], left],
            [passes[1], right],
        ] as const) {
            const expected = Matrix4.multiply(
                Matrix4.create(),
                view.projectionMatrix,
                view.viewMatrix,
            );
            expect(must(pass).viewProj).toEqual(Array.from(expected));
            expect(must(pass).eye.map((v) => Math.round(v * 1000) / 1000)).toEqual([
                view === left ? -0.032 : 0.032,
                1.6,
                0,
            ]);
        }
        expect(game.renderStats.passes3D).toBe(2);
    });

    it("culls against each view, and returns to its own matrices after the views", async () => {
        const { game, camera, passes } = await stereoGame();
        // One plain frame first: it fits the aspect ratio to the canvas
        game.renderFrame();
        passes.length = 0;
        const before = Array.from(camera.viewProjectionMatrix);
        // An eye looking away from the cube: nothing to draw in that pass
        const away = eyeView(0, { x: 0, y: 0, width: 1, height: 1 });
        Matrix4.lookAt(
            away.viewMatrix,
            { x: 0, y: 1.6, z: 0 },
            { x: 0, y: 1.6, z: 1 },
            { x: 0, y: 1, z: 0 },
        );
        camera.views.push(away);
        game.renderFrame();
        expect(passes).toHaveLength(1);
        expect(must(passes[0]).viewProj).toEqual([]);
        expect(game.renderStats.objects3DCulled).toBe(1);

        expect(Array.from(camera.viewProjectionMatrix)).toEqual(before);
        expect(camera.eyePosition).toEqual({ x: 0, y: 2, z: 8 });
        camera.views.length = 0;
        passes.length = 0;
        game.renderFrame();
        expect(passes).toHaveLength(1);
        expect(must(passes[0]).viewProj).toEqual(before);
    });

    it("renders the shadow map in the first view only and reuses it in the others", async () => {
        const reuse: boolean[] = [];
        const shadowCasterPass: number[] = [];
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            setLights: vi.fn(),
            setPassParameters: vi.fn((p: Readonly<RenderPassParameters>) => {
                reuse.push(p.reuseShadowMap === true);
            }),
            renderMesh3D: vi.fn(),
            renderShadowCaster3D: vi.fn(() => {
                shadowCasterPass.push(reuse.length);
            }),
            endFrame: vi.fn(),
            dispose: vi.fn(),
        });
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
        const game = new BrioGame({
            width: 200,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        const camera = new BrioCamera3D("cam", {
            position: { x: 0, y: 1.6, z: 4 },
            target: { x: 0, y: 1.6, z: 0 },
        });
        game.preload(() => [BrioMesh.createBox("box")]).load(() => {
            const seen = new BrioObject3D("seen", "box", "");
            seen.transform.position = { x: 0, y: 1.6, z: -3 };
            // Behind both eyes, inside the light box: a shadow-only caster
            const behind = new BrioObject3D("behind", "box", "");
            behind.transform.position = { x: 0, y: 1.6, z: 3 };
            const sun = new BrioLight("sun", "directional", { castShadow: true });
            return [camera, sun, seen, behind];
        });
        await game.ready();
        camera.views.push(
            eyeView(-0.032, { x: 0, y: 0, width: 0.5, height: 1 }),
            eyeView(0.032, { x: 0.5, y: 0, width: 0.5, height: 1 }),
        );
        game.renderFrame();

        expect(reuse).toEqual([false, true]);
        // Only the first eye queues the casters it cannot see; the second keeps that eye's map
        expect(shadowCasterPass).toEqual([1]);
        expect(game.renderStats.objects3DShadowOnly).toBe(1);

        // A camera without views renders its own map every frame
        camera.views.length = 0;
        reuse.length = 0;
        game.renderFrame();
        game.renderFrame();
        expect(reuse).toEqual([false, false]);
    });

    it("leaves the aspect ratio of the camera alone while views are set", async () => {
        const { game, camera } = await stereoGame();
        camera.aspect = 1.234;
        camera.views.push(eyeView(0, { x: 0, y: 0, width: 0.5, height: 1 }));
        game.renderFrame();
        expect(camera.aspect).toBe(1.234);
    });
});
