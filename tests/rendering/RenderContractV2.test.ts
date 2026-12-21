import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { Canvas2DBackend } from "../../src/rendering/Canvas2DBackend";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import { adaptRenderBackend } from "../../src/rendering/LegacyBackendAdapter";
import { RenderSubmission } from "../../src/rendering/gpu/RenderSubmission";
import {
    SHADOW_CAST,
    SHADOW_RECEIVE,
    type LegacyRenderBackend,
    type RenderBackend,
    type RenderPassDescriptor,
    type RenderPassParameters,
} from "../../src/rendering/contracts/RenderBackend";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioLight } from "../../src/objects/BrioLight";
import { Matrix4 } from "../../src/math/index";
import { BrioViewport, type ViewportRect } from "../../src/core/BrioViewport";
import { PlatformAdapter } from "../../src/tools/PlatformAdapter";
import { createFakeWebGL2 } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";

const PARAMETERS: RenderPassParameters = {
    cameraX: 0,
    cameraY: 0,
    cameraZ: 0,
    targetX: 0,
    targetY: 0,
    targetZ: -1,
    time: 0,
    toneMapping: "none",
    exposure: 1,
    fogMode: 0,
    fogColor: "#c8d2dc",
    fogNear: 10,
    fogFar: 50,
    fogDensity: 0.04,
};

function translation(x: number, y: number, z: number): Float32Array {
    return Matrix4.translate(Matrix4.create(), Matrix4.create(), { x, y, z });
}

function viewProj(eyeX = 0): Float32Array {
    const proj = Matrix4.perspective(Matrix4.create(), Math.PI / 3, 4 / 3, 0.1, 100);
    const view = Matrix4.lookAt(
        Matrix4.create(),
        { x: eyeX, y: 0, z: 0 },
        { x: eyeX, y: 0, z: -1 },
        { x: 0, y: 1, z: 0 },
    );
    return Matrix4.multiply(Matrix4.create(), proj, view);
}

function pass(
    viewport: ViewportRect,
    viewProjection: Float32Array,
    clearColor?: string,
): RenderPassDescriptor {
    return { viewport, clearColor, viewProjection, parameters: PARAMETERS };
}

describe("RenderSubmission", () => {
    it("reuses its pooled draws across passes", () => {
        const submission = new RenderSubmission();
        const mesh = BrioMesh.createBox("m");
        const material = new BrioMaterial("mat");
        const world = translation(1, 2, 3);
        submission.add(mesh, material, world, 0.5, SHADOW_CAST, false);
        submission.add(mesh, material, world, 1, 0, true);
        expect(submission.count).toBe(2);
        const first = submission.draws[0];
        expect(first).toMatchObject({ mesh, material, opacity: 0.5, shadowFlags: SHADOW_CAST });
        expect(first.world).toBe(world);
        expect(submission.draws[1].shadowOnly).toBe(true);

        submission.reset();
        expect(submission.count).toBe(0);
        submission.add(mesh, material, world, 1, SHADOW_RECEIVE, false);
        expect(submission.draws[0]).toBe(first);
        expect(first.shadowFlags).toBe(SHADOW_RECEIVE);
        expect(submission.draws).toHaveLength(2);
    });

    it("drops the references of every draw written since the last release", () => {
        const submission = new RenderSubmission();
        const mesh = BrioMesh.createBox("m");
        const material = new BrioMaterial("mat");
        const world = translation(1, 2, 3);
        submission.add(mesh, material, world, 1, 0, false);
        submission.add(mesh, material, world, 1, 0, false);
        submission.reset();
        submission.add(mesh, material, world, 1, 0, false);
        submission.releaseReferences();
        expect(submission.count).toBe(0);
        for (const draw of submission.draws) {
            expect(draw.mesh).not.toBe(mesh);
            expect(draw.material).not.toBe(material);
            expect(draw.world).not.toBe(world);
        }
        // The pool is kept
        submission.add(mesh, material, world, 1, 0, false);
        expect(submission.draws).toHaveLength(2);
    });
});

