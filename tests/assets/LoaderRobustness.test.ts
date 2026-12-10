import { describe, it, expect, afterEach } from "vitest";
import { OBJLoader } from "../../src/assets/loaders/OBJLoader";
import { configureModelLoaderLimits } from "../../src/assets/loaders/limits";
import { BrioMesh } from "../../src/assets/BrioMesh";

describe("Model loader correctness", () => {
    afterEach(() => {
        configureModelLoaderLimits();
    });

    it("resolves the same relative OBJ face token to different vertices as the file grows", () => {
        // "-3 -2 -1" names the last three vertices read so far, which differ between the two faces
        const obj = [
            "v 0 0 0",
            "v 1 0 0",
            "v 0 1 0",
            "f -3 -2 -1",
            "v 5 0 0",
            "v 6 0 0",
            "v 5 1 0",
            "f -3 -2 -1",
        ].join("\n");
        const mesh = BrioMesh.fromOBJ("m", obj);
        expect(Array.from(mesh.positions)).toEqual([
            0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0,
        ]);
        expect(Array.from(mesh.indices)).toEqual([0, 1, 2, 3, 4, 5]);

        const { meshes } = OBJLoader.parse(obj, undefined, "m");
        expect(meshes[0].positions.length).toBe(18);
    });

    it("still shares a vertex between faces that name it with the same absolute index", () => {
        const obj = ["v 0 0 0", "v 1 0 0", "v 0 1 0", "v 1 1 0", "f 1 2 3", "f 2 4 3"].join(
            "\n",
        );
        const mesh = BrioMesh.fromOBJ("m", obj);
        expect(mesh.positions.length).toBe(12);
        expect(Array.from(mesh.indices)).toEqual([0, 1, 2, 1, 3, 2]);
    });

    it("shares a vertex named once by a relative and once by an absolute index", () => {
        const obj = ["v 0 0 0", "v 1 0 0", "v 0 1 0", "f 1 2 3", "f -3 -2 -1"].join("\n");
        const mesh = BrioMesh.fromOBJ("m", obj);
        expect(mesh.positions.length).toBe(9);
        expect(Array.from(mesh.indices)).toEqual([0, 1, 2, 0, 1, 2]);
    });
});
