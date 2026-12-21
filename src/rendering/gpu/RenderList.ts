import { sortInPlace } from "../../tools/sort";

/**
 * The part of a queued draw that the list sorts by. Backends extend it with what they need to draw (geometry,
 * material, matrices); the list never reads those fields.
 *
 * @internal
 */
export interface RenderItem {
    /** Packed state key (`packStateKey`): items that share program and material are drawn together. */
    stateKey: number;
    /**
     * Mesh of the item as a number (`0` when the backend does not group by mesh): opaque items of one state key are
     * grouped by it, so a backend can merge consecutive items of one mesh into an instanced draw.
     */
    meshKey: number;
    /** View depth of the item (clip-space `w` of its origin): front-to-back for opaque, back-to-front otherwise. */
    depth: number;
}

/** Program keys stay below this value; the material id fills the low bits. */
const PROGRAM_KEY_LIMIT = 2 ** 12;
/** Material ids stay below this value, so `program * MATERIAL_SPAN + material` is an exact integer. */
const MATERIAL_SPAN = 2 ** 40;

/**
 * Packs the state an opaque item is grouped by into one number: the program first (feature bits and shader
 * variant), then the material. The value stays an exact integer (at most 2^52), so comparing two keys compares
 * program, then material.
 *
 * @internal
 * @param program Program key in `[0, 4096)`
 * @param material Material id in `[0, 2^40)`
 * @returns The packed key
 */
export function packStateKey(program: number, material: number): number {
    const p = program < 0 ? 0 : program >= PROGRAM_KEY_LIMIT ? PROGRAM_KEY_LIMIT - 1 : program;
    const m = material < 0 ? 0 : material >= MATERIAL_SPAN ? MATERIAL_SPAN - 1 : material;
    return p * MATERIAL_SPAN + m;
}

/**
 * Opaque: by state key (fewer program and material changes), then mesh (instancing, fewer vertex array changes),
 * then front-to-back (early depth rejection).
 */
function compareOpaque(a: RenderItem, b: RenderItem): number {
    if (a.stateKey !== b.stateKey) return a.stateKey - b.stateKey;
    return a.meshKey !== b.meshKey ? a.meshKey - b.meshKey : a.depth - b.depth;
}

/** Transparent: back-to-front, so blending composes correctly. */
function compareTransparent(a: RenderItem, b: RenderItem): number {
    return b.depth - a.depth;
}

/**
 * The draws queued for one pass, split into opaque and transparent and sorted without allocating: items come from
 * a pool that only grows when a pass queues more than any earlier one, and the sort is a stable merge sort over a
 * reused buffer, so equal keys keep their submission order. It holds no graphics API state, so every backend can
 * share it (render study section 2; the item pool and the two orders follow three.js `WebGLRenderLists`, MIT, as a
 * design only).
 *
 * @internal
 * @example
 * ```ts
 * const list = new RenderList(() => ({ stateKey: 0, meshKey: 0, depth: 0, mesh: undefined }));
 * list.reset();
 * const item = list.next();
 * item.mesh = mesh;
 * item.stateKey = packStateKey(features, materialId);
 * item.meshKey = meshId;
 * item.depth = clipW;
 * list.push(item, transparent);
 * list.sort();
 * for (let i = 0; i < list.opaqueCount; i++) draw(list.opaque[i]);
 * ```
 */
export class RenderList<T extends RenderItem> {
    readonly #create: () => T;
    readonly #pool: T[] = [];
    #used: number = 0;
    // The lists keep their length and are filled up to the counts: `length = 0` would drop the backing store, so
    // every pass would grow it again with allocations proportional to the item count
    readonly #opaque: T[] = [];
    readonly #transparent: T[] = [];
    #opaqueCount: number = 0;
    #transparentCount: number = 0;
    readonly #scratch: (T | undefined)[] = [];

    /**
     * @param create Creates a pooled item the first time the pool runs out
     */
    public constructor(create: () => T) {
        this.#create = create;
    }

    /** Opaque items, sorted by `sort()`; read the first `opaqueCount`. */
    public get opaque(): readonly T[] {
        return this.#opaque;
    }

    /** Transparent items, sorted by `sort()`; read the first `transparentCount`. */
    public get transparent(): readonly T[] {
        return this.#transparent;
    }

    /** Number of opaque items queued in this pass. */
    public get opaqueCount(): number {
        return this.#opaqueCount;
    }

    /** Number of transparent items queued in this pass. */
    public get transparentCount(): number {
        return this.#transparentCount;
    }

    /** Pooled items, including those of earlier, larger passes. */
    public get capacity(): number {
        return this.#pool.length;
    }

    /** Empties the list for a new pass (pooled items are kept for reuse). */
    public reset(): void {
        this.#used = 0;
        this.#opaqueCount = 0;
        this.#transparentCount = 0;
    }

    /**
     * Takes the next pooled item; fill it and hand it to `push()`. An item taken and not pushed is reused by the next
     * `next()` call.
     *
     * @returns An item whose fields hold the values of an earlier pass
     */
    public next(): T {
        let item = this.#pool[this.#used];
        if (item === undefined) {
            item = this.#create();
            this.#pool.push(item);
        }
        return item;
    }

    /**
     * Queues the item returned by the last `next()` call.
     *
     * @param item The item from `next()`, filled
     * @param transparent Whether it is blended (drawn after the opaque items, back-to-front)
     */
    public push(item: T, transparent: boolean): void {
        this.#used++;
        if (transparent) this.#transparent[this.#transparentCount++] = item;
        else this.#opaque[this.#opaqueCount++] = item;
    }

    /** Sorts both lists: opaque by state key, mesh, then front-to-back; transparent back-to-front. */
    public sort(): void {
        sortInPlace(this.#opaque, this.#opaqueCount, compareOpaque, this.#scratch);
        sortInPlace(this.#transparent, this.#transparentCount, compareTransparent, this.#scratch);
    }
}
