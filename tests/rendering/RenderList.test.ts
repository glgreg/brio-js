import { describe, it, expect } from "vitest";
import { packStateKey, RenderList, type RenderItem } from "../../src/rendering/gpu/RenderList";

interface Item extends RenderItem {
    name: string;
}

function create(): Item {
    return { stateKey: 0, depth: 0, name: "" };
}

function queue(
    list: RenderList<Item>,
    name: string,
    program: number,
    material: number,
    depth: number,
    transparent = false,
): Item {
    const item = list.next();
    item.name = name;
    item.stateKey = packStateKey(program, material);
    item.depth = depth;
    list.push(item, transparent);
    return item;
}

function names(items: readonly Item[], count: number): string[] {
    return items.slice(0, count).map((item) => item.name);
}

describe("packStateKey", () => {
    it("orders by program, then material, with exact integers", () => {
        expect(packStateKey(1, 0)).toBeGreaterThan(packStateKey(0, 2 ** 40 - 1));
        expect(packStateKey(3, 7)).toBeLessThan(packStateKey(3, 8));
        expect(Number.isSafeInteger(packStateKey(4095, 2 ** 40 - 1))).toBe(true);
        // Out-of-range parts saturate instead of overflowing into the other field
        expect(packStateKey(5000, 2)).toBe(packStateKey(4095, 2));
        expect(packStateKey(2, 2 ** 41)).toBe(packStateKey(2, 2 ** 40 - 1));
        expect(packStateKey(-1, -1)).toBe(0);
    });
});

describe("RenderList", () => {
    it("sorts opaque items by state then front-to-back, and transparent items back-to-front", () => {
        const list = new RenderList(create);
        list.reset();
        queue(list, "far-b", 1, 2, 9);
        queue(list, "glass-near", 0, 1, 2, true);
        queue(list, "near-b", 1, 2, 3);
        queue(list, "a", 0, 5, 50);
        queue(list, "glass-far", 0, 1, 8, true);
        queue(list, "near-a-mat1", 1, 1, 4);
        list.sort();

        expect(names(list.opaque, list.opaqueCount)).toEqual([
            "a",
            "near-a-mat1",
            "near-b",
            "far-b",
        ]);
        expect(names(list.transparent, list.transparentCount)).toEqual(["glass-far", "glass-near"]);
    });

    it("keeps submission order for equal keys", () => {
        const list = new RenderList(create);
        list.reset();
        for (let i = 0; i < 40; i++) queue(list, `item${i}`, i % 2, 0, 1);
        list.sort();
        const sorted = names(list.opaque, list.opaqueCount);
        expect(sorted.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => `item${i * 2}`));
        expect(sorted.slice(20)).toEqual(Array.from({ length: 20 }, (_, i) => `item${i * 2 + 1}`));
    });

    it("reuses pooled items across passes and grows only past the largest pass", () => {
        let created = 0;
        const list = new RenderList(() => {
            created++;
            return create();
        });
        list.reset();
        const first = queue(list, "a", 0, 0, 1);
        queue(list, "b", 0, 0, 2, true);
        expect(created).toBe(2);

        list.reset();
        expect(list.opaqueCount).toBe(0);
        expect(list.transparentCount).toBe(0);
        expect(queue(list, "c", 0, 0, 1)).toBe(first);
        queue(list, "d", 0, 0, 1);
        queue(list, "e", 0, 0, 1);
        expect(created).toBe(3);
        expect(list.capacity).toBe(3);

        // An item taken and not pushed is handed out again
        list.reset();
        const taken = list.next();
        expect(list.next()).toBe(taken);
    });
});
