import { describe, expect, it } from "vitest";
import { BrioRandom } from "../../src/math/BrioRandom";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { collectPairs, GridBuckets, SpatialKeys } from "../../src/physics/GridBuckets";
import { SpatialHash2D } from "../../src/physics/SpatialHash2D";
import { SpatialHash3D } from "../../src/physics/SpatialHash3D";
import { must } from "../helpers/fake";

/** The grids before cell reuse: string keys, fresh buckets and a fresh pair list on every call. */
function referencePairs2D(
    objects: BrioObject2D[],
    cellSize: number,
): [BrioObject2D, BrioObject2D][] {
    const inv = 1 / Math.max(1, cellSize);
    const cells = new Map<string, BrioObject2D[]>();
    const indices = new Map<BrioObject2D, number>();
    for (const o of objects) {
        if (!o.collision || !o.collision.enabled) continue;
        if (!indices.has(o)) indices.set(o, indices.size);
        const minX = o.transform.position.x + o.collision.pos.x;
        const minY = o.transform.position.y + o.collision.pos.y;
        for (
            let cx = Math.floor(minX * inv);
            cx <= Math.floor((minX + o.collision.size.x) * inv);
            cx++
        ) {
            for (
                let cy = Math.floor(minY * inv);
                cy <= Math.floor((minY + o.collision.size.y) * inv);
                cy++
            ) {
                const key = `${cx},${cy}`;
                if (!cells.has(key)) cells.set(key, []);
                must(cells.get(key)).push(o);
            }
        }
    }
    return referenceCollect(cells, indices);
}

function referencePairs3D(
    objects: BrioObject3D[],
    cellSize: number,
): [BrioObject3D, BrioObject3D][] {
    const inv = 1 / Math.max(1e-3, cellSize);
    const cells = new Map<string, BrioObject3D[]>();
    const indices = new Map<BrioObject3D, number>();
    for (const o of objects) {
        if (!o.collision || !o.collision.enabled) continue;
        if (!indices.has(o)) indices.set(o, indices.size);
        const c = o.collision;
        const p = o.transform.position;
        const sx = c.size.x;
        const sy = c.shape === "sphere" ? sx : c.size.y;
        const sz = c.shape === "sphere" ? sx : c.size.z;
        const min = [p.x + c.pos.x, p.y + c.pos.y, p.z + c.pos.z];
        for (let cx = Math.floor(min[0] * inv); cx <= Math.floor((min[0] + sx) * inv); cx++) {
            for (let cy = Math.floor(min[1] * inv); cy <= Math.floor((min[1] + sy) * inv); cy++) {
                for (
                    let cz = Math.floor(min[2] * inv);
                    cz <= Math.floor((min[2] + sz) * inv);
                    cz++
                ) {
                    const key = `${cx},${cy},${cz}`;
                    if (!cells.has(key)) cells.set(key, []);
                    must(cells.get(key)).push(o);
                }
            }
        }
    }
    return referenceCollect(cells, indices);
}

function referenceCollect<T>(cells: Map<string, T[]>, indices: Map<T, number>): [T, T][] {
    const seen = new Set<number>();
    const count = indices.size;
    const pairs: [T, T][] = [];
    for (const bucket of cells.values()) {
        for (let i = 0; i < bucket.length; i++) {
            for (let j = i + 1; j < bucket.length; j++) {
                const ia = must(indices.get(bucket[i]));
                const ib = must(indices.get(bucket[j]));
                const key = ia < ib ? ia * count + ib : ib * count + ia;
                if (bucket[i] === bucket[j] || seen.has(key)) continue;
                seen.add(key);
                pairs.push([bucket[i], bucket[j]]);
            }
        }
    }
    return pairs;
}

function scene2D(random: BrioRandom, count: number, spread: number, origin = 0): BrioObject2D[] {
    const objects: BrioObject2D[] = [];
    for (let i = 0; i < count; i++) {
        const o = new BrioObject2D(`o${i % 4}`, "", 1);
        o.transform.position = {
            x: origin + random.float(-spread, spread),
            y: origin + random.float(-spread, spread),
        };
        o.addCollisionMask("rectangle", "solid", 0, 0, random.float(4, 200), random.float(4, 200));
        if (i % 7 === 0) must(o.collision).enabled = false;
        objects.push(o);
    }
    return objects;
}

