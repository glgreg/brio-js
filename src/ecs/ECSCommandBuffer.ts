import type { ECSWorld } from "./ECSWorld";

const OP_CREATE = 0;
const OP_DESTROY = 1;
const OP_ADD = 2;
const OP_REMOVE = 3;

/**
 * Queue of structural changes (create, destroy, add and remove components) recorded while code iterates the world,
 * and applied later in one `playback()`, so iteration never sees a slot change under it.
 *
 * `create()` returns a placeholder id (negative) that later commands of the same buffer may target; playback maps
 * it to the real entity id. Commands live in typed arrays that grow by doubling, so recording and playback allocate
 * nothing once the queue has reached its largest size.
 *
 * @example
 * ```ts
 * const scratch: number[] = [];
 * for (const id of world.query(ComponentMask.RIGIDBODY, scratch)) {
 *     if (outOfBounds(id)) world.commands.destroy(id);
 * }
 * world.commands.playback(); // the game does this after each system phase
 * ```
 */
export class ECSCommandBuffer {
    readonly #world: ECSWorld;
    #ops: Uint8Array = new Uint8Array(16);
    #targets: Int32Array = new Int32Array(16);
    #values: Uint32Array = new Uint32Array(16);
    #generations: Float64Array = new Float64Array(16);
    #count: number = 0;
    #creates: number = 0;
    #created: Int32Array = new Int32Array(16);

    /**
     * @param world World the commands apply to
     */
    constructor(world: ECSWorld) {
        this.#world = world;
    }

    /** Number of commands waiting for `playback()`. */
    public get pending(): number {
        return this.#count;
    }

    /**
     * Queues the creation of an entity.
     *
     * @param mask Initial `ComponentMask` bits
     * @returns Placeholder id (negative), valid as a target of later commands in this buffer until `playback()`
     */
    public create(mask: number = 0): number {
        const placeholder = -(this.#creates + 1);
        this.#creates++;
        this.#push(OP_CREATE, placeholder, mask, -1);
        return placeholder;
    }

    /**
     * Queues the destruction of `entityId`. With `generation`, playback skips the command when the slot was
     * recycled in the meantime.
     *
     * @param entityId Entity id or placeholder from `create()`
     * @param generation Generation captured with `world.generationOf(entityId)`
     */
    public destroy(entityId: number, generation?: number): void {
        this.#push(OP_DESTROY, entityId, 0, generation ?? -1);
    }

    /**
     * Queues `world.addComponent(entityId, mask)`.
     *
     * @param entityId Entity id or placeholder from `create()`
     * @param mask `ComponentMask` bits to add
     */
    public addComponent(entityId: number, mask: number): void {
        this.#push(OP_ADD, entityId, mask, -1);
    }

    /**
     * Queues `world.removeComponent(entityId, mask)`.
     *
     * @param entityId Entity id or placeholder from `create()`
     * @param mask `ComponentMask` bits to remove
     */
    public removeComponent(entityId: number, mask: number): void {
        this.#push(OP_REMOVE, entityId, mask, -1);
    }

    /**
     * Applies every queued command in recording order and empties the queue. Commands that target a dead entity, a
     * recycled slot (destroy with a generation) or an unknown placeholder are skipped.
     *
     * @returns Number of commands applied
     */
    public playback(): number {
        const world = this.#world;
        if (this.#created.length < this.#creates) this.#created = new Int32Array(this.#creates * 2);
        const created = this.#created;
        let applied = 0;
        for (let i = 0; i < this.#count; i++) {
            const op = this.#ops[i];
            let target = this.#targets[i];
            if (op === OP_CREATE) {
                created[-target - 1] = world.createEntity(this.#values[i]);
                applied++;
                continue;
            }
            if (target < 0) {
                const index = -target - 1;
                if (index >= this.#creates) continue;
                target = created[index];
            }
            if (op === OP_DESTROY) {
                const generation = this.#generations[i];
                if (generation >= 0 && !world.isAlive(target, generation)) continue;
                if (world.destroyEntity(target)) applied++;
            } else if (world.isAlive(target)) {
                if (op === OP_ADD) world.addComponent(target, this.#values[i]);
                else world.removeComponent(target, this.#values[i]);
                applied++;
            }
        }
        this.#count = 0;
        this.#creates = 0;
        return applied;
    }

    /** Drops every queued command without applying it. */
    public clear(): void {
        this.#count = 0;
        this.#creates = 0;
    }

    #push(op: number, target: number, value: number, generation: number): void {
        if (this.#count === this.#ops.length) this.#grow();
        const i = this.#count++;
        this.#ops[i] = op;
        this.#targets[i] = target;
        this.#values[i] = value;
        this.#generations[i] = generation;
    }

    #grow(): void {
        const size = this.#ops.length * 2;
        const ops = new Uint8Array(size);
        ops.set(this.#ops);
        this.#ops = ops;
        const targets = new Int32Array(size);
        targets.set(this.#targets);
        this.#targets = targets;
        const values = new Uint32Array(size);
        values.set(this.#values);
        this.#values = values;
        const generations = new Float64Array(size);
        generations.set(this.#generations);
        this.#generations = generations;
    }
}
