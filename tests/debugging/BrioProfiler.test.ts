import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioProfiler } from "../../src/debugging/BrioProfiler";
import { statsOverlayLines } from "../../src/debugging/BrioStatsOverlay";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import type { BrioSystem } from "../../src/game/BrioSystems";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";

type Recorder = ReturnType<typeof createRecordingContext>;

describe("BrioProfiler", () => {
    it("sums the calls of a system per frame, smooths the values and sorts the systems slowest first", () => {
        let clock = 0;
        const profiler = new BrioProfiler(() => clock);
        profiler.enabled = true;
        profiler.smoothing = 0.5;
        const fast: BrioSystem = { name: "fast", phase: "fixed", update: () => (clock += 1) };
        const slow: BrioSystem = { phase: "update", update: () => (clock += 4) };

        const start = profiler.now();
        profiler.runSystem(fast, 1 / 60);
        profiler.runSystem(fast, 1 / 60);
        const afterFixed = profiler.mark("fixed", start);
        profiler.runSystem(slow, 1 / 60);
        profiler.mark("update", afterFixed);
        profiler.mark("frame", start);
        profiler.endFrame(undefined);

        // The first frame is taken as is
        expect(profiler.frames).toBe(1);
        expect(profiler.section("fixed")).toBe(2);
        expect(profiler.section("update")).toBe(4);
        expect(profiler.section("frame")).toBe(6);
        expect(profiler.systems.map((t) => [t.name, t.phase, t.ms])).toEqual([
            ["(unnamed)", "update", 4],
            ["fast", "fixed", 2],
        ]);
        expect(profiler.gpu).toBeUndefined();

        // The next frames move halfway to the new measure
        profiler.runSystem(fast, 1 / 60);
        profiler.endFrame(3);
        expect(profiler.systems[0].ms).toBe(2);
        expect(profiler.systems.map((t) => t.name)).toEqual(["(unnamed)", "fast"]);
        expect(profiler.systems[1].ms).toBe(1.5);
        expect(profiler.gpu).toBe(3);
        profiler.runSystem(fast, 1 / 60);
        profiler.endFrame(undefined);
        expect(profiler.systems.map((t) => t.name)).toEqual(["fast", "(unnamed)"]);

        // Enabling again starts over; disabling keeps the last values
        profiler.enabled = false;
        expect(profiler.frames).toBe(3);
        profiler.enabled = true;
        expect(profiler.frames).toBe(0);
        expect(profiler.systems).toHaveLength(0);
        expect(profiler.section("frame")).toBe(0);
    });

    it("records the time of a system that throws, and lets the error through", () => {
        let clock = 0;
        const profiler = new BrioProfiler(() => clock);
        const failing: BrioSystem = {
            name: "failing",
            phase: "update",
            update: () => {
                clock += 2;
                throw new Error("boom");
            },
        };
        expect(() => profiler.runSystem(failing, 1)).toThrow("boom");
        profiler.endFrame(undefined);
        expect(profiler.systems[0].ms).toBe(2);
    });

    it("lists frame parts, draw counts and the slowest systems in the overlay", () => {
        let clock = 0;
        const profiler = new BrioProfiler(() => clock);
        profiler.enabled = true;
        const names = ["physicsWorldStep", "ai", "particles"];
        for (let i = 0; i < names.length; i++) {
            profiler.runSystem(
                { name: names[i], phase: "update", update: () => (clock += 3 - i) },
                1,
            );
        }
        profiler.endFrame(1.25);
        const stats = {
            passes2D: 1,
            passes3D: 1,
            objectsDrawn: 12,
            objectsCulled: 3,
            staticRedraws: 0,
            staticRedrawsTotal: 0,
            gpuSprites2D: 0,
            spriteRuns2D: 0,
            instances3D: 0,
            instancedDraws3D: 0,
            tileChunksDrawn: 0,
            objects3DDrawn: 1500,
            objects3DCulled: 20,
            objects3DShadowOnly: 0,
            drawCalls3D: 40,
            triangles3D: 123456,
        };
        const lines = statsOverlayLines(profiler, stats, 60, 2);
        expect(lines[0]).toMatch(/^frame +0\.00 ms +60 fps$/);
        expect(lines).toContain("gpu      1.25");
        expect(lines).toContain("3D     1.5k drawn, 20 culled");
        expect(lines).toContain("       40 calls, 123k tris");
        expect(lines.slice(-2)).toEqual(["physicsWorldS~   3.00", "ai               2.00"]);
        expect(lines.some((line) => line.includes("instanced"))).toBe(false);
        const instanced = statsOverlayLines(
            profiler,
            { ...stats, instances3D: 1480, instancedDraws3D: 12 },
            60,
            0,
        );
        expect(instanced).toContain("       1.5k instanced in 12 calls");

        const without3D = statsOverlayLines(new BrioProfiler(), { ...stats, passes3D: 0 }, 30, 5);
        expect(without3D.some((line) => line.startsWith("3D"))).toBe(false);
        expect(without3D).toContain("gpu       n/a");
    });
});

