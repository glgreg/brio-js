import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import {
    RenderSubmission,
    type SubmittedInstances,
} from "../../src/rendering/gpu/RenderSubmission";
import {
    SHADOW_CAST,
    SHADOW_RECEIVE,
    type RenderPassParameters,
} from "../../src/rendering/contracts/RenderBackend";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioInstancedMesh } from "../../src/objects/BrioInstancedMesh";
import { buildLightingEnvironment, createLightingEnvironment } from "../../src/rendering/lighting";
import { Matrix4 } from "../../src/math/index";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";
import { stubCanvasContext } from "../helpers/canvas";

// BrioInstancedMesh on WebGL2 (R-08 slice 2): the instances of one object are drawn from their own GPU buffer,
// uploaded when they change, with one instanced call per winding.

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

/** An instanced mesh with one instance per position (`mirrored` indices scaled by -1 on x). */
function instanced(
    positions: [number, number, number][],
    options: { mirrored?: number[]; colors?: string[] } = {},
): BrioInstancedMesh {
    const set = new BrioInstancedMesh("set", "box", "mat", positions.length);
    positions.forEach(([x, y, z], i) => {
        const m = translation(x, y, z);
        if (options.mirrored?.includes(i)) Matrix4.scale(m, m, { x: -1, y: 1, z: 1 });
        set.setMatrixAt(i, m);
    });
    options.colors?.forEach((color, i) => set.setColorAt(i, color));
    return set;
}

function dataOf(set: BrioInstancedMesh): SubmittedInstances {
    return set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 });
}

