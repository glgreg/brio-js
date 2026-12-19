import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
    MAX_INSTANCES_PER_DRAW,
    WebGL2Backend,
    buildShaderSources,
} from "../../src/rendering/WebGL2Backend";
import { RenderSubmission } from "../../src/rendering/gpu/RenderSubmission";
import {
    SHADOW_CAST,
    SHADOW_RECEIVE,
    type RenderPassParameters,
} from "../../src/rendering/contracts/RenderBackend";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioLight } from "../../src/objects/BrioLight";
import { buildLightingEnvironment, createLightingEnvironment } from "../../src/rendering/lighting";
import { Matrix4 } from "../../src/math/index";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";
import { stubCanvasContext } from "../helpers/canvas";

// Automatic instancing (R-08 slice 1): consecutive opaque items that share mesh, material and program become one
// drawElementsInstanced call with per-instance matrices.

const PARAMETERS: RenderPassParameters = {
    cameraX: 0,
    cameraY: 5,
    cameraZ: 10,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    time: 0,
    toneMapping: "none",
    exposure: 1,
    fogMode: 0,
    fogColor: "#000000",
    fogNear: 0,
    fogFar: 1,
    fogDensity: 0,
};

function translation(x: number, y: number, z: number): Float32Array {
    return Matrix4.translate(Matrix4.create(), Matrix4.create(), { x, y, z });
}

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

