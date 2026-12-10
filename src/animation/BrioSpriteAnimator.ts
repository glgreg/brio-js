import {
    BrioAnimation,
    createSpriteClipState,
    resetSpriteClipState,
    stepSpriteClip,
} from "../assets/BrioAnimation";
import type { BrioSystem } from "../game/BrioSystems";
import type { BrioObject2D } from "../objects/BrioObject2D";

/** Options of `BrioSpriteAnimator.play()`. */
export interface BrioSpriteAnimatorPlayOptions {
    /** Start from the first frame even when `clip` is already playing (defaults to `false`). */
    restart?: boolean;
}

/**
 * Plays sprite clips (`BrioAnimation`) on one object, with its own playback position, so any number of objects can
 * play the same clip independently. The clip holds the frames and timing; the animator holds where this object is.
 *
 * The animator is a `BrioSystem` in the `"update"` phase: register it with `game.systems.add(animator)` to advance
 * it every frame, or call `animator.update(dt)` yourself.
 *
 * @example
 * ```ts
 * const run = sheet.createAnimation("run", [0, 1, 2, 3], { fps: 10 });
 * const animator = new BrioSpriteAnimator(player).play(run);
 * game.systems.add(animator);
 * // later
 * animator.play(jump, { restart: true });
 * ```
 */
export class BrioSpriteAnimator implements BrioSystem {
    /** Runs in the `"update"` phase, before a game's own systems. */
    public readonly phase = "update" as const;
    /** Engine animation order: before systems with the default order `0`. */
    public readonly order: number = -100;
    /** When `false`, `game.systems` skips this animator. */
    public enabled: boolean = true;
    /** Playback rate multiplier (`1` = the clip's `fps`, `0.5` = half speed). */
    public speed: number = 1;
    /** Called when a non-looping clip shows its last frame. */
    public onComplete?: (clip: BrioAnimation, animator: BrioSpriteAnimator) => void;

    readonly #target: BrioObject2D;
    readonly #state = createSpriteClipState();
    #clip?: BrioAnimation;

    /**
     * Creates an animator with no clip; call `play()` to start one.
     *
     * @param target Object whose `sprite` the animator sets
     */
    constructor(target: BrioObject2D) {
        this.#target = target;
    }

    /** Label used by `game.systems`. */
    public get name(): string {
        return `animator:${this.#target.name}`;
    }

    /** Object whose `sprite` the animator sets. */
    public get target(): BrioObject2D {
        return this.#target;
    }

    /** Clip being played (`undefined` before the first `play()`). */
    public get clip(): BrioAnimation | undefined {
        return this.#clip;
    }

    /** Index of the current frame in `clip.frames`. */
    public get currentIndex(): number {
        return this.#state.index;
    }

    /** Sprite name of the current frame (`""` without a clip). */
    public get currentFrame(): string {
        return this.#clip ? this.#clip.frames[this.#state.index] : "";
    }

    /** Whether the clip is advancing (`false` when paused, stopped or finished). */
    public get isPlaying(): boolean {
        return this.#clip !== undefined && this.#state.playing;
    }

    /**
     * Plays `clip` from its first frame and shows that frame at once. Playing the clip that is already playing does
     * nothing unless `restart` is set, so it is safe to call every frame.
     *
     * @param clip Clip to play
     * @param options Playback options
     * @returns This animator
     */
    public play(clip: BrioAnimation, options: BrioSpriteAnimatorPlayOptions = {}): this {
        if (clip === this.#clip && this.#state.playing && !options.restart) return this;
        this.#clip = clip;
        resetSpriteClipState(this.#state);
        this.#target.sprite = clip.frames[0];
        return this;
    }

    /** Freezes the current frame. */
    public pause(): void {
        this.#state.playing = false;
    }

    /** Continues after `pause()`. A finished non-looping clip stays on its last frame. */
    public resume(): void {
        if (this.#clip) this.#state.playing = true;
    }

    /** Stops and returns to the first frame of the clip. */
    public stop(): void {
        if (!this.#clip) return;
        resetSpriteClipState(this.#state);
        this.#state.playing = false;
        this.#target.sprite = this.#clip.frames[0];
    }

    /**
     * Advances the clip by `deltaTime * speed` seconds and sets the target's sprite to the current frame.
     *
     * @param deltaTime Elapsed time in seconds
     */
    public update(deltaTime: number): void {
        const clip = this.#clip;
        if (!clip) return;
        const completed = stepSpriteClip(clip, this.#state, deltaTime * this.speed);
        this.#target.sprite = clip.frames[this.#state.index];
        if (completed) this.onComplete?.(clip, this);
    }
}
