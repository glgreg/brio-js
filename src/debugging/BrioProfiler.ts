import type { BrioSystem, BrioSystemPhase } from "../game/BrioSystems";

/** Parts of a game frame that the profiler times, in frame order (`"frame"` is the whole step). */
export type BrioProfileSection = "fixed" | "update" | "collisions" | "render" | "frame";

/** Time of one system, smoothed over frames. */
export interface BrioSystemTiming {
    /** The timed system. */
    readonly system: BrioSystem;
    /** The system's `name`, or `"(unnamed)"`. */
    readonly name: string;
    /** Phase the system runs in. */
    readonly phase: BrioSystemPhase;
    /** Milliseconds per frame, summed over the calls of a frame (fixed steps call a system more than once). */
    readonly ms: number;
}

interface MutableTiming {
    system: BrioSystem;
    name: string;
    phase: BrioSystemPhase;
    ms: number;
    /** Milliseconds measured in the current frame. */
    frame: number;
}

const SECTIONS: readonly BrioProfileSection[] = [
    "fixed",
    "update",
    "collisions",
    "render",
    "frame",
];

/**
 * Times the parts of every frame and every system while `game.debugging.stats.enabled` is on
 * (`game.debugging.profile`). Values are milliseconds, smoothed so that the overlay is readable: each frame moves
 * a value a fraction `smoothing` of the way to the new measure. While off, the game only checks one flag per frame
 * and per phase.
 *
 * @example
 * ```ts
 * game.debugging.stats.enabled = true;
 * const slowest = game.debugging.profile.systems[0]; // sorted, slowest first
 * console.log(slowest?.name, slowest?.ms.toFixed(2), game.debugging.profile.section("render"));
 * ```
 */
export class BrioProfiler {
    /** Share of a new measure in the smoothed value, in `(0, 1]` (`1` shows raw values). */
    public smoothing: number = 0.1;
    #enabled: boolean = false;
    readonly #sections = new Float64Array(SECTIONS.length);
    readonly #frameSections = new Float64Array(SECTIONS.length);
    readonly #timings: MutableTiming[] = [];
    readonly #bySystem = new Map<BrioSystem, MutableTiming>();
    #frames: number = 0;
    #gpu: number | undefined;
    readonly #now: () => number;

    /**
     * Creates a disabled profiler.
     *
     * @param now Clock in milliseconds (`performance.now` by default)
     */
    public constructor(now?: () => number) {
        this.#now =
            now ??
            (typeof performance !== "undefined" ? () => performance.now() : () => Date.now());
    }

    /** Whether frames are timed. Turning it off keeps the last values; turning it on starts over. */
    public get enabled(): boolean {
        return this.#enabled;
    }
    public set enabled(value: boolean) {
        if (value === this.#enabled) return;
        this.#enabled = value;
        if (value) this.reset();
    }

    /** Frames timed since the profiler was enabled or reset. */
    public get frames(): number {
        return this.#frames;
    }

    /**
     * Smoothed milliseconds of a part of the frame.
     *
     * @param section `"fixed"`, `"update"`, `"collisions"`, `"render"` or `"frame"`
     * @returns Milliseconds per frame
     */
    public section(section: BrioProfileSection): number {
        return this.#sections[SECTIONS.indexOf(section)];
    }

    /** Systems that ran while timing, slowest first. */
    public get systems(): readonly BrioSystemTiming[] {
        return this.#timings;
    }

    /**
     * GPU milliseconds of the last measured 3D pass, from `EXT_disjoint_timer_query_webgl2`; `undefined` without the
     * extension, on Canvas2D, or before the first result (results arrive a few frames late).
     */
    public get gpu(): number | undefined {
        return this.#gpu;
    }

    /** Clears every value. */
    public reset(): void {
        this.#sections.fill(0);
        this.#frameSections.fill(0);
        this.#timings.length = 0;
        this.#bySystem.clear();
        this.#frames = 0;
        this.#gpu = undefined;
    }

    /** @internal Current time in milliseconds. */
    public now(): number {
        return this.#now();
    }

    /**
     * Adds the time since `since` to `section` for this frame.
     *
     * @internal Called by `BrioGame` between the parts of a step.
     * @returns The current time, to chain the next part
     */
    public mark(section: BrioProfileSection, since: number): number {
        const now = this.#now();
        this.#frameSections[SECTIONS.indexOf(section)] += now - since;
        return now;
    }

    /**
     * Runs a system and adds its time to this frame.
     *
     * @internal Called by `BrioSystemScheduler` while timing.
     */
    public runSystem(system: BrioSystem, deltaTime: number): void {
        const start = this.#now();
        try {
            system.update(deltaTime);
        } finally {
            let timing = this.#bySystem.get(system);
            if (timing === undefined) {
                timing = {
                    system,
                    name: system.name ?? "(unnamed)",
                    phase: system.phase,
                    ms: 0,
                    frame: 0,
                };
                this.#bySystem.set(system, timing);
                this.#timings.push(timing);
            }
            timing.frame += this.#now() - start;
        }
    }

    /**
     * Folds this frame's measures into the smoothed values.
     *
     * @internal Called by `BrioGame` at the end of a step.
     * @param gpu GPU time reported by the 3D backend, if any
     */
    public endFrame(gpu: number | undefined): void {
        const k = this.#frames === 0 ? 1 : Math.min(1, Math.max(1e-3, this.smoothing));
        const sections = this.#sections;
        const frame = this.#frameSections;
        for (let i = 0; i < sections.length; i++) {
            sections[i] += (frame[i] - sections[i]) * k;
            frame[i] = 0;
        }
        const timings = this.#timings;
        for (let i = 0; i < timings.length; i++) {
            const timing = timings[i];
            timing.ms += (timing.frame - timing.ms) * k;
            timing.frame = 0;
        }
        // Insertion sort: the order changes little between frames
        for (let i = 1; i < timings.length; i++) {
            const timing = timings[i];
            let j = i - 1;
            while (j >= 0 && timings[j].ms < timing.ms) {
                timings[j + 1] = timings[j];
                j--;
            }
            timings[j + 1] = timing;
        }
        if (gpu !== undefined)
            this.#gpu = this.#gpu === undefined ? gpu : this.#gpu + (gpu - this.#gpu) * k;
        this.#frames++;
    }
}