describe("game.debugging.stats", () => {
    let container: HTMLDivElement;
    let contexts: Recorder[];

    beforeEach(() => {
        container = document.createElement("div");
        contexts = [];
        stubCanvasContext(() => {
            const rec = createRecordingContext();
            contexts.push(rec);
            return rec.ctx;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("times nothing while off, and every frame part and system while on", async () => {
        const game = new BrioGame(320, 240, container);
        await game.ready();
        const profile = game.debugging.profile;
        const runSystem = vi.spyOn(profile, "runSystem");
        const mark = vi.spyOn(profile, "mark");
        let calls = 0;
        game.systems.add({ name: "counter", phase: "update", update: () => calls++ });
        game.systems.add({ name: "physics", phase: "fixed", update: () => calls++ });

        game.step(1 / 60);
        expect(calls).toBe(2);
        expect(runSystem).not.toHaveBeenCalled();
        expect(mark).not.toHaveBeenCalled();
        expect(profile.frames).toBe(0);

        game.debugging.stats.enabled = true;
        expect(profile.enabled).toBe(true);
        game.step(1 / 60);
        game.step(1 / 60);
        expect(calls).toBe(6);
        expect(profile.frames).toBe(2);
        expect(runSystem).toHaveBeenCalledTimes(4);
        expect(mark.mock.calls.map((c) => c[0]).slice(0, 5)).toEqual([
            "fixed",
            "update",
            "collisions",
            "update",
            "render",
        ]);
        expect(profile.systems.map((t) => t.name).sort()).toEqual(["counter", "physics"]);
        expect(profile.section("frame")).toBeGreaterThanOrEqual(profile.section("render"));

        // The overlay is drawn on the game canvas
        const texts = contexts[0].calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);
        expect(texts.some((t) => String(t).startsWith("frame"))).toBe(true);
        expect(texts.some((t) => String(t).startsWith("counter"))).toBe(true);

        game.debugging.stats.enabled = false;
        game.step(1 / 60);
        expect(profile.frames).toBe(2);
        expect(runSystem).toHaveBeenCalledTimes(4);
    });

    it("reports the triangles of the 3D passes and outlines 3D bounds and wireframes on request", async () => {
        const game = new BrioGame(640, 480, container, "3d");
        game.preload(() => [
            BrioMesh.createBox("mesh_box", 1, 1, 1),
            new BrioMaterial("mat_red", { color: "#ff0000" }),
        ]);
        await game.ready();
        const main = contexts[0];
        Object.defineProperty(main.ctx, "canvas", { value: { width: 640, height: 480 } });
        game.addObject(new BrioObject3D("obj_box", "mesh_box", "mat_red"));
        game.addCamera(new BrioCamera3D("cam_3d", { position: { x: 0, y: 0, z: 5 } }));

        game.renderFrame();
        expect(game.renderStats.objects3DDrawn).toBe(1);
        expect(game.renderStats.triangles3D).toBeGreaterThan(0);
        expect(game.renderStats.drawCalls3D).toBe(0);

        const strokes = (): number => main.calls.filter((c) => c.name === "lineTo").length;
        main.clear();
        game.renderFrame();
        const withoutBounds = strokes();
        game.debugging.render.showBounds3D = true;
        main.clear();
        game.renderFrame();
        expect(strokes() - withoutBounds).toBe(12);

        const renderMesh = vi.spyOn(must(game.renderBackend), "renderMesh3D");
        game.debugging.render.wireframe3D = true;
        game.renderFrame();
        const material = renderMesh.mock.calls[0][1];
        expect(material.wireframe).toBe(true);
        expect(material.shading).toBe("unlit");
        game.renderFrame();
        // One shared material, not one per frame
        expect(renderMesh.mock.calls[1][1]).toBe(material);
        game.debugging.render.wireframe3D = false;
        game.renderFrame();
        expect(renderMesh.mock.calls[2][1].name).toBe("mat_red");
    });

    it("captures the canvas as an encoded image", async () => {
        const game = new BrioGame(320, 240, container);
        await game.ready();
        const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
            this: HTMLCanvasElement,
            callback,
            type,
        ) {
            callback(new Blob(["frame"], { type: type ?? "image/png" }));
        });

        const png = await game.captureFrame();
        expect(png.type).toBe("image/png");
        expect(toBlob.mock.instances[0]).toBe(game.canvas);

        const jpeg = await game.captureFrame({ type: "image/jpeg", quality: 0.8 });
        expect(jpeg.type).toBe("image/jpeg");
        expect(toBlob.mock.calls[1].slice(1)).toEqual(["image/jpeg", 0.8]);

        toBlob.mockImplementation((callback) => callback(null));
        await expect(game.captureFrame()).rejects.toThrow("could not be encoded");
        toBlob.mockImplementation(() => {
            throw new DOMException("tainted", "SecurityError");
        });
        await expect(game.captureFrame()).rejects.toThrow("tainted");
    });
});