describe("WebGL2Backend render contract v2", () => {
    let gl: ReturnType<typeof createFakeWebGL2>;
    let rec: ReturnType<typeof createRecordingContext>;

    beforeEach(() => {
        gl = createFakeWebGL2();
        rec = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? gl.gl : rec.ctx));
    });

    afterEach(() => vi.restoreAllMocks());

    async function createBackend(): Promise<WebGL2Backend> {
        const surface = document.createElement("canvas");
        surface.width = 320;
        surface.height = 240;
        const backend = new WebGL2Backend();
        expect(await backend.init(surface)).toBe(true);
        gl.clear();
        rec.clear();
        return backend;
    }

    it("reports its capabilities and the counters of the last pass", async () => {
        const backend = await createBackend();
        expect(backend.capabilities).toEqual({
            gpu: true,
            textures: true,
            depthBuffer: true,
            shadows: true,
            shadowMapReuse: true,
            customShaders: true,
            gpuTimer: true,
            // The fake context reports 16 for every limit and no extension
            maxColorAttachments: 16,
            floatRenderTargets: false,
            sprites2D: true,
        });
        const submission = new RenderSubmission();
        const mesh = BrioMesh.createBox("m");
        submission.add(mesh, new BrioMaterial("a"), translation(0, 0, -5), 1, 0, false);
        submission.add(mesh, new BrioMaterial("b"), translation(1, 0, -5), 1, 0, false);
        backend.beginPass(pass({ x: 0, y: 0, width: 1, height: 1 }, viewProj()));
        backend.submit(submission);
        backend.endPass();
        expect(backend.stats).toEqual({
            drawCalls: 2,
            triangles: 24,
            programs: 1,
            instances: 0,
            instancedDraws: 0,
        });
        expect(backend.drawCalls).toBe(2);
        expect(backend.trianglesRendered).toBe(24);
    });

    it("writes the pass view-projection into BrioPass and uploads it once per pass", async () => {
        const backend = await createBackend();
        const vp = viewProj(0.5);
        const submission = new RenderSubmission();
        const mesh = BrioMesh.createBox("m");
        for (let i = 0; i < 4; i++) {
            submission.add(mesh, new BrioMaterial(`m${i}`), translation(i, 0, -5), 1, 0, false);
        }
        backend.beginPass(pass({ x: 0, y: 0, width: 1, height: 1 }, vp));
        backend.submit(submission);
        backend.endPass();
        expect(Array.from(backend.passData.subarray(16, 32))).toEqual(Array.from(vp));
        const passUploads = gl
            .callsOf("bufferSubData")
            .filter((args) => (args[2] as Float32Array).length === 32);
        expect(passUploads).toHaveLength(1);
        const camera = gl
            .callsOf("uniformMatrix4fv")
            .filter((args) => (args[0] as { uniform: string } | null)?.uniform === "uViewProj");
        expect(camera).toHaveLength(0);
    });

    it("composites every pass since the last present() in one drawImage", async () => {
        const backend = await createBackend();
        const submission = new RenderSubmission();
        submission.add(
            BrioMesh.createBox("m"),
            new BrioMaterial("m"),
            translation(0, 0, -5),
            1,
            0,
            false,
        );
        const left = { x: 0, y: 0, width: 0.25, height: 0.5 };
        const right = { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
        backend.beginPass(pass(left, viewProj(-0.03)));
        backend.submit(submission);
        backend.endPass();
        backend.beginPass(pass(right, viewProj(0.03), "#102030"));
        backend.submit(submission);
        backend.endPass();
        expect(rec.count("drawImage")).toBe(0);

        backend.present();
        const draws = rec.calls.filter((c) => c.name === "drawImage");
        expect(draws).toHaveLength(1);
        // Union of (0, 0, 80, 120) and (160, 120, 160, 120)
        expect(draws[0].args.slice(1)).toEqual([0, 0, 320, 240, 0, 0, 320, 240]);
        // Only the pass without a clear color erases the 2D content under it, before the copy
        const erases = rec.calls.filter((c) => c.name === "clearRect");
        expect(erases.map((c) => c.args)).toEqual([[0, 0, 80, 120]]);
        expect(rec.calls.indexOf(erases[0])).toBeLessThan(rec.calls.indexOf(draws[0]));

        // Nothing pending: a second present() copies nothing
        rec.clear();
        backend.present();
        expect(rec.count("drawImage")).toBe(0);
    });

    it("clears the whole internal canvas before the first partial pass after a composite", async () => {
        const backend = await createBackend();
        const half = { x: 0, y: 0, width: 0.5, height: 1 };
        backend.beginPass(pass(half, viewProj()));
        backend.endPass();
        backend.beginPass(pass({ x: 0.5, y: 0, width: 0.5, height: 1 }, viewProj()));
        backend.endPass();
        backend.present();
        expect(gl.callsOf("scissor")).toEqual([
            [0, 0, 320, 240],
            [0, 0, 160, 240],
            [160, 0, 160, 240],
        ]);

        // A full-canvas pass clears everything itself: no extra clear
        gl.clear();
        backend.beginPass(pass({ x: 0, y: 0, width: 1, height: 1 }, viewProj()));
        backend.endPass();
        backend.present();
        expect(gl.callsOf("scissor")).toEqual([[0, 0, 320, 240]]);
        expect(gl.count("clear")).toBe(1);
    });

    it("skips shadow-only draws while no light casts shadows", async () => {
        const backend = await createBackend();
        const submission = new RenderSubmission();
        submission.add(
            BrioMesh.createBox("m"),
            new BrioMaterial("m"),
            translation(0, 0, -5),
            1,
            0,
            true,
        );
        backend.beginPass(pass({ x: 0, y: 0, width: 1, height: 1 }, viewProj()));
        backend.submit(submission);
        backend.endPass();
        expect(gl.count("drawElements")).toBe(0);
    });

    it("keeps the deprecated per-object calls: first view-projection of the pass, composite at endFrame()", async () => {
        const backend = await createBackend();
        const vp = viewProj(0.2);
        backend.beginFrame({ x: 0, y: 0, width: 1, height: 1 });
        backend.renderMesh3D(
            BrioMesh.createBox("m"),
            new BrioMaterial("m"),
            translation(0, 0, -5),
            vp,
        );
        backend.renderMesh3D(
            BrioMesh.createBox("n"),
            new BrioMaterial("n"),
            translation(1, 0, -5),
            viewProj(9),
        );
        backend.endFrame();
        expect(Array.from(backend.passData.subarray(16, 32))).toEqual(Array.from(vp));
        expect(rec.count("drawImage")).toBe(1);
    });

    it("releases meshes and textures through release()", async () => {
        const backend = await createBackend();
        const releaseMesh = vi.spyOn(backend, "releaseMesh");
        const mesh = BrioMesh.createBox("m");
        backend.release(mesh);
        expect(releaseMesh).toHaveBeenCalledWith(mesh);
    });
});

