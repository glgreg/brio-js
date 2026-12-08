import type { BrioProfiler } from "../debugging/BrioProfiler";
/**
 * Point of the frame where a `BrioSystem` runs. In order, within one `game.step`:
 *
 * 1. `"preFixed"`: before the fixed steps of the frame.
 * 2. `"fixed"`: inside every fixed step, after `onFixedUpdate` callbacks, with the fixed time step.
 * 3. `"update"`: after the `update` callback and the active scene's update.
 * 4. `"postUpdate"`: after collision events, before cameras follow their targets.
 * 5. `"preRender"`: after cameras and interpolation, right before the frame is drawn.
 */
export type BrioSystemPhase = "preFixed" | "fixed" | "update" | "postUpdate" | "preRender";

/** Every phase, in frame order. */
export const SYSTEM_PHASES: readonly BrioSystemPhase[] = [
    "preFixed",
    "fixed",
    "update",
    "postUpdate",
    "preRender",
];

/**
 * A piece of per-frame logic that the game runs at a fixed point of every frame (`phase`), in a fixed order
 * (`order`). Engine systems (animation, physics, particles, audio emitters) use negative orders, so by default a
 * game's own systems run after them in the same phase.
 *
 * @example
 * ```ts
 * game.systems.add({
 *     name: "spin",
 *     phase: "update",
 *     update(dt) {
 *         crate.transform.rotation.y += dt;
 *     },
 * });
 * ```
 */
export interface BrioSystem {
    /** Label shown in errors and debugging tools. */
    readonly name?: string;
    /** Frame point where the system runs. */
    readonly phase: BrioSystemPhase;
    /** Lower runs first within the phase (defaults to `0`); equal orders keep registration order. */
    readonly order?: number;
    /** When `false`, the system is skipped (defaults to `true`). */
    enabled?: boolean;
    /**
     * Runs the system once.
     *
     * @param deltaTime Seconds covered by this call: the fixed time step in `"fixed"`, the frame time otherwise
     */
    update(deltaTime: number): void;
}

interface Entry {
    readonly system: BrioSystem;
    readonly sequence: number;
}

/**
 * Ordered list of the systems of a game (`game.systems`), grouped by phase. Adding or removing a system during a
 * phase takes effect from the next run of that phase.
 */
export class BrioSystemScheduler {
    /**
     * Times each system while set (`game.debugging.stats.enabled`); `undefined` runs them untimed.
     *
     * @internal
     */
    public profiler: BrioProfiler | undefined = undefined;
    readonly #entries: Entry[] = [];
    #sequence: number = 0;
    // One sorted array per phase, replaced (never mutated) when systems change, so a running phase is not disturbed
    #byPhase: Record<BrioSystemPhase, readonly BrioSystem[]> = emptyPhases();
    #dirty: boolean = false;

    /** Every registered system, in registration order. */
    public get list(): readonly BrioSystem[] {
        return this.#entries.map((entry) => entry.system);
    }

    /**
     * Registers `system`. Registering the same system twice has no effect.
     *
     * @param system System to run every frame
     * @returns Function that removes the system
     */
    public add(system: BrioSystem): () => void {
        if (!this.#entries.some((entry) => entry.system === system)) {
            this.#entries.push({ system, sequence: this.#sequence++ });
            this.#dirty = true;
        }
        return () => {
            this.remove(system);
        };
    }

    /**
     * Unregisters `system`.
     *
     * @param system System to remove
     * @returns `true` when the system was registered
     */
    public remove(system: BrioSystem): boolean {
        const at = this.#entries.findIndex((entry) => entry.system === system);
        if (at < 0) return false;
        this.#entries.splice(at, 1);
        this.#dirty = true;
        return true;
    }

    /**
     * Whether any system is registered for `phase`.
     *
     * @param phase Phase to check
     * @returns `true` when at least one system (enabled or not) runs in `phase`
     */
    public has(phase: BrioSystemPhase): boolean {
        return this.#phase(phase).length > 0;
    }

    /**
     * Runs the enabled systems of `phase` in order.
     *
     * @param phase Phase to run
     * @param deltaTime Seconds passed to every system
     * @returns `true` when at least one system ran
     */
    public run(phase: BrioSystemPhase, deltaTime: number): boolean {
        const systems = this.#phase(phase);
        const profiler = this.profiler;
        let ran = false;
        for (let i = 0; i < systems.length; i++) {
            const system = systems[i];
            if (system.enabled === false) continue;
            if (profiler === undefined) system.update(deltaTime);
            else profiler.runSystem(system, deltaTime);
            ran = true;
        }
        return ran;
    }

    #phase(phase: BrioSystemPhase): readonly BrioSystem[] {
        if (this.#dirty) this.#rebuild();
        return this.#byPhase[phase];
    }

    #rebuild(): void {
        const sorted = this.#entries
            .slice()
            .sort(
                (a, b) => (a.system.order ?? 0) - (b.system.order ?? 0) || a.sequence - b.sequence,
            );
        const byPhase = emptyPhases();
        for (const phase of SYSTEM_PHASES) {
            byPhase[phase] = sorted
                .filter((entry) => entry.system.phase === phase)
                .map((entry) => entry.system);
        }
        this.#byPhase = byPhase;
        this.#dirty = false;
    }
}

function emptyPhases(): Record<BrioSystemPhase, readonly BrioSystem[]> {
    return { preFixed: [], fixed: [], update: [], postUpdate: [], preRender: [] };
}
