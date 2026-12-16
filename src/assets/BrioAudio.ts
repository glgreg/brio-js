import { BrioConsole } from "../debugging/BrioConsole";
import { AudioBusName, BrioAudioMixer, type BrioBudgetVoice } from "../audio/BrioAudioMixer";

/**
 * Configures a custom starting timestamp (in seconds) for a named `BrioAudio` inside `BrioAudio.playTogether()`.
 */
export interface StartingTime {
    /** Unique identifier (`audio.name`) of the target `BrioAudio`. */
    name: string;
    /** Starting playback offset in seconds. */
    time: number;
}

/**
 * Playback iteration modes supported by `BrioAudio.playTogether()`.
 */
export type IterationTypes = "once" | "many" | "loop";

/**
 * Configuration options for `BrioAudio.playTogether()`.
 */
export interface PlayTogetherConfig {
    /** Playback iteration mode (`"once"`, `"loop"`, or `"many"`). Defaults to `"once"`. */
    iterationType?: IterationTypes;
    /** Number of sequential repetitions when `iterationType` is `"many"`. */
    iterationQuantity?: number;
    /** Optional list of starting offsets per audio name. */
    startingTime?: StartingTime[];
}

/**
 * Options for creating a `BrioAudio`.
 */
export interface BrioAudioOptions {
    /** Mixer bus the audio plays through (`"sfx"` by default; `"bgm"` for music, or a bus from `BrioAudioMixer.addBus()`). */
    bus?: Exclude<AudioBusName, "master">;
    /** Per-audio volume in `[0, 1]` (defaults to `1`), multiplied by the bus and master volumes. */
    volume?: number;
    /**
     * Cap on this sound's own overlapping `play()` voices; the oldest is stopped when exceeded (defaults to `16`). The
     * mixer-wide limit on voices with a source node is a different idea, the voice budget (`BrioAudioMixer.voiceBudget`).
     */
    maxVoices?: number;
    /**
     * Rank of the audio's voices under the mixer's real-voice budget (`BrioAudioMixer.voiceBudget`): a voice of a
     * higher priority keeps its source node before any voice of a lower one, whatever their volumes.
     * @default 0
     */
    priority?: number;
}

/**
 * Loop region and start point of a routed voice.
 *
 * @internal
 */
export interface BrioRoutedVoiceOptions {
    /** Seconds into the buffer where playback starts. */
    readonly offset?: number;
    /** Priority under the voice budget, instead of the audio's. */
    readonly priority?: number;
    /** Gain factor of the route (distance, cone, fades) for ranking under the voice budget; `1` when omitted. */
    readonly audibility?: () => number;
    /** Start of the looped region in seconds (the part before it plays once, as an intro). */
    readonly loopStart?: number;
    /** End of the looped region in seconds (`0` for the end of the buffer). */
    readonly loopEnd?: number;
}

/**
 * A voice started by `BrioAudio.startRoutedVoice()`, for spatial audio.
 *
 * @internal
 */
export type BrioRoutedVoice = object;

/** Seconds into `buffer` that a voice started at `offset` reaches `elapsed` seconds later, loop region included. */
function voicePosition(
    buffer: AudioBuffer,
    offset: number,
    elapsed: number,
    loop: boolean,
    region: BrioRoutedVoiceOptions | undefined,
): number {
    const duration = buffer.duration;
    const position = offset + Math.max(0, elapsed);
    if (!loop) return Math.min(position, duration);
    const loopEnd = region?.loopEnd;
    const end = loopEnd !== undefined && loopEnd > 0 ? Math.min(loopEnd, duration) : duration;
    if (position < end) return position;
    const start = Math.min(Math.max(0, region?.loopStart ?? 0), end);
    const length = end - start;
    return length > 0 ? start + ((position - start) % length) : start;
}

/**
 * One voice of a `BrioAudio` (Web Audio mode): a buffer source while real, a running clock while virtual (see
 * `BrioAudioMixer.voiceBudget`).
 */
class Voice implements BrioBudgetVoice {
    /** The playing source; `undefined` while the voice is virtual. */
    source: AudioBufferSourceNode | undefined;
    /** `AudioContext.currentTime` when `offset` was the position. */
    startedAt: number = 0;
    /** Buffer offset (seconds) at `startedAt`. */
    offset: number = 0;
    /** Runs once when the voice is stopped before its natural end (`stop()`, the voice limit, `dispose()`). */
    onStop?: () => void;
    /** Audio-clock time of a scheduled stop (a fade-out), kept for a source started again later. */
    stopAt?: number;
    readonly bus: AudioBusName;
    readonly #audio: BrioAudio;
    readonly #buffer: AudioBuffer;
    readonly #input: AudioNode;
    readonly #loop: boolean;
    readonly #region: BrioRoutedVoiceOptions | undefined;
    readonly #onEnded: () => void;
    #live: boolean = true;

