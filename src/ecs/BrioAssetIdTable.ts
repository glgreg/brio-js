/**
 * Interns asset names (meshes, materials, sprites) as small integer ids, so per-entity data in the `visual` buffer
 * and the render path work with numbers instead of strings.
 *
 * Id `0` always means "no asset" and belongs to the empty name `""`. Ids are assigned in first-use order and never
 * change or get reused while the table lives, so an id read from a buffer keeps naming the same asset. The engine
 * uses one table for the whole page, `BrioAssetIdTable.shared`, like a symbol table: objects of every game and scene
 * resolve their names through it, and id-indexed asset lookups (`BrioAssetMap.byId`) agree with the ids that objects
 * write into their ECS slots. Ids are stable within one page session only; snapshots that outlive the page carry
 * names, not ids.
 *
 * @example
 * ```ts
 * const ids = new BrioAssetIdTable();
 * const crate = ids.intern("mesh_crate"); // 1
 * ids.intern("mesh_crate"); // 1 again
 * ids.nameOf(crate); // "mesh_crate"
 * ids.idOf("missing"); // 0
 * ```
 */
export class BrioAssetIdTable {
    /** Table shared by every game, scene and object of the page. */
    public static readonly shared: BrioAssetIdTable = new BrioAssetIdTable();

    readonly #ids = new Map<string, number>([["", 0]]);
    readonly #names: string[] = [""];

    /** Number of ids in use, including id `0` for the empty name. */
    public get size(): number {
        return this.#names.length;
    }

    /**
     * Returns the id of `name`, assigning the next free id the first time a name is seen.
     *
     * @param name Asset name (`""` always maps to `0`)
     * @returns Id of `name`
     */
    public intern(name: string): number {
        const known = this.#ids.get(name);
        if (known !== undefined) return known;
        const id = this.#names.length;
        this.#names.push(name);
        this.#ids.set(name, id);
        return id;
    }

    /**
     * Returns the id of `name` without assigning one.
     *
     * @param name Asset name
     * @returns Id of `name`, or `0` when the name was never interned
     */
    public idOf(name: string): number {
        return this.#ids.get(name) ?? 0;
    }

    /**
     * Returns the name that `id` was assigned to.
     *
     * @param id Asset id
     * @returns Interned name, or `""` for `0` and unknown ids
     */
    public nameOf(id: number): string {
        return this.#names[id] ?? "";
    }
}
