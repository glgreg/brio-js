import { describe, it, expect } from "vitest";
import { ECSWorld } from "../../src/ecs/ECSWorld";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { ScratchVec2 } from "../../src/math/scratch";

describe("BrioTransform2D slot reads (copyPosition, getWorldPosition)", () => {
    it("copyPosition reads an unbound transform's own position", () => {
        const object = new BrioObject2D("a");
        object.transform.position = { x: 3.25, y: -1.5 };
        const out = object.transform.copyPosition(new ScratchVec2());
        expect(out).toEqual({ x: 3.25, y: -1.5 });
    });

    it("copyPosition reads the ECS slot of a bound transform, including writes made to the buffer directly", () => {
        const world = new ECSWorld(8);
        const object = new BrioObject2D("a");
        object.transform.position = { x: 10, y: 20 };
        const entity = world.createEntity();
        object.transform.bindECS(world.storage, entity);

        const base = world.storage.getTransform2DOffset(entity);
        world.storage.transform2D[base] = 12.5;
        world.storage.transform2D[base + 1] = 7.75;

        const out = { x: 0, y: 0 };
        expect(object.transform.copyPosition(out)).toBe(out);
        expect(out).toEqual({ x: 12.5, y: 7.75 });
        expect(object.transform.position.x).toBe(12.5);
    });

    it("getWorldPosition starts from the slot of a bound child and applies its parent frame", () => {
        const world = new ECSWorld(8);
        const parent = new BrioObject2D("parent");
        const child = new BrioObject2D("child");
        parent.transform.position = { x: 100, y: 50 };
        child.transform.parent = parent.transform;
        parent.transform.bindECS(world.storage, world.createEntity());
        const entity = world.createEntity();
        child.transform.bindECS(world.storage, entity);

        const base = world.storage.getTransform2DOffset(entity);
        world.storage.transform2D[base] = 4.5;
        world.storage.transform2D[base + 1] = -2.5;

        expect(child.transform.getWorldPosition({ x: 0, y: 0 })).toEqual({ x: 104.5, y: 47.5 });
    });
});