    constructor(
        audio: BrioAudio,
        buffer: AudioBuffer,
        input: AudioNode,
        loop: boolean,
        region: BrioRoutedVoiceOptions | undefined,
        onEnded: () => void,
    ) {
        this.#audio = audio;
        this.#buffer = buffer;
        this.#input = input;
        this.#loop = loop;
        this.#region = region;
        this.#onEnded = onEnded;
        this.bus = audio.bus;
    }

    get loop(): boolean {
        return this.#loop;
    }

    get priority(): number {
        return this.#region?.priority ?? this.#audio.priority;
    }

    get isVirtual(): boolean {
        return this.source === undefined;
    }

    /** Whether the voice has not ended. */
    get isLive(): boolean {
        return this.#live;
    }

    audibility(): number {
        const route = this.#region?.audibility;
        return (
            this.#audio.volume * BrioAudioMixer.effectiveVolume(this.bus) * (route ? route() : 1)
        );
    }

    /** Seconds into the buffer at audio-clock time `now`. */
    position(now: number): number {
        return voicePosition(
            this.#buffer,
            this.offset,
            now - this.startedAt,
            this.#loop,
            this.#region,
        );
    }

    /** Starts the voice: real when the budget admits it, else virtual from `offset`. */
    begin(context: AudioContext, offset: number): void {
        BrioAudioMixer.voiceStarted(this.bus);
        this.offset = offset;
        this.startedAt = context.currentTime;
        if (BrioAudioMixer.admitVoice(this)) this.#play(context, offset);
    }

    virtualize(): void {
        const source = this.source;
        const context = BrioAudioMixer.context;
        if (!source || !context) return;
        const now = context.currentTime;
        this.offset = this.position(now);
        this.startedAt = now;
        this.source = undefined;
        source.onended = null;
        try {
            source.stop();
        } catch {
            // Already stopped
        }
        source.disconnect();
    }

