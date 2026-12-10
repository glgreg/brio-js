/**
 * A bound 3D transform as seen by its storage's hierarchy pass.
 *
 * @internal
 */
export interface TransformNode3D {
    /**
     * Brings the node's world matrix up to date, reading the parent's matrix of the same pass when the parent took
     * part in it. Called parents first.
     *
     * @param stamp Number of the running pass
     */
    updateWorldInPass(stamp: number): void;
}

/**
 * Update order of the 3D transforms bound to one `ComponentStorage` (package WP-08). Parents come before their
 * children, so one pass over `order` computes every world matrix into `storage.worldMatrix3D` without recursion.
 * The order is rebuilt only when the hierarchy changes: a transform binds, unbinds, or gains or loses a parent.
 *
 * The pass runs at the start of every frame drawn by `BrioGame`. Between passes, `transform.worldMatrix` stays lazy
 * and exact, so code that moves an object and reads its world position in the same update sees the new value.
 *
 * @internal
 */
export class TransformHierarchy3D {
    readonly #parent: Int32Array;
    readonly #nodes: (TransformNode3D | undefined)[];
    readonly #order: Int32Array;
    readonly #depth: Int32Array;
    readonly #depthCount: Int32Array;
    #count: number = 0;
    /** One past the highest attached entity id, so rebuilds skip slots never used. */
    #limit: number = 0;
    #orderDirty: boolean = false;
    #stamp: number = 0;
    #open: boolean = false;

    /**
     * @param parent Parent entity of each slot, `-1` for none (`storage.parent3D`)
     */
    constructor(parent: Int32Array) {
        const capacity = parent.length;
        this.#parent = parent;
        this.#nodes = new Array<TransformNode3D | undefined>(capacity).fill(undefined);
        this.#order = new Int32Array(capacity);
        this.#depth = new Int32Array(capacity);
        this.#depthCount = new Int32Array(capacity + 1);
    }

    /** Number of the latest pass. */
    public get stamp(): number {
        return this.#stamp;
    }

    /** Whether the frame of the latest pass is still being drawn (between `update()` and `close()`). */
    public get open(): boolean {
        return this.#open;
    }

    /** Number of attached transforms. */
    public get count(): number {
        return this.#count;
    }

    /** Attached entities in update order, parents first (rebuilt by `update()` when stale). */
    public get order(): Int32Array {
        if (this.#orderDirty) this.#rebuildOrder();
        return this.#order.subarray(0, this.#count);
    }

    /** Registers the transform bound to `entityId`. */
    public attach(entityId: number, node: TransformNode3D): void {
        if (this.#nodes[entityId] === undefined) this.#count++;
        this.#nodes[entityId] = node;
        if (entityId >= this.#limit) this.#limit = entityId + 1;
        this.#orderDirty = true;
    }

    /** Forgets the transform bound to `entityId` and clears its parent link. */
    public detach(entityId: number): void {
        if (this.#nodes[entityId] === undefined) return;
        this.#nodes[entityId] = undefined;
        this.#parent[entityId] = -1;
        this.#count--;
        this.#orderDirty = true;
    }

    /** Whether a transform is attached at `entityId`. */
    public has(entityId: number): boolean {
        return this.#nodes[entityId] !== undefined;
    }

    /** Sets the parent entity of `entityId` (`-1` for none) and marks the order stale when it changed. */
    public setParent(entityId: number, parentEntityId: number): void {
        if (this.#parent[entityId] === parentEntityId) return;
        this.#parent[entityId] = parentEntityId;
        this.#orderDirty = true;
    }

    /**
     * Computes the world matrix of every attached transform, parents first, and opens the frame: until `close()`,
     * the renderer reads the matrices of this pass without checking them again.
     */
    public update(): void {
        if (this.#orderDirty) this.#rebuildOrder();
        const stamp = ++this.#stamp;
        const order = this.#order;
        const nodes = this.#nodes;
        for (let i = 0; i < this.#count; i++) {
            (nodes[order[i]] as TransformNode3D).updateWorldInPass(stamp);
        }
        this.#open = true;
    }

    /** Ends the frame opened by `update()`; reads go back to the checked, lazy path. */
    public close(): void {
        this.#open = false;
    }

    /** Sorts attached entities by depth (counting sort), so each parent precedes its children. */
    #rebuildOrder(): void {
        const parent = this.#parent;
        const nodes = this.#nodes;
        const depth = this.#depth;
        const limit = this.#limit;
        let maxDepth = 0;
        let highest = 0;
        for (let e = 0; e < limit; e++) {
            if (nodes[e] === undefined) continue;
            highest = e + 1;
            // A cycle cannot be built through addChild without a self-loop check failing elsewhere; the bound keeps a
            // corrupt link from hanging the loop
            let d = 0;
            let p = parent[e];
            while (p >= 0 && nodes[p] !== undefined && d < limit) {
                d++;
                p = parent[p];
            }
            depth[e] = d;
            if (d > maxDepth) maxDepth = d;
        }
        this.#limit = highest;
        const counts = this.#depthCount;
        counts.fill(0, 0, maxDepth + 2);
        for (let e = 0; e < highest; e++) if (nodes[e] !== undefined) counts[depth[e] + 1]++;
        for (let d = 1; d <= maxDepth + 1; d++) counts[d] += counts[d - 1];
        const order = this.#order;
        for (let e = 0; e < highest; e++) if (nodes[e] !== undefined) order[counts[depth[e]]++] = e;
        this.#orderDirty = false;
    }
}
