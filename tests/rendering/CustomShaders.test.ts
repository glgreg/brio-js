import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioGame } from "../../src/game/BrioGame";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { Matrix4 } from "../../src/math/index";
import { createFakeWebGL2 } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";
import { stubCanvasContext } from "../helpers/canvas";
import { argsOf } from "../helpers/spies";

const SURFACE = `uniform float uGlow;
uniform vec3 uTint;
void surface(inout BrioSurface s) {
    s.baseColor *= uTint;
    s.emissive += vec3(uGlow) * (0.5 + 0.5 * sin(TIME));
}`;

describe("BrioShader", () => {
    it("rejects reserved names and oversized sources", () => {
        expect(() => new BrioShader("bad", { fragment: "float brio_x;" })).toThrow(/reserved/);
        expect(() => new BrioShader("big", { fragment: "x".repeat(20), maxLength: 10 })).toThrow(
            /limit/,
        );
        const shader = new BrioShader("ok", { fragment: SURFACE });
        expect(shader.isLoaded).toBe(true);
        const version = shader.version;
        shader.fragment = SURFACE.replace("uGlow", "uShine");
        expect(shader.version).toBe(version + 1);
    });

    it("loads a .glsl file and splits the vertex hook at // @vertex", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => ({
                ok: true,
                text: async () =>
                    `${SURFACE}\n// @vertex\nvoid vertex(inout vec3 p, inout vec3 n) {}`,
            })),
        );
        const shader = new BrioShader("file", { url: "./water.glsl" });
        expect(shader.isLoaded).toBe(false);
        await shader.load();
        expect(shader.fragment).toContain("void surface");
        expect(shader.vertex).toContain("void vertex");
        vi.unstubAllGlobals();
    });

    it("is preloaded and resolved by name on materials", async () => {
        stubCanvasContext(() => createRecordingContext().ctx);
        const game = new BrioGame({
            width: 10,
            height: 10,
            container: document.createElement("div"),
            dimension: "3d",
        });
        const shader = new BrioShader("shd_glow", { fragment: SURFACE });
        const material = new BrioMaterial("mat_glow", {
            shader: "shd_glow",
            parameters: { uGlow: 1 },
        });
        game.preload(() => [shader, material]);
        await game.ready();
        expect(material.shader).toBe(shader);
        expect(game.loadedShaders.get("shd_glow")).toBe(shader);
        expect(material.set("uGlow", 2).parameters.uGlow).toBe(2);
        vi.restoreAllMocks();
    });
});

describe("WebGL2Backend custom shaders", () => {
    let fake: ReturnType<typeof createFakeWebGL2>;

    beforeEach(() => {
        fake = createFakeWebGL2();
        const rec = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? fake.gl : rec.ctx));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    async function draw(backend: WebGL2Backend, material: BrioMaterial): Promise<void> {
        const vp = Matrix4.perspective(Matrix4.create(), 1, 1, 0.1, 100);
        backend.beginFrame({ x: 0, y: 0, width: 1, height: 1 });
        backend.renderMesh3D(BrioMesh.createBox("box"), material, Matrix4.create(), vp);
        backend.endFrame();
    }

    async function createBackend(): Promise<WebGL2Backend> {
        const surface = document.createElement("canvas");
        surface.width = 64;
        surface.height = 64;
        const backend = new WebGL2Backend();
        expect(await backend.init(surface)).toBe(true);
        fake.clear();
        return backend;
    }

    it("injects the hook, uploads parameters and recompiles after a source change", async () => {
        const backend = await createBackend();
        const shader = new BrioShader("shd", { fragment: SURFACE });
        const material = new BrioMaterial("m", {
            shader,
            parameters: { uGlow: 0.5, uTint: "#ffffff", uOffset: [1, 2] },
        });
        await draw(backend, material);
        const fragment = fake
            .callsOf("shaderSource")
            .map((a) => String(a[1]))
            .find((src) => src.includes("#define USE_SURFACE_HOOK"));
        expect(fragment).toContain("void surface(inout BrioSurface s)");
        expect(fake.callsOf("uniform1f").some((a) => a[1] === 0.5)).toBe(true);
        expect(
            fake
                .callsOf("uniform3f")
                .some((a) => (a[0] as { uniform: string }).uniform === "uTint"),
        ).toBe(true);
        expect(fake.callsOf("uniform2f").some((a) => a[1] === 1 && a[2] === 2)).toBe(true);

        fake.clear();
        await draw(backend, material);
        expect(fake.count("linkProgram")).toBe(0);
        shader.fragment = SURFACE.replace("0.5 + 0.5", "0.25 + 0.75");
        await draw(backend, material);
        expect(fake.count("linkProgram")).toBe(1);
        expect(fake.count("deleteProgram")).toBe(1);
    });

    it("falls back to the built-in shader when the hook fails to compile", async () => {
        const backend = await createBackend();
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const sources = new Map<unknown, string>();
        fake.stub("shaderSource", (shader, source) => {
            sources.set(shader, String(source));
        });
        fake.stub(
            "getShaderParameter",
            (shader) => !String(sources.get(shader)).includes("BROKEN"),
        );
        const material = new BrioMaterial("m", {
            shader: new BrioShader("shd_broken", {
                fragment: "void surface(inout BrioSurface s) { BROKEN }",
            }),
        });
        await draw(backend, material);
        expect(consoleError).toHaveBeenCalledTimes(1);
        expect(String(argsOf(consoleError)[0])).toContain("shd_broken");
        expect(fake.count("drawElements")).toBe(1);

        await draw(backend, material);
        expect(consoleError).toHaveBeenCalledTimes(1);
    });

    it("draws with the magenta error material when a built-in program fails (D-07)", async () => {
        const backend = await createBackend();
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const sources = new Map<unknown, string>();
        fake.stub("shaderSource", (shader, source) => {
            sources.set(shader, String(source));
        });
        // Every built-in fragment shader fails; the error material's own shaders compile
        fake.stub("getShaderParameter", (shader) => {
            const source = String(sources.get(shader));
            return !source.includes("BrioSurface") || source.includes("vec4(1.0, 0.0, 1.0, 1.0)");
        });
        const material = new BrioMaterial("m", { color: "#3080ff" });
        await draw(backend, material);
        expect(consoleError).toHaveBeenCalledTimes(1);
        expect(String(argsOf(consoleError)[0])).toContain("magenta error material");
        expect(fake.count("drawElements")).toBe(1);
        const linked = [...sources.values()].filter((source) =>
            source.includes("vec4(1.0, 0.0, 1.0, 1.0)"),
        );
        expect(linked).toHaveLength(1);
        // The error program reads the camera from the BrioPass block too (binding 1)
        const errorProgram = fake.callsOf("useProgram").at(-1)?.[0];
        expect(
            fake
                .callsOf("uniformBlockBinding")
                .some(([program, , binding]) => program === errorProgram && binding === 1),
        ).toBe(true);

        // Later frames reuse the error program: no new compile, no new log
        const compiles = fake.count("compileShader");
        await draw(backend, material);
        expect(fake.count("compileShader")).toBe(compiles);
        expect(consoleError).toHaveBeenCalledTimes(1);
        expect(fake.count("drawElements")).toBe(2);
    });

    it("skips the draw, logging once more, when even the error material fails", async () => {
        const backend = await createBackend();
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        fake.stub("getShaderParameter", () => false);
        const material = new BrioMaterial("m", { color: "#3080ff" });
        await draw(backend, material);
        await draw(backend, material);
        expect(fake.count("drawElements")).toBe(0);
        expect(consoleError).toHaveBeenCalledTimes(2);
    });
});
