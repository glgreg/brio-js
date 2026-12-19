import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { Matrix4 } from "../../src/math/index";
import { PlatformAdapter } from "../../src/tools/PlatformAdapter";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake as double, must } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";

const FULL = { x: 0, y: 0, width: 1, height: 1 };

function translation(x: number, y: number, z: number): Float32Array {
    return Matrix4.translate(Matrix4.create(), Matrix4.create(), { x, y, z });
}

/** View-projection looking down -Z from the origin, so larger -z means farther away. */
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

describe("WebGL2Backend", () => {
    let fake: ReturnType<typeof createFakeWebGL2>;
    let rec: ReturnType<typeof createRecordingContext>;

    beforeEach(() => {
        fake = createFakeWebGL2();
        rec = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? fake.gl : rec.ctx));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    async function createBackend(): Promise<WebGL2Backend> {
        const surface = document.createElement("canvas");
        surface.width = 320;
        surface.height = 240;
        const backend = new WebGL2Backend();
        expect(await backend.init(surface)).toBe(true);
        fake.clear();
        rec.clear();
        return backend;
    }

    it("measures GPU time with EXT_disjoint_timer_query_webgl2 without stalling, and drops disjoint results", async () => {
        const backend = await createBackend();
        expect(backend.gpuTime).toBeUndefined();
        const ext = { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };
        let available = false;
        let disjoint = false;
        fake.stub("getExtension", (name) =>
            name === "EXT_disjoint_timer_query_webgl2" ? ext : null,
        );
        fake.stub("getParameter", (p) => (p === ext.GPU_DISJOINT_EXT ? disjoint : 16));
        fake.stub("getQueryParameter", (_q, p) =>
            p === GL.QUERY_RESULT_AVAILABLE ? available : 2_500_000,
        );
        const frame = (): void => {
            backend.beginGpuTimer();
            backend.beginFrame(FULL, "#000000");
            backend.endFrame();
            backend.endGpuTimer();
        };

        frame();
        frame();
        expect(fake.callsOf("beginQuery")).toHaveLength(2);
        expect(fake.callsOf("beginQuery")[0][0]).toBe(ext.TIME_ELAPSED_EXT);
        expect(fake.count("endQuery")).toBe(2);
        expect(backend.gpuTime).toBeUndefined();

        // At most four queries wait for results; later frames are not measured
        frame();
        frame();
        frame();
        expect(fake.count("beginQuery")).toBe(4);

        available = true;
        frame();
        expect(backend.gpuTime).toBe(2.5);
        expect(fake.count("deleteQuery")).toBe(4);
        expect(fake.count("beginQuery")).toBe(5);

        available = false;
        disjoint = true;
        fake.stub("getQueryParameter", () => 9_000_000);
        frame();
        expect(backend.gpuTime).toBe(2.5);
        expect(fake.count("deleteQuery")).toBe(5);
        // The extension is looked up once
        const lookups = fake
            .callsOf("getExtension")
            .filter((c) => c[0] === "EXT_disjoint_timer_query_webgl2");
        expect(lookups).toHaveLength(1);
    });

    it("leaves gpuTime undefined without the timer extension", async () => {
        const backend = await createBackend();
        backend.beginGpuTimer();
        backend.endGpuTimer();
        expect(fake.count("beginQuery")).toBe(0);
        expect(backend.gpuTime).toBeUndefined();
    });

    it("rejects contexts without WebGL2 VAO support", async () => {
        stubCanvasContext(() => rec.ctx);
        expect(await new WebGL2Backend().init(document.createElement("canvas"))).toBe(false);
    });

    it("uploads mesh buffers once and only issues one draw call per mesh on later frames", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("mesh_box", 1, 1, 1);
        const mat = new BrioMaterial("mat_box");

        for (let frame = 0; frame < 3; frame++) {
            backend.beginFrame(FULL, "#000000");
            backend.renderMesh3D(mesh, mat, translation(0, 0, -5), viewProj());
            backend.endFrame();
        }

        // positions + normals + uvs + indices, uploaded on the first frame only
        expect(fake.count("bufferData")).toBe(4);
        expect(fake.count("createVertexArray")).toBe(1);
        expect(fake.count("linkProgram")).toBe(1);
        expect(fake.callsOf("drawElements")).toEqual([
            [GL.TRIANGLES, 36, GL.UNSIGNED_SHORT, 0],
            [GL.TRIANGLES, 36, GL.UNSIGNED_SHORT, 0],
            [GL.TRIANGLES, 36, GL.UNSIGNED_SHORT, 0],
        ]);
        // The VAO stays bound across frames (redundant binds are skipped)
        expect(fake.count("bindVertexArray")).toBe(1);
        expect(backend.drawCalls).toBe(1);
        expect(backend.trianglesRendered).toBe(12);
    });

    it("draws Uint32-indexed meshes with UNSIGNED_INT", async () => {
        const backend = await createBackend();
        const src = BrioMesh.createBox("m", 1, 1, 1);
        const mesh = new BrioMesh(
            "mesh_u32",
            src.positions,
            src.normals,
            src.uvs,
            Uint32Array.from(src.indices),
        );

        backend.beginFrame(FULL);
        backend.renderMesh3D(mesh, new BrioMaterial("m"), translation(0, 0, -5), viewProj());
        backend.endFrame();

        expect(fake.callsOf("drawElements")[0]).toEqual([GL.TRIANGLES, 36, GL.UNSIGNED_INT, 0]);
    });

    it("draws opaque meshes front-to-back, then transparent ones back-to-front with blending and no depth writes", async () => {
        const backend = await createBackend();
        // One mesh and material for the opaque pair: the list orders a group of one mesh front-to-back (instancing
        // off, so each item is its own draw)
        backend.autoInstancing = false;
        const near = BrioMesh.createBox("solid", 1, 1, 1);
        const far = near;
        const glassNear = BrioMesh.createBox("glass_near", 1, 1, 1);
        const glassFar = BrioMesh.createBox("glass_far", 1, 1, 1);
        const solid = new BrioMaterial("solid");
        const glass = new BrioMaterial("glass", { opacity: 0.5 });
        const vp = viewProj();

        backend.beginFrame(FULL, "#000");
        backend.renderMesh3D(glassNear, glass, translation(0, 0, -3), vp);
        backend.renderMesh3D(far, solid, translation(0, 0, -20), vp);
        backend.renderMesh3D(glassFar, glass, translation(0, 0, -15), vp);
        backend.renderMesh3D(near, solid, translation(0, 0, -4), vp);
        fake.clear();
        backend.endFrame();

        // Each mesh gets its own VAO on first draw; the opaque pair shares one
        const vaos = fake
            .callsOf("bindVertexArray")
            .map((args) => (args[0] as { handle: number }).handle);
        const created = fake.callsOf("createVertexArray").length;
        expect(created).toBe(3);
        const order = fake.calls
            .filter(
                (c) =>
                    c.name === "drawElements" ||
                    c.name === "depthMask" ||
                    (c.name === "enable" && c.args[0] === GL.BLEND),
            )
            .map((c) => (c.name === "drawElements" ? "draw" : `${c.name}(${c.args[0]})`));
        expect(order).toEqual([
            "draw",
            "draw",
            `enable(${GL.BLEND})`,
            "depthMask(false)",
            "draw",
            "draw",
            "depthMask(true)",
        ]);
        // near (z=-4) before far (z=-20); glass far (z=-15) before glass near (z=-3)
        expect(vaos).toHaveLength(3);
        const uniformWorlds = fake
            .callsOf("uniformMatrix4fv")
            .filter((args) => (args[0] as { uniform: string }).uniform === "uWorld")
            .map((args) => (args[2] as Float32Array)[14]);
        expect(uniformWorlds).toEqual([-4, -20, -15, -3]);
    });

    it("culls back faces unless the material is double-sided or wireframe", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("m", 1, 1, 1);
        const vp = viewProj();

        backend.beginFrame(FULL);
        backend.renderMesh3D(mesh, new BrioMaterial("single"), translation(0, 0, -5), vp);
        backend.endFrame();
        expect(fake.callsOf("enable")).toContainEqual([GL.CULL_FACE]);

        fake.clear();
        backend.beginFrame(FULL);
        backend.renderMesh3D(
            mesh,
            new BrioMaterial("double", { doubleSided: true }),
            translation(0, 0, -5),
            vp,
        );
        backend.endFrame();
        expect(fake.callsOf("disable")).toContainEqual([GL.CULL_FACE]);
    });

    it("flips the front face for mirroring transforms", async () => {
        const backend = await createBackend();
        const mirrored = Matrix4.scale(Matrix4.create(), translation(0, 0, -5), {
            x: -1,
            y: 1,
            z: 1,
        });

        backend.beginFrame(FULL);
        backend.renderMesh3D(
            BrioMesh.createBox("m", 1, 1, 1),
            new BrioMaterial("m"),
            mirrored,
            viewProj(),
        );
        backend.endFrame();

        expect(fake.callsOf("frontFace")).toEqual([[GL.CW]]);
    });

    it("compiles one program per feature set and shares it between materials", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("m", 1, 1, 1);
        const vp = viewProj();

        backend.beginFrame(FULL);
        backend.renderMesh3D(
            mesh,
            new BrioMaterial("a", { color: "#ff0000" }),
            translation(0, 0, -5),
            vp,
        );
        backend.renderMesh3D(
            mesh,
            new BrioMaterial("b", { color: "#00ff00" }),
            translation(0, 0, -6),
            vp,
        );
        backend.renderMesh3D(
            mesh,
            new BrioMaterial("c", { shading: "unlit" }),
            translation(0, 0, -7),
            vp,
        );
        backend.renderMesh3D(
            mesh,
            new BrioMaterial("d", { alphaCutoff: 0.5 }),
            translation(0, 0, -8),
            vp,
        );
        backend.endFrame();

        expect(fake.count("linkProgram")).toBe(3);
        const fragments = fake
            .callsOf("shaderSource")
            .map((args) => args[1] as string)
            .filter((src) => src.includes("fragColor"));
        // Opaque items are grouped by program, so variants compile in feature-bit order
        // Variant defines only (the template always defines TIME and CAMERA_POSITION for custom hooks)
        expect(
            fragments.map((src) => src.match(/#define (?:USE|FLAT|STANDARD)\w*/g) ?? []),
        ).toEqual([
            [],
            ["#define USE_LIGHTING"],
            ["#define USE_LIGHTING", "#define USE_ALPHA_TEST"],
        ]);
    });

    it("uploads decoded textures once as sRGB with mipmaps and samples them in a USE_MAP program", async () => {
        const backend = await createBackend();
        const bitmap = double<ImageBitmap>({ width: 64, height: 32, close() {} });
        const mat = new BrioMaterial("mat_tex", { texture: new BrioTexture("tex#0", bitmap) });
        const mesh = BrioMesh.createBox("m", 1, 1, 1);

        for (let frame = 0; frame < 2; frame++) {
            backend.beginFrame(FULL);
            backend.renderMesh3D(mesh, mat, translation(0, 0, -5), viewProj());
            backend.endFrame();
        }

        expect(fake.callsOf("texStorage2D")).toEqual([[GL.TEXTURE_2D, 7, GL.SRGB8_ALPHA8, 64, 32]]);
        expect(fake.callsOf("texSubImage2D")[0][6]).toBe(bitmap);
        expect(fake.count("generateMipmap")).toBe(1);
        expect(fake.callsOf("pixelStorei")).toContainEqual([GL.UNPACK_FLIP_Y_WEBGL, false]);
        expect(
            fake
                .callsOf("shaderSource")
                .some((args) => (args[1] as string).includes("#define USE_MAP")),
        ).toBe(true);
    });

    it("skips uniform uploads and texture binds that would not change the program or unit state", async () => {
        const backend = await createBackend();
        // One draw per item, so the per-draw uniforms show (instanced draws are covered in Instancing.test.ts)
        backend.autoInstancing = false;
        const bitmap = double<ImageBitmap>({ width: 64, height: 32, close() {} });
        const textured = new BrioMaterial("mat_tex", {
            color: "#ff0000",
            texture: new BrioTexture("tex#cache", bitmap),
        });
        const plain = new BrioMaterial("mat_plain", { color: "#00ff00" });
        const mesh = BrioMesh.createBox("m", 1, 1, 1);
        const uniformsOf = (method: string, name: string): unknown[][] =>
            fake
                .callsOf(method)
                .filter((args) => (args[0] as { uniform: string } | null)?.uniform === name);
        // The camera matrix lives in the BrioPass block (32 floats): one upload per changed pass, not per program
        const passUploads = (): Float32Array[] =>
            fake
                .callsOf("bufferSubData")
                .map((args) => args[2] as Float32Array)
                .filter((data) => data.length === 32);
        const frame = (vp: Float32Array): void => {
            backend.beginFrame(FULL);
            for (let i = 0; i < 3; i++) {
                backend.renderMesh3D(mesh, textured, translation(i, 0, -5), vp);
                backend.renderMesh3D(mesh, plain, translation(i, 1, -5), vp);
            }
            backend.endFrame();
        };

        frame(viewProj());
        // Two programs (with and without USE_MAP), six draws: per-draw matrices go up every time, the camera once
        // per pass, the material values once per program, the texture once
        expect(fake.count("drawElements")).toBe(6);
        expect(uniformsOf("uniformMatrix4fv", "uWorld")).toHaveLength(6);
        expect(uniformsOf("uniformMatrix3fv", "uNormalMatrix")).toHaveLength(6);
        expect(uniformsOf("uniformMatrix4fv", "uViewProj")).toHaveLength(0);
        expect(passUploads()).toHaveLength(1);
        expect(uniformsOf("uniform4fv", "uColor")).toHaveLength(2);
        expect(uniformsOf("uniform3fv", "uEmissive")).toHaveLength(2);
        expect(fake.count("bindTexture")).toBe(1);
        // Sampler units are set once, when each program is linked
        expect(uniformsOf("uniform1i", "uMap")).toEqual([
            [{ uniform: "uMap" }, 0],
            [{ uniform: "uMap" }, 0],
        ]);

        // Same camera and materials on the next frame: nothing but the per-draw matrices
        fake.clear();
        frame(viewProj());
        expect(passUploads()).toHaveLength(0);
        expect(uniformsOf("uniform4fv", "uColor")).toHaveLength(0);
        expect(fake.count("bindTexture")).toBe(0);
        expect(fake.count("activeTexture")).toBe(0);

        // A moved camera is uploaded again once for the pass, a new color once per program that uses it
        fake.clear();
        plain.color = "#0000ff";
        const moved = Matrix4.multiply(Matrix4.create(), viewProj(), translation(0, 0, -1));
        frame(moved);
        const uploads = passUploads();
        expect(uploads).toHaveLength(1);
        expect(Array.from(uploads[0].subarray(16, 32))).toEqual(Array.from(moved));
        expect(uniformsOf("uniform4fv", "uColor")).toHaveLength(1);
    });

    it("resolves each clear color through the 2D context once, not on every pass", async () => {
        const backend = await createBackend();
        let style: unknown = "#000000";
        let writes = 0;
        Object.defineProperty(rec.ctx, "fillStyle", {
            configurable: true,
            get: () => style,
            set: (value: unknown) => {
                writes++;
                // Normalizes like a browser context: named colors become hex
                style = value === "red" ? "#ff0000" : value;
            },
        });

        for (let frame = 0; frame < 3; frame++) {
            backend.beginFrame(FULL, "red");
            backend.endFrame();
        }
        const firstColorWrites = writes;
        expect(firstColorWrites).toBeGreaterThan(0);
        expect(fake.callsOf("clearColor")).toEqual([
            [1, 0, 0, 1],
            [1, 0, 0, 1],
            [1, 0, 0, 1],
        ]);

        // A different color is resolved once more, and the first one is still cached
        backend.beginFrame(FULL, "#00ff00");
        backend.beginFrame(FULL, "red");
        expect(writes).toBe(firstColorWrites * 2);
        expect(fake.callsOf("clearColor").slice(-2)).toEqual([
            [0, 1, 0, 1],
            [1, 0, 0, 1],
        ]);
    });

    it("uploads nearest, clamped textures with a single level and no mipmaps (pixel art)", async () => {
        const backend = await createBackend();
        const bitmap = double<ImageBitmap>({ width: 64, height: 32, close() {} });
        const texture = new BrioTexture("tex#pixel", bitmap);
        texture.filter = "nearest";
        texture.wrap = "clamp";
        const mat = new BrioMaterial("mat_pixel", { texture });
        backend.beginFrame(FULL);
        backend.renderMesh3D(
            BrioMesh.createBox("m", 1, 1, 1),
            mat,
            translation(0, 0, -5),
            viewProj(),
        );
        backend.endFrame();

        expect(fake.callsOf("texStorage2D")).toEqual([[GL.TEXTURE_2D, 1, GL.SRGB8_ALPHA8, 64, 32]]);
        expect(fake.count("generateMipmap")).toBe(0);
        const params = fake.callsOf("texParameteri");
        expect(params).toContainEqual([GL.TEXTURE_2D, GL.TEXTURE_MIN_FILTER, GL.NEAREST]);
        expect(params).toContainEqual([GL.TEXTURE_2D, GL.TEXTURE_MAG_FILTER, GL.NEAREST]);
        expect(params).toContainEqual([GL.TEXTURE_2D, GL.TEXTURE_WRAP_S, GL.CLAMP_TO_EDGE]);
        expect(params).toContainEqual([GL.TEXTURE_2D, GL.TEXTURE_WRAP_T, GL.CLAMP_TO_EDGE]);
    });

    it("draws wireframe materials as a cached line list of triangle edges", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("m", 1, 1, 1);
        const wire = new BrioMaterial("wire", { wireframe: true });

        for (let frame = 0; frame < 2; frame++) {
            backend.beginFrame(FULL);
            backend.renderMesh3D(mesh, wire, translation(0, 0, -5), viewProj());
            backend.endFrame();
        }

        expect(fake.callsOf("drawElements")).toEqual([
            [GL.LINES, 72, GL.UNSIGNED_SHORT, 0],
            [GL.LINES, 72, GL.UNSIGNED_SHORT, 0],
        ]);
        // vertex buffers (3) + index buffer + line buffer, all from the first frame
        expect(fake.count("bufferData")).toBe(5);
    });

    it("restricts drawing to the viewport and composites that rect onto the 2D canvas", async () => {
        const backend = await createBackend();
        const viewport = { x: 0.5, y: 0, width: 0.5, height: 0.5 };

        backend.beginFrame(viewport);
        backend.renderMesh3D(
            BrioMesh.createBox("m", 1, 1, 1),
            new BrioMaterial("m"),
            translation(0, 0, -5),
            viewProj(),
        );
        backend.endFrame();

        // GL origin is bottom-left: the top-right quarter starts at y = 240 - 0 - 120. The first pass after a
        // composite clears the whole internal canvas first, so the space outside the viewports stays transparent
        expect(fake.callsOf("viewport")).toEqual([[160, 120, 160, 120]]);
        expect(fake.callsOf("scissor")).toEqual([
            [0, 0, 320, 240],
            [160, 120, 160, 120],
        ]);
        // No clear color: the 2D content under the viewport is erased, like Canvas2DBackend
        expect(rec.count("clearRect")).toBe(1);
        const draw = must(rec.calls.find((c) => c.name === "drawImage"));
        expect(draw.args.slice(1)).toEqual([160, 0, 160, 120, 160, 0, 160, 120]);
    });

    it("is selected by BrioGame when WebGL2 is available, and BrioGame falls back to canvas2d otherwise", async () => {
        vi.spyOn(PlatformAdapter, "detectCapabilities").mockReturnValue({
            platform: "browser",
            supportsOffscreenCanvas: false,
            supportsSharedArrayBuffer: false,
            supportsWebGPU: false,
            supportsWebGL2: true,
            supportsWebGL1: true,
            supportsWebAudio: false,
            supportsIndexedDB: false,
        });
        const gpuGame = new BrioGame({
            width: 320,
            height: 240,
            container: document.createElement("div"),
            dimension: "3d",
        });
        gpuGame.load(() => [new BrioCamera3D("cam")]);
        await gpuGame.ready();
        expect(gpuGame.renderBackend?.backendType).toBe("webgl2");

        // Same capabilities, but context creation fails (only 2D contexts exist)
        stubCanvasContext(() => rec.ctx);
        const cpuGame = new BrioGame({
            width: 320,
            height: 240,
            container: document.createElement("div"),
            dimension: "3d",
        });
        cpuGame.load(() => [new BrioCamera3D("cam")]);
        await cpuGame.ready();
        expect(cpuGame.renderBackend?.backendType).toBe("canvas2d");
    });
});
