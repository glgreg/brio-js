import { BrioConsole } from "../debugging/BrioConsole";

/**
 * Mixing bus a `BrioAudio` is routed through. `"bgm"` and `"sfx"` feed `"master"`, which feeds the speakers; buses
 * added with `BrioAudioMixer.addBus()` feed the parent given there.
 */
export type AudioBusName = "master" | "bgm" | "sfx" | (string & {});

/** Options of `BrioAudioMixer.addBus()`. */
export interface BrioBusOptions {
    /**
     * Bus this one feeds.
     * @default "master"
     */
    readonly parent?: AudioBusName;
    /**
     * Initial volume in `[0, 1]`.
     * @default 1
     */
    readonly volume?: number;
}

/** Real and virtual voices counted by `BrioAudioMixer.voiceStats`. */
export interface BrioVoiceCounts {
    /** Voices playing through a source node. */
    real: number;
    /** Voices over the budget: tracked in time, not playing. */
    virtual: number;
}

/** Voice counters of the mixer, overall and per bus (the bus a voice's audio plays on). */
export interface BrioVoiceStats extends BrioVoiceCounts {
    /** The real voice budget (`BrioAudioMixer.voiceBudget`). */
    budget: number;
    /** Counts per bus name. */
    readonly buses: Record<string, BrioVoiceCounts>;
}

/**
 * A voice under the real-voice budget, implemented by `BrioAudio`.
 *
 * @internal
 */
export interface BrioBudgetVoice {
    /** Bus the voice plays on. */
    readonly bus: AudioBusName;
    /** Higher priorities keep their source first. */
    readonly priority: number;
    /** Whether the voice has no source node now. */
    readonly isVirtual: boolean;
    /** Gain the voice would reach the speakers with (volumes, distance), for ranking. */
    audibility(): number;
    /** Stops the source but keeps the voice's clock running. */
    virtualize(): void;
    /** Starts a source again at the voice's current position. */
    realize(): void;
    /**
     * Ends a virtual voice whose sound would have finished (or whose scheduled stop passed), leaving the budget
     * through `releaseVoice()`; returns `true` when it ended.
     */
    expire(): boolean;
}