describe("Canvas2DBackend render contract v2", () => {
    it("projects submitted draws with the pass matrix and skips shadow-only ones", async () => {
        const rec = createRecordingContext();
        const surface = fake<HTMLCanvasElement>({
            width: 64,
            height: 64,
            getContext: () => rec.ctx,
        });
        const backend = new Canvas2DBackend();
        await backend.init(surface);
        expect(backend.capabilities.gpu).toBe(false);
        expect(backend.capabilities.shadows).toBe(false);
        const render = vi.spyOn(backend, "renderMesh3D");
        const vp = viewProj();
        const submission = new RenderSubmission();
        const mesh = BrioMesh.createBox("m");
        const material = new BrioMaterial("m");
        submission.add(mesh, material, translation(0, 0, -5), 0.5, SHADOW_CAST, false);
        submission.add(mesh, material, translation(0, 0, -5), 1, SHADOW_CAST, true);
        backend.beginPass(pass({ x: 0, y: 0, width: 1, height: 1 }, vp));
        backend.submit(submission);
        backend.endPass();
        backend.present();
        expect(render).toHaveBeenCalledTimes(1);
        expect(render.mock.calls[0][3]).toBe(vp);
        expect(render.mock.calls[0][4]).toBe(0.5);
        expect(backend.stats.triangles).toBeGreaterThan(0);
        expect(backend.stats.triangles).toBe(backend.trianglesRendered);
    });
});

