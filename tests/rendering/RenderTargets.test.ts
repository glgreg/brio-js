import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { Canvas2DBackend } from "../../src/rendering/Canvas2DBackend";
import { adaptRenderBackend } from "../../src/rendering/LegacyBackendAdapter";
import { BrioRenderTarget, isRenderTarget } from "../../src/rendering/BrioRenderTarget";
import { RenderSubmission } from "../../src/rendering/gpu/RenderSubmission";
import type {
    LegacyRenderBackend,
    RenderPassDescriptor,
    RenderPassParameters,
} from "../../src/rendering/contracts/RenderBackend";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { Matrix4 } from "../../src/math/index";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";
import { argsOf } from "../helpers/spies";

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

const FULL = { x: 0, y: 0, width: 1, height: 1 };

function viewProj(): Float32Array {
    const proj = Matrix4.perspective(Matrix4.create(), Math.PI / 3, 4 / 3, 0.1, 100);
    const view = Matrix4.lookAt(
        Matrix4.create(),
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: -1 },
        { x: 0, y: 1, z: 0 },
    );
    return Matrix4.multiply(Matrix4.create(), proj, view);
}

function pass(target?: BrioRenderTarget, viewport = FULL): RenderPassDescriptor {
    return {
        target,
        viewport,
        clearColor: "#000000",
        viewProjection: viewProj(),
        parameters: PARAMETERS,
    };
}

function boxSubmission(material: BrioMaterial): RenderSubmission {
    const submission = new RenderSubmission();
    const world = Matrix4.translate(Matrix4.create(), Matrix4.create(), { x: 0, y: 0, z: -5 });
    submission.add(BrioMesh.createBox("m"), material, world, 1, 0, false);
    return submission;
}

describe("BrioRenderTarget", () => {
    it("defaults to one sRGB color attachment with depth and linear sampling", () => {
        const target = new BrioRenderTarget("rt", { width: 128.7, height: 0 });
        expect(target.width).toBe(128);
        expect(target.height).toBe(1);
        expect(target.colors).toEqual(["srgba8"]);
        expect(target.depth).toBe(true);
        expect(target.filter).toBe("linear");
        expect(isRenderTarget(target)).toBe(true);
        expect(isRenderTarget(BrioMesh.createBox("m"))).toBe(false);
    });

    it("bumps its version on a size change only", () => {
        const target = new BrioRenderTarget("rt", { width: 64, height: 64 });
        target.resize(64, 64);
        expect(target.version).toBe(0);
        target.resize(32, 16);
        expect(target.version).toBe(1);
        expect([target.width, target.height]).toEqual([32, 16]);
    });

    it("returns one clamped texture per color attachment", () => {
        const target = new BrioRenderTarget("rt", {
            width: 8,
            height: 8,
            colors: ["srgba8", "rgba8"],
            filter: "nearest",
        });
        const color = target.texture();
        expect(target.texture(0)).toBe(color);
        expect(target.texture(1)).not.toBe(color);
        expect(color.filter).toBe("nearest");
        expect(color.wrap).toBe("clamp");
        expect(color.src).toBe("");
        expect(() => target.texture(2)).toThrow(/no color attachment 2/);
        expect(() => new BrioRenderTarget("rt", { width: 1, height: 1, colors: [] })).toThrow();
    });
});

