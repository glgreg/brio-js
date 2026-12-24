import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { WebGPUBackend } from "../../src/rendering/WebGPUBackend";
import type {
    RenderBackend,
    RenderBackendStats,
} from "../../src/rendering/contracts/RenderBackend";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createFakeWebGL2 } from "../helpers/fakeWebGL2";
import { installFakeWebGPU, removeFakeWebGPU, type FakeGPU } from "../helpers/fakeWebGPU";
import { createRecordingContext } from "../helpers/recordingContext";
import { drawPass, placed, RENDER_SCENES } from "../helpers/renderScenes";

// What the WebGPU backend records and submits, on a device double that throws where a browser would raise a validation
// error. The pixels are compared with WebGL2 in real browsers (`e2e/webgpu/`).

let gpu: FakeGPU;
let reports: string[];

beforeEach(() => {
    gpu = installFakeWebGPU();
    reports = [];
    vi.spyOn(BrioConsole, "report").mockImplementation((level, ...parts) => {
        reports.push(`${level}: ${parts.map(String).join(" ")}`);
    });
});
afterEach(() => {
    vi.restoreAllMocks();
    removeFakeWebGPU();
});

function surface(): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = 321;
    canvas.height = 240;
    return canvas;
}

async function createBackend(): Promise<WebGPUBackend> {
    const backend = new WebGPUBackend();
    expect(await backend.init(surface())).toBe(true);
    return backend;
}

const box = BrioMesh.createBox("box", 1, 1, 1);
const drawBox = (backend: RenderBackend, material: BrioMaterial): void => {
    drawPass(backend, [[box, material, placed(0, 0, 0)]]);
    backend.present();
};

describe("WebGPUBackend.init()", () => {
    it("creates a device with the limits of the adapter", async () => {
        const backend = await createBackend();
        expect(gpu.adapterRequests).toEqual(["core"]);
        expect(backend.capabilities).toMatchObject({
            gpu: true,
            shadows: true,
            sprites2D: true,
            gpuTimer: true,
            maxColorAttachments: 8,
        });
        backend.dispose();
    });

    it("asks for a compatibility adapter when there is no core one", async () => {
        gpu.hasAdapter = (level) => level === "compatibility";
        await createBackend();
        expect(gpu.adapterRequests).toEqual(["core", "compatibility"]);
    });

    it("reports no GPU timer without timestamp queries", async () => {
        gpu.features.clear();
        const backend = await createBackend();
        expect(backend.capabilities.gpuTimer).toBe(false);
        backend.beginGpuTimer();
        drawBox(backend, new BrioMaterial("a"));
        backend.endGpuTimer();
        expect(backend.gpuTime).toBeUndefined();
    });

    it("is refused without WebGPU, without an adapter and when frames do not reach a 2D canvas", async () => {
        gpu.hasAdapter = () => false;
        expect(await new WebGPUBackend().init(surface())).toBe(false);
        gpu.hasAdapter = () => true;
        gpu.readback = 0;
        expect(await new WebGPUBackend().init(surface())).toBe(false);
        removeFakeWebGPU();
        expect(await new WebGPUBackend().init(surface())).toBe(false);
    });

    it("rejects when the device is refused, which the cascade treats as a failure", async () => {
        gpu.requestDevice = () => Promise.reject(new Error("refused"));
        await expect(new WebGPUBackend().init(surface())).rejects.toThrow("refused");
    });

    it("frees the device when it is disposed while starting", async () => {
        const backend = new WebGPUBackend();
        const started = backend.init(surface());
        backend.dispose();
        expect(await started).toBe(false);
        for (const device of gpu.devices) expect(device.live()).toBe(0);
    });
});

type Counters = Pick<
    RenderBackendStats,
    "drawCalls" | "triangles" | "instances" | "instancedDraws"
>;

/**
 * Scenes where WebGPU merges what WebGL2 draws one by one: instanced wireframes, and custom shaders that read the
 * per-object uniforms of the GLSL pipeline.
 */
