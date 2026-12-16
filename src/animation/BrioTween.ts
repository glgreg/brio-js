import type { BrioTimer, BrioTimerHandle } from "../core/BrioTimer";
import { BrioEasing, type BrioEasingFunction, type BrioEasingName } from "./BrioEasing";

/** Easing given by name (`"cubicOut"`) or as a function of normalized time. */
export type BrioTweenEase = BrioEasingName | BrioEasingFunction;

interface Track {
    readonly target: Record<string, unknown>;
    readonly key: string;
    readonly to: number;
    readonly duration: number;
    readonly ease: BrioEasingFunction;
    from: number;
}

interface Step {
    readonly tracks: Track[];
    duration: number;
    readonly call?: () => void;
}

function resolveEase(ease: BrioTweenEase | undefined): BrioEasingFunction {
    if (ease === undefined) return BrioEasing.linear;
    if (typeof ease === "function") return ease;
    const fn = BrioEasing[ease];
    if (!fn) throw new Error(`BrioTween: unknown easing '${String(ease)}'.`);
    return fn;
}

/**
 * Animates numeric properties over time on the game's `BrioTimer`, so a tween stops while the game is paused and
 * follows `game.step()` in tests and replays.
 *
 * A tween is a sequence of steps. `to()` starts a step, `and()` adds a property animation that runs in parallel
 * with the current step, `wait()` and `call()` add a pause or a callback. Start values are read when a step begins,
 * so chained steps continue from where the previous one left the object. Any object with numeric properties works,
 * including `BrioVec2`, `BrioVec3` and `transform`.
 *
 * @example
 * ```ts
 * new BrioTween(game.timer)
 *     .to(coin.transform.position, { y: 40 }, 0.3, "quadOut")
 *     .and(coin.transform, { opacity: 0 }, 0.3)
 *     .call(() => game.destroy(coin))
 *     .start();
 * ```
 */
export class BrioTween {
    readonly #timer: BrioTimer;
    readonly #steps: Step[] = [];
    #index: number = -1;
    #handle?: BrioTimerHandle;
    #paused: boolean = false;
    #finished: boolean = false;
    #cancelled: boolean = false;
    #onComplete?: () => void;

    /**
     * Creates an empty tween; add steps, then call `start()`.
     *
     * @param timer Timer that drives the tween (usually `game.timer` or `scene.timer`)
     */
    constructor(timer: BrioTimer) {
        this.#timer = timer;
    }

    /** Whether the tween has started and is not paused, finished or cancelled. */
    public get isPlaying(): boolean {
        return this.#index >= 0 && !this.#finished && !this.#cancelled && !this.#paused;
    }

    /** Whether every step ran to its end. */
    public get isFinished(): boolean {
        return this.#finished;
    }

    /**
     * Adds a step that animates `props` of `target` to the given values.
     *
     * @param target Object whose numeric properties change
     * @param props Final value of each property
     * @param duration Seconds the step lasts
     * @param ease Easing curve (defaults to `"linear"`)
     * @returns This tween
     */
    public to(
        target: object,
        props: Record<string, number>,
        duration: number,
        ease?: BrioTweenEase,
    ): this {
        this.#steps.push({ tracks: [], duration: 0 });
        return this.and(target, props, duration, ease);
    }

    /**
     * Animates `props` of `target` in parallel with the current step (the last `to()`); the step lasts as long as
     * its longest property animation.
     *
     * @param target Object whose numeric properties change
     * @param props Final value of each property
     * @param duration Seconds this animation lasts (defaults to the current step's duration)
     * @param ease Easing curve (defaults to `"linear"`)
     * @returns This tween
     */
    public and(
        target: object,
        props: Record<string, number>,
        duration?: number,
        ease?: BrioTweenEase,
    ): this {
        let step = this.#steps[this.#steps.length - 1];
        if (!step || step.call) {
            step = { tracks: [], duration: 0 };
            this.#steps.push(step);
        }
        const seconds = Math.max(0, duration ?? step.duration);
        const easing = resolveEase(ease);
        for (const key of Object.keys(props)) {
            step.tracks.push({
                target: target as Record<string, unknown>,
                key,
                to: props[key],
                duration: seconds,
                ease: easing,
                from: 0,
            });
        }
        step.duration = Math.max(step.duration, seconds);
        return this;
    }

    /**
     * Adds a step that only waits.
     *
     * @param seconds Seconds to wait
     * @returns This tween
     */
    public wait(seconds: number): this {
        this.#steps.push({ tracks: [], duration: Math.max(0, seconds) });
        return this;
    }

    /**
     * Adds a step that calls `callback` once and continues at once.
     *
     * @param callback Function to call
     * @returns This tween
     */
    public call(callback: () => void): this {
        this.#steps.push({ tracks: [], duration: 0, call: callback });
        return this;
    }

    /**
     * Sets the function called once the last step ends (not on `cancel()`).
     *
     * @param callback Function to call
     * @returns This tween
     */
    public onComplete(callback: () => void): this {
        this.#onComplete = callback;
        return this;
    }

    /**
     * Starts the first step. Calling it again on a running tween does nothing.
     *
     * @returns This tween
     */
    public start(): this {
        if (this.#index >= 0) return this;
        this.#next();
        return this;
    }

    /** Holds the tween where it is. */
    public pause(): void {
        this.#paused = true;
        this.#handle?.pause();
    }

    /** Continues after `pause()`. */
    public resume(): void {
        this.#paused = false;
        this.#handle?.resume();
    }

    /** Stops the tween where it is; `onComplete` is not called. */
    public cancel(): void {
        this.#cancelled = true;
        this.#handle?.cancel();
        this.#handle = undefined;
    }

    #next(): void {
        while (!this.#cancelled) {
            this.#index++;
            const step = this.#steps[this.#index];
            if (!step) {
                this.#finished = true;
                this.#handle = undefined;
                this.#onComplete?.();
                return;
            }
            if (step.call) {
                step.call();
                continue;
            }
            for (const track of step.tracks) {
                const value = track.target[track.key];
                if (typeof value !== "number") {
                    throw new TypeError(
                        `BrioTween: property '${track.key}' is not a number on the tweened object.`,
                    );
                }
                track.from = value;
            }
            if (step.duration === 0) {
                this.#apply(step, 1);
                continue;
            }
            this.#handle = this.#timer.tween(
                step.duration,
                (progress) => this.#apply(step, progress),
                () => this.#next(),
            );
            if (this.#paused) this.#handle.pause();
            return;
        }
    }

    #apply(step: Step, progress: number): void {
        const elapsed = progress * step.duration;
        const tracks = step.tracks;
        for (let i = 0; i < tracks.length; i++) {
            const track = tracks[i];
            const t = track.duration === 0 ? 1 : Math.min(1, elapsed / track.duration);
            // The end value is set exactly, whatever rounding the curve has at t = 1
            track.target[track.key] =
                t >= 1 ? track.to : track.from + (track.to - track.from) * track.ease(t);
        }
    }
}
