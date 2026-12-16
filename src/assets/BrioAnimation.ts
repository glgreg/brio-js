import { BrioObject2D } from "../objects/BrioObject2D";

/**
 * Configuration options for creating a `BrioAnimation`.
 */
export interface BrioAnimationOptions {
    /** Unique identifier of the animation clip. */
    name: string;
    /** Ordered array of `BrioSprite` asset names making up the animation frames. */
    frames: string[];
    /** Playback speed in frames per second (defaults to `12`). */
    fps?: number;
    /** Whether the animation loops continuously (defaults to `true`). */
    loop?: boolean;
    /** Whether the animation reverses direction at the ends (ping-pong playback, defaults to `false`). */
    pingPong?: boolean;
    /** Optional callback invoked when a non-looping animation reaches its final frame. */
    onComplete?: () => void;
}

/**
 * Time-based sequence of sprite frames (`BrioAnimation`) driven by scene `deltaTime`.
 * Supports standard looping, one-shot playback with `onComplete` callback, and `pingPong` oscillation.
 *
 * The clip also keeps one playback position of its own (`update`, `apply`), shared by every object it is applied
 * to. To play one clip on several objects independently, give each object a `BrioSpriteAnimator`.
 *
 * @example
 * ```ts
 * const runAnim = new BrioAnimation({
 *     name: "anim_player_run",
 *     frames: ["spr_run_0", "spr_run_1", "spr_run_2", "spr_run_3"],
 *     fps: 12,
 *     loop: true,
 * });
 * runAnim.apply(player, dt);
 * ```
 */
export class BrioAnimation {
    readonly #name: string;
    readonly #frames: string[];
    #fps: number = 0;
    #loop: boolean;
    #pingPong: boolean;
    #onComplete?: () => void;

    readonly #state: SpriteClipState = createSpriteClipState();

    /**
     * Creates a new `BrioAnimation` clip.
     *
     * @param options Animation configuration
     * @throws {Error} When `frames` is empty
     */
    constructor(options: BrioAnimationOptions) {
        if (!options.frames || options.frames.length === 0) {
            throw new Error("BrioAnimation requires at least one frame.");
        }
        this.#name = options.name;
        this.#frames = options.frames.slice();
        this.#fps = Math.max(0.1, options.fps ?? 12);
        this.#loop = options.loop ?? true;
        this.#pingPong = options.pingPong ?? false;
        this.#onComplete = options.onComplete;
    }

    /** Unique identifier of this animation. */
    public get name(): string {
        return this.#name;
    }

    /** Read-only list of frame sprite names. */
    public get frames(): readonly string[] {
        return this.#frames;
    }

    /** Current frame index (`0 .. frames.length - 1`). */
    public get currentIndex(): number {
        return this.#state.index;
    }

    /** Name of the currently active `BrioSprite` frame. */
    public get currentFrame(): string {
        return this.#frames[this.#state.index];
    }

    /** Playback rate in frames per second. */
    public get fps(): number {
        return this.#fps;
    }
    public set fps(value: number) {
        this.#fps = Math.max(0.1, value);
    }

    /** Whether the clip restarts after its last frame (or, with `pingPong`, after returning to the first). */
    public get loop(): boolean {
        return this.#loop;
    }

    /** Whether the clip plays forward then backward instead of jumping back to the first frame. */
    public get pingPong(): boolean {
        return this.#pingPong;
    }

    /** Indicates whether the animation is currently playing. */
    public get isPlaying(): boolean {
        return this.#state.playing;
    }

    /**
     * Resets the animation to its first frame and starts playback.
     */
    public reset(): void {
        resetSpriteClipState(this.#state);
    }

    /**
     * Pauses animation playback at the current frame.
     */
    public pause(): void {
        this.#state.playing = false;
    }

    /**
     * Resumes animation playback.
     */
    public resume(): void {
        this.#state.playing = true;
    }

    /**
     * Advances this clip's own playback by `dt` seconds and returns the current frame name.
     * The state lives in the clip, so one `BrioAnimation` played this way drives every object it is applied to in
     * step; give each object a `BrioSpriteAnimator` to play one clip independently.
     *
     * @param dt Elapsed time in seconds
     * @returns Current frame name after advancing
     */
    public update(dt: number): string {
        if (stepSpriteClip(this, this.#state, dt) && this.#onComplete) this.#onComplete();
        return this.#frames[this.#state.index];
    }

    /**
     * Advances this clip by `dt` seconds (`update()`) and assigns the resulting frame name to `target.sprite`.
     * Every call advances the shared playback, so applying one clip to several objects in a frame advances it once
     * per object; use a `BrioSpriteAnimator` per object instead.
     *
     * @param target Object whose `sprite` receives the current frame
     * @param dt Elapsed time in seconds
     * @example
     * ```ts
     * runAnim.apply(player, dt);
     * ```
     */
    public apply(target: BrioObject2D, dt: number): void {
        target.sprite = this.update(dt);
    }
}

/**
 * Playback position in a sprite clip (`BrioAnimation`), kept apart from the clip so that several objects can play
 * one clip independently.
 *
 * @internal
 */
export interface SpriteClipState {
    index: number;
    elapsed: number;
    direction: 1 | -1;
    playing: boolean;
}

/** @internal */
export function createSpriteClipState(): SpriteClipState {
    return { index: 0, elapsed: 0, direction: 1, playing: true };
}

/** @internal */
export function resetSpriteClipState(state: SpriteClipState): void {
    state.index = 0;
    state.elapsed = 0;
    state.direction = 1;
    state.playing = true;
}

/**
 * Advances `state` through `clip` by `dt` seconds (frames at `clip.fps`, looping or ping-ponging as the clip says).
 *
 * @internal
 * @returns `true` when a non-looping clip reached its end during this call
 */
export function stepSpriteClip(clip: BrioAnimation, state: SpriteClipState, dt: number): boolean {
    const frameCount = clip.frames.length;
    if (!state.playing || dt <= 0 || frameCount <= 1) return false;

    const frameDuration = 1 / clip.fps;
    state.elapsed += dt;
    let completed = false;

    while (state.elapsed >= frameDuration && state.playing) {
        state.elapsed -= frameDuration;

        if (clip.pingPong) {
            const next = state.index + state.direction;
            if (next >= frameCount) {
                state.direction = -1;
                state.index = Math.max(0, frameCount - 2);
            } else if (next < 0) {
                if (clip.loop) {
                    state.direction = 1;
                    state.index = Math.min(frameCount - 1, 1);
                } else {
                    state.index = 0;
                    state.playing = false;
                    completed = true;
                }
            } else {
                state.index = next;
            }
        } else {
            const next = state.index + 1;
            if (next >= frameCount) {
                if (clip.loop) {
                    state.index = 0;
                } else {
                    state.index = frameCount - 1;
                    state.playing = false;
                    completed = true;
                }
            } else {
                state.index = next;
            }
        }
    }
    return completed;
}