const FEWER_DRAWS = new Set(["instancing", "customShader"]);

describe("WebGPUBackend drawing", () => {
    for (const [name, draw] of Object.entries(RENDER_SCENES)) {
        it(`draws '${name}' with valid commands and the counters of WebGL2`, async () => {
            const backend = await createBackend();
            const counters: Counters[] = [];
            const count = (target: RenderBackend, out: Counters[]): void => {
                const endPass = target.endPass.bind(target);
                target.endPass = () => {
                    endPass();
                    const { drawCalls, triangles, instances, instancedDraws } = target.stats;
                    out.push({ drawCalls, triangles, instances, instancedDraws });
                };
            };
            count(backend, counters);
            draw(backend);
            await backend.shadersSettled();
            backend.dispose();
            // The custom shader of the scenes only exists in GLSL
            expect(reports).toHaveLength(name === "customShader" ? 1 : 0);

            const fakeGL = createFakeWebGL2();
            const canvas = createRecordingContext();
            stubCanvasContext((type) => (type === "webgl2" ? fakeGL.gl : canvas.ctx));
            const webgl2 = new WebGL2Backend();
            await webgl2.init(surface());
            const expected: Counters[] = [];
            count(webgl2, expected);
            draw(webgl2);
            if (!FEWER_DRAWS.has(name)) expect(counters).toEqual(expected);
            expect(counters.map((c) => c.triangles)).toEqual(expected.map((c) => c.triangles));
            for (let i = 0; i < counters.length; i++) {
                expect(counters[i].drawCalls).toBeLessThanOrEqual(expected[i].drawCalls);
            }
        });
    }

    it("submits each pass once, shadow map included", async () => {
        const backend = await createBackend();
        const device = gpu.devices[0];
        const before = device.submits();
        must(RENDER_SCENES.shadows)(backend);
        expect(device.submits() - before).toBe(3);
        const depthOnly = device.passes.filter(
            (p) => [...p.descriptor.colorAttachments].length === 0,
        );
        // The second pass reuses the shadow map and the third has no casters
        expect(depthOnly).toHaveLength(1);
    });

    it("keeps no buffer or texture after dispose()", async () => {
        const backend = await createBackend();
        for (const draw of Object.values(RENDER_SCENES)) draw(backend);
        expect(gpu.devices[0].live()).toBeGreaterThan(0);
        backend.dispose();
        expect(gpu.devices[0].live()).toBe(0);
        // A disposed backend ignores draws
        drawBox(backend, new BrioMaterial("late"));
        backend.finish();
        expect(backend.beginSprites(0, 0, 10, 10, true)).toBe(false);
    });

    it("clips a viewport that ends outside the canvas", async () => {
        const backend = await createBackend();
        // 0.5 of 321 rounds up for both halves, so the right one ends at 322
        const viewport = { x: 0.5, y: 0, width: 0.5, height: 1 };
        drawPass(backend, [[box, new BrioMaterial("a"), placed(0, 0, 0)]], { viewport });
        const { passes } = gpu.devices[0];
        expect(passes[passes.length - 1].viewport?.slice(0, 4)).toEqual([161, 0, 160, 240]);
    });

    it("reports a GPU error once and only a few per device", async () => {
        await createBackend();
        const [device] = gpu.devices;
        device.raise("out of range");
        device.raise("out of range");
        expect(reports).toHaveLength(1);
        for (let i = 0; i < 50; i++) device.raise(`error ${i}`);
        expect(reports.length).toBeLessThan(20);
    });
});

