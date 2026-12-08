import { describe, it, expect } from "vitest";
import { ECSWorld } from "../../src/ecs/ECSWorld";
import { ComponentMask } from "../../src/ecs/ComponentStorage";
import { BrioSerializer } from "../../src/storage/BrioSerializer";

const T2 = ComponentMask.TRANSFORM_2D;
const RB = ComponentMask.RIGIDBODY;

function sorted(ids: number[]): number[] {
    return ids.slice().sort((a, b) => a - b);
}

describe("ECSWorld query index (WP-09)", () => {
    it("follows creation, destruction and component changes after the first query", () => {
        const world = new ECSWorld(16);
        const a = world.createEntity(T2);
        const b = world.createEntity(T2 | RB);
        expect(world.query(T2 | RB)).toEqual([b]);
        expect(world.count(T2)).toBe(2);

        const c = world.createEntity(T2 | RB);
        world.addComponent(a, RB);
        expect(sorted(world.query(T2 | RB))).toEqual([a, b, c]);

        world.removeComponent(b, RB);
        world.destroyEntity(c);
        expect(sorted(world.query(T2 | RB))).toEqual([a]);
        expect(sorted(world.query(T2))).toEqual([a, b]);

        const clone = world.instantiateFrom(a);
        expect(sorted(world.query(T2 | RB))).toEqual(sorted([a, clone]));
    });

    it("rebuilds after clear() and after a snapshot restore", () => {
        const world = new ECSWorld(8);
        const a = world.createEntity(T2);
        world.createEntity(T2);
        const bytes = BrioSerializer.captureSnapshot(world);
        expect(world.count(T2)).toBe(2);

        world.clear();
        expect(world.query(T2)).toEqual([]);

        BrioSerializer.restoreSnapshot(world, bytes);
        expect(world.count(T2)).toBe(2);
        world.destroyEntity(a);
        expect(world.count(T2)).toBe(1);
    });

    it("reuses the out array without reallocating it for a stable result", () => {
        const world = new ECSWorld(8);
        for (let i = 0; i < 5; i++) world.createEntity(T2);
        const out: number[] = [];
        const first = world.query(T2, out);
        expect(first).toBe(out);
        expect(out.length).toBe(5);
        world.query(T2, out);
        expect(out.length).toBe(5);
    });
});

describe("ECSWorld.commands (WP-09)", () => {
    it("makes destroying entities while iterating a query safe", () => {
        const world = new ECSWorld(16);
        for (let i = 0; i < 6; i++) world.createEntity(T2);
        const scratch: number[] = [];
        let visited = 0;
        for (const id of world.query(T2, scratch)) {
            visited++;
            if (id % 2 === 0) world.commands.destroy(id, world.generationOf(id));
        }
        expect(visited).toBe(6);
        expect(world.activeCount).toBe(6);
        expect(world.commands.playback()).toBe(3);
        expect(world.activeCount).toBe(3);
        expect(world.commands.pending).toBe(0);
    });

    it("resolves placeholders of queued creations and skips stale targets", () => {
        const world = new ECSWorld(16);
        const victim = world.createEntity(T2);
        const generation = world.generationOf(victim);
        const placeholder = world.commands.create(T2);
        expect(placeholder).toBeLessThan(0);
        world.commands.addComponent(placeholder, RB);
        world.commands.destroy(victim, generation);
        world.commands.destroy(victim, generation); // second one finds a recycled or dead slot
        world.commands.addComponent(victim, RB); // dead by then
        expect(world.commands.playback()).toBe(3);
        expect(world.isAlive(victim, generation)).toBe(false);
        expect(world.query(T2 | RB).length).toBe(1);
    });

    it("grows once and then records and plays back without new buffers", () => {
        const world = new ECSWorld(256);
        const ids: number[] = [];
        for (let i = 0; i < 200; i++) ids.push(world.createEntity(T2));
        for (const id of ids) world.commands.addComponent(id, RB);
        world.commands.playback();
        expect(world.count(T2 | RB)).toBe(200);
        for (const id of ids) world.commands.removeComponent(id, RB);
        expect(world.commands.pending).toBe(200);
        world.commands.clear();
        expect(world.commands.pending).toBe(0);
        expect(world.count(T2 | RB)).toBe(200);
    });
});
