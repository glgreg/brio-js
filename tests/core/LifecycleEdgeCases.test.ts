import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { createFakeWebGL2 } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake } from "../helpers/fake";

describe("BrioScene.destroy edge cases", () => {
    it("runs onDestroy callbacks once, even when destroy() is called twice", () => {
        const scene = new BrioScene("s", 16);
        const callback = vi.fn();
        const removed = vi.fn();
        scene.onDestroy(callback);
        scene.onDestroy(removed)();
        scene.destroy();
        scene.destroy();
        expect(callback).toHaveBeenCalledTimes(1);
        expect(removed).not.toHaveBeenCalled();
    });

    it("unbinds its objects so writes after destroy never reach a recycled slot", () => {
        const scene = new BrioScene("s", 16);
        const stale = scene.addObject2D(new BrioObject2D("obj_old", "", 1));
        const oldSlot = stale.entityId;
        scene.destroy();
        expect(stale.entityId).toBe(-1);

        // The scene is reusable: a new object takes the freed slot
        const fresh = scene.addObject2D(new BrioObject2D("obj_new", "", 1));
        fresh.transform.position = { x: 7, y: 8 };
        stale.transform.position = { x: 99, y: 99 };
        expect(fresh.entityId).toBe(oldSlot);
        expect(fresh.transform.position.x).toBe(7);
        const offset = scene.world.storage.getTransform2DOffset(fresh.entityId);
        expect(scene.world.storage.transform2D[offset]).toBe(7);
    });

    it("forgets its checkpoints and initial state, and keeps a default layer", () => {
        const scene = new BrioScene("s", 16);
        scene.addObject3D(new BrioObject3D("obj_box", ""));
        scene.createCheckpoint();
        scene.destroy();
        expect(() => scene.restoreCheckpoint()).toThrow(Error);
        expect(scene.restart()).toBe(false);
        expect([...scene.layers.keys()]).toEqual(["default"]);
        expect(scene.objects3D.size).toBe(0);
    });
});

describe("dispose() called twice", () => {
    afterEach(() => vi.restoreAllMocks());

    it("BrioTexture closes its bitmap once and can be disposed again", () => {
        const close = vi.fn();
        const texture = new BrioTexture(
            "tex",
            fake<ImageBitmap>({
                width: 4,
                height: 4,
                close,
            }),
        );
        expect(texture.isDecoded).toBe(true);
        texture.dispose();
        texture.dispose();
        expect(close).toHaveBeenCalledTimes(1);
        expect(texture.isDecoded).toBe(false);
    });

    it("WebGL2Backend frees each GPU resource once", async () => {
        const fake = createFakeWebGL2();
        const rec = createRecordingContext();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((type: string) =>
            type === "webgl2" ? fake.gl : rec.ctx) as never);
        const surface = document.createElement("canvas");
        surface.width = 64;
        surface.height = 64;
        const backend = new WebGL2Backend();
        expect(await backend.init(surface)).toBe(true);
        // Upload one mesh so there are buffers to free
        const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
        backend.beginFrame({ x: 0, y: 0, width: 1, height: 1 }, "#000000");
        backend.renderMesh3D(
            BrioMesh.createBox("mesh_dispose"),
            new BrioMaterial("mat_dispose"),
            identity,
            identity,
        );
        backend.endFrame();

        backend.dispose();
        const deletes = ["deleteBuffer", "deleteVertexArray", "deleteProgram"].map((name) =>
            fake.count(name),
        );
        expect(deletes[0]).toBeGreaterThan(0);
        backend.dispose();
        expect(
            ["deleteBuffer", "deleteVertexArray", "deleteProgram"].map((name) => fake.count(name)),
        ).toEqual(deletes);
    });
});