    realize(): void {
        const context = BrioAudioMixer.context;
        if (this.source || !this.#live || !context) return;
        if (this.expire()) return;
        const now = context.currentTime;
        const position = this.position(now);
        this.offset = position;
        this.startedAt = now;
        this.#play(context, position);
    }

    expire(): boolean {
        if (this.source || !this.#live) return false;
        const now = BrioAudioMixer.context?.currentTime ?? 0;
        const stopped = this.stopAt !== undefined && now >= this.stopAt;
        const finished =
            !this.#loop && this.offset + (now - this.startedAt) >= this.#buffer.duration;
        if (!stopped && !finished) return false;
        this.#end(true);
        return true;
    }

    /** Stops the voice without running its natural-end callback (`onStop` runs instead). */
    stop(): void {
        if (!this.#live) return;
        this.#end(false);
    }

    /** Ends the voice on the audio clock at `when` (a fade-out); it ends through its natural-end path. */
    stopLater(when: number): void {
        this.stopAt = when;
        try {
            this.source?.stop(when);
        } catch {
            // Already stopping
        }
    }

    #play(context: AudioContext, offset: number): void {
        const source = context.createBufferSource();
        source.buffer = this.#buffer;
        source.loop = this.#loop;
        const region = this.#region;
        if (this.#loop && region) {
            if (region.loopStart !== undefined) source.loopStart = Math.max(0, region.loopStart);
            if (region.loopEnd !== undefined) source.loopEnd = Math.max(0, region.loopEnd);
        }
        source.connect(this.#input);
        source.onended = () => this.#end(true);
        this.source = source;
        source.start(0, Math.min(offset, Math.max(0, this.#buffer.duration - 1e-4)));
        if (this.stopAt !== undefined) {
            try {
                source.stop(this.stopAt);
            } catch {
                // Already stopping
            }
        }
    }

    #end(natural: boolean): void {
        if (!this.#live) return;
        this.#live = false;
        const source = this.source;
        this.source = undefined;
        if (source) {
            source.onended = null;
            if (!natural) {
                try {
                    source.stop();
                } catch {
                    // Already stopped
                }
            }
            source.disconnect();
        }
        BrioAudioMixer.releaseVoice(this);
        BrioAudioMixer.voiceEnded(this.bus);
        if (natural) {
            this.onStop = undefined;
            this.#onEnded();
        } else {
            const onStop = this.onStop;
            this.onStop = undefined;
            onStop?.();
        }
    }
}

/** Calls `element.play()` and swallows the rejection browsers raise when autoplay is blocked. */
function safePlay(element: HTMLAudioElement): void {
    try {
        const result = element.play() as Promise<void> | undefined;
        result?.catch?.(() => {});
    } catch {
        // jsdom and very old runtimes may throw synchronously
    }
}

/**
 * Represents an audio asset that can be preloaded, played (overlapping or single-instance),
 * looped, paused, resumed, or orchestrated in groups (`playTogether`, `playInSequence`).
 *
 * When the runtime supports the **Web Audio API**, `load()` (called by `game.preload()`) fetches and decodes the
 * file into an `AudioBuffer`, and every play creates an `AudioBufferSourceNode` routed through the audio's own
 * gain and its `BrioAudioMixer` bus (`"sfx"` or `"bgm"`), which feeds `"master"`. Otherwise it falls back to
 * `HTMLAudioElement` playback, with bus volumes applied to the element volume.
 *
 * @example
 * ```ts
 * game.preload(() => {
 *     const audLaser = new BrioAudio("aud_laser", "./assets/audios/laser.wav");
 *     const bgm = new BrioAudio("aud_theme", "./assets/audios/theme.ogg", { bus: "bgm", volume: 0.6 });
 *     return [audLaser, bgm];
 * });
 * ```
 */
export class BrioAudio {
    /** Unique identifier of the audio asset. */
    #name: string;
    /** Source URL of the audio file. */
    #src: string;
    /** Underlying `HTMLAudioElement`, created on first use (fallback playback and legacy access). */
    #element?: HTMLAudioElement;
    #bus: Exclude<AudioBusName, "master">;
    #volume: number = 0;
    #maxVoices: number = 0;
    #priority: number = 0;

    /** Decoded audio data (Web Audio mode). */
    #buffer?: AudioBuffer;
    /** Per-audio gain feeding the bus input (Web Audio mode). */
    #output?: GainNode;
    /** Overlapping voices started by `play()`. */
    readonly #voices: Voice[] = [];
    /** Element clones started by `play()` in fallback mode, with the function that stops their mixer tracking. */
    readonly #clones: Map<HTMLAudioElement, () => void> = new Map();
    /** Set by `dispose()`: every play method is ignored until `load()` runs again. */
    #disposed: boolean = false;
    #warnedDisposed: boolean = false;
    /** Single-instance voice used by `playOnce`, `playLoop`, `playFromTime`, `playMany`, `pause`, `resume`. */
    #primary?: Voice;
    /** Offset and loop mode of the primary voice when it was paused. */
    #paused?: { offset: number; loop: boolean };
    #onPrimaryEnded?: () => void;
    #loaded: boolean = false;
    #unsubscribeVolume?: () => void;
    #untrackElement?: () => void;

    static #emptyInstance?: BrioAudio;

    /**
     * Creates a new `BrioAudio` asset instance.
     *
     * @param name Unique identifier for the audio asset
     * @param src Relative or absolute URL to the audio file
     * @param options Optional bus, volume, and voice limit
     * @example
     * ```ts
     * game.preload(() => {
     *     const audJump = new BrioAudio("aud_player_jump", "./assets/audios/player_jump.mp3");
     *     return [audJump];
     * });
     * ```
     */
    constructor(name: string, src: string, options: BrioAudioOptions = {}) {
        this.#name = name;
        this.#src = src;
        this.#bus = options.bus ?? "sfx";
        this.#volume = BrioAudio.#clampVolume(options.volume ?? 1);
        this.#maxVoices = Math.max(1, Math.floor(options.maxVoices ?? 16));
        const priority = options.priority;
        this.#priority = priority !== undefined && Number.isFinite(priority) ? priority : 0;
    }

    /**
     * GETTERS AND SETTERS -------------------------------------------------------------
     */

    /**
     * Returns the unique identifier name of this `BrioAudio`.
     *
     * @example
     * ```ts
     * const aud = new BrioAudio("aud_player_jump", "./assets/audios/player_jump.mp3");
     * console.log(aud.name); // "aud_player_jump"
     * ```
     */
    public get name(): string {
        return this.#name;
    }

    /**
     * Returns the source URL of this `BrioAudio`.
     *
     * @example
     * ```ts
     * const aud = new BrioAudio("aud_player_jump", "./assets/audios/player_jump.mp3");
     * console.log(aud.src); // "./assets/audios/player_jump.mp3"
     * ```
     */
    public get src(): string {
        return this.#src;
    }

    /**
     * Returns the underlying `HTMLAudioElement` of this `BrioAudio` (created on first access).
     * In Web Audio mode playback does not use it.
     *
     * @example
     * ```ts
     * const aud = new BrioAudio("aud_player_jump", "./assets/audios/player_jump.mp3");
     * aud.element.preload = "auto";
     * ```
     */
    public get element(): HTMLAudioElement {
        if (!this.#element) {
            this.#element = new Audio(this.#src);
            this.#untrackElement = BrioAudioMixer.trackElement(this.#element);
            this.#applyElementVolume();
            this.#unsubscribeVolume = BrioAudioMixer.onVolumeChange(() =>
                this.#applyElementVolume(),
            );
        }
        return this.#element;
    }

    /** Mixer bus this audio plays through (`"sfx"`, `"bgm"` or a bus from `BrioAudioMixer.addBus()`). */
    public get bus(): Exclude<AudioBusName, "master"> {
        return this.#bus;
    }
    public set bus(value: Exclude<AudioBusName, "master">) {
        if (value === this.#bus) return;
        this.#bus = value;
        if (this.#output) {
            this.#output.disconnect();
            const input = BrioAudioMixer.busInput(value);
            if (input) this.#output.connect(input);
        }
        this.#applyElementVolume();
    }

    /** Per-audio volume in `[0, 1]`, multiplied by the bus and master volumes. */
    public get volume(): number {
        return this.#volume;
    }
    public set volume(value: number) {
        this.#volume = BrioAudio.#clampVolume(value);
        if (this.#output) this.#output.gain.value = this.#volume;
        this.#applyElementVolume();
    }

    /**
     * Rank of this audio's voices under the mixer's real-voice budget (`BrioAudioMixer.voiceBudget`): higher
     * priorities keep their source nodes first. Takes effect for playing voices at the next ranking.
     */
    public get priority(): number {
        return this.#priority;
    }
    public set priority(value: number) {
        this.#priority = Number.isFinite(value) ? value : 0;
    }

    /** Whether the audio plays through the Web Audio API (decoded `AudioBuffer`) instead of `HTMLAudioElement`. */
    public get usesWebAudio(): boolean {
        return this.#buffer !== undefined;
    }

    /** Whether `load()` finished. */
    public get isLoaded(): boolean {
        return this.#loaded;
    }

    /**
     * Returns the duration of the audio track in seconds, rounded to two decimal places.
     *
     * @example
     * ```ts
     * const aud = assets.getAudio("aud_main_song");
     * console.log(aud.duration); // 122.03
     * ```
     */
    public get duration(): number {
        const seconds = this.#buffer ? this.#buffer.duration : this.element.duration;
        return Math.round(seconds * 100) / 100;
    }

    /**
     * Indicates whether the single-instance playback (`playOnce`, `playLoop`, ...) is currently stopped or paused.
     *
     * @example
     * ```ts
     * if (bgm.isPaused) {
     *     bgm.resume();
     * }
     * ```
     */
    public get isPaused(): boolean {
        if (this.#buffer) return this.#primary === undefined;
        return this.element.paused;
    }

    /**
     * Number of voices currently playing (overlapping `play()` voices plus the single-instance voice).
     * Always `0` in fallback mode, where voices are not tracked.
     */
    public get activeVoices(): number {
        return this.#voices.length + (this.#primary ? 1 : 0);
    }

    /**
     * Number of voices of this audio that play through a source node now: `activeVoices` minus the virtual ones
     * (see `BrioAudioMixer.voiceBudget`).
     */
    public get realVoices(): number {
        let count = this.#primary && !this.#primary.isVirtual ? 1 : 0;
        for (const voice of this.#voices) if (!voice.isVirtual) count++;
        return count;
    }

    /**
     * PUBLIC METHODS -------------------------------------------------------------------
     */

    /**
     * Loads the audio: with Web Audio, fetches and decodes it into an `AudioBuffer`; otherwise waits until the
     * `HTMLAudioElement` can play through. Called automatically by `game.preload()`.
     *
     * @returns Resolves once the audio is playable
     * @throws {Error} When the file cannot be fetched or decoded
     */
    public async load(): Promise<void> {
        this.#disposed = false;
        if (this.#loaded) return;
        if (BrioAudioMixer.context && typeof fetch === "function") {
            const response = await fetch(this.#src);
            if (!response.ok) {
                throw new Error(`Error loading the audio '${this.#name}': HTTP ${response.status}`);
            }
            this.#buffer = await BrioAudioMixer.decode(await response.arrayBuffer());
        } else {
            await new Promise<void>((resolve, reject) => {
                const element = this.element;
                const onReady = (): void => {
                    cleanup();
                    resolve();
                };
                const onError = (): void => {
                    cleanup();
                    reject(
                        new Error(`Error loading the audio '${this.#name}' from '${this.#src}'.`),
                    );
                };
                const cleanup = (): void => {
                    element.removeEventListener("canplaythrough", onReady);
                    element.removeEventListener("error", onError);
                };
                if (element.readyState >= 4) {
                    resolve();
                    return;
                }
                element.addEventListener("canplaythrough", onReady);
                element.addEventListener("error", onError);
            });
        }
        this.#loaded = true;
    }

    /**
     * Plays a new overlapping instance of the audio, allowing multiple instances of the same sound effect
     * (e.g. rapid gunfire) to play simultaneously. With Web Audio, at most `maxVoices` overlap.
     *
     * @example
     * ```ts
     * game.load((assets) => {
     *     const audLaser = assets.getAudio("aud_laser");
     *     audLaser.play();
     *     return [];
     * });
     * ```
     */
    public play(): void {
        if (this.#refuseDisposed()) return;
        if (this.#buffer) {
            if (this.#voices.length >= this.#maxVoices) {
                const oldest = this.#voices.shift();
                if (oldest) this.#stopVoice(oldest);
            }
            const voice = this.#startVoice(0, false, () => {
                const index = voice ? this.#voices.indexOf(voice) : -1;
                if (index !== -1) this.#voices.splice(index, 1);
            });
            if (voice) this.#voices.push(voice);
            return;
        }
        const sound = this.element.cloneNode(true) as HTMLAudioElement;
        sound.loop = false;
        sound.volume = this.element.volume;
        const untrack = BrioAudioMixer.trackElement(sound);
        this.#clones.set(sound, untrack);
        sound.addEventListener(
            "ended",
            () => {
                this.#clones.delete(sound);
                untrack();
            },
            { once: true },
        );
        safePlay(sound);
    }

    /**
     * Plays the audio once on the single-instance voice only if it is currently stopped or paused.
     * Prevents overlapping playback of the same audio instance until it finishes.
     *
     * @example
     * ```ts
     * game.load((assets) => {
     *     const audJump = assets.getAudio("aud_player_jump");
     *     audJump.playOnce();
     *     return [];
     * });
     * ```
     */
    public playOnce(): void {
        if (this.#refuseDisposed()) return;
        if (this.#buffer) {
            if (!this.#primary) this.#startPrimary(0, false);
            return;
        }
        this.element.loop = false;
        if (this.element.paused) {
            safePlay(this.element);
        }
    }

    /**
     * Starts playing the audio from a specific timestamp (in seconds) if currently stopped or paused.
     *
     * @param timeInSeconds Playback start offset in seconds
     * @example
     * ```ts
     * game.load((assets) => {
     *     const audSong = assets.getAudio("aud_main_song");
     *     audSong.playFromTime(20.5); // Skips the first 20.5 seconds
     *     return [];
     * });
     * ```
     */
    public playFromTime(timeInSeconds: number): void {
        if (this.#refuseDisposed()) return;
        if (this.#buffer) {
            if (!this.#primary) this.#startPrimary(Math.max(0, timeInSeconds), false);
            return;
        }
        if (this.element.paused) {
            this.element.currentTime = timeInSeconds;
            safePlay(this.element);
        }
    }

    /**
     * Plays the audio `iterations` times in sequence, with an optional `delay` (in milliseconds) between plays.
     * Automatically cleans up its `"ended"` event listener once the final iteration starts.
     *
     * @param iterations Total number of times the audio should play (`>= 1`)
     * @param delay Optional delay in milliseconds between sequential plays
     * @example
     * ```ts
     * game.load((assets) => {
     *     const audBeep = assets.getAudio("aud_alarm");
     *     audBeep.playMany(3, 250); // Plays 3 times with a 250ms pause between each
     *     return [];
     * });
     * ```
     */
    public playMany(iterations: number, delay?: number): void {
        if (this.#refuseDisposed()) return;
        if (iterations <= 0) return;

        if (this.#buffer) {
            this.#stopPrimary();
            let remaining = iterations;
            const next = (): void => {
                remaining--;
                this.#startPrimary(0, false, () => {
                    if (remaining <= 0) return;
                    if (delay) setTimeout(next, delay);
                    else next();
                });
            };
            next();
            return;
        }

        const element = this.element;
        element.loop = false;
        element.currentTime = 0;

        if (iterations === 1) {
            safePlay(element);
            return;
        }

        let playCount = 0;

        const handleEnded = () => {
            playCount++;

            if (playCount < iterations - 1) {
                element.currentTime = 0;
                safePlay(element);
            } else if (playCount === iterations - 1) {
                element.currentTime = 0;
                safePlay(element);
                element.removeEventListener("ended", onEndedListener);
            }
        };

        const onEndedListener = delay
            ? () => {
                  setTimeout(() => {
                      handleEnded();
                  }, delay);
              }
            : handleEnded;

        safePlay(element);
        element.addEventListener("ended", onEndedListener);
    }

    /**
     * Plays the audio continuously on a loop if it is currently stopped or paused.
     *
     * @param fromTime Optional start offset in seconds for the first iteration (defaults to `0`)
     * @example
     * ```ts
     * game.load((assets) => {
     *     const bgm = assets.getAudio("aud_bgm");
     *     bgm.playLoop();
     *     return [];
     * });
     * ```
     */
    public playLoop(fromTime: number = 0): void {
        if (this.#refuseDisposed()) return;
        if (this.#buffer) {
            if (!this.#primary) this.#startPrimary(Math.max(0, fromTime), true);
            return;
        }
        if (this.element.paused) {
            if (fromTime > 0) this.element.currentTime = fromTime;
            this.element.loop = true;
            safePlay(this.element);
        }
    }

    /**
     * Pauses the single-instance playback if it is currently playing (`resume()` continues from the same point).
     *
     * @example
     * ```ts
     * const bgm = updater.getAudio("aud_bgm");
     * bgm.pause();
     * ```
     */
    public pause(): void {
        if (this.#buffer) {
            const voice = this.#primary;
            const context = BrioAudioMixer.context;
            if (!voice || !context) return;
            const offset = voice.position(context.currentTime);
            this.#paused = { offset, loop: voice.loop };
            this.#onPrimaryEnded = undefined;
            this.#stopPrimary(false);
            return;
        }
        if (!this.element.paused) {
            this.element.pause();
        }
    }

    /**
     * Resumes the single-instance playback if it is currently paused.
     *
     * @example
     * ```ts
     * const bgm = updater.getAudio("aud_bgm");
     * bgm.resume();
     * ```
     */
    public resume(): void {
        if (this.#refuseDisposed()) return;
        if (this.#buffer) {
            if (this.#primary) return;
            const paused = this.#paused ?? { offset: 0, loop: false };
            this.#startPrimary(paused.offset, paused.loop);
            return;
        }
        if (this.element.paused) {
            safePlay(this.element);
        }
    }

    /**
     * Stops every voice of this audio and rewinds it (a later `resume()` starts from the beginning).
     *
     * @example
     * ```ts
     * bgm.stop();
     * ```
     */
    public stop(): void {
        if (this.#buffer) {
            for (let voice = this.#voices.pop(); voice; voice = this.#voices.pop()) {
                this.#stopVoice(voice);
            }
            this.#onPrimaryEnded = undefined;
            this.#stopPrimary();
            return;
        }
        if (this.#element) {
            this.#element.pause();
            this.#element.currentTime = 0;
        }
        for (const [clone, untrack] of this.#clones) {
            clone.pause();
            untrack();
        }
        this.#clones.clear();
    }

    /**
     * Plays `quantity` overlapping instances of the audio simultaneously.
     *
     * @param quantity Number of simultaneous audio instances to trigger
     * @example
     * ```ts
     * const audExplosion = updater.getAudio("aud_explosion");
     * audExplosion.playManyAtTime(3);
     * ```
     */
    public playManyAtTime(quantity: number): void {
        for (let i = 0; i < quantity; i++) {
            this.play();
        }
    }

    /**
     * Stops playback and releases the decoded buffer, the audio graph nodes, and the mixer subscription.
     */
    public dispose(): void {
        this.stop();
        this.#disposed = true;
        this.#output?.disconnect();
        this.#output = undefined;
        this.#buffer = undefined;
        this.#loaded = false;
        this.#unsubscribeVolume?.();
        this.#unsubscribeVolume = undefined;
        this.#untrackElement?.();
        this.#untrackElement = undefined;
    }

    /** Whether the audio was disposed; warns once per audio, because playing it then is a mistake in the game. */
    #refuseDisposed(): boolean {
        if (!this.#disposed) return false;
        if (!this.#warnedDisposed) {
            this.#warnedDisposed = true;
            BrioConsole.report(
                "warn",
                `BrioAudio '${this.#name}': play after dispose() is ignored (call load() to use it again).`,
            );
        }
        return true;
    }

    /** Starts the single-instance voice; `onEnded` runs when it finishes naturally (not on pause/stop). */
    #startPrimary(offset: number, loop: boolean, onEnded?: () => void): void {
        this.#stopPrimary(false);
        this.#paused = undefined;
        this.#onPrimaryEnded = onEnded;
        this.#primary = this.#startVoice(offset, loop, () => {
            this.#primary = undefined;
            const callback = this.#onPrimaryEnded;
            this.#onPrimaryEnded = undefined;
            callback?.();
        });
    }

    #stopPrimary(clearPaused: boolean = true): void {
        if (clearPaused) this.#paused = undefined;
        const voice = this.#primary;
        this.#primary = undefined;
        if (voice) this.#stopVoice(voice);
    }

    /**
     * Starts a voice whose source feeds the node `route` returns, which `route` must connect (directly or through
     * other nodes) to `output`, this audio's gain: spatial audio inserts its panner there. The voice counts toward
     * `maxVoices` and is stopped by `stop()`. `onEnd` runs once, when the voice ends or is stopped. Returns
     * `undefined` without Web Audio or before the audio is loaded.
     *
     * @internal
     */
    public startRoutedVoice(
        loop: boolean,
        route: (output: AudioNode, context: AudioContext) => AudioNode,
        onEnd: () => void,
        options: BrioRoutedVoiceOptions = {},
    ): BrioRoutedVoice | undefined {
        const context = BrioAudioMixer.context;
        if (!context || !this.#buffer) return undefined;
        if (this.#voices.length >= this.#maxVoices) {
            const oldest = this.#voices.shift();
            if (oldest) this.#stopVoice(oldest);
        }
        const input = route(this.#ensureOutput(context), context);
        const voice = this.#startVoice(
            Math.max(0, options.offset ?? 0),
            loop,
            () => {
                const index = voice ? this.#voices.indexOf(voice) : -1;
                if (index !== -1) this.#voices.splice(index, 1);
                onEnd();
            },
            input,
            options,
        );
        if (!voice) return undefined;
        voice.onStop = onEnd;
        this.#voices.push(voice);
        return voice;
    }

    /**
     * Seconds into the audio that a voice from `startRoutedVoice()` has reached (virtual voices included), or
     * `undefined` once it ended.
     *
     * @internal
     */
    public routedVoicePosition(handle: BrioRoutedVoice): number | undefined {
        const voice = handle as Voice;
        const context = BrioAudioMixer.context;
        if (!context || !voice.isLive) return undefined;
        return voice.position(context.currentTime);
    }

    /**
     * Stops a voice from `startRoutedVoice()` (its `onEnd` runs). Does nothing for a voice that already ended.
     *
     * @internal
     */
    public stopRoutedVoice(handle: BrioRoutedVoice, when?: number): void {
        const voice = handle as Voice;
        const index = this.#voices.indexOf(voice);
        if (index === -1) return;
        if (when !== undefined && when > (BrioAudioMixer.context?.currentTime ?? 0)) {
            // Scheduled on the audio clock (a fade-out): the voice ends through its natural-end path
            voice.stopLater(when);
            return;
        }
        this.#voices.splice(index, 1);
        this.#stopVoice(voice);
    }

    /** Per-audio gain feeding the bus input, created on first use. */
    #ensureOutput(context: AudioContext): GainNode {
        if (!this.#output) {
            this.#output = context.createGain();
            this.#output.gain.value = this.#volume;
            const input = BrioAudioMixer.busInput(this.#bus);
            this.#output.connect(input ?? context.destination);
        }
        return this.#output;
    }

    /**
     * Starts a voice routed through `input` (this audio's gain by default) and its bus: real when the mixer's voice
     * budget admits it, virtual otherwise.
     */
    #startVoice(
        offset: number,
        loop: boolean,
        onEnded: () => void,
        input?: AudioNode,
        region?: BrioRoutedVoiceOptions,
    ): Voice | undefined {
        const context = BrioAudioMixer.context;
        if (!context || !this.#buffer) return undefined;
        const output = this.#ensureOutput(context);
        const voice = new Voice(this, this.#buffer, input ?? output, loop, region, onEnded);
        voice.begin(context, offset);
        return voice;
    }

    /** Stops `voice` without running its natural-end callback. */
    #stopVoice(voice: Voice): void {
        voice.stop();
    }

    /** Applies the per-audio volume times the effective bus volume to the fallback element. */
    #applyElementVolume(): void {
        if (!this.#element) return;
        this.#element.volume = BrioAudio.#clampVolume(
            this.#volume * BrioAudioMixer.effectiveVolume(this.#bus),
        );
    }

    /** Plays the single-instance voice from the start and resolves when it ends (or fails). */
    #playToEnd(): Promise<void> {
        if (this.#buffer) {
            return new Promise<void>((resolve) => {
                this.#startPrimary(0, false, resolve);
                if (!this.#primary) resolve();
            });
        }
        const audio = this.element;
        return new Promise<void>((resolve) => {
            const onEnded = () => cleanup();
            const onError = () => cleanup();

            const cleanup = () => {
                audio.removeEventListener("ended", onEnded);
                audio.removeEventListener("error", onError);
                resolve();
            };

            audio.currentTime = 0;

            audio.addEventListener("ended", onEnded, { once: true });
            audio.addEventListener("error", onError, { once: true });

            try {
                const result = audio.play() as Promise<void> | undefined;
                result?.catch?.(cleanup);
            } catch {
                cleanup();
            }
        });
    }

    static #clampVolume(value: number): number {
        return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
    }

    /**
     * STATIC METHODS -------------------------------------------------------------------
     */

    /**
     * Plays multiple `BrioAudio` instances simultaneously with shared iteration and start-time configuration.
     *
     * @param audios Array of `BrioAudio` instances to play together
     * @param configurationObject Optional configuration for iteration mode, count, and per-audio starting offsets
     * @throws {Error} When `iterationType` is `"many"` without a valid `iterationQuantity >= 1`, or when `iterationType` is invalid
     * @example
     * ```ts
     * const audFire = assets.getAudio("aud_fire");
     * const audExplosion = assets.getAudio("aud_explosion");
     * BrioAudio.playTogether([audFire, audExplosion], {
     *     iterationType: "once",
     *     startingTime: [{ name: "aud_explosion", time: 0.5 }],
     * });
     * ```
     */
    public static playTogether(
        audios: BrioAudio[],
        configurationObject?: PlayTogetherConfig,
    ): void {
        if (!configurationObject) {
            audios.forEach((audio) => {
                audio.playOnce();
            });

            return;
        }

        const offsets = new Map<BrioAudio, number>();
        if (configurationObject.startingTime && configurationObject.startingTime.length > 0) {
            for (const entry of configurationObject.startingTime) {
                const target = audios.find((a) => a.name === entry.name);
                if (target) offsets.set(target, Math.max(0, entry.time));
            }
        }

        const iterationType = configurationObject.iterationType ?? "once";

        switch (iterationType) {
            case "once":
                audios.forEach((audio) => {
                    const offset = offsets.get(audio);
                    if (offset !== undefined) audio.playFromTime(offset);
                    else audio.playOnce();
                });
                break;

            case "loop":
                audios.forEach((audio) => {
                    audio.playLoop(offsets.get(audio) ?? 0);
                });
                break;

            case "many":
                if (
                    !configurationObject.iterationQuantity ||
                    typeof configurationObject.iterationQuantity !== "number" ||
                    configurationObject.iterationQuantity < 1
                ) {
                    throw new Error(
                        "Error iterating through audios: when using iterationType: 'many' you need to add iterationQuantity: [value greater than 0]",
                    );
                }

                audios.forEach((audio) => {
                    if (configurationObject.iterationQuantity) {
                        audio.playMany(configurationObject.iterationQuantity);
                    }
                });
                break;

            default:
                throw new Error(
                    "Error playing through audios: iterationType should be 'once', 'loop' or 'many'",
                );
        }
    }

    /**
     * Plays an array of `BrioAudio` tracks sequentially one after another.
     *
     * @param audios Non-empty array of `BrioAudio` tracks to play in order
     * @returns A Promise that resolves once all tracks in the sequence have finished playing
     * @throws {Error} When `audios` is not a non-empty array
     * @example
     * ```ts
     * await BrioAudio.playInSequence([audIntro, audMainTheme]);
     * ```
     */
    public static playInSequence(audios: BrioAudio[]): Promise<void> {
        if (!audios || audios.length === 0 || !Array.isArray(audios)) {
            throw new Error("playInSequence method shoud receive an Array of BrioAudio objects");
        }

        const playNext = async (index: number): Promise<void> => {
            if (index >= audios.length) return;
            await audios[index].#playToEnd();
            await playNext(index + 1);
        };

        return playNext(0);
    }

    /**
     * Returns a shared singleton fallback `BrioAudio` instance when a requested audio asset is not found.
     *
     * @returns Fallback empty `BrioAudio` instance
     */
    public static getEmptyInstance(): BrioAudio {
        if (this.#emptyInstance === undefined) {
            const instance = new BrioAudio("", "");
            this.#emptyInstance = instance;

            return this.#emptyInstance;
        } else {
            return this.#emptyInstance;
        }
    }
}