describe("WebGL2Backend instanced meshes", () => {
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

    /** Uploads into instance-set buffers (`DYNAMIC_DRAW`): [floats uploaded, source array]. */
    function setUploads(): [number, Float32Array][] {
        return fake
            .callsOf("bufferData")
            .filter((args) => args[0] === GL.ARRAY_BUFFER && args[2] === GL.DYNAMIC_DRAW)
            .map((args) => [args[4] as number, args[1] as Float32Array]);
    }

    function instancedCounts(): number[] {
        return fake.callsOf("drawElementsInstanced").map((args) => args[4] as number);
    }

    it("draws the instances with one instanced call from a buffer uploaded only when they change", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const set = instanced([
            [0, 0, -5],
            [1, 0, -5],
            [2, 0, -5],
            [3, 0, -5],
            [4, 0, -5],
        ]);
        const submission = new RenderSubmission();
        submission.add(mesh, material, Matrix4.create(), 1, 0, false, dataOf(set));
        render(backend, submission);

        expect(fake.callsOf("drawElementsInstanced")).toEqual([
            [GL.TRIANGLES, 36, GL.UNSIGNED_SHORT, 0, 5],
        ]);
        expect(fake.count("drawElements")).toBe(0);
        const uploads = setUploads();
        expect(uploads.map(([floats]) => floats)).toEqual([5 * 25]);
        expect(uploads[0][1][4 * 25 + 12]).toBe(4);
        // No colors: the tint attribute stays disabled and reads the constant white
        expect(fake.callsOf("disableVertexAttribArray")).toContainEqual([10]);
        expect(backend.stats).toMatchObject({
            drawCalls: 1,
            triangles: 60,
            instances: 5,
            instancedDraws: 1,
        });

        // Unchanged: no upload, no new vertex array
        fake.clear();
        submission.reset();
        submission.add(mesh, material, Matrix4.create(), 1, 0, false, dataOf(set));
        render(backend, submission);
        expect(setUploads()).toHaveLength(0);
        expect(fake.count("createVertexArray")).toBe(0);
        expect(fake.count("createBuffer")).toBe(0);
        expect(instancedCounts()).toEqual([5]);

        // One instance moved, two hidden: one upload of the three left
        fake.clear();
        set.setMatrixAt(0, translation(-1, 0, -5));
        set.count = 3;
        submission.reset();
        submission.add(mesh, material, Matrix4.create(), 1, 0, false, dataOf(set));
        render(backend, submission);
        expect(setUploads().map(([floats]) => floats)).toEqual([3 * 25]);
        expect(instancedCounts()).toEqual([3]);
    });

    it("tints instances with their colors and draws mirrored instances with clockwise winding", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("box");
        const set = instanced(
            [
                [0, 0, -5],
                [1, 0, -5],
                [2, 0, -5],
                [3, 0, -5],
            ],
            { mirrored: [1], colors: ["#ffffff", "#ff0000"] },
        );
        const submission = new RenderSubmission();
        submission.add(mesh, new BrioMaterial("mat"), Matrix4.create(), 1, 0, false, dataOf(set));
        render(backend, submission);

        expect(instancedCounts()).toEqual([3, 1]);
        expect(fake.callsOf("frontFace")).toEqual([[GL.CCW], [GL.CW]]);
        // Matrices and colors: the mirrored instance (red) moved last
        const uploads = fake
            .callsOf("bufferData")
            .filter((args) => args[0] === GL.ARRAY_BUFFER && args[2] === GL.DYNAMIC_DRAW);
        expect(uploads.map((args) => args[4])).toEqual([4 * 25, 4 * 3]);
        const colors = uploads[1][1] as Float32Array;
        expect(Array.from(colors.subarray(9, 12))).toEqual([1, 0, 0]);
        expect(Array.from(colors.subarray(3, 6))).toEqual([1, 1, 1]);
        // The tint attribute reads the color buffer from instance 0, then from the first mirrored instance
        const tint = fake.callsOf("vertexAttribPointer").filter((args) => args[0] === 10);
        expect(tint.map((args) => [args[1], args[4], args[5]])).toEqual([
            [3, 12, 0],
            [3, 12, 36],
        ]);
        const world = fake.callsOf("vertexAttribPointer").filter((args) => args[0] === 3);
        expect(world.map((args) => args[5])).toEqual([0, 3 * 100]);
        const sources = fake.callsOf("shaderSource").map((args) => String(args[1]));
        expect(sources.some((src) => src.includes("base.rgb *= vInstanceColor;"))).toBe(true);
    });

    it("keeps a set apart from the automatic runs of the same mesh and material", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const submission = new RenderSubmission();
        for (const z of [-3, -6, -9]) {
            submission.add(mesh, material, translation(0, 0, z), 1, 0, false);
        }
        const set = instanced([
            [5, 0, -5],
            [6, 0, -5],
        ]);
        submission.add(mesh, material, translation(0, 0, -5), 1, 0, false, dataOf(set));
        render(backend, submission);
        // The set first (it sorts ahead of its state's single items), then the run of three, unsplit
        expect(instancedCounts()).toEqual([2, 3]);
        expect(backend.stats.instances).toBe(5);
    });

    it("draws each instance with its matrices when the fragment hook reads uWorld, or in wireframe", async () => {
        const backend = await createBackend();
        const tint = new BrioShader("tint", {
            fragment:
                "uniform mat4 uWorld;\nvoid surface(inout BrioSurface s) { s.baseColor *= uWorld[3].xyz; }",
        });
        const mesh = BrioMesh.createBox("box");
        const set = instanced([
            [0, 0, -5],
            [1, 0, -5],
            [2, 0, -5],
        ]);
        const submission = new RenderSubmission();
        submission.add(
            mesh,
            new BrioMaterial("mat_tint", { shader: tint }),
            Matrix4.create(),
            1,
            0,
            false,
            dataOf(set),
        );
        render(backend, submission);
        expect(fake.count("drawElementsInstanced")).toBe(0);
        expect(fake.callsOf("drawElements").map((args) => args[0])).toEqual([
            GL.TRIANGLES,
            GL.TRIANGLES,
            GL.TRIANGLES,
        ]);
        const worlds = fake
            .callsOf("uniformMatrix4fv")
            .filter((args) => (args[0] as { uniform: string } | null)?.uniform === "uWorld");
        expect(worlds.map((args) => [args[3], args[4]])).toEqual([
            [0, 16],
            [25, 16],
            [50, 16],
        ]);
        const normals = fake.callsOf("uniformMatrix3fv").map((args) => [args[3], args[4]]);
        expect(normals).toEqual([
            [16, 9],
            [41, 9],
            [66, 9],
        ]);

        fake.clear();
        submission.reset();
        submission.add(
            mesh,
            new BrioMaterial("mat_wire", { wireframe: true }),
            Matrix4.create(),
            1,
            0,
            false,
            dataOf(set),
        );
        render(backend, submission);
        expect(fake.callsOf("drawElements").map((args) => args[0])).toEqual([
            GL.LINES,
            GL.LINES,
            GL.LINES,
        ]);
    });

    it("draws each instance when the instanced program fails to link", async () => {
        const backend = await createBackend();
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
        const set = instanced([
            [0, 0, -5],
            [1, 0, -5],
        ]);
        const submission = new RenderSubmission();
        submission.add(
            BrioMesh.createBox("box"),
            new BrioMaterial("mat"),
            Matrix4.create(),
            1,
            0,
            false,
            dataOf(set),
        );
        render(backend, submission);
        expect(fake.count("drawElementsInstanced")).toBe(0);
        expect(fake.count("drawElements")).toBe(2);
        expect(report).toHaveBeenCalled();
    });

    it("casts the instances into the shadow map, also as a shadow-only draw", async () => {
        const sun = new BrioLight("sun", "directional", { castShadow: true });
        const backend = await createBackend([sun]);
        const mesh = BrioMesh.createBox("box");
        const set = instanced(
            [
                [0, 0, -5],
                [1, 0, -5],
                [2, 0, -5],
            ],
            { mirrored: [2] },
        );
        const submission = new RenderSubmission();
        submission.add(
            mesh,
            new BrioMaterial("mat"),
            Matrix4.create(),
            1,
            SHADOW_CAST | SHADOW_RECEIVE,
            false,
            dataOf(set),
        );
        render(backend, submission);
        // Shadow map (front-facing, mirrored), then color (same split)
        expect(instancedCounts()).toEqual([2, 1, 2, 1]);
        const lightMatrices = fake
            .callsOf("uniformMatrix4fv")
            .filter(
                (args) => (args[0] as { uniform: string } | null)?.uniform === "uLightViewProj",
            );
        // The plain depth program and the instanced one, each given the map's matrix once
        expect(lightMatrices).toHaveLength(2);

        fake.clear();
        submission.reset();
        submission.add(
            mesh,
            new BrioMaterial("mat"),
            Matrix4.create(),
            1,
            SHADOW_CAST,
            true,
            dataOf(set),
        );
        render(backend, submission);
        expect(instancedCounts()).toEqual([2, 1]);
    });

    it("casts the instances one by one without the instanced depth program", async () => {
        const sun = new BrioLight("sun", "directional", { castShadow: true });
        const backend = await createBackend([sun]);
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
                    sources.get(shader)?.includes("in mat4 aWorld;\nuniform mat4 uLightViewProj"),
                ),
        );
        vi.spyOn(console, "error").mockImplementation(() => {});
        const set = instanced([
            [0, 0, -5],
            [1, 0, -5],
            [2, 0, -5],
        ]);
        const submission = new RenderSubmission();
        submission.add(
            BrioMesh.createBox("box"),
            new BrioMaterial("mat"),
            Matrix4.create(),
            1,
            SHADOW_CAST,
            false,
            dataOf(set),
        );
        render(backend, submission);
        // Color still instances; the three casters draw one by one with their own matrices
        expect(instancedCounts()).toEqual([3]);
        expect(fake.count("drawElements")).toBe(3);
        const casters = fake
            .callsOf("uniformMatrix4fv")
            .filter((args) => (args[0] as { uniform: string } | null)?.uniform === "uWorld");
        expect(casters.map((args) => args[3])).toEqual([0, 25, 50]);
    });

    it("draws transparent sets instanced, and skips empty ones", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("box");
        const set = instanced([
            [0, 0, -5],
            [1, 0, -5],
        ]);
        const submission = new RenderSubmission();
        submission.add(
            mesh,
            new BrioMaterial("mat_glass", { opacity: 0.5 }),
            Matrix4.create(),
            1,
            0,
            false,
            dataOf(set),
        );
        const empty = instanced([[0, 0, -5]]);
        empty.count = 0;
        submission.add(mesh, new BrioMaterial("mat"), Matrix4.create(), 1, 0, false, dataOf(empty));
        render(backend, submission);
        expect(instancedCounts()).toEqual([2]);
        expect(fake.callsOf("enable")).toContainEqual([GL.BLEND]);
    });

    it("frees the GPU copy on release(), and uploads it again if drawn later", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("box");
        const set = instanced(
            [
                [0, 0, -5],
                [1, 0, -5],
            ],
            { colors: ["#ff0000"] },
        );
        const submission = new RenderSubmission();
        submission.add(mesh, new BrioMaterial("mat"), Matrix4.create(), 1, 0, false, dataOf(set));
        render(backend, submission);
        fake.clear();
        backend.release(set.instanceData);
        // Matrix and color buffers, and the two vertex arrays
        expect(fake.count("deleteBuffer")).toBe(2);
        expect(fake.count("deleteVertexArray")).toBe(2);
        backend.release(set.instanceData);
        expect(fake.count("deleteBuffer")).toBe(2);
        fake.clear();
        render(backend, submission);
        expect(setUploads().map(([floats]) => floats)).toEqual([2 * 25, 2 * 3]);
        expect(instancedCounts()).toEqual([2]);
    });

    it("points both vertex arrays again when tints appear on a set with mirrored instances", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const set = instanced(
            [
                [0, 0, -5],
                [1, 0, -5],
                [2, 0, -5],
            ],
            { mirrored: [2] },
        );
        const submission = new RenderSubmission();
        submission.add(mesh, material, Matrix4.create(), 1, 0, false, dataOf(set));
        render(backend, submission);
        expect(instancedCounts()).toEqual([2, 1]);
        fake.clear();
        // The first tint creates the color buffer: both arrays must read it (location 10), from 0 and from the split
        set.setColorAt(0, "#ff0000");
        submission.reset();
        submission.add(mesh, material, Matrix4.create(), 1, 0, false, dataOf(set));
        render(backend, submission);
        expect(instancedCounts()).toEqual([2, 1]);
        const world = fake.callsOf("vertexAttribPointer").filter((args) => args[0] === 3);
        expect(world.map((args) => args[5])).toEqual([0, 2 * 100]);
        const tints = fake.callsOf("vertexAttribPointer").filter((args) => args[0] === 10);
        expect(tints.length).toBe(2);
    });

    it("points the mirrored vertex array at the split only while some instance is mirrored", async () => {
        const backend = await createBackend();
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const set = instanced([
            [0, 0, -5],
            [1, 0, -5],
            [2, 0, -5],
        ]);
        const submission = new RenderSubmission();
        submission.add(mesh, material, Matrix4.create(), 1, 0, false, dataOf(set));
        render(backend, submission);
        expect(instancedCounts()).toEqual([3]);
        fake.clear();
        // The object turns mirrored: every instance now winds clockwise
        const mirror = Matrix4.create();
        mirror[0] = -1;
        submission.reset();
        submission.add(
            mesh,
            material,
            mirror,
            1,
            0,
            false,
            set.prepareInstances(mirror, { x: 0, y: 0, z: 0, radius: 1 }),
        );
        render(backend, submission);
        expect(instancedCounts()).toEqual([3]);
        expect(fake.callsOf("frontFace")).toEqual([[GL.CW]]);
        // Only the mirrored vertex array moves, to instance 0; the front-facing one keeps its setup
        const world = fake.callsOf("vertexAttribPointer").filter((args) => args[0] === 3);
        expect(world.map((args) => args[5])).toEqual([0]);

        // Front-facing again, one instance fewer: the split moves, but no mirrored range is drawn
        fake.clear();
        set.count = 2;
        submission.reset();
        submission.add(
            mesh,
            material,
            Matrix4.create(),
            1,
            0,
            false,
            set.prepareInstances(Matrix4.create(), { x: 0, y: 0, z: 0, radius: 1 }),
        );
        render(backend, submission);
        expect(instancedCounts()).toEqual([2]);
        expect(fake.callsOf("vertexAttribPointer")).toEqual([]);
    });

    it("draws sets instanced with autoInstancing off, mixed with single items by depth", async () => {
        const sun = new BrioLight("sun", "directional", { castShadow: true });
        const backend = await createBackend([sun]);
        backend.autoInstancing = false;
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const submission = new RenderSubmission();
        for (const z of [-3, -9]) {
            submission.add(mesh, material, translation(0, 0, z), 1, SHADOW_CAST, false);
        }
        const set = instanced([
            [5, 0, -5],
            [6, 0, -5],
        ]);
        submission.add(mesh, material, translation(0, 0, -6), 1, SHADOW_CAST, false, dataOf(set));
        render(backend, submission);
        // Shadow map and color: the set instanced, the singles one by one on each side of it
        expect(instancedCounts()).toEqual([2, 2]);
        expect(fake.count("drawElements")).toBe(4);
    });

    it("uploads the instances again after a context loss", async () => {
        const listeners = vi.spyOn(HTMLCanvasElement.prototype, "addEventListener");
        const backend = await createBackend();
        const restored = listeners.mock.calls.findIndex(
            (call) => call[0] === "webglcontextrestored",
        );
        const canvas = listeners.mock.contexts[restored] as HTMLCanvasElement;
        const set = instanced([
            [0, 0, -5],
            [1, 0, -5],
        ]);
        const submission = new RenderSubmission();
        submission.add(
            BrioMesh.createBox("box"),
            new BrioMaterial("mat"),
            Matrix4.create(),
            1,
            0,
            false,
            dataOf(set),
        );
        render(backend, submission);
        canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
        canvas.dispatchEvent(new Event("webglcontextrestored"));
        fake.clear();
        render(backend, submission);
        expect(setUploads().map(([floats]) => floats)).toEqual([2 * 25]);
        expect(instancedCounts()).toEqual([2]);
    });
});