function scene3D(random: BrioRandom, count: number, spread: number, origin = 0): BrioObject3D[] {
    const objects: BrioObject3D[] = [];
    for (let i = 0; i < count; i++) {
        const o = new BrioObject3D(`b${i % 4}`);
        o.transform.position = {
            x: origin + random.float(-spread, spread),
            y: origin + random.float(-spread, spread),
            z: origin + random.float(-spread, spread),
        };
        const size = random.float(1, 70);
        o.addCollider3D(
            i % 3 === 0 ? "sphere" : "box",
            "solid",
            { x: 0, y: 0, z: 0 },
            { x: size, y: random.float(1, 70), z: random.float(1, 70) },
        );
        objects.push(o);
    }
    return objects;
}

describe("SpatialKeys", () => {
    it("packs cells into distinct small integers inside the range and strings outside it", () => {
        const seen = new Set<number | string>();
        for (const cx of [-16384, -16383, -1, 0, 1, 16382, 16383]) {
            for (const cy of [-16384, -1, 0, 1, 16383]) {
                const key = SpatialKeys.cell2D(cx, cy);
                expect(typeof key).toBe("number");
                expect(key).toBeGreaterThanOrEqual(0);
                expect(key).toBeLessThan(2 ** 30);
                seen.add(key);
            }
        }
        expect(seen.size).toBe(35);
        expect(SpatialKeys.cell2D(16384, 0)).toBe("16384,0");
        expect(SpatialKeys.cell2D(0, -16385)).toBe("0,-16385");

        const seen3D = new Set<number | string>();
        for (const cx of [-512, 0, 511]) {
            for (const cy of [-512, 0, 511]) {
                for (const cz of [-512, -1, 0, 511]) {
                    const key = SpatialKeys.cell3D(cx, cy, cz);
                    expect(typeof key).toBe("number");
                    expect(key).toBeLessThan(2 ** 30);
                    seen3D.add(key);
                }
            }
        }
        expect(seen3D.size).toBe(36);
        expect(SpatialKeys.cell3D(512, 0, 0)).toBe("512,0,0");
        expect(SpatialKeys.cell3D(0, 0, -513)).toBe("0,0,-513");
    });
});

describe("GridBuckets", () => {
    it("lists used cells in first-use order and empties them on reset, keeping their arrays", () => {
        const grid = new GridBuckets<string>();
        grid.add(5, "a");
        grid.add("far", "b");
        grid.add(5, "c");
        expect(grid.activeCount).toBe(2);
        expect(grid.active(0).items.slice(0, grid.active(0).count)).toEqual(["a", "c"]);
        expect(grid.active(1).count).toBe(1);
        expect(grid.get(5)?.count).toBe(2);
        expect(grid.get(6)).toBeUndefined();

        const items = must(grid.get(5)).items;
        grid.reset();
        expect(grid.activeCount).toBe(0);
        expect(grid.get(5)).toBeUndefined();
        // Slots are cleared, so the grid does not keep removed objects alive
        expect(items[0]).toBeUndefined();
        expect(items[1]).toBeUndefined();

        grid.add(5, "d");
        expect(must(grid.get(5)).items).toBe(items);
        expect(grid.active(0).items).toBe(items);
    });

    it("drops cells left behind once they outnumber the used ones", () => {
        const grid = new GridBuckets<number>();
        for (let i = 0; i < 200; i++) grid.add(i, i);
        grid.reset();
        expect(grid.cellCount).toBe(200);
        grid.add(1000, 1);
        grid.reset();
        expect(grid.cellCount).toBe(0);
        grid.add(1000, 1);
        expect(grid.activeCount).toBe(1);
        expect(grid.get(1000)?.items[0]).toBe(1);
    });

    it("collectPairs reuses the tuples of `out` and truncates it", () => {
        const grid = new GridBuckets<string>();
        const indices = new Map([
            ["a", 0],
            ["b", 1],
            ["c", 2],
        ]);
        grid.add(0, "a");
        grid.add(0, "b");
        grid.add(0, "c");
        const out: [string, string][] = [];
        collectPairs(grid, indices, new Set(), out);
        expect(out).toEqual([
            ["a", "b"],
            ["a", "c"],
            ["b", "c"],
        ]);
        const first = out[0];
        grid.reset();
        grid.add(0, "c");
        grid.add(0, "a");
        collectPairs(grid, indices, new Set(), out);
        expect(out).toEqual([["c", "a"]]);
        expect(out[0]).toBe(first);
    });
});