/** A first-contract backend that records its calls. */
function legacyBackend(log: string[]): LegacyRenderBackend {
    return {
        backendType: "webgl2",
        init: vi.fn(async () => true),
        beginFrame: vi.fn(() => log.push("beginFrame")),
        setPassParameters: vi.fn(() => log.push("setPassParameters")),
        renderMesh3D: vi.fn(() => log.push("renderMesh3D")),
        renderShadowCaster3D: vi.fn(() => log.push("renderShadowCaster3D")),
        endFrame: vi.fn(() => log.push("endFrame")),
        drawCalls: 7,
        trianglesRendered: 42,
        releaseMesh: vi.fn(),
        releaseTexture: vi.fn(),
        dispose: vi.fn(),
    };
}

describe("legacy backend adapter", () => {
    it("returns a v2 backend unchanged", () => {
        const backend = new Canvas2DBackend();
        expect(adaptRenderBackend(backend)).toBe(backend);
    });

    it("maps each pass onto beginFrame, setPassParameters, renderMesh3D and endFrame", () => {
        const log: string[] = [];
        const inner = legacyBackend(log);
        const backend = adaptRenderBackend(inner);
        expect(backend.backendType).toBe("webgl2");
        expect(backend.capabilities.shadows).toBe(true);
        expect(backend.capabilities.textures).toBe(false);

        const vp = viewProj();
        const world = translation(0, 0, -5);
        const mesh = BrioMesh.createBox("m");
        const material = new BrioMaterial("m");
        const submission = new RenderSubmission();
        submission.add(mesh, material, world, 0.5, SHADOW_CAST, false);
        submission.add(mesh, material, world, 1, SHADOW_CAST, true);
        const viewport = { x: 0, y: 0, width: 1, height: 1 };
        backend.beginPass(pass(viewport, vp, "#000000"));
        backend.submit(submission);
        backend.endPass();
        backend.present();

        expect(log).toEqual([
            "beginFrame",
            "setPassParameters",
            "renderMesh3D",
            "renderShadowCaster3D",
            "endFrame",
        ]);
        expect(inner.beginFrame).toHaveBeenCalledWith(viewport, "#000000");
        expect(inner.renderMesh3D).toHaveBeenCalledWith(
            mesh,
            material,
            world,
            vp,
            0.5,
            SHADOW_CAST,
        );
        expect(backend.stats).toMatchObject({ drawCalls: 7, triangles: 42 });

        backend.release?.(mesh);
        expect(inner.releaseMesh).toHaveBeenCalledWith(mesh);
    });

    it("reports shadow map reuse only when the wrapped backend receives the pass parameters", () => {
        const withParameters = adaptRenderBackend(legacyBackend([]));
        expect(withParameters.capabilities.shadowMapReuse).toBe(true);
        const inner = legacyBackend([]);
        delete inner.setPassParameters;
        expect(adaptRenderBackend(inner).capabilities.shadowMapReuse).toBe(false);
    });

    it("forwards the first-contract members to the wrapped backend", () => {
        const inner = legacyBackend([]);
        const backend = adaptRenderBackend(inner);
        expect(backend.drawCalls).toBe(7);
        expect(backend.trianglesRendered).toBe(42);
        const mesh = BrioMesh.createBox("m");
        backend.releaseMesh?.(mesh);
        expect(inner.releaseMesh).toHaveBeenCalledWith(mesh);
        backend.endFrame?.();
        expect(inner.endFrame).toHaveBeenCalledTimes(1);
    });

    it("wraps a legacy backend registered with BrioRenderer", async () => {
        vi.spyOn(PlatformAdapter, "detectCapabilities").mockReturnValue({
            platform: "browser",
            supportsOffscreenCanvas: false,
            supportsSharedArrayBuffer: false,
            supportsWebGPU: true,
            supportsWebGL2: true,
            supportsWebGL1: true,
            supportsWebAudio: false,
            supportsIndexedDB: false,
        });
        const inner = legacyBackend([]);
        BrioRenderer.registerBackend("webgpu", () => inner);
        try {
            const backend = await BrioRenderer.initBackend(
                document.createElement("canvas"),
                "webgpu",
            );
            expect(backend).toBeDefined();
            expect(backend).not.toBe(inner);
            expect(typeof backend?.submit).toBe("function");
            expect(inner.init).toHaveBeenCalled();
        } finally {
            BrioRenderer.registerBackend("webgpu", undefined);
        }
    });
});

