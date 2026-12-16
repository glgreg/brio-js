import { describe, expect, it } from "vitest";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";

describe("BrioCamera2D: position and renderPosition", () => {
    it("reads and writes the top-left world position through position", () => {
        const camera = new BrioCamera2D("main", { x: 10, y: 20 });
        expect(camera.position).toEqual({ x: 10, y: 20 });
        camera.position = { x: 50, y: 60 };
        expect(camera.position.x).toBe(50);
        expect(camera.position.y).toBe(60);
    });

    it("clamps an assigned position to the camera bounds", () => {
        const camera = new BrioCamera2D("main", { x: 0, y: 0 }, { x: 100, y: 100 });
        camera.setBounds(0, 0, 300, 200);
        camera.position = { x: 1000, y: -50 };
        expect(camera.position).toEqual({ x: 200, y: 0 });
    });

    it("adds the shake offset in renderPosition, matching renderX and renderY", () => {
        const camera = new BrioCamera2D("main", { x: 100, y: 100 });
        let n = 0;
        camera.random = { next: () => [0.9, 0.1][n++ % 2] };
        camera.shake(10, 1);
        camera.update(0.016);
        const render = camera.renderPosition;
        expect(render).toEqual({ x: camera.renderX, y: camera.renderY });
        expect(render).not.toEqual({ x: 100, y: 100 });
    });

    it("keeps pos and renderPos as deprecated aliases of the same state", () => {
        const camera = new BrioCamera2D("main", { x: 1, y: 2 });
        expect(camera.pos).toBe(camera.position);
        camera.pos = { x: 7, y: 8 };
        expect(camera.position).toEqual({ x: 7, y: 8 });
        expect(camera.renderPos).toEqual(camera.renderPosition);
    });
});
