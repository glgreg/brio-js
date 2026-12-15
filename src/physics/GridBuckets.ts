/**
 * One cell of a uniform grid: the objects inserted into it since the last `reset()`, stored in `items[0..count)`.
 *
 * @internal
 */
export interface GridBucket<T> {
    /** Objects of the cell; entries at and past `count` are cleared slots kept for reuse. */
    readonly items: (T | undefined)[];
    /** Number of objects in the cell. */
    count: number;
}

/**
 * Cells of `SpatialHash2D` and `SpatialHash3D`, reused between rebuilds so that a grid rebuilt every frame does
 * not allocate once its cells exist.
 *
 * - Cells are keyed by a packed integer from `SpatialKeys` (a small integer, so the `Map` stores it unboxed); cells
 *   outside the packed range fall back to a `"cx,cy"` string key, which allocates but stays exact.
 * - A bucket keeps its array between rebuilds: `reset()` clears the used slots (so destroyed objects are not kept
 *   alive) and sets `count` to `0` instead of truncating the array, which would drop its backing store.
 * - Buckets that received an object since the last `reset()` are listed in first-use order (`activeCount`,
 *   `active(i)`), the order a freshly cleared `Map` would iterate them in.
 * - Cells no longer used are dropped when they outnumber the used ones by far, so a grid following a moving world
 *   does not grow without bound.
 *
 * @internal
 */
export class GridBuckets<T> {
    readonly #cells = new Map<number | string, GridBucket<T>>();
    readonly #active: GridBucket<T>[] = [];
    #activeCount: number = 0;

    /** Number of cells that received an object since the last `reset()`. */
    public get activeCount(): number {
        return this.#activeCount;
    }

    /** Number of cells kept, used or not (for tests and diagnostics). */
    public get cellCount(): number {
        return this.#cells.size;
    }

    /**
     * The `index`-th cell that received an object since the last `reset()`, in first-use order.
     *
     * @param index Index in `[0, activeCount)`
     * @returns The bucket
     */
    public active(index: number): GridBucket<T> {
        return this.#active[index];
    }

    /**
     * The bucket of `key`, or `undefined` when the cell holds no object.
     *
     * @param key Cell key
     * @returns The bucket, or `undefined`
     */
    public get(key: number | string): GridBucket<T> | undefined {
        const bucket = this.#cells.get(key);
        return bucket !== undefined && bucket.count > 0 ? bucket : undefined;
    }

    /**
     * Adds `object` to the cell `key`.
     *
     * @param key Cell key
     * @param object Object to add
     */
    public add(key: number | string, object: T): void {
        let bucket = this.#cells.get(key);
        if (bucket === undefined) {
            bucket = { items: [], count: 0 };
            this.#cells.set(key, bucket);
        }
        if (bucket.count === 0) this.#active[this.#activeCount++] = bucket;
        bucket.items[bucket.count++] = object;
    }

    /** Empties every cell, keeping the buckets for the next rebuild. */
    public reset(): void {
        const active = this.#active;
        const used = this.#activeCount;
        for (let i = 0; i < used; i++) {
            const bucket = active[i];
            const items = bucket.items;
            for (let j = 0; j < bucket.count; j++) items[j] = undefined;
            bucket.count = 0;
        }
        this.#activeCount = 0;
        // Cells left behind by objects that moved away: forget them once they dominate
        if (this.#cells.size > 64 && this.#cells.size > 4 * used) {
            this.#cells.clear();
            active.length = 0;
        }
    }
}

/** Half range of a cell coordinate packed into a 2D key: `[-16384, 16383]`. */
const HALF_2D = 16384;
/** Half range of a cell coordinate packed into a 3D key: `[-512, 511]`. */
const HALF_3D = 512;

/**
 * Packs cell coordinates into keys below `2^30`, which V8 keeps as small integers (no heap number per lookup), with a
 * string fallback outside that range.
 *
 * @internal
 */
export const SpatialKeys = {
    /**
     * Key of the 2D cell `(cx, cy)`.
     *
     * @param cx Integer cell column
     * @param cy Integer cell row
     * @returns Packed number in `[0, 2^30)`, or `"cx,cy"` outside `[-16384, 16383]` on either axis
     */
    cell2D(cx: number, cy: number): number | string {
        if (cx >= -HALF_2D && cx < HALF_2D && cy >= -HALF_2D && cy < HALF_2D) {
            return (cx + HALF_2D) * (2 * HALF_2D) + (cy + HALF_2D);
        }
        return `${cx},${cy}`;
    },

    /**
     * Key of the 3D cell `(cx, cy, cz)`.
     *
     * @param cx Integer cell index on X
     * @param cy Integer cell index on Y
     * @param cz Integer cell index on Z
     * @returns Packed number in `[0, 2^30)`, or `"cx,cy,cz"` outside `[-512, 511]` on any axis
     */
    cell3D(cx: number, cy: number, cz: number): number | string {
        if (
            cx >= -HALF_3D &&
            cx < HALF_3D &&
            cy >= -HALF_3D &&
            cy < HALF_3D &&
            cz >= -HALF_3D &&
            cz < HALF_3D
        ) {
            return (
                ((cx + HALF_3D) * (2 * HALF_3D) + (cy + HALF_3D)) * (2 * HALF_3D) + (cz + HALF_3D)
            );
        }
        return `${cx},${cy},${cz}`;
    },
};

/**
 * Writes every distinct pair of objects sharing a cell into `out`, in the order of the cells and of insertion inside
 * each cell. Pairs are deduplicated by the identity index of `indices` (objects sharing a name stay distinct), with
 * numeric keys in the reused `seen` set. Tuples already in `out` are overwritten in place and `out` is truncated to
 * the pair count.
 *
 * @internal
 * @param buckets Cells of the grid
 * @param indices Index of each inserted object since the last rebuild
 * @param seen Reused set of emitted pair keys (cleared here)
 * @param out Destination list
 * @returns `out`
 */
export function collectPairs<T>(
    buckets: GridBuckets<T>,
    indices: Map<T, number>,
    seen: Set<number>,
    out: [T, T][],
): [T, T][] {
    const count = indices.size;
    seen.clear();
    let n = 0;
    const cells = buckets.activeCount;
    for (let c = 0; c < cells; c++) {
        const bucket = buckets.active(c);
        const len = bucket.count;
        if (len < 2) continue;
        const items = bucket.items;
        for (let i = 0; i < len; i++) {
            const a = items[i];
            if (a === undefined) continue;
            const ia = indices.get(a);
            if (ia === undefined) continue;
            for (let j = i + 1; j < len; j++) {
                const b = items[j];
                if (b === undefined || a === b) continue;
                const ib = indices.get(b);
                if (ib === undefined) continue;
                const key = ia < ib ? ia * count + ib : ib * count + ia;
                if (seen.has(key)) continue;
                seen.add(key);
                const pair = out[n];
                if (pair !== undefined) {
                    pair[0] = a;
                    pair[1] = b;
                } else {
                    out[n] = [a, b];
                }
                n++;
            }
        }
    }
    out.length = n;
    return out;
}
