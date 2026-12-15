import { describe, it, expect } from "vitest";
import { ECSWorld } from "../../src/ecs/ECSWorld";
import { ComponentMask } from "../../src/ecs/ComponentStorage";
import { BrioTransform3D } from "../../src/objects/BrioTransform3D";
import { Matrix4 } from "../../src/math/index";
import { must } from "../helpers/fake";

/** Binds `transform` to a fresh 3D slot of `world` and returns the slot. */
function bind(world: ECSWorld, transform: BrioTransform3D): number {
    const id = world.createEntity(ComponentMask.TRANSFORM_3D);
    transform.bindECS(world.storage, id);
    return id;
}

/** World matrix of a three-level chain computed with matrices only, as the reference. */
function expectedChainWorld(nodes: BrioTransform3D[]): Float32Array {
    const out = Matrix4.create();
    Matrix4.identity(out);
    for (const node of nodes) Matrix4.multiply(out, out, node.localMatrix);
    return out;
}

describe("TransformHierarchy3D (WP-08)", () => {
    it("orders parents before children whatever order their slots were bound in", () => {
        const world = new ECSWorld(8);
        const root = new BrioTransform3D({ x: 1, y: 0, z: 0 });
        const mid = new BrioTransform3D({ x: 0, y: 2, z: 0 });
        const leaf = new BrioTransform3D({ x: 0, y: 0, z: 3 });
        root.addChild(mid);
        mid.addChild(leaf);
        // Leaf gets the lowest slot, root the highest
        const leafId = bind(world, leaf);
        const midId = bind(world, mid);
        const rootId = bind(world, root);
        const storage = world.storage;
        const hierarchy = must(storage.hierarchy3D);

        expect(storage.parent3D[leafId]).toBe(midId);
        expect(storage.parent3D[midId]).toBe(rootId);
        expect(storage.parent3D[rootId]).toBe(-1);
        expect(Array.from(hierarchy.order)).toEqual([rootId, midId, leafId]);
    });

    it("computes every world matrix into storage.worldMatrix3D in one pass", () => {
        const world = new ECSWorld(8);
        const root = new BrioTransform3D({ x: 1, y: 0, z: 0 });
        const mid = new BrioTransform3D({ x: 0, y: 2, z: 0 }, undefined, { x: 0, y: 0, z: 0.5 });
        const leaf = new BrioTransform3D({ x: 0, y: 0, z: 3 });
        root.addChild(mid);
        mid.addChild(leaf);
        const leafId = bind(world, leaf);
        bind(world, mid);
        bind(world, root);
        root.rotation.y = 0.3;

        must(world.storage.hierarchy3D).update();
        const row = world.storage.worldMatrix3D.subarray(leafId * 16, leafId * 16 + 16);
        const expected = expectedChainWorld([root, mid, leaf]);
        for (let i = 0; i < 16; i++) expect(row[i]).toBeCloseTo(expected[i], 5);
        // The getter returns a view of the same row, not a copy
        expect(leaf.worldMatrix.buffer).toBe(world.storage.worldMatrix3D.buffer);
        expect(leaf.worldMatrix.byteOffset).toBe(row.byteOffset);
        must(world.storage.hierarchy3D).close();
    });

    it("keeps worldMatrix exact between passes, including direct writes into an ancestor's slot", () => {
        const world = new ECSWorld(8);
        const root = new BrioTransform3D();
        const child = new BrioTransform3D({ x: 0, y: 1, z: 0 });
        root.addChild(child);
        const rootId = bind(world, root);
        bind(world, child);
        const hierarchy = must(world.storage.hierarchy3D);
        hierarchy.update();
        hierarchy.close();

        // A write through the setter, read before any pass
        root.position.x = 5;
        expect(child.worldMatrix[12]).toBeCloseTo(5);
        // A direct write into the root's slot (position x at offset 0), read before any pass
        world.storage.transform3D[world.storage.getTransform3DOffset(rootId)] = 7;
        expect(child.worldMatrix[12]).toBeCloseTo(7);
        // And the pass sees it too
        world.storage.transform3D[world.storage.getTransform3DOffset(rootId)] = 9;
        hierarchy.update();
        expect(child.frameWorldMatrix[12]).toBeCloseTo(9);
        hierarchy.close();
    });

    it("serves the pass matrix only while its frame is open", () => {
        const world = new ECSWorld(4);
        const t = new BrioTransform3D();
        bind(world, t);
        const hierarchy = must(world.storage.hierarchy3D);
        hierarchy.update();
        expect(hierarchy.open).toBe(true);
        expect(t.frameWorldMatrix[12]).toBe(0);
        hierarchy.close();
        t.position.x = 4;
        // Closed: falls back to the checked getter, which sees the write
        expect(t.frameWorldMatrix[12]).toBeCloseTo(4);
    });

    it("updates parent links on addChild, removeChild and unbind", () => {
        const world = new ECSWorld(8);
        const a = new BrioTransform3D();
        const b = new BrioTransform3D();
        const aId = bind(world, a);
        const bId = bind(world, b);
        const storage = world.storage;
        a.addChild(b);
        expect(storage.parent3D[bId]).toBe(aId);
        expect(Array.from(must(storage.hierarchy3D).order)).toEqual([aId, bId]);
        a.removeChild(b);
        expect(storage.parent3D[bId]).toBe(-1);

        b.parent = a;
        a.unbindECS();
        expect(storage.parent3D[bId]).toBe(-1);
        expect(must(storage.hierarchy3D).has(aId)).toBe(false);
        expect(must(storage.hierarchy3D).count).toBe(1);
        // The unbound parent still drives the bound child through the lazy path
        a.position.z = 2;
        expect(b.worldMatrix[14]).toBeCloseTo(2);
        must(storage.hierarchy3D).update();
        expect(b.frameWorldMatrix[14]).toBeCloseTo(2);
        must(storage.hierarchy3D).close();
    });

    it("keeps the world matrix value after unbinding, in an array of its own", () => {
        const world = new ECSWorld(4);
        const t = new BrioTransform3D({ x: 3, y: 0, z: 0 });
        const id = bind(world, t);
        expect(t.worldMatrix[12]).toBeCloseTo(3);
        t.unbindECS();
        const m = t.worldMatrix;
        expect(m[12]).toBeCloseTo(3);
        expect(m.buffer).not.toBe(world.storage.worldMatrix3D.buffer);
        // The slot can be reused by another transform without touching the first
        const other = new BrioTransform3D({ x: 8, y: 0, z: 0 });
        other.bindECS(world.storage, id);
        expect(other.worldMatrix[12]).toBeCloseTo(8);
        expect(t.worldMatrix[12]).toBeCloseTo(3);
    });

    it("allocates no hierarchy arrays in a 2D-only storage", () => {
        const world = new ECSWorld(4, false, { transform2D: true, transform3D: false });
        expect(world.storage.hierarchy3D).toBeUndefined();
        expect(world.storage.parent3D.length).toBe(0);
        expect(world.storage.worldMatrix3D.length).toBe(0);
    });
});