describe("compositor on render contract v2", () => {
    beforeEach(() => {
        stubCanvasContext(() => createRecordingContext().ctx);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("submits every pass, then presents once per source", async () => {
        const log: string[] = [];
        const passes: RenderPassDescriptor[] = [];
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            capabilities: {
                gpu: true,
                textures: true,
                depthBuffer: true,
                shadows: false,
                shadowMapReuse: false,
                customShaders: true,
                gpuTimer: false,
                maxColorAttachments: 0,
                floatRenderTargets: false,
                sprites2D: false,
            },
            stats: { drawCalls: 1, triangles: 12, programs: 1 },
            init: vi.fn(async () => true),
            setLights: vi.fn(),
            beginPass: vi.fn((p: RenderPassDescriptor) => {
                log.push("beginPass");
                passes.push({ ...p, viewProjection: Float32Array.from(p.viewProjection) });
            }),
            submit: vi.fn((s: RenderSubmission) => log.push(`submit:${s.count}`)),
            endPass: vi.fn(() => log.push("endPass")),
            present: vi.fn(() => log.push("present")),
            finish: vi.fn(),
            dispose: vi.fn(),
        });
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
        const game = new BrioGame({
            width: 200,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        const left = new BrioCamera3D("left", {
            position: { x: 0, y: 0, z: 5 },
            viewport: new BrioViewport(0, 0, 0.5, 1),
        });
        const right = new BrioCamera3D("right", {
            position: { x: 0, y: 0, z: -5 },
            viewport: new BrioViewport(0.5, 0, 0.5, 1),
            clearColor: "#000000",
        });
        game.preload(() => [BrioMesh.createBox("box")]).load(() => [
            left,
            right,
            new BrioObject3D("cube", "box", ""),
        ]);
        await game.ready();
        game.renderFrame();

        expect(log).toEqual([
            "beginPass",
            "submit:1",
            "endPass",
            "beginPass",
            "submit:1",
            "endPass",
            "present",
        ]);
        expect(passes[1].clearColor).toBe("#000000");
        expect(Array.from(passes[0].viewProjection)).toEqual(Array.from(left.viewProjectionMatrix));
        expect(game.renderStats.drawCalls3D).toBe(2);
        expect(game.renderStats.triangles3D).toBe(24);
    });

    it("submits shadow-only casters in every view when the backend cannot reuse the shadow map", async () => {
        const casters: number[] = [];
        let pass = 0;
        const inner: LegacyRenderBackend = {
            backendType: "webgl2",
            init: vi.fn(async () => true),
            setLights: vi.fn(),
            beginFrame: vi.fn(() => {
                pass++;
            }),
            renderMesh3D: vi.fn(),
            renderShadowCaster3D: vi.fn(() => {
                casters.push(pass);
            }),
            endFrame: vi.fn(),
            dispose: vi.fn(),
        };
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(adaptRenderBackend(inner));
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
        const eye = (x: number, viewport: ViewportRect) => {
            const viewMatrix = Matrix4.lookAt(
                Matrix4.create(),
                { x, y: 1.6, z: 0 },
                { x, y: 1.6, z: -1 },
                { x: 0, y: 1, z: 0 },
            );
            const projectionMatrix = Matrix4.perspective(Matrix4.create(), 1.6, 0.9, 0.1, 100);
            return { viewMatrix, projectionMatrix, viewport };
        };
        camera.views.push(
            eye(-0.032, { x: 0, y: 0, width: 0.5, height: 1 }),
            eye(0.032, { x: 0.5, y: 0, width: 0.5, height: 1 }),
        );
        game.renderFrame();
        // Without setPassParameters the backend never hears about reuse and renders its map in each view
        expect(casters).toEqual([1, 2]);
    });
});