function clampUnit(value: number, fallback: number): number {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

/** Calls `element.play()` and swallows the rejection browsers raise when autoplay is blocked. */
function playQuietly(element: HTMLAudioElement): void {
    try {
        const result = element.play() as Promise<void> | undefined;
        result?.catch(() => undefined);
    } catch {
        // Autoplay blocked or no media support (jsdom)
    }
}

/** User gestures that browsers accept for resuming a suspended `AudioContext` (autoplay policy). */
const UNLOCK_EVENTS = ["pointerdown", "keydown", "touchend", "mousedown"] as const;

interface BusState {
    readonly name: string;
    /** Bus this one feeds (`undefined` for `"master"`). */
    readonly parent: string | undefined;
    volume: number;
    muted: boolean;
    /** Gain factor applied by ducking rules (`1` when not ducked). */
    duck: number;
    /** Web Audio voices playing on the bus (counted for ducking). */
    voices: number;
    gain?: GainNode;
}

function busState(name: string, parent: string | undefined): BusState {
    return { name, parent, volume: 1, muted: false, duck: 1, voices: 0 };
}

/** Real voices before a voice keeps its source over another one of the same priority: 10% more audible. */
const HYSTERESIS = 1.1;

/**
 * Options of `BrioAudioMixer.duck()`.
 *
 * @example
 * ```ts
 * const options: BrioDuckOptions = { by: "sfx", amount: 0.3, attack: 0.05, release: 0.6 };
 * ```
 */
export interface BrioDuckOptions {
    /** Bus whose playing voices lower the target bus. */
    readonly by: AudioBusName;
    /**
     * Gain factor of the target bus while ducked, in `[0, 1]`.
     * @default 0.3
     */
    readonly amount?: number;
    /**
     * Seconds to reach `amount` when the first voice starts.
     * @default 0.08
     */
    readonly attack?: number;
    /**
     * Seconds to return to full volume after the last voice ends.
     * @default 0.4
     */
    readonly release?: number;
}

interface DuckRule {
    readonly target: AudioBusName;
    readonly by: AudioBusName;
    readonly amount: number;
    readonly attack: number;
    readonly release: number;
}

/** Whether a probed global is a constructor (the prefixed `webkitAudioContext` of older Safari). */
function isAudioContextConstructor(value: unknown): value is new () => AudioContext {
    return typeof value === "function";
}

/**
 * Global audio mixer of BrioJS (`BrioAudioMixer`), built on the **Web Audio API**.
 *
 * Owns one lazily created `AudioContext` and three `GainNode` buses: `"master"` (to the speakers) fed by `"bgm"`
 * (music) and `"sfx"` (effects). Browsers create the context suspended until a user gesture; the first access
 * installs one-shot listeners that resume it on the first pointer, key, or touch event, so sounds started before
 * that (e.g. music in `load()`) begin as soon as the player interacts.
 *
 * `suspend()` (called by `BrioGame.pause()`) holds the context suspended: gestures no longer auto-unlock it until
 * `resume()` (called by `BrioGame.resume()`) or an explicit `unlock()` releases the hold.
 *
 * Runtimes without Web Audio (old browsers, Node.js, jsdom) fall back to `HTMLAudioElement` playback in
 * `BrioAudio`, with bus volumes and mutes applied to each element's `volume`.
 *
 * @example
 * ```ts
 * BrioAudioMixer.setVolume("bgm", 0.4);
 * BrioAudioMixer.mute("sfx", true);
 * await BrioAudioMixer.unlock(); // inside a click handler
 * ```
 */
export class BrioAudioMixer {
    static #context?: AudioContext | null;
    static readonly #buses = new Map<string, BusState>([
        ["master", busState("master", undefined)],
        ["bgm", busState("bgm", "master")],
        ["sfx", busState("sfx", "master")],
    ]);
    static readonly #duckRules: DuckRule[] = [];
    static readonly #warnedBuses = new Set<string>();
    /** Voices under the budget, real and virtual. */
    static readonly #budgetVoices: BrioBudgetVoice[] = [];
    static #voiceBudget = 32;
    /** Audibility of each budget voice during `updateVoices()`, by index. */
    static #scores = new Float64Array(64);
    /** `HTMLAudioElement`s of the fallback path, paused by `suspend()`. */
    static readonly #elements = new Set<HTMLAudioElement>();
    /** Elements that `suspend()` paused and `resume()` restarts. */
    static readonly #suspendedElements: HTMLAudioElement[] = [];
    static #unlockTarget?: EventTarget;
    static #unlockHandler?: () => void;
    /** Set by `suspend()`: the auto-unlock gesture listeners leave the context suspended while it is `true`. */
    static #held: boolean = false;
    /** Callbacks of fallback (`HTMLAudioElement`) audios, re-run whenever a bus volume or mute changes. */
    static readonly #volumeListeners = new Set<() => void>();

    /** Whether the runtime exposes the Web Audio API (`AudioContext` or `webkitAudioContext`). */
    public static get isSupported(): boolean {
        return BrioAudioMixer.#contextConstructor() !== undefined;
    }

    /**
     * Shared `AudioContext`, created on first access (`undefined` when Web Audio is unavailable or creation failed).
     */
    public static get context(): AudioContext | undefined {
        if (BrioAudioMixer.#context === undefined) {
            const Ctor = BrioAudioMixer.#contextConstructor();
            let context: AudioContext | null = null;
            if (Ctor) {
                try {
                    context = new Ctor();
                } catch {
                    context = null;
                }
            }
            BrioAudioMixer.#context = context;
            if (context) {
                BrioAudioMixer.#createBuses(context);
                BrioAudioMixer.enableAutoUnlock();
            }
        }
        return BrioAudioMixer.#context ?? undefined;
    }

    /** Whether the `AudioContext` is running (unlocked by a user gesture), or `true` in fallback mode. */
    public static get isUnlocked(): boolean {
        const context = BrioAudioMixer.#context;
        return !context || context.state === "running";
    }

    /**
     * `GainNode` input of `bus`, where `BrioAudio` voices connect (`undefined` in fallback mode).
     *
     * @param bus Target bus
     * @returns The bus input node
     */
    public static busInput(bus: AudioBusName): GainNode | undefined {
        if (!BrioAudioMixer.context) return undefined;
        return BrioAudioMixer.#bus(bus).gain;
    }

    /**
     * Adds a mixing bus that feeds `parent` (`"master"` by default), such as `"ambience"` under `"sfx"` or `"voice"`
     * for dialogue. Its volume, mute and ducking work as for the default buses, and the effective volume multiplies
     * down the chain.
     *
     * @param name New bus name
     * @param options Parent bus and initial volume
     * @throws Error when the name is taken or the parent does not exist
     * @example
     * ```ts
     * BrioAudioMixer.addBus("ambience", { parent: "sfx", volume: 0.6 });
     * new BrioAudio("aud_wind", "./wind.ogg", { bus: "ambience" });
     * ```
     */
    public static addBus(name: string, options: BrioBusOptions = {}): void {
        const buses = BrioAudioMixer.#buses;
        if (buses.has(name)) throw new Error(`BrioAudioMixer.addBus: bus '${name}' exists`);
        const parent = options.parent ?? "master";
        if (!buses.has(parent)) {
            throw new Error(`BrioAudioMixer.addBus: parent bus '${parent}' does not exist`);
        }
        const state = busState(name, parent);
        state.volume = clampUnit(options.volume ?? 1, 1);
        buses.set(name, state);
        const context = BrioAudioMixer.#context;
        if (context) BrioAudioMixer.#createBusNode(context, state);
        BrioAudioMixer.#applyBus(state);
    }

    /**
     * Whether a bus named `name` exists.
     *
     * @param name Bus name
     * @returns `true` for the default buses and those added with `addBus()`
     */
    public static hasBus(name: string): boolean {
        return BrioAudioMixer.#buses.has(name);
    }

    /** Names of every bus, the default ones first. */
    public static get buses(): string[] {
        return [...BrioAudioMixer.#buses.keys()];
    }

    /**
     * Sets the volume of `bus` (clamped to `[0, 1]`).
     *
     * @param bus Target bus
     * @param volume Linear volume in `[0, 1]`
     * @example
     * ```ts
     * BrioAudioMixer.setVolume("master", 0.8);
     * ```
     */
    public static setVolume(bus: AudioBusName, volume: number): void {
        const state = BrioAudioMixer.#bus(bus);
        state.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
        BrioAudioMixer.#applyBus(state);
    }

    /**
     * Volume of `bus` in `[0, 1]` (ignoring mutes).
     *
     * @param bus Target bus
     */
    public static getVolume(bus: AudioBusName): number {
        return BrioAudioMixer.#bus(bus).volume;
    }

    /**
     * Mutes or unmutes `bus` without losing its volume.
     *
     * @param bus Target bus
     * @param muted `true` to silence the bus
     */
    public static mute(bus: AudioBusName, muted: boolean = true): void {
        const state = BrioAudioMixer.#bus(bus);
        state.muted = muted;
        BrioAudioMixer.#applyBus(state);
    }

    /**
     * Whether `bus` is muted.
     *
     * @param bus Target bus
     */
    public static isMuted(bus: AudioBusName): boolean {
        return BrioAudioMixer.#bus(bus).muted;
    }

    /**
     * Audible volume of `bus` after its own and the master volume and mutes (`0` when muted).
     *
     * @param bus Target bus
     * @returns Effective linear volume in `[0, 1]`
     */
    public static effectiveVolume(bus: AudioBusName): number {
        let volume = 1;
        for (
            let state: BusState | undefined = BrioAudioMixer.#bus(bus);
            state !== undefined;
            state = state.parent === undefined ? undefined : BrioAudioMixer.#buses.get(state.parent)
        ) {
            if (state.muted) return 0;
            volume *= state.volume * state.duck;
        }
        return volume;
    }

    /**
     * Lowers the `target` bus while any voice plays on the `by` bus, with gain ramps: music ducked under dialogue
     * or a stinger. Several rules on one target use the lowest active `amount`. Web Audio only; in the
     * `HTMLAudioElement` fallback the rule has no effect.
     *
     * @param target Bus to lower
     * @param options Bus that triggers it, gain while ducked, attack and release times
     * @returns Removes the rule (and restores the target if it was ducked)
     * @example
     * ```ts
     * BrioAudioMixer.duck("bgm", { by: "sfx", amount: 0.4 });
     * ```
     */
    public static duck(target: AudioBusName, options: BrioDuckOptions): () => void {
        if (target === options.by) throw new Error("BrioAudioMixer.duck: a bus cannot duck itself");
        BrioAudioMixer.#bus(target);
        BrioAudioMixer.#bus(options.by);
        const rule: DuckRule = {
            target,
            by: options.by,
            amount: clampUnit(options.amount ?? 0.3, 0.3),
            attack: Math.max(0, options.attack ?? 0.08),
            release: Math.max(0, options.release ?? 0.4),
        };
        BrioAudioMixer.#duckRules.push(rule);
        BrioAudioMixer.#updateDuck(target, rule.attack);
        return () => {
            const index = BrioAudioMixer.#duckRules.indexOf(rule);
            if (index === -1) return;
            BrioAudioMixer.#duckRules.splice(index, 1);
            BrioAudioMixer.#updateDuck(target, rule.release);
        };
    }

    /**
     * Counts a Web Audio voice that started on `bus`, for ducking.
     *
     * @internal Called by `BrioAudio`.
     */
    public static voiceStarted(bus: AudioBusName): void {
        if (BrioAudioMixer.#bus(bus).voices++ === 0) BrioAudioMixer.#onBusActivity(bus, true);
    }

    /**
     * Counts a Web Audio voice that ended on `bus`.
     *
     * @internal Called by `BrioAudio`.
     */
    public static voiceEnded(bus: AudioBusName): void {
        const state = BrioAudioMixer.#bus(bus);
        if (state.voices === 0) return;
        state.voices--;
        if (state.voices === 0) BrioAudioMixer.#onBusActivity(bus, false);
    }

    // #region --> VOICE BUDGET

    /**
     * Most voices that play through a source node at once (default `32`). Over the budget, the least important
     * voices become **virtual**: their sound keeps its place in time without playing, and they play again, from
     * where they would be, when they are among the most important again. Importance is the voice's `priority`
     * first, then its audibility (audio, bus and master volumes, and distance for positional sound). Lowering the
     * budget takes effect at the next `updateVoices()` (each frame in a game).
     *
     * @example
     * ```ts
     * BrioAudioMixer.voiceBudget = 24; // mobile
     * ```
     */
    public static get voiceBudget(): number {
        return BrioAudioMixer.#voiceBudget;
    }

    public static set voiceBudget(value: number) {
        if (!Number.isFinite(value) || value < 1)
            throw new RangeError("voiceBudget must be at least 1");
        BrioAudioMixer.#voiceBudget = Math.floor(value);
    }

    /**
     * Counts of real and virtual voices, overall and per bus. Allocates a new object: read it for debugging and
     * overlays, not every frame in a hot path.
     */
    public static get voiceStats(): BrioVoiceStats {
        const buses: Record<string, BrioVoiceCounts> = {};
        let real = 0;
        let virtual = 0;
        for (const voice of BrioAudioMixer.#budgetVoices) {
            const counts = (buses[voice.bus] ??= { real: 0, virtual: 0 });
            if (voice.isVirtual) {
                virtual++;
                counts.virtual++;
            } else {
                real++;
                counts.real++;
            }
        }
        return { budget: BrioAudioMixer.#voiceBudget, real, virtual, buses };
    }

    /**
     * Adds a starting voice to the budget and says whether it gets a source node now. When the budget is full, the
     * least important real voice becomes virtual if the new voice is more important; otherwise the new voice
     * starts virtual.
     *
     * @internal Called by `BrioAudio` before it creates a source.
     * @returns `true` to start the voice real
     */
    public static admitVoice(voice: BrioBudgetVoice): boolean {
        const voices = BrioAudioMixer.#budgetVoices;
        let real = 0;
        let weakest: BrioBudgetVoice | undefined;
        let weakestAudibility = Infinity;
        for (let i = 0; i < voices.length; i++) {
            const other = voices[i];
            if (other.isVirtual) continue;
            real++;
            const audibility = other.audibility();
            if (
                weakest === undefined ||
                other.priority < weakest.priority ||
                (other.priority === weakest.priority && audibility < weakestAudibility)
            ) {
                weakest = other;
                weakestAudibility = audibility;
            }
        }
        voices.push(voice);
        if (real < BrioAudioMixer.#voiceBudget) return true;
        if (
            weakest !== undefined &&
            (voice.priority > weakest.priority ||
                (voice.priority === weakest.priority &&
                    voice.audibility() > weakestAudibility * HYSTERESIS))
        ) {
            weakest.virtualize();
            return true;
        }
        return false;
    }

    /**
     * Removes an ended voice from the budget.
     *
     * @internal Called by `BrioAudio`.
     */
    public static releaseVoice(voice: BrioBudgetVoice): void {
        const voices = BrioAudioMixer.#budgetVoices;
        const i = voices.indexOf(voice);
        if (i === -1) return;
        voices[i] = voices[voices.length - 1];
        voices.pop();
    }

    /**
     * Ranks every voice by priority and audibility, ends virtual voices whose sound would have finished, and gives
     * source nodes to the `voiceBudget` most important voices (a real voice keeps its place against a virtual one
     * of the same priority unless that one is 10% more audible, so near-equal voices do not flap). `BrioGame` calls
     * it once per frame, after positional sound is placed.
     *
     * @example
     * ```ts
     * BrioAudioMixer.updateVoices(); // in a custom loop without BrioGame
     * ```
     */
    public static updateVoices(): void {
        const voices = BrioAudioMixer.#budgetVoices;
        // An ending voice leaves the list (the last one takes its place) and its callback may end others
        for (let i = voices.length - 1; i >= 0; i--) {
            const voice = voices[i];
            if (voice !== undefined && voice.isVirtual) voice.expire();
        }
        const count = voices.length;
        if (count === 0) return;
        let real = 0;
        for (let i = 0; i < count; i++) if (!voices[i].isVirtual) real++;
        const budget = BrioAudioMixer.#voiceBudget;
        // Nothing virtual and room to spare: nothing to rank
        if (real === count && count <= budget) return;
        if (BrioAudioMixer.#scores.length < count)
            BrioAudioMixer.#scores = new Float64Array(count * 2);
        const scores = BrioAudioMixer.#scores;
        for (let i = 0; i < count; i++) {
            const voice = voices[i];
            scores[i] = voice.audibility() * (voice.isVirtual ? 1 : HYSTERESIS);
        }
        // Insertion sort of voices and scores together: few voices change place between frames
        for (let i = 1; i < count; i++) {
            const voice = voices[i];
            const score = scores[i];
            let j = i - 1;
            while (
                j >= 0 &&
                (voices[j].priority < voice.priority ||
                    (voices[j].priority === voice.priority && scores[j] < score))
            ) {
                voices[j + 1] = voices[j];
                scores[j + 1] = scores[j];
                j--;
            }
            voices[j + 1] = voice;
            scores[j + 1] = score;
        }
        // Free sources first, so there are never more than the budget at once
        for (let i = budget; i < count; i++) if (!voices[i].isVirtual) voices[i].virtualize();
        const top = Math.min(budget, count);
        for (let i = 0; i < top; i++) if (voices[i].isVirtual) voices[i].realize();
    }

    // #endregion

    /**
     * Registers a fallback `HTMLAudioElement`, so `suspend()` pauses it and `resume()` restarts it.
     *
     * @internal Called by `BrioAudio` and the players built on it.
     * @returns Unregisters it
     */
    public static trackElement(element: HTMLAudioElement): () => void {
        BrioAudioMixer.#elements.add(element);
        return () => {
            BrioAudioMixer.#elements.delete(element);
        };
    }

    /**
     * Whether `suspend()` holds the context suspended (until `resume()` or `unlock()`), e.g. while the game is
     * paused.
     */
    public static get isSuspended(): boolean {
        return BrioAudioMixer.#held;
    }

    /**
     * Resumes the `AudioContext` and releases the hold taken by `suspend()`. Must run inside (or after) a user
     * gesture to satisfy autoplay policies.
     *
     * @returns Resolves to `true` once the context is running (always `true` in fallback mode)
     * @example
     * ```ts
     * button.addEventListener("click", () => void BrioAudioMixer.unlock());
     * ```
     */
    public static async unlock(): Promise<boolean> {
        BrioAudioMixer.#held = false;
        const context = BrioAudioMixer.context;
        if (!context) return true;
        if (context.state !== "running") {
            try {
                await context.resume();
            } catch {
                return false;
            }
        }
        const running = context.state === "running";
        if (running) BrioAudioMixer.#removeUnlockListeners();
        return running;
    }

    /**
     * Installs one-shot listeners that call `unlock()` on the first user gesture on `target`
     * (done automatically when the context is created; the default target is `document`).
     *
     * @param target Event target receiving user gestures
     */
    public static enableAutoUnlock(target?: EventTarget): void {
        const eventTarget = target ?? (typeof document !== "undefined" ? document : undefined);
        if (!eventTarget || BrioAudioMixer.#unlockTarget === eventTarget) return;
        BrioAudioMixer.#removeUnlockListeners();
        const handler = (): void => {
            // A paused game keeps its audio suspended; the listeners stay until resume() or unlock()
            if (BrioAudioMixer.#held) return;
            void BrioAudioMixer.unlock();
        };
        for (const type of UNLOCK_EVENTS) eventTarget.addEventListener(type, handler);
        BrioAudioMixer.#unlockTarget = eventTarget;
        BrioAudioMixer.#unlockHandler = handler;
    }

    /**
     * Suspends the `AudioContext` (e.g. while the game is paused or the tab is hidden) and holds it suspended:
     * user gestures no longer auto-unlock it until `resume()` or `unlock()`. Never creates the context; in fallback
     * mode (`HTMLAudioElement`) it only sets the hold.
     *
     * @example
     * ```ts
     * document.addEventListener("visibilitychange", () => {
     *     if (document.hidden) void BrioAudioMixer.suspend();
     *     else void BrioAudioMixer.resume();
     * });
     * ```
     */
    public static async suspend(): Promise<void> {
        if (!BrioAudioMixer.#held) {
            // The fallback has no context to suspend: pause its playing elements instead
            for (const element of BrioAudioMixer.#elements) {
                if (!element.paused) {
                    element.pause();
                    BrioAudioMixer.#suspendedElements.push(element);
                }
            }
        }
        BrioAudioMixer.#held = true;
        const context = BrioAudioMixer.#context;
        if (context && context.state === "running") await context.suspend();
    }

    /**
     * Releases the hold taken by `suspend()` and resumes the `AudioContext` if one exists (it is never created here).
     * Outside a user gesture the browser may keep the context suspended; it then starts on the next gesture.
     *
     * @returns Resolves to `true` once the context is running (always `true` without a context)
     * @example
     * ```ts
     * void BrioAudioMixer.resume();
     * ```
     */
    public static async resume(): Promise<boolean> {
        BrioAudioMixer.#held = false;
        for (const element of BrioAudioMixer.#suspendedElements.splice(0)) {
            if (BrioAudioMixer.#elements.has(element)) playQuietly(element);
        }
        const context = BrioAudioMixer.#context;
        if (!context) return true;
        try {
            // Called even when the state still reads "running": a suspend() issued just before may not have
            // settled yet, and resuming a running context is a no-op
            await context.resume();
        } catch {
            return false;
        }
        const running = context.state === "running";
        if (running) BrioAudioMixer.#removeUnlockListeners();
        return running;
    }

    /**
     * Decodes encoded audio bytes into an `AudioBuffer` on the shared context.
     *
     * @param data Encoded audio file bytes (`.wav`, `.mp3`, `.ogg`, ...)
     * @returns The decoded buffer, or `undefined` in fallback mode
     */
    public static async decode(data: ArrayBuffer): Promise<AudioBuffer | undefined> {
        const context = BrioAudioMixer.context;
        if (!context) return undefined;
        return context.decodeAudioData(data);
    }

    /**
     * Registers a callback re-run whenever a bus volume or mute changes (used by fallback audios).
     *
     * @param listener Callback to register
     * @returns Function that unregisters the callback
     * @internal
     */
    public static onVolumeChange(listener: () => void): () => void {
        BrioAudioMixer.#volumeListeners.add(listener);
        return () => BrioAudioMixer.#volumeListeners.delete(listener);
    }

    /**
     * Closes the context, removes unlock listeners, and restores default volumes (used by tests and teardown).
     */
    public static reset(): void {
        BrioAudioMixer.#removeUnlockListeners();
        const context = BrioAudioMixer.#context;
        if (context && typeof context.close === "function") void context.close().catch(() => {});
        BrioAudioMixer.#context = undefined;
        BrioAudioMixer.#held = false;
        const buses = BrioAudioMixer.#buses;
        buses.clear();
        buses.set("master", busState("master", undefined));
        buses.set("bgm", busState("bgm", "master"));
        buses.set("sfx", busState("sfx", "master"));
        BrioAudioMixer.#duckRules.length = 0;
        BrioAudioMixer.#warnedBuses.clear();
        BrioAudioMixer.#budgetVoices.length = 0;
        BrioAudioMixer.#voiceBudget = 32;
        BrioAudioMixer.#elements.clear();
        BrioAudioMixer.#suspendedElements.length = 0;
        BrioAudioMixer.#volumeListeners.clear();
    }

    static #contextConstructor(): (new () => AudioContext) | undefined {
        if (typeof AudioContext !== "undefined") return AudioContext;
        // Safari before 14.1 only has the prefixed constructor, which the DOM types do not declare
        const scope: object = globalThis;
        const legacy: unknown =
            "webkitAudioContext" in scope ? scope.webkitAudioContext : undefined;
        return isAudioContextConstructor(legacy) ? legacy : undefined;
    }

    static #createBuses(context: AudioContext): void {
        // Map order puts every parent before its children
        for (const state of BrioAudioMixer.#buses.values())
            BrioAudioMixer.#createBusNode(context, state);
        for (const state of BrioAudioMixer.#buses.values()) BrioAudioMixer.#applyBus(state);
    }

    static #createBusNode(context: AudioContext, state: BusState): void {
        state.gain = context.createGain();
        const parent =
            state.parent === undefined ? undefined : BrioAudioMixer.#buses.get(state.parent);
        state.gain.connect(parent?.gain ?? context.destination);
    }

    /** The state of `bus`; an unknown bus warns once and stands for `"master"`. */
    static #bus(bus: AudioBusName): BusState {
        const state = BrioAudioMixer.#buses.get(bus);
        if (state !== undefined) return state;
        if (!BrioAudioMixer.#warnedBuses.has(bus)) {
            BrioAudioMixer.#warnedBuses.add(bus);
            BrioConsole.report(
                "warn",
                `BrioAudioMixer: unknown bus '${bus}', using "master" (see addBus)`,
            );
        }
        const master = BrioAudioMixer.#buses.get("master");
        if (master === undefined) throw new Error('BrioAudioMixer: the "master" bus is missing.');
        return master;
    }

    /**
     * Writes the bus gain (`volume * duck`, or `0` when muted): at once, or along a linear ramp of `ramp` seconds.
     * Scheduled ramps are cancelled first, so a later write always wins.
     */
    static #applyBus(state: BusState, ramp: number = 0): void {
        const param = state.gain?.gain;
        if (param) {
            const value = state.muted ? 0 : state.volume * state.duck;
            const context = BrioAudioMixer.#context;
            if (context && typeof param.cancelScheduledValues === "function") {
                const now = context.currentTime;
                param.cancelScheduledValues(now);
                if (ramp > 0) {
                    param.setValueAtTime(param.value, now);
                    param.linearRampToValueAtTime(value, now + ramp);
                } else {
                    param.setValueAtTime(value, now);
                    param.value = value;
                }
            } else {
                param.value = value;
            }
        }
        BrioAudioMixer.#volumeListeners.forEach((listener) => listener());
    }

    static #onBusActivity(bus: AudioBusName, active: boolean): void {
        const rules = BrioAudioMixer.#duckRules;
        for (let i = 0; i < rules.length; i++) {
            const rule = rules[i];
            if (rule.by === bus)
                BrioAudioMixer.#updateDuck(rule.target, active ? rule.attack : rule.release);
        }
    }

    /** Recomputes the duck factor of `target` from its active rules and ramps to it when it changed. */
    static #updateDuck(target: AudioBusName, ramp: number): void {
        let duck = 1;
        const rules = BrioAudioMixer.#duckRules;
        for (let i = 0; i < rules.length; i++) {
            const rule = rules[i];
            if (rule.target === target && BrioAudioMixer.#bus(rule.by).voices > 0) {
                duck = Math.min(duck, rule.amount);
            }
        }
        const state = BrioAudioMixer.#bus(target);
        if (state.duck === duck) return;
        state.duck = duck;
        BrioAudioMixer.#applyBus(state, ramp);
    }

    static #removeUnlockListeners(): void {
        const target = BrioAudioMixer.#unlockTarget;
        const handler = BrioAudioMixer.#unlockHandler;
        if (target && handler) {
            for (const type of UNLOCK_EVENTS) target.removeEventListener(type, handler);
        }
        BrioAudioMixer.#unlockTarget = undefined;
        BrioAudioMixer.#unlockHandler = undefined;
    }
}
