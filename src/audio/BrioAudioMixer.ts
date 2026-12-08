/**
 * Mixing bus a `BrioAudio` is routed through. `"bgm"` and `"sfx"` feed `"master"`, which feeds the speakers.
 */
export type AudioBusName = "master" | "bgm" | "sfx";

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
    volume: number;
    muted: boolean;
    /** Gain factor applied by ducking rules (`1` when not ducked). */
    duck: number;
    gain?: GainNode;
}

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
    readonly by: Exclude<AudioBusName, "master">;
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
    readonly target: Exclude<AudioBusName, "master">;
    readonly by: Exclude<AudioBusName, "master">;
    readonly amount: number;
    readonly attack: number;
    readonly release: number;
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
    static readonly #buses: Record<AudioBusName, BusState> = {
        master: { volume: 1, muted: false, duck: 1 },
        bgm: { volume: 1, muted: false, duck: 1 },
        sfx: { volume: 1, muted: false, duck: 1 },
    };
    static readonly #duckRules: DuckRule[] = [];
    /** Web Audio voices playing on each bus (counted for ducking). */
    static readonly #activeVoices: Record<AudioBusName, number> = { master: 0, bgm: 0, sfx: 0 };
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
        return BrioAudioMixer.#buses[bus].gain;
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
        const state = BrioAudioMixer.#buses[bus];
        state.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
        BrioAudioMixer.#applyBus(state);
    }

    /**
     * Volume of `bus` in `[0, 1]` (ignoring mutes).
     *
     * @param bus Target bus
     */
    public static getVolume(bus: AudioBusName): number {
        return BrioAudioMixer.#buses[bus].volume;
    }

    /**
     * Mutes or unmutes `bus` without losing its volume.
     *
     * @param bus Target bus
     * @param muted `true` to silence the bus
     */
    public static mute(bus: AudioBusName, muted: boolean = true): void {
        const state = BrioAudioMixer.#buses[bus];
        state.muted = muted;
        BrioAudioMixer.#applyBus(state);
    }

    /**
     * Whether `bus` is muted.
     *
     * @param bus Target bus
     */
    public static isMuted(bus: AudioBusName): boolean {
        return BrioAudioMixer.#buses[bus].muted;
    }

    /**
     * Audible volume of `bus` after its own and the master volume and mutes (`0` when muted).
     *
     * @param bus Target bus
     * @returns Effective linear volume in `[0, 1]`
     */
    public static effectiveVolume(bus: AudioBusName): number {
        const master = BrioAudioMixer.#buses.master;
        const masterVolume = master.muted ? 0 : master.volume;
        if (bus === "master") return masterVolume;
        const state = BrioAudioMixer.#buses[bus];
        return state.muted ? 0 : state.volume * state.duck * masterVolume;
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
    public static duck(
        target: Exclude<AudioBusName, "master">,
        options: BrioDuckOptions,
    ): () => void {
        if (target === options.by) throw new Error("BrioAudioMixer.duck: a bus cannot duck itself");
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
        if (BrioAudioMixer.#activeVoices[bus]++ === 0) BrioAudioMixer.#onBusActivity(bus, true);
    }

    /**
     * Counts a Web Audio voice that ended on `bus`.
     *
     * @internal Called by `BrioAudio`.
     */
    public static voiceEnded(bus: AudioBusName): void {
        const count = BrioAudioMixer.#activeVoices[bus];
        if (count === 0) return;
        BrioAudioMixer.#activeVoices[bus] = count - 1;
        if (count === 1) BrioAudioMixer.#onBusActivity(bus, false);
    }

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
        for (const bus of Object.values(BrioAudioMixer.#buses)) {
            bus.volume = 1;
            bus.muted = false;
            bus.duck = 1;
            bus.gain = undefined;
        }
        BrioAudioMixer.#duckRules.length = 0;
        BrioAudioMixer.#activeVoices.master = 0;
        BrioAudioMixer.#activeVoices.bgm = 0;
        BrioAudioMixer.#activeVoices.sfx = 0;
        BrioAudioMixer.#elements.clear();
        BrioAudioMixer.#suspendedElements.length = 0;
        BrioAudioMixer.#volumeListeners.clear();
    }

    static #contextConstructor(): (new () => AudioContext) | undefined {
        if (typeof globalThis === "undefined") return undefined;
        const g = globalThis as unknown as {
            AudioContext?: new () => AudioContext;
            webkitAudioContext?: new () => AudioContext;
        };
        return g.AudioContext ?? g.webkitAudioContext;
    }

    static #createBuses(context: AudioContext): void {
        const buses = BrioAudioMixer.#buses;
        buses.master.gain = context.createGain();
        buses.master.gain.connect(context.destination);
        buses.bgm.gain = context.createGain();
        buses.bgm.gain.connect(buses.master.gain);
        buses.sfx.gain = context.createGain();
        buses.sfx.gain.connect(buses.master.gain);
        for (const bus of Object.values(buses)) BrioAudioMixer.#applyBus(bus);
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
            if (rule.target === target && BrioAudioMixer.#activeVoices[rule.by] > 0) {
                duck = Math.min(duck, rule.amount);
            }
        }
        const state = BrioAudioMixer.#buses[target];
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