describe("WebGL2Backend automatic instancing", () => {
    let fake: ReturnType<typeof createFakeWebGL2>;

    beforeEach(() => {
        fake = createFakeWebGL2();
        const rec = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? fake.gl : rec.ctx));
    });

    afterEach(() => vi.restoreAllMocks());

    async function createBackend(lights: BrioLight[] = []): Promise<WebGL2Backend> {
        const surface = document.createElement("canvas");
        surface.width = 320;
        surface.height = 240;
        const backend = new WebGL2Backend();
        expect(await backend.init(surface)).toBe(true);
        if (lights.length > 0) {
            backend.setLights(buildLightingEnvironment(lights, createLightingEnvironment()));
        }
        fake.clear();
        return backend;
    }

    function render(backend: WebGL2Backend, submission: RenderSubmission): void {
        backend.beginPass({
            viewport: { x: 0, y: 0, width: 1, height: 1 },
            clearColor: "#000000",
            viewProjection: viewProj(),
            parameters: PARAMETERS,
        });
        backend.submit(submission);
        backend.endPass();
    }

    /** The instance data of each instanced draw: the world translations (x, z) of its instances, in order. */
    function instanceUploads(): number[][][] {
        return fake
            .callsOf("bufferData")
            .filter((args) => args[2] === GL.STREAM_DRAW && args[0] === GL.ARRAY_BUFFER)
            .map((args) => {
                const data = args[1] as Float32Array;
                const first = args[3] as number;
                const length = args[4] as number;
                const out: number[][] = [];
                for (let o = first; o < first + length; o += 25) {
                    out.push([data[o + 12], data[o + 14]]);
                }
                return out;
            });
    }

    function uniformWorlds(): number {
        return fake
            .callsOf("uniformMatrix4fv")
            .filter((args) => (args[0] as { uniform: string } | null)?.uniform === "uWorld").length;
    }

    it("draws a run of one mesh and material with one instanced call, front-to-back", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("rock");
        const material = new BrioMaterial("mat_rock");
        const submission = new RenderSubmission();
        for (const z of [-9, -3, -6])
            submission.add(mesh, material, translation(1, 0, z), 1, 0, false);
        render(backend, submission);

        expect(fake.callsOf("drawElementsInstanced")).toEqual([
            [GL.TRIANGLES, 36, GL.UNSIGNED_SHORT, 0, 3],
        ]);
        expect(fake.count("drawElements")).toBe(0);
        expect(uniformWorlds()).toBe(0);
        expect(instanceUploads()).toEqual([
            [
                [1, -3],
                [1, -6],
                [1, -9],
            ],
        ]);
        expect(backend.stats).toMatchObject({
            drawCalls: 1,
            triangles: 36,
            instances: 3,
            instancedDraws: 1,
        });
        // The instanced variant reads the matrices from attributes
        const vertexSources = fake.callsOf("shaderSource").map((args) => String(args[1]));
        expect(vertexSources.some((src) => src.includes("#define USE_INSTANCING"))).toBe(true);
        // Matrix attributes: world at locations 3..6, normal matrix at 7..9, one value per instance
        expect(fake.callsOf("vertexAttribDivisor")).toEqual(
            [3, 4, 5, 6, 7, 8, 9].map((location) => [location, 1]),
        );
        const pointers = fake
            .callsOf("vertexAttribPointer")
            .filter((args) => (args[0] as number) >= 3);
        expect(pointers.map((args) => [args[0], args[1], args[4], args[5]])).toEqual([
            [3, 4, 100, 0],
            [4, 4, 100, 16],
            [5, 4, 100, 32],
            [6, 4, 100, 48],
            [7, 3, 100, 64],
            [8, 3, 100, 76],
            [9, 3, 100, 88],
        ]);

        // The instanced vertex array is built once per mesh
        fake.clear();
        render(backend, submission);
        expect(fake.count("createVertexArray")).toBe(0);
        expect(fake.count("drawElementsInstanced")).toBe(1);
    });

    it("keeps one draw per item for single items, other meshes or materials, transparency and wireframe", async () => {
        const backend = await createBackend();
        const box = BrioMesh.createBox("box");
        const ball = BrioMesh.createSphere("ball", 0.5, 8);
        const solid = new BrioMaterial("solid");
        const other = new BrioMaterial("other");
        const glass = new BrioMaterial("glass", { opacity: 0.5 });
        const wire = new BrioMaterial("wire", { wireframe: true });
        const submission = new RenderSubmission();
        submission.add(box, solid, translation(0, 0, -5), 1, 0, false);
        submission.add(ball, solid, translation(1, 0, -5), 1, 0, false);
        submission.add(box, other, translation(2, 0, -5), 1, 0, false);
        submission.add(box, glass, translation(3, 0, -5), 1, 0, false);
        submission.add(box, glass, translation(4, 0, -5), 1, 0, false);
        submission.add(box, wire, translation(5, 0, -5), 1, 0, false);
        submission.add(box, wire, translation(6, 0, -5), 1, 0, false);
        render(backend, submission);
        expect(fake.count("drawElementsInstanced")).toBe(0);
        expect(fake.count("drawElements")).toBe(7);
        expect(backend.stats.instances).toBe(0);
    });

    it("merges items of one mesh queued apart, splits runs past MAX_INSTANCES_PER_DRAW, and leaves pairs", async () => {
        const backend = await createBackend();
        const box = BrioMesh.createBox("box");
        const ball = BrioMesh.createSphere("ball", 0.5, 8);
        const pair = BrioMesh.createCylinder("pair", 0.5, 0.5, 1, 8);
        const material = new BrioMaterial("mat");
        const submission = new RenderSubmission();
        const count = MAX_INSTANCES_PER_DRAW + 3;
        for (let i = 0; i < count; i++) {
            submission.add(box, material, translation(i % 7, 0, -5 - i * 0.01), 1, 0, false);
            if (i < 3) submission.add(ball, material, translation(0, 2, -5), 1, 0, false);
            if (i < 2) submission.add(pair, material, translation(0, 3, -5), 1, 0, false);
        }
        render(backend, submission);
        expect(fake.callsOf("drawElementsInstanced").map((args) => args[4])).toEqual([
            MAX_INSTANCES_PER_DRAW,
            3,
            3,
        ]);
        // A pair stays below MIN_AUTO_INSTANCES: two plain draws
        expect(fake.count("drawElements")).toBe(2);
        expect(backend.stats.instances).toBe(count + 3);
        expect(backend.stats.instancedDraws).toBe(3);
    });

    it("draws the mirrored instances of a run in a second call with clockwise front faces", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const mirrored = translation(0, 0, -6);
        Matrix4.scale(mirrored, mirrored, { x: -1, y: 1, z: 1 });
        const submission = new RenderSubmission();
        submission.add(mesh, material, translation(0, 0, -5), 1, 0, false);
        submission.add(mesh, material, mirrored, 1, 0, false);
        submission.add(mesh, material, translation(0, 0, -7), 1, 0, false);
        const mirrored2 = translation(1, 0, -8);
        Matrix4.scale(mirrored2, mirrored2, { x: 1, y: -1, z: 1 });
        submission.add(mesh, material, mirrored2, 1, 0, false);
        render(backend, submission);
        const order = fake.calls
            .filter((c) => c.name === "drawElementsInstanced" || c.name === "frontFace")
            .map((c) =>
                c.name === "frontFace"
                    ? `front ${c.args[0] === GL.CW ? "cw" : "ccw"}`
                    : `draw ${String(c.args[4])}`,
            );
        // Interleaved by depth, but two calls: the plain instances, then the mirrored ones (stored from the end)
        expect(order).toEqual(["front ccw", "draw 2", "front cw", "draw 2"]);
        expect(instanceUploads()).toEqual([
            [
                [0, -5],
                [0, -7],
            ],
            [
                [1, -8],
                [0, -6],
            ],
        ]);
    });

    it("draws one item per call with autoInstancing off", async () => {
        const backend = await createBackend();
        backend.autoInstancing = false;
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const submission = new RenderSubmission();
        for (let i = 0; i < 4; i++)
            submission.add(mesh, material, translation(i, 0, -5), 1, 0, false);
        render(backend, submission);
        expect(fake.count("drawElementsInstanced")).toBe(0);
        expect(fake.count("drawElements")).toBe(4);
        expect(uniformWorlds()).toBe(4);
        expect(backend.stats).toMatchObject({ drawCalls: 4, instances: 0, instancedDraws: 0 });
    });

    it("instances shadow casters with the instanced depth program", async () => {
        const sun = new BrioLight("sun", "directional", { castShadow: true });
        const backend = await createBackend([sun]);
        const crate = BrioMesh.createBox("crate");
        const ground = BrioMesh.createPlane("ground", 10, 10);
        const submission = new RenderSubmission();
        for (let i = 0; i < 3; i++) {
            submission.add(
                crate,
                new BrioMaterial(`mat_${i}`),
                translation(i, 0, -5),
                1,
                SHADOW_CAST | SHADOW_RECEIVE,
                false,
            );
        }
        submission.add(
            crate,
            new BrioMaterial("mat_only"),
            translation(4, 0, -5),
            1,
            SHADOW_CAST,
            true,
        );
        submission.add(
            ground,
            new BrioMaterial("mat_ground"),
            translation(0, -1, -5),
            1,
            SHADOW_RECEIVE,
            false,
        );
        render(backend, submission);

        // Shadow map: the four crates (three materials and a shadow-only caster) in one instanced draw; color: the
        // three crates have their own materials, so each is its own draw, like the ground
        expect(fake.callsOf("drawElementsInstanced").map((args) => args[4])).toEqual([4]);
        expect(fake.count("drawElements")).toBe(4);
        const lightMatrices = fake
            .callsOf("uniformMatrix4fv")
            .filter(
                (args) => (args[0] as { uniform: string } | null)?.uniform === "uLightViewProj",
            );
        // The plain depth program and the instanced one, each given this map's matrix once
        expect(lightMatrices).toHaveLength(2);
        const vertexSources = fake.callsOf("shaderSource").map((args) => String(args[1]));
        expect(
            vertexSources.some(
                (src) => src.includes("in mat4 aWorld;") && src.includes("uLightViewProj"),
            ),
        ).toBe(true);
        expect(backend.stats.instances).toBe(4);
    });

    it("draws an instanced run one by one when the instanced program fails to link", async () => {
        const backend = await createBackend();
        // Link fails for programs whose vertex shader is the instanced variant
        const sources = new Map<unknown, string>();
        const attached = new Map<unknown, unknown[]>();
        fake.stub("shaderSource", (shader, source) => sources.set(shader, String(source)));
        fake.stub("attachShader", (program, shader) => {
            attached.set(program, [...(attached.get(program) ?? []), shader]);
        });
        fake.stub(
            "getProgramParameter",
            (program) =>
                !(attached.get(program) ?? []).some((shader) =>
                    sources.get(shader)?.includes("USE_INSTANCING"),
                ),
        );
        const report = vi.spyOn(console, "error").mockImplementation(() => {});
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const submission = new RenderSubmission();
        for (let i = 0; i < 3; i++)
            submission.add(mesh, material, translation(i, 0, -5), 1, 0, false);
        render(backend, submission);
        expect(fake.count("drawElementsInstanced")).toBe(0);
        expect(fake.count("drawElements")).toBe(3);
        expect(report).toHaveBeenCalled();
    });
});

describe("instanced shader sources", () => {
    it("reads the matrices from attributes and keeps uWorld for hooks", () => {
        const plain = buildShaderSources(2).vertex;
        const instanced = buildShaderSources(2 | 128).vertex;
        expect(plain).not.toContain("#define USE_INSTANCING");
        expect(instanced).toContain("#define USE_INSTANCING");
        expect(instanced).toContain("layout(location = 3) in mat4 aWorld;");
        expect(instanced).toContain("layout(location = 7) in mat3 aNormalMatrix;");
        expect(instanced).toContain("#define uWorld aWorld");
        // The fragment stage is the same program text
        expect(buildShaderSources(2 | 128).fragment).toBe(buildShaderSources(2).fragment);
    });
});