describe("WebGPUBackend shaders", () => {
    const hook = "fn surface(s: ptr<function, BrioSurface>) {\n    BROKEN;\n}";
    const pipelines = (): string[] =>
        must(gpu.devices[0].passes.at(-1)).draws.map(
            (d) => fake<{ code: string }>(must(d.pipeline.fragment).module).code,
        );

    it("replaces a custom shader that fails to compile and names the line of the hook", async () => {
        const backend = await createBackend();
        gpu.brokenCode = "BROKEN";
        const shader = new BrioShader("shd_bad", { wgsl: { fragment: hook } });
        const material = new BrioMaterial("a", { shader });
        drawBox(backend, material);
        await backend.shadersSettled();
        drawBox(backend, material);
        await backend.shadersSettled();
        expect(pipelines().join()).not.toContain("BROKEN");
        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain("BrioShader 'shd_bad' failed to compile");
        expect(reports[0]).toContain("fragment hook, line 2: broken");

        // A new source is tried again
        shader.wgsl = { fragment: hook.replace("BROKEN", "(*s).roughness = 0.5") };
        drawBox(backend, material);
        expect(pipelines().join()).toContain("(*s).roughness = 0.5");
    });

    it("draws the error material when a built-in variant fails", async () => {
        const backend = await createBackend();
        gpu.brokenCode = "fn toneMap";
        drawBox(backend, new BrioMaterial("a"));
        await backend.shadersSettled();
        drawBox(backend, new BrioMaterial("a"));
        await backend.shadersSettled();
        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain("magenta error material");
        expect(pipelines().join()).not.toContain("fn toneMap");
    });

    it("rejects parameters it cannot fill and keeps the built-in shader", async () => {
        const backend = await createBackend();
        const shader = new BrioShader("shd_int", {
            wgsl: {
                fragment:
                    "struct BrioParameters { count: i32 }; fn surface(s: ptr<function, BrioSurface>) {}",
            },
        });
        drawBox(backend, new BrioMaterial("a", { shader }));
        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain("count: i32");
        expect(pipelines()).toHaveLength(1);
    });

    it("hands a GLSL-only shader to onUnsupportedShader, or warns once without a handler", async () => {
        const glsl = { fragment: "void surface(inout BrioSurface s) {}" };
        const material = new BrioMaterial("a", { shader: new BrioShader("shd_glsl", glsl) });
        const backend = await createBackend();
        drawBox(backend, material);
        drawBox(backend, material);
        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain("shd_glsl");

        const other = await createBackend();
        const unsupported = vi.fn();
        other.onUnsupportedShader = unsupported;
        drawBox(other, material);
        expect(unsupported).toHaveBeenCalledWith(material.shader);
        expect(reports).toHaveLength(1);
    });
});

describe("WebGPUBackend device loss", () => {
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    it("continues on a new device", async () => {
        const backend = await createBackend();
        const lost = vi.fn();
        backend.onDeviceLost = lost;
        drawBox(backend, new BrioMaterial("a"));
        gpu.devices[0].lose();
        await settle();
        expect(gpu.devices).toHaveLength(2);
        drawBox(backend, new BrioMaterial("a"));
        expect(must(gpu.devices[1].passes.at(-1)).draws.length).toBeGreaterThan(0);
        expect(lost).not.toHaveBeenCalled();
        expect(reports).toEqual([]);
    });

    it("gives up without a new adapter", async () => {
        const backend = await createBackend();
        const lost = vi.fn();
        backend.onDeviceLost = lost;
        gpu.hasAdapter = () => false;
        gpu.devices[0].lose("removed");
        await settle();
        expect(lost).toHaveBeenCalledOnce();
        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain("removed");
        // Draws are skipped, not thrown
        drawBox(backend, new BrioMaterial("a"));
    });

    it("gives up after losing the device again and again", async () => {
        const backend = await createBackend();
        const lost = vi.fn();
        backend.onDeviceLost = lost;
        for (let i = 0; i < 10 && lost.mock.calls.length === 0; i++) {
            must(gpu.devices.at(-1)).lose();
            await settle();
        }
        expect(lost).toHaveBeenCalledOnce();
        expect(gpu.devices.length).toBeLessThan(6);
    });

    it("does not take dispose() for a loss", async () => {
        const backend = await createBackend();
        backend.dispose();
        await settle();
        expect(gpu.devices).toHaveLength(1);
        expect(reports).toEqual([]);
    });
});
