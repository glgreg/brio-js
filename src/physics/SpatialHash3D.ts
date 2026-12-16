import { BrioObject3D } from "../objects/BrioObject3D";
import { collectPairs, GridBuckets, SpatialKeys } from "./GridBuckets";

/**
 * Uniform 3D spatial hash grid for broadphase partitioning of `BrioObject3D` colliders.
 * Avoids $O(N^2)$ pair checks by hashing 3D bounding volumes into uniform cubic cells of
 * `cellSize` world units; it is the 3D counterpart of `SpatialHash2D`.
 *
 * Every cell has the same size and there is no subdivision (it was named `SpatialOctree3D` before, which is kept as
 * a deprecated alias).
 *
 * @example
 * ```ts
 * const grid = new SpatialHash3D(32);
 * const pairs = grid.getPotentialPairs(sceneObjects3D);
 * ```
 */
export class SpatialHash3D {
    readonly #cellSize: number = 0;
    readonly #invCellSize: number = 0;
    /** Cells reused between rebuilds (numeric keys, pooled buckets). */
    readonly #cells = new GridBuckets<BrioObject3D>();
    /** Insertion index of each object since the last `clear()`, used for identity-based pair keys. */
    readonly #indices = new Map<BrioObject3D, number>();
    /** Numeric pair keys already emitted by `getPotentialPairs`; reused between calls. */
    readonly #seenPairs = new Set<number>();

    /**
     * Creates a new `SpatialHash3D` instance.
     *
     * @param cellSize Side length of each 3D spatial cell in world units (defaults to `32`)
     */
    constructor(cellSize: number = 32) {
        this.#cellSize = Math.max(1e-3, cellSize);
        this.#invCellSize = 1 / this.#cellSize;
    }

    /** Side length of each 3D cell in world units. */
    public get cellSize(): number {
        return this.#cellSize;
    }

    /**
     * Clears all 3D spatial cells.
     */
    public clear(): void {
        this.#cells.reset();
        this.#indices.clear();
    }

    /**
     * Inserts a `BrioObject3D` into all 3D spatial cells overlapped by its collider.
     *
     * @param object 3D object to insert
     */
    public insert(object: BrioObject3D): void {
        if (!object.collision || !object.collision.enabled) return;
        if (!this.#indices.has(object)) this.#indices.set(object, this.#indices.size);

        const minX = object.transform.position.x + object.collision.pos.x;
        const minY = object.transform.position.y + object.collision.pos.y;
        const minZ = object.transform.position.z + object.collision.pos.z;

        const sx = object.collision.size.x;
        const sy = object.collision.shape === "sphere" ? sx : object.collision.size.y;
        const sz = object.collision.shape === "sphere" ? sx : object.collision.size.z;

        const x0 = Math.floor(minX * this.#invCellSize);
        const x1 = Math.floor((minX + sx) * this.#invCellSize);
        const y0 = Math.floor(minY * this.#invCellSize);
        const y1 = Math.floor((minY + sy) * this.#invCellSize);
        const z0 = Math.floor(minZ * this.#invCellSize);
        const z1 = Math.floor((minZ + sz) * this.#invCellSize);

        const cells = this.#cells;
        for (let cx = x0; cx <= x1; cx++) {
            for (let cy = y0; cy <= y1; cy++) {
                for (let cz = z0; cz <= z1; cz++) {
                    cells.add(SpatialKeys.cell3D(cx, cy, cz), object);
                }
            }
        }
    }

    /**
     * Partitions `objects` and returns all unique candidate 3D collision pairs `[a, b]`.
     * Pairs are deduplicated by object identity, so objects that share a `name` are still paired.
     * The grid is cleared and rebuilt on every call; its cells and buckets are reused, so a rebuild per frame does
     * not allocate once they exist (pass `out` to reuse the pair list too).
     *
     * @param objects Iterable collection of `BrioObject3D` instances
     * @param out Optional destination list: its tuples are overwritten in place and it is truncated to the pair
     * count, so do not keep its tuples across calls
     * @returns Array of unique candidate `[BrioObject3D, BrioObject3D]` pairs (`out` when given)
     * @example
     * ```ts
     * const scratch: [BrioObject3D, BrioObject3D][] = [];
     * const pairs = octree.getPotentialPairs(sceneObjects3D, scratch);
     * ```
     */
    public getPotentialPairs(
        objects: Iterable<BrioObject3D>,
        out: [BrioObject3D, BrioObject3D][] = [],
    ): [BrioObject3D, BrioObject3D][] {
        this.clear();
        for (const obj of objects) {
            if (obj.collision && obj.collision.enabled) {
                this.insert(obj);
            }
        }

        return collectPairs(this.#cells, this.#indices, this.#seenPairs, out);
    }
}

/**
 * Former name of `SpatialHash3D`, which is a uniform grid and not an octree.
 *
 * @deprecated Use `SpatialHash3D`; this alias will be removed in a later minor version.
 */
export const SpatialOctree3D = SpatialHash3D;
/** @deprecated Use `SpatialHash3D`. */
export type SpatialOctree3D = SpatialHash3D;
