import { BrioObject2D } from "../objects/BrioObject2D";
import { collectPairs, GridBuckets, SpatialKeys } from "./GridBuckets";

/**
 * Uniform 2D Spatial Hash Grid for broadphase collision partitioning.
 * Partitions 2D space into cells of `cellSize x cellSize` pixels so narrow-phase intersection tests
 * only run between objects sharing at least one spatial cell, avoiding $O(N^2)$ pair checks.
 *
 * @example
 * ```ts
 * const grid = new SpatialHash2D(128);
 * grid.insert(player);
 * grid.insert(enemy);
 * const candidates = grid.queryNear(player);
 * ```
 */
export class SpatialHash2D {
    readonly #cellSize: number = 0;
    readonly #invCellSize: number = 0;
    /** Cells reused between rebuilds (numeric keys, pooled buckets). */
    readonly #cells = new GridBuckets<BrioObject2D>();
    /** Insertion index of each object since the last `clear()`, used for identity-based pair keys. */
    readonly #indices = new Map<BrioObject2D, number>();
    /** Numeric pair keys already emitted by `getPotentialPairs`; reused between calls. */
    readonly #seenPairs = new Set<number>();
    /** Per-index stamp of the last `queryNear` that returned the object (dedupes without a `Set`). */
    readonly #queryMarks: number[] = [];
    #queryStamp: number = 0;

    /**
     * Creates a new `SpatialHash2D` broadphase structure.
     *
     * @param cellSize Width and height of each spatial cell in pixels (defaults to `128`)
     */
    constructor(cellSize: number = 128) {
        this.#cellSize = Math.max(1, cellSize);
        this.#invCellSize = 1 / this.#cellSize;
    }

    /** Size of each spatial cell in pixels. */
    public get cellSize(): number {
        return this.#cellSize;
    }

    /**
     * Clears all cells in the spatial hash grid.
     *
     * @example
     * ```ts
     * grid.clear();
     * ```
     */
    public clear(): void {
        this.#cells.reset();
        this.#indices.clear();
    }

    /**
     * Inserts a `BrioObject2D` into all spatial cells overlapped by its collider (or transform bounds).
     *
     * @param object Object to insert
     * @example
     * ```ts
     * grid.insert(obj);
     * ```
     */
    public insert(object: BrioObject2D): void {
        if (object.collision && !object.collision.enabled) return;
        if (!this.#indices.has(object)) this.#indices.set(object, this.#indices.size);

        const minX = object.transform.position.x + (object.collision ? object.collision.pos.x : 0);
        const minY = object.transform.position.y + (object.collision ? object.collision.pos.y : 0);
        const width = object.collision ? object.collision.size.x : object.transform.renderSize.x;
        const height = object.collision ? object.collision.size.y : object.transform.renderSize.y;

        const startCellX = Math.floor(minX * this.#invCellSize);
        const endCellX = Math.floor((minX + width) * this.#invCellSize);
        const startCellY = Math.floor(minY * this.#invCellSize);
        const endCellY = Math.floor((minY + height) * this.#invCellSize);

        const cells = this.#cells;
        for (let cx = startCellX; cx <= endCellX; cx++) {
            for (let cy = startCellY; cy <= endCellY; cy++) {
                cells.add(SpatialKeys.cell2D(cx, cy), object);
            }
        }
    }

    /**
     * Queries all unique objects sharing at least one spatial cell with `object` (excluding `object` itself).
     *
     * @param object Query target object
     * @param out Optional destination array, overwritten and truncated, so per-frame queries do not allocate
     * @returns Nearby candidate `BrioObject2D` instances in first-seen order (`out` when given)
     * @example
     * ```ts
     * const nearby = grid.queryNear(player);
     *
     * // per frame, without allocating
     * const scratch: BrioObject2D[] = [];
     * grid.queryNear(player, scratch);
     * ```
     */
    public queryNear(object: BrioObject2D, out: BrioObject2D[] = []): BrioObject2D[] {
        const indices = this.#indices;
        const marks = this.#queryMarks;
        const stamp = ++this.#queryStamp;
        let n = 0;
        const minX = object.transform.position.x + (object.collision ? object.collision.pos.x : 0);
        const minY = object.transform.position.y + (object.collision ? object.collision.pos.y : 0);
        const width = object.collision ? object.collision.size.x : object.transform.renderSize.x;
        const height = object.collision ? object.collision.size.y : object.transform.renderSize.y;

        const startCellX = Math.floor(minX * this.#invCellSize);
        const endCellX = Math.floor((minX + width) * this.#invCellSize);
        const startCellY = Math.floor(minY * this.#invCellSize);
        const endCellY = Math.floor((minY + height) * this.#invCellSize);

        for (let cx = startCellX; cx <= endCellX; cx++) {
            for (let cy = startCellY; cy <= endCellY; cy++) {
                const bucket = this.#cells.get(SpatialKeys.cell2D(cx, cy));
                if (bucket === undefined) continue;
                const items = bucket.items;
                for (let i = 0; i < bucket.count; i++) {
                    const candidate = items[i];
                    if (candidate === undefined || candidate === object) continue;
                    // Every object in a cell went through `insert`, so it has an index
                    const index = indices.get(candidate);
                    if (index === undefined || marks[index] === stamp) continue;
                    marks[index] = stamp;
                    out[n++] = candidate;
                }
            }
        }
        out.length = n;
        return out;
    }

    /**
     * Populates the grid from `objects` and returns all unique candidate collision pairs `[a, b]`.
     * Pairs are deduplicated by object identity, so objects that share a `name` are still paired.
     * The grid is cleared and rebuilt on every call; its cells and buckets are reused, so a rebuild per frame does
     * not allocate once they exist (pass `out` to reuse the pair list too).
     *
     * @param objects Collection of 2D objects to partition
     * @param out Optional destination list: its tuples are overwritten in place and it is truncated to the pair
     * count, so do not keep its tuples across calls
     * @returns Array of unique candidate `[BrioObject2D, BrioObject2D]` pairs (`out` when given)
     * @example
     * ```ts
     * const pairs = grid.getPotentialPairs(sceneObjects);
     *
     * // per frame, without allocating
     * const scratch: [BrioObject2D, BrioObject2D][] = [];
     * const reused = grid.getPotentialPairs(sceneObjects, scratch);
     * for (let i = 0; i < reused.length; i++) BrioCollision.resolveCollision(reused[i][0], reused[i][1]);
     * ```
     */
    public getPotentialPairs(
        objects: Iterable<BrioObject2D>,
        out: [BrioObject2D, BrioObject2D][] = [],
    ): [BrioObject2D, BrioObject2D][] {
        this.clear();
        for (const obj of objects) {
            if (obj.collision && obj.collision.enabled) {
                this.insert(obj);
            }
        }

        return collectPairs(this.#cells, this.#indices, this.#seenPairs, out);
    }
}