describe("spatial grids with reused cells", () => {
    it("SpatialHash2D returns the same pairs, in the same order, as fresh string-keyed cells", () => {
        const random = new BrioRandom(7);
        const grid = new SpatialHash2D(64);
        const scratch: [BrioObject2D, BrioObject2D][] = [];
        // Several frames on the same grid, one of them far away (string keys), with moving objects
        const scenes = [
            scene2D(random, 120, 600),
            scene2D(random, 60, 1500, -500),
            scene2D(random, 40, 400, 64 * 16384 - 200),
            scene2D(random, 150, 300),
        ];
        for (const objects of scenes) {
            for (let frame = 0; frame < 3; frame++) {
                for (const o of objects) o.transform.position.x += random.float(-30, 30);
                const expected = referencePairs2D(objects, 64);
                expect(grid.getPotentialPairs(objects)).toEqual(expected);
                expect(grid.getPotentialPairs(objects, scratch)).toEqual(expected);
            }
        }
    });

    it("SpatialHash2D.getPotentialPairs fills `out` in place", () => {
        const grid = new SpatialHash2D(64);
        const a = new BrioObject2D("a", "", 1);
        a.addCollisionMask("rectangle", "solid", 0, 0, 32, 32);
        const b = new BrioObject2D("b", "", 1);
        b.addCollisionMask("rectangle", "solid", 0, 0, 32, 32);
        const out: [BrioObject2D, BrioObject2D][] = [];
        expect(grid.getPotentialPairs([a, b], out)).toBe(out);
        const tuple = out[0];
        expect(grid.getPotentialPairs([b, a], out)).toEqual([[b, a]]);
        expect(out[0]).toBe(tuple);
        b.transform.position = { x: 500, y: 0 };
        expect(grid.getPotentialPairs([a, b], out)).toEqual([]);
    });

    it("SpatialHash2D.queryNear dedupes without allocating a set and fills `out`", () => {
        const grid = new SpatialHash2D(16);
        const player = new BrioObject2D("p", "", 1);
        player.addCollisionMask("rectangle", "solid", 0, 0, 40, 40);
        const big = new BrioObject2D("big", "", 1);
        big.addCollisionMask("rectangle", "solid", 0, 0, 64, 64);
        const small = new BrioObject2D("small", "", 1);
        small.transform.position = { x: 20, y: 20 };
        small.addCollisionMask("rectangle", "solid", 0, 0, 4, 4);
        const away = new BrioObject2D("away", "", 1);
        away.transform.position = { x: 300, y: 300 };
        away.addCollisionMask("rectangle", "solid", 0, 0, 4, 4);
        for (const o of [player, big, small, away]) grid.insert(o);

        expect(grid.queryNear(player)).toEqual([big, small]);
        const out: BrioObject2D[] = [away, away, away];
        expect(grid.queryNear(player, out)).toBe(out);
        expect(out).toEqual([big, small]);
        expect(grid.queryNear(away, out)).toEqual([]);
        grid.clear();
        expect(grid.queryNear(player)).toEqual([]);
    });

    it("SpatialHash3D returns the same pairs, in the same order, as fresh string-keyed cells", () => {
        const random = new BrioRandom(11);
        const grid = new SpatialHash3D(32);
        const scratch: [BrioObject3D, BrioObject3D][] = [];
        const scenes = [
            scene3D(random, 80, 200),
            scene3D(random, 40, 300, 32 * 512 - 100),
            scene3D(random, 100, 120),
        ];
        for (const objects of scenes) {
            for (let frame = 0; frame < 3; frame++) {
                for (const o of objects) o.transform.position.z += random.float(-10, 10);
                const expected = referencePairs3D(objects, 32);
                expect(grid.getPotentialPairs(objects)).toEqual(expected);
                expect(grid.getPotentialPairs(objects, scratch)).toEqual(expected);
            }
        }
    });
});