describe("WebGL2Backend render targets", () => {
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

    it("reads the attachment limit and float support from the device", async () => {
        gl.stub("getExtension", (name) => (name === "EXT_color_buffer_float" ? {} : null));
        gl.stub("getParameter", (p) => (p === GL.MAX_DRAW_BUFFERS ? 8 : 16));
        const backend = await createBackend();
        expect(backend.capabilities.maxColorAttachments).toBe(8);
        expect(backend.capabilities.floatRenderTargets).toBe(true);
    });

    it("draws a pass into the target's framebuffer, sized to the target, without compositing it", async () => {
        const backend = await createBackend();
        const target = new BrioRenderTarget("rt", { width: 64, height: 32 });
        backend.beginPass(pass(target, { x: 0, y: 0, width: 0.5, height: 1 }));
        backend.submit(boxSubmission(new BrioMaterial("m")));
        backend.endPass();
        backend.present();

        expect(gl.callsOf("texStorage2D")).toEqual([
            [GL.TEXTURE_2D, 1, GL.SRGB8_ALPHA8, 64, 32],
            [GL.TEXTURE_2D, 1, GL.DEPTH_COMPONENT24, 64, 32],
        ]);
        const attached = gl.callsOf("framebufferTexture2D").map((args) => args[1]);
        expect(attached).toEqual([GL.COLOR_ATTACHMENT0, GL.DEPTH_ATTACHMENT]);
        expect(gl.callsOf("drawBuffers")).toEqual([[[GL.COLOR_ATTACHMENT0]]]);
        // Viewport in target pixels (GL origin bottom-left), and the draw went to the target
        expect(gl.callsOf("viewport")).toEqual([[0, 0, 32, 32]]);
        expect(gl.count("drawElements")).toBe(1);
        expect(rec.count("drawImage")).toBe(0);
        // Linear output into the target: its sRGB storage encodes
        expect(backend.passData[13]).toBe(0);

        backend.beginPass(pass());
        backend.endPass();
        expect(backend.passData[13]).toBe(1);
    });

    it("reuses the allocation across passes and reallocates after resize()", async () => {
        const backend = await createBackend();
        const target = new BrioRenderTarget("rt", { width: 16, height: 16, depth: false });
        for (let i = 0; i < 2; i++) {
            backend.beginPass(pass(target));
            backend.endPass();
        }
        expect(gl.count("createFramebuffer")).toBe(1);
        target.resize(8, 8);
        backend.beginPass(pass(target));
        backend.endPass();
        expect(gl.count("createFramebuffer")).toBe(2);
        expect(gl.count("deleteFramebuffer")).toBe(1);
        expect(gl.callsOf("texStorage2D").at(-1)).toEqual([
            GL.TEXTURE_2D,
            1,
            GL.SRGB8_ALPHA8,
            8,
            8,
        ]);
    });

    it("attaches every color format and clears the extra attachments to zero", async () => {
        gl.stub("getExtension", (name) => (name === "EXT_color_buffer_float" ? {} : null));
        const backend = await createBackend();
        const target = new BrioRenderTarget("rt_gbuffer", {
            width: 4,
            height: 4,
            colors: ["srgba8", "rgba8", "rgba16f"],
            depth: false,
        });
        backend.beginPass(pass(target));
        backend.endPass();
        expect(gl.callsOf("texStorage2D").map((args) => args[2])).toEqual([
            GL.SRGB8_ALPHA8,
            GL.RGBA8,
            GL.RGBA16F,
        ]);
        const all = [GL.COLOR_ATTACHMENT0, GL.COLOR_ATTACHMENT0 + 1, GL.COLOR_ATTACHMENT0 + 2];
        // Allocation, then the pass: every attachment while clearing, only the first while built-in programs draw
        // (attachments a program does not write are undefined)
        expect(gl.callsOf("drawBuffers")).toEqual([[all], [all], [[GL.COLOR_ATTACHMENT0]]]);
        expect(gl.callsOf("clearBufferfv").map((args) => [args[0], args[1]])).toEqual([
            [GL.COLOR, 1],
            [GL.COLOR, 2],
        ]);
    });

    it("samples the target in later passes, but never in a pass into the same target", async () => {
        const backend = await createBackend();
        const target = new BrioRenderTarget("rt", { width: 16, height: 16 });
        const screen = new BrioMaterial("mat_screen", {
            texture: target.texture(),
            shading: "unlit",
        });
        const usesMap = (): boolean =>
            gl.callsOf("shaderSource").some((args) => String(args[1]).includes("#define USE_MAP"));

        backend.beginPass(pass(target));
        backend.submit(boxSubmission(screen));
        backend.endPass();
        expect(usesMap()).toBe(false);

        backend.beginPass(pass());
        backend.submit(boxSubmission(screen));
        backend.endPass();
        expect(usesMap()).toBe(true);
        // The target holds premultiplied color: the program goes back to straight alpha before shading
        expect(
            gl
                .callsOf("shaderSource")
                .some((args) => String(args[1]).includes("#define PREMULTIPLIED_MAP")),
        ).toBe(true);
        // The color attachment is bound, and no image is uploaded
        const color = gl.callsOf("framebufferTexture2D")[0][3];
        expect(gl.callsOf("bindTexture").some((args) => args[1] === color)).toBe(true);
        expect(gl.count("texSubImage2D")).toBe(0);
    });

    it("refuses a target the device cannot draw into, once, and draws nothing into it", async () => {
        const backend = await createBackend();
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const target = new BrioRenderTarget("rt_hdr", { width: 4, height: 4, colors: ["rgba16f"] });
        for (let i = 0; i < 2; i++) {
            backend.beginPass(pass(target));
            backend.submit(boxSubmission(new BrioMaterial("m")));
            backend.endPass();
        }
        expect(error).toHaveBeenCalledTimes(1);
        expect(String(argsOf(error)[0])).toContain("EXT_color_buffer_float");
        expect(gl.count("createFramebuffer")).toBe(0);
        expect(gl.count("drawElements")).toBe(0);
        expect(backend.stats.drawCalls).toBe(0);

        const many = new BrioRenderTarget("rt_many", {
            width: 4,
            height: 4,
            colors: Array.from({ length: 17 }, () => "rgba8" as const),
        });
        backend.beginPass(pass(many));
        backend.endPass();
        expect(String(argsOf(error)[1])).toContain("17 color attachments");
    });

    it("reports an incomplete framebuffer and frees what it allocated", async () => {
        const backend = await createBackend();
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        gl.stub("checkFramebufferStatus", () => 0);
        const target = new BrioRenderTarget("rt", { width: 4, height: 4 });
        for (let i = 0; i < 2; i++) {
            backend.beginPass(pass(target));
            backend.endPass();
        }
        expect(error).toHaveBeenCalledTimes(1);
        expect(String(argsOf(error)[0])).toContain("incomplete");
        expect(gl.count("createFramebuffer")).toBe(1);
        expect(gl.count("deleteFramebuffer")).toBe(1);
        expect(gl.count("deleteTexture")).toBe(2);

        // A resize (to a size the device accepts) tries again
        gl.stub("checkFramebufferStatus", () => GL.FRAMEBUFFER_COMPLETE);
        target.resize(2, 2);
        backend.beginPass(pass(target));
        backend.submit(boxSubmission(new BrioMaterial("m")));
        backend.endPass();
        expect(gl.count("createFramebuffer")).toBe(2);
        expect(gl.count("drawElements")).toBe(1);
    });

    it("frees a target with release(), and allocates it again when used later", async () => {
        const backend = await createBackend();
        const target = new BrioRenderTarget("rt", { width: 4, height: 4 });
        backend.beginPass(pass(target));
        backend.endPass();
        const framebuffer = gl.callsOf("bindFramebuffer").at(-1)?.[1];
        expect(framebuffer).not.toBeNull();
        backend.release(target);
        expect(gl.count("deleteFramebuffer")).toBe(1);
        expect(gl.count("deleteTexture")).toBe(2);
        // The deleted framebuffer of the last pass is never bound again
        gl.clear();
        backend.finish();
        expect(gl.callsOf("bindFramebuffer").map((args) => args[1])).toEqual([null, null]);
        backend.beginPass(pass(target));
        backend.endPass();
        // Counted since the clear() above
        expect(gl.count("createFramebuffer")).toBe(1);
    });

    it("waits for the GPU with finish()", async () => {
        const backend = await createBackend();
        backend.finish();
        expect(gl.callsOf("readPixels").map((args) => args.slice(0, 4))).toEqual([[0, 0, 1, 1]]);
        expect(gl.callsOf("bindFramebuffer").map((args) => args[1])).toEqual([null, null]);
    });
});

