import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioShader } from "../../src/assets/BrioShader";

const GLSL = "void surface(inout BrioSurface s) {}";
const WGSL = "fn surface(s: ptr<function, BrioSurface>) {}";

describe("BrioShader variants", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("takes the options at the top level as the GLSL variant", () => {
        const short = new BrioShader("a", { fragment: GLSL });
        const long = new BrioShader("b", { glsl: { fragment: GLSL } });
        for (const shader of [short, long]) {
            expect(shader.fragment).toBe(GLSL);
            expect(shader.hasGlsl).toBe(true);
            expect(shader.hasWgsl).toBe(false);
            expect(shader.isLoaded).toBe(true);
        }
    });

    it("keeps both variants apart", () => {
        const shader = new BrioShader("a", { fragment: GLSL, wgsl: { fragment: WGSL } });
        expect(shader.hasGlsl && shader.hasWgsl).toBe(true);
        expect(shader.fragment).toBe(GLSL);
        expect(shader.wgsl).toEqual({ fragment: WGSL, vertex: undefined });
        const only = new BrioShader("b", { wgsl: { fragment: WGSL } });
        expect(only.hasGlsl).toBe(false);
        expect(only.hasWgsl).toBe(true);
    });

    it("counts a new WGSL source as a new version", () => {
        const shader = new BrioShader("a", { fragment: GLSL });
        shader.wgsl = { fragment: WGSL };
        expect(shader.version).toBe(1);
        expect(shader.hasWgsl).toBe(true);
        shader.wgsl = undefined;
        expect(shader.hasWgsl).toBe(false);
    });

    it("loads both files and splits their hooks", async () => {
        const files = new Map([
            ["./a.glsl", `${GLSL}\n// @vertex\nvoid vertex(inout vec3 p, inout vec3 n) {}`],
            ["./a.wgsl", `${WGSL}\n// @vertex\nfn vertex() {}`],
        ]);
        vi.stubGlobal("fetch", async (url: string) => new Response(files.get(url)));
        const shader = new BrioShader("a", {
            glsl: { url: "./a.glsl" },
            wgsl: { url: "./a.wgsl" },
        });
        expect([shader.url, shader.wgslUrl]).toEqual(["./a.glsl", "./a.wgsl"]);
        // A variant that is still to be loaded counts: the backend is chosen before the files arrive
        expect(shader.isLoaded).toBe(false);
        expect(shader.hasGlsl && shader.hasWgsl).toBe(true);
        await shader.load();
        expect(shader.isLoaded).toBe(true);
        expect(shader.fragment).toContain("void surface");
        expect(shader.vertex).toContain("void vertex");
        expect(shader.wgsl?.fragment).toContain("fn surface");
        expect(shader.wgsl?.vertex).toContain("fn vertex");
    });

    it("applies the source rules to WGSL", async () => {
        expect(() => new BrioShader("a", { wgsl: { fragment: "fn brio_x() {}" } })).toThrow(
            "brio_x",
        );
        expect(() => new BrioShader("a", { wgsl: { vertex: WGSL }, maxLength: 5 })).toThrow(
            "limit",
        );
        vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
        await expect(new BrioShader("a", { wgsl: { url: "./no.wgsl" } }).load()).rejects.toThrow(
            "404",
        );
    });
});
