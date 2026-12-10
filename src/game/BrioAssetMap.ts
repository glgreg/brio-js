import { BrioAssetIdTable } from "../ecs/BrioAssetIdTable";

/**
 * `Map` of assets keyed by name that also indexes each entry by its id in `BrioAssetIdTable.shared`, so the render
 * path resolves the asset of an object with an array read (`byId(object.meshId)`) instead of a string lookup.
 *
 * It behaves as a plain `Map<string, T>` for every reader and writer: `set`, `delete` and `clear` keep the id index
 * in step.
 *
 * @example
 * ```ts
 * const meshes = new BrioAssetMap<BrioMesh>();
 * meshes.set("mesh_crate", crateMesh);
 * meshes.byId(BrioAssetIdTable.shared.idOf("mesh_crate")); // crateMesh
 * ```
 */
export class BrioAssetMap<T> extends Map<string, T> {
    readonly #byId: (T | undefined)[] = [];

    /**
     * Creates the map, optionally filled with `entries`.
     *
     * @param entries Initial name and asset pairs
     */
    constructor(entries?: Iterable<readonly [string, T]>) {
        // `Map`'s own constructor would call `set` before the id index exists, so entries are added afterwards
        super();
        if (entries) for (const [name, asset] of entries) this.set(name, asset);
    }

    /**
     * Returns the asset registered under the name that `id` stands for.
     *
     * @param id Asset id from `BrioAssetIdTable.shared` (`0` means none)
     * @returns The asset, or `undefined` when `id` is `0` or no asset has that name
     */
    public byId(id: number): T | undefined {
        return id === 0 ? undefined : this.#byId[id];
    }

    /**
     * Registers `asset` under `name` and indexes it by the name's id (interned in `BrioAssetIdTable.shared`).
     *
     * @param name Asset name
     * @param asset The asset
     * @returns This map
     */
    public override set(name: string, asset: T): this {
        super.set(name, asset);
        this.#byId[BrioAssetIdTable.shared.intern(name)] = asset;
        return this;
    }

    /**
     * Removes the asset registered under `name` from the map and from the id index.
     *
     * @param name Asset name
     * @returns `true` when an asset was removed
     */
    public override delete(name: string): boolean {
        const removed = super.delete(name);
        if (removed) {
            const id = BrioAssetIdTable.shared.idOf(name);
            if (id !== 0) this.#byId[id] = undefined;
        }
        return removed;
    }

    /** Removes every asset and empties the id index. */
    public override clear(): void {
        super.clear();
        this.#byId.length = 0;
    }
}