describe("render targets without GPU support", () => {
    it("Canvas2DBackend reports none and skips passes into one, warning once", async () => {
        const rec = createRecordingContext();
        const surface = fake<HTMLCanvasElement>({
            width: 64,
            height: 64,
            getContext: () => rec.ctx,
        });
        const backend = new Canvas2DBackend();
        await backend.init(surface);
        expect(backend.capabilities.maxColorAttachments).toBe(0);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const render = vi.spyOn(backend, "renderMesh3D");
        const target = new BrioRenderTarget("rt", { width: 4, height: 4 });
        for (let i = 0; i < 2; i++) {
            backend.beginPass(pass(target));
            backend.submit(boxSubmission(new BrioMaterial("m")));
            backend.endPass();
        }
        expect(render).not.toHaveBeenCalled();
        expect(rec.count("fillRect")).toBe(0);
        expect(warn).toHaveBeenCalledTimes(1);
        backend.release();
        backend.finish();
        vi.restoreAllMocks();
    });

    it("the legacy adapter skips passes into a target and ignores its release", () => {
        const inner: LegacyRenderBackend = {
            backendType: "webgl2",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            renderMesh3D: vi.fn(),
            endFrame: vi.fn(),
            releaseTexture: vi.fn(),
            finish: vi.fn(),
            dispose: vi.fn(),
        };
        const backend = adaptRenderBackend(inner);
        expect(backend.capabilities.maxColorAttachments).toBe(0);
        const target = new BrioRenderTarget("rt", { width: 4, height: 4 });
        backend.beginPass(pass(target));
        backend.submit(boxSubmission(new BrioMaterial("m")));
        backend.endPass();
        expect(inner.beginFrame).not.toHaveBeenCalled();
        expect(inner.renderMesh3D).not.toHaveBeenCalled();
        expect(inner.endFrame).not.toHaveBeenCalled();
        backend.release?.(target);
        expect(inner.releaseTexture).not.toHaveBeenCalled();
        backend.release?.(new BrioTexture(""));
        expect(inner.releaseTexture).toHaveBeenCalledTimes(1);
        backend.finish();
        expect(inner.finish).toHaveBeenCalled();
    });
});
