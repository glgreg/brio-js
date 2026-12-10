import type { BrioAudio, BrioRoutedVoice } from "../assets/BrioAudio";
import { BrioCamera2D } from "../cameras/BrioCamera2D";
import { BrioCamera3D } from "../cameras/BrioCamera3D";
import type { Vec2 } from "../math/vec2";
import type { Vec3 } from "../math/vec3";
import type { Mat4 } from "../math/mat4";
import { BrioAudioMixer } from "./BrioAudioMixer";
import { ScratchVec2 } from "../math/scratch";

/**
 * How a positional sound fades and pans. Distances are world units: meters in 3D, world pixels in 2D. Defaults are
 * the Web Audio `PannerNode` defaults, except `refDistance` in 2D.
 *
 * @example
 * ```ts
 * const options: BrioSpatialSoundOptions = { loop: true, refDistance: 2, maxDistance: 30 };
 * ```
 */
export interface BrioSpatialSoundOptions {
    /**
     * Plays the sound in a loop until `stop()`.
     * @default false
     */
    readonly loop?: boolean;
    /**
     * Rank under the mixer's real-voice budget (`BrioAudioMixer.voiceBudget`), instead of the audio's `priority`.
     * Within a priority, nearer and louder sounds keep their source nodes first.
     */
    readonly priority?: number;
    /**
     * Gain of this sound in `[0, 1]`, on top of the audio's own volume and its bus.
     * @default 1
     */
    readonly volume?: number;
    /**
     * Panning algorithm of 3D sounds: `"equalpower"` is cheap, `"HRTF"` sounds more spatial on headphones.
     * @default "equalpower"
     */
    readonly panningModel?: PanningModelType;
    /**
     * How the gain falls with distance: `"inverse"`, `"linear"` or `"exponential"`, as in the Web Audio API.
     * @default "inverse"
     */
    readonly distanceModel?: DistanceModelType;
    /**
     * Distance from which the gain starts to fall.
     * @default 1 in 3D, 100 (world pixels) in 2D
     */
    readonly refDistance?: number;
    /**
     * Distance beyond which the gain stops falling (the `"linear"` model reaches its floor there).
     * @default 10000
     */
    readonly maxDistance?: number;
    /**
     * How fast the gain falls past `refDistance`.
     * @default 1
     */
    readonly rolloffFactor?: number;
    /**
     * Angle in degrees of the full-gain cone around the emitter's forward axis (3D only).
     * @default 360
     */
    readonly coneInnerAngle?: number;
    /**
     * Angle in degrees outside of which the gain is `coneOuterGain` (3D only).
     * @default 360
     */
    readonly coneOuterAngle?: number;
    /**
     * Gain outside the outer cone, in `[0, 1]` (3D only).
     * @default 0
     */
    readonly coneOuterGain?: number;
    /**
     * Local axis of the emitting object that the cones point along (3D only).
     * @default { x: 0, y: 0, z: -1 }
     */
    readonly forward?: Vec3;
}

/**
 * Where the audio listener is and where it faces. `forward` and `up` need not be normalized.
 *
 * @example
 * ```ts
 * game.audio.listener = { position: head, forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } };
 * ```
 */
export interface BrioAudioListenerPose {
    /** World position of the listener. */
    readonly position: Vec3;
    /** Direction the listener faces. */
    readonly forward: Vec3;
    /** Up direction of the listener's head. */
    readonly up: Vec3;
}

/**
 * A positional sound saved by a checkpoint (`game.createCheckPoint()`): what played, where, and how far in.
 *
 * @internal
 */
export interface BrioAudioEmitterState {
    readonly audio: BrioAudio;
    readonly target: BrioSpatialTarget | undefined;
    readonly position: Vec3;
    readonly is3D: boolean;
    readonly options: BrioSpatialSoundOptions;
    /** Seconds into the audio. */
    readonly time: number;
}

/** What a sound can be attached to: anything with a 2D or 3D transform. */
export type BrioSpatialTarget =
    | {
          /** A 2D transform, such as `BrioObject2D.transform`. */
          readonly transform: {
              /**
               * Writes the world position into `out`.
               *
               * @param out Receives the world position
               */
              getWorldPosition(out: { x: number; y: number }): unknown;
          };
      }
    | {
          /** A 3D transform, such as `BrioObject3D.transform`. */
          readonly transform: {
              /** World matrix: its translation places the sound and its rotation aims the cones. */
              readonly worldMatrix: Mat4;
          };
      };

/** A listener source: a camera, a pose, or `undefined` for the first camera of the active scene or the game. */
export type BrioAudioListenerSource =
    | BrioCamera2D
    | BrioCamera3D
    | BrioAudioListenerPose
    | undefined;

/** Platform defaults of the panner options. */
const DEFAULT_MAX_DISTANCE = 10000;
const DEFAULT_2D_REF_DISTANCE = 100;

/** Scratch storage, so updates do not allocate. */
const SCRATCH_2D = new ScratchVec2();
const SCREEN_CENTER = new ScratchVec2();

/**
 * Gain of the Web Audio distance models (Web Audio API, `PannerNode` distance models), used where no
 * `PannerNode` does the work: 2D sounds and the `HTMLAudioElement` fallback.
 *
 * @param model Distance model
 * @param distance Distance between listener and emitter
 * @param ref `refDistance`
 * @param max `maxDistance`
 * @param rolloff `rolloffFactor`
 * @returns Gain in `[0, 1]`
 * @example
 * ```ts
 * distanceGain("inverse", 4, 1, 10000, 1); // 0.25
 * ```
 */
export function distanceGain(
    model: DistanceModelType,
    distance: number,
    ref: number,
    max: number,
    rolloff: number,
): number {
    if (model === "linear") {
        const d = Math.min(Math.max(distance, ref), max);
        const r = Math.min(Math.max(rolloff, 0), 1);
        return max > ref ? 1 - (r * (d - ref)) / (max - ref) : 1;
    }
    const d = Math.max(distance, ref);
    if (ref <= 0) return d > 0 ? 0 : 1;
    if (model === "exponential") return Math.pow(d / ref, -rolloff);
    return ref / (ref + rolloff * (d - ref));
}

const clamp01 = (value: number): number => (value > 1 ? 1 : value < 0 ? 0 : value);

/** Writes a position or orientation through `AudioParam`s when present, else through the legacy setter. */
const hasParams = (node: object, name: string): boolean => name in node;

/**
 * One playing positional sound: at a fixed point (`game.audio.playAt`) or following an object
 * (`game.audio.playOn`). Created by `BrioSpatialAudio`; updated once per frame.
 *
 * @example
 * ```ts
 * const hum = game.audio.playOn(generator, "aud_hum", { loop: true, refDistance: 3 });
 * hum.stop();
 * ```
 */
export class BrioAudioEmitter {
    readonly #audio: BrioAudio;
    readonly #target: BrioSpatialTarget | undefined;
    /** Fixed position (`playAt`), also used when the target is gone. */
    readonly #position: { x: number; y: number; z: number };
    readonly #is3D: boolean;
    readonly #volume: number;
    readonly #model: DistanceModelType;
    readonly #ref: number;
    readonly #max: number;
    readonly #rolloff: number;
    readonly #directional: boolean;
    readonly #forward: Vec3;
    readonly #onFinish: (emitter: BrioAudioEmitter) => void;
    readonly #options: BrioSpatialSoundOptions;
    /** Gain at the listener for this frame (volume and distance), for the voice budget. */
    #audibility: number;

    #voice: BrioRoutedVoice | undefined;
    #panner: PannerNode | undefined;
    #stereo: StereoPannerNode | undefined;
    #gain: GainNode | undefined;
    #element: HTMLAudioElement | undefined;
    #untrackElement: (() => void) | undefined;
    #playing: boolean = true;

    /** @internal Use `game.audio.playAt()` or `playOn()`. */
    constructor(
        audio: BrioAudio,
        target: BrioSpatialTarget | undefined,
        position: Vec2 | Vec3 | undefined,
        options: BrioSpatialSoundOptions,
        onFinish: (emitter: BrioAudioEmitter) => void,
        offset: number = 0,
        listener?: SpatialListenerState,
    ) {
        this.#audio = audio;
        this.#options = options;
        this.#target = target;
        this.#is3D = target
            ? "worldMatrix" in target.transform
            : position !== undefined && typeof (position as Vec3).z === "number";
        this.#position = {
            x: position?.x ?? 0,
            y: position?.y ?? 0,
            z: (position as Vec3 | undefined)?.z ?? 0,
        };
        this.#volume = clamp01(options.volume ?? 1);
        this.#audibility = this.#volume;
        this.#model = options.distanceModel ?? "inverse";
        this.#ref = Math.max(0, options.refDistance ?? (this.#is3D ? 1 : DEFAULT_2D_REF_DISTANCE));
        this.#max = Math.max(this.#ref, options.maxDistance ?? DEFAULT_MAX_DISTANCE);
        this.#rolloff = Math.max(0, options.rolloffFactor ?? 1);
        const inner = options.coneInnerAngle ?? 360;
        const outer = options.coneOuterAngle ?? 360;
        this.#directional = this.#is3D && (inner < 360 || outer < 360);
        const f = options.forward ?? { x: 0, y: 0, z: -1 };
        this.#forward = { x: f.x, y: f.y, z: f.z };
        this.#onFinish = onFinish;

        const loop = options.loop === true;
        if (listener) {
            // Measured before the voice starts, so the budget ranks a new sound by its real distance
            if (target) {
                const transform = target.transform;
                if ("worldMatrix" in transform) {
                    const m = transform.worldMatrix;
                    this.#position.x = m[12];
                    this.#position.y = m[13];
                    this.#position.z = m[14];
                } else {
                    transform.getWorldPosition(SCRATCH_2D);
                    this.#position.x = SCRATCH_2D.x;
                    this.#position.y = SCRATCH_2D.y;
                }
            }
            this.#audibility = this.#gainAt(listener);
        }
        if (audio.usesWebAudio) {
            this.#voice = audio.startRoutedVoice(
                loop,
                (output, context) => {
                    if (this.#is3D) {
                        const panner = context.createPanner();
                        panner.panningModel = options.panningModel ?? "equalpower";
                        panner.distanceModel = this.#model;
                        panner.refDistance = this.#ref;
                        panner.maxDistance = this.#max;
                        panner.rolloffFactor = this.#rolloff;
                        panner.coneInnerAngle = inner;
                        panner.coneOuterAngle = outer;
                        panner.coneOuterGain = clamp01(options.coneOuterGain ?? 0);
                        const gain = context.createGain();
                        gain.gain.value = this.#volume;
                        panner.connect(gain);
                        gain.connect(output);
                        this.#panner = panner;
                        this.#gain = gain;
                        return panner;
                    }
                    const stereo = context.createStereoPanner();
                    const gain = context.createGain();
                    stereo.connect(gain);
                    gain.connect(output);
                    this.#stereo = stereo;
                    this.#gain = gain;
                    return stereo;
                },
                this.#finish,
                { offset, priority: options.priority, audibility: this.#getAudibility },
            );
            if (this.#voice === undefined) this.#finish();
        } else if (audio.isLoaded) {
            const element = audio.element.cloneNode(true) as HTMLAudioElement;
            element.loop = loop;
            element.volume = 0;
            if (offset > 0) element.currentTime = offset;
            element.onended = this.#finish;
            this.#element = element;
            this.#untrackElement = BrioAudioMixer.trackElement(element);
            try {
                const result = element.play() as Promise<void> | undefined;
                result?.catch(() => undefined);
            } catch {
                // Autoplay blocked: the sound stays silent
            }
        } else {
            this.#finish();
        }
    }

    /**
     * What a checkpoint needs to play this sound again from where it is, or `undefined` once it ended.
     *
     * @internal
     */
    public captureState(): BrioAudioEmitterState | undefined {
        if (!this.#playing) return undefined;
        const time =
            this.#voice !== undefined
                ? this.#audio.routedVoicePosition(this.#voice)
                : (this.#element?.currentTime ?? 0);
        if (time === undefined) return undefined;
        const p = this.#position;
        return {
            audio: this.#audio,
            target: this.#target,
            position: { x: p.x, y: p.y, z: p.z },
            is3D: this.#is3D,
            options: this.#options,
            time,
        };
    }

    /** The audio this emitter plays. */
    public get audio(): BrioAudio {
        return this.#audio;
    }

    /** Whether the sound is still playing (`false` once it ends or is stopped). */
    public get isPlaying(): boolean {
        return this.#playing;
    }

    /** Whether the sound is positioned in 3D (`PannerNode`) rather than 2D (stereo pan and distance gain). */
    public get is3D(): boolean {
        return this.#is3D;
    }

    /** The object the sound follows, if any. */
    public get target(): BrioSpatialTarget | undefined {
        return this.#target;
    }

    /**
     * The node that places the sound: a `PannerNode` in 3D, a `StereoPannerNode` in 2D, `undefined` in the
     * `HTMLAudioElement` fallback or once stopped. For inspection; the emitter writes it every frame.
     */
    public get node(): PannerNode | StereoPannerNode | undefined {
        return this.#panner ?? this.#stereo;
    }

    /**
     * Moves a fixed-point sound (`playAt`). Ignored for a sound that follows an object.
     *
     * @param x World X
     * @param y World Y
     * @param z World Z (3D)
     * @example
     * ```ts
     * siren.setPosition(car.x, car.y);
     * ```
     */
    public setPosition(x: number, y: number, z: number = 0): void {
        this.#position.x = x;
        this.#position.y = y;
        this.#position.z = z;
    }

    /**
     * Stops the sound. Does nothing once it has ended.
     *
     * @example
     * ```ts
     * engine.stop();
     * ```
     */
    public stop(): void {
        if (!this.#playing) return;
        if (this.#voice !== undefined) {
            // Ends through `#finish`, via the voice's stop callback
            this.#audio.stopRoutedVoice(this.#voice);
            return;
        }
        this.#element?.pause();
        this.#finish();
    }

    /**
     * Places the sound for this frame relative to the listener.
     *
     * @internal
     */
    public update(listener: SpatialListenerState): void {
        if (!this.#playing) return;
        const p = this.#position;
        const target = this.#target;
        let fx = 0;
        let fy = 0;
        let fz = 0;
        if (target) {
            const transform = target.transform;
            if ("worldMatrix" in transform) {
                const m = transform.worldMatrix;
                p.x = m[12];
                p.y = m[13];
                p.z = m[14];
                if (this.#directional) {
                    const a = this.#forward;
                    fx = m[0] * a.x + m[4] * a.y + m[8] * a.z;
                    fy = m[1] * a.x + m[5] * a.y + m[9] * a.z;
                    fz = m[2] * a.x + m[6] * a.y + m[10] * a.z;
                }
            } else {
                transform.getWorldPosition(SCRATCH_2D);
                p.x = SCRATCH_2D.x;
                p.y = SCRATCH_2D.y;
            }
        } else if (this.#directional) {
            fx = this.#forward.x;
            fy = this.#forward.y;
            fz = this.#forward.z;
        }

        const gain = this.#gainAt(listener);
        this.#audibility = gain;

        const panner = this.#panner;
        if (panner) {
            if (hasParams(panner, "positionX")) {
                if (panner.positionX.value !== p.x) panner.positionX.value = p.x;
                if (panner.positionY.value !== p.y) panner.positionY.value = p.y;
                if (panner.positionZ.value !== p.z) panner.positionZ.value = p.z;
                if (this.#directional) {
                    panner.orientationX.value = fx;
                    panner.orientationY.value = fy;
                    panner.orientationZ.value = fz;
                }
            } else {
                panner.setPosition(p.x, p.y, p.z);
                if (this.#directional) panner.setOrientation(fx, fy, fz);
            }
            return;
        }

        const stereo = this.#stereo;
        if (stereo) {
            const dx = p.x - listener.x;
            const halfWidth = listener.halfWidth > 0 ? listener.halfWidth : 1;
            const pan = Math.max(-1, Math.min(1, dx / halfWidth));
            if (stereo.pan.value !== pan) stereo.pan.value = pan;
            if (this.#gain && this.#gain.gain.value !== gain) this.#gain.gain.value = gain;
            return;
        }
        const element = this.#element;
        if (element) element.volume = clamp01(this.#audio.element.volume * gain);
    }

    readonly #getAudibility = (): number => this.#audibility;

    /** Gain at `listener` from the emitter's volume and its last known position. */
    #gainAt(listener: SpatialListenerState): number {
        const p = this.#position;
        const dx = p.x - listener.x;
        const dy = p.y - listener.y;
        const dz = this.#is3D ? p.z - listener.z : 0;
        return (
            this.#volume *
            distanceGain(
                this.#model,
                Math.sqrt(dx * dx + dy * dy + dz * dz),
                this.#ref,
                this.#max,
                this.#rolloff,
            )
        );
    }

    /** Releases the nodes once, when the sound ends or is stopped. */
    readonly #finish = (): void => {
        if (!this.#playing) return;
        this.#playing = false;
        this.#voice = undefined;
        this.#panner?.disconnect();
        this.#stereo?.disconnect();
        this.#gain?.disconnect();
        this.#panner = undefined;
        this.#stereo = undefined;
        this.#gain = undefined;
        if (this.#element) this.#element.onended = null;
        this.#element = undefined;
        this.#untrackElement?.();
        this.#untrackElement = undefined;
        this.#onFinish(this);
    };
}

/**
 * Listener state resolved once per frame for every emitter.
 *
 * @internal
 */
export interface SpatialListenerState {
    x: number;
    y: number;
    z: number;
    /** Half the visible width of a 2D listener camera, in world pixels (the pan range of 2D sounds). */
    halfWidth: number;
}

/** Provides the default listener cameras and the fallback view width. */
export interface BrioSpatialAudioHost {
    /** First 3D camera, then first 2D camera, of the active scene and then of the game. */
    defaultListener(): BrioCamera2D | BrioCamera3D | undefined;
    /** Width of the game view, used as the 2D pan range when the listener is not a 2D camera. */
    width(): number;
    /** Looks up a preloaded audio by name. */
    getAudio(name: string): BrioAudio;
}

/**
 * Positional sound for a game (`game.audio`): plays sounds at a point or on an object, and places them relative to
 * a listener (a camera by default) every frame. 3D sounds go through a Web Audio `PannerNode` (distance model,
 * cones, HRTF); 2D sounds through a `StereoPannerNode` panned by the horizontal offset to the camera and a gain
 * from distance. Without Web Audio, sounds fade with distance by volume only. The game updates it every frame
 * after the `preRender` systems, so positions are final for the frame.
 *
 * @example
 * ```ts
 * game.audio.playAt("aud_explosion", { x: 400, y: 120 });
 * const growl = game.audio.playOn(enemy, "aud_growl", { loop: true, refDistance: 2, maxDistance: 30 });
 * game.audio.listener = playerCamera;
 * ```
 */
export class BrioSpatialAudio {
    readonly #host: BrioSpatialAudioHost;
    readonly #emitters: BrioAudioEmitter[] = [];
    readonly #listenerState: SpatialListenerState = { x: 0, y: 0, z: 0, halfWidth: 0 };
    #listener: BrioAudioListenerSource = undefined;
    /** Last pose written to the context listener (`NaN` until the first write). */
    readonly #written = new Float64Array(9).fill(NaN);

    /** @internal Created by `BrioGame`. */
    constructor(host: BrioSpatialAudioHost) {
        this.#host = host;
    }

    /**
     * Where sounds are heard from: a camera, a pose (for example an XR head), or `undefined` for the first camera of
     * the active scene, then of the game (3D cameras first).
     */
    public get listener(): BrioAudioListenerSource {
        return this.#listener;
    }
    public set listener(value: BrioAudioListenerSource) {
        this.#listener = value;
    }

    /** Positional sounds playing now. */
    public get emitters(): readonly BrioAudioEmitter[] {
        return this.#emitters;
    }

    /**
     * Plays a sound at a fixed world point: 3D when `position` has a `z`, 2D otherwise.
     *
     * @param audio Preloaded audio or its name
     * @param position World position
     * @param options Distance, cone and loop options
     * @returns The playing emitter (already stopped when the audio cannot play)
     * @example
     * ```ts
     * game.audio.playAt("aud_shot", muzzle.transform.position);
     * ```
     */
    public playAt(
        audio: BrioAudio | string,
        position: Vec2 | Vec3,
        options: BrioSpatialSoundOptions = {},
    ): BrioAudioEmitter {
        return this.#start(audio, undefined, position, options);
    }

    /**
     * Plays a sound that follows an object's world position (and, in 3D, its forward axis for the cones) every
     * frame until it ends or `stop()`.
     *
     * @param target 2D or 3D object
     * @param audio Preloaded audio or its name
     * @param options Distance, cone and loop options
     * @returns The playing emitter (already stopped when the audio cannot play)
     * @example
     * ```ts
     * const engine = game.audio.playOn(car, "aud_engine", { loop: true, coneInnerAngle: 90, coneOuterAngle: 220 });
     * ```
     */
    public playOn(
        target: BrioSpatialTarget,
        audio: BrioAudio | string,
        options: BrioSpatialSoundOptions = {},
    ): BrioAudioEmitter {
        return this.#start(audio, target, undefined, options);
    }

    /**
     * Stops every positional sound, or those that follow `target`.
     *
     * @param target Object whose sounds stop; every sound when omitted
     * @example
     * ```ts
     * game.audio.stopAll(enemy); // before destroying it
     * ```
     */
    public stopAll(target?: BrioSpatialTarget): void {
        const emitters = this.#emitters;
        for (let i = emitters.length - 1; i >= 0; i--) {
            const emitter = emitters[i];
            if (target === undefined || emitter.target === target) emitter.stop();
        }
    }

    /**
     * Writes the listener pose and every emitter's position. `BrioGame` runs it once per frame, after the
     * `preRender` systems.
     *
     * @internal
     */
    public update(): void {
        const emitters = this.#emitters;
        if (emitters.length === 0) return;
        this.#updateListener();
        const state = this.#listenerState;
        for (let i = emitters.length - 1; i >= 0; i--) emitters[i].update(state);
    }

    /**
     * The positional sounds playing now, with how far in each is, for a checkpoint.
     *
     * @internal Called by `BrioGame` when it captures state.
     */
    public captureState(): BrioAudioEmitterState[] {
        const states: BrioAudioEmitterState[] = [];
        for (const emitter of this.#emitters) {
            const state = emitter.captureState();
            if (state !== undefined) states.push(state);
        }
        return states;
    }

    /**
     * Stops every positional sound and plays the captured ones again, each from the time it had reached. Sounds that
     * ended after the capture play again; sounds started after it stop.
     *
     * @internal Called by `BrioGame` when it restores a checkpoint.
     */
    public restoreState(states: readonly BrioAudioEmitterState[]): void {
        this.stopAll();
        for (const state of states) {
            this.#start(
                state.audio,
                state.target,
                state.target
                    ? undefined
                    : state.is3D
                      ? state.position
                      : { x: state.position.x, y: state.position.y },
                state.options,
                state.time,
            );
        }
    }

    #start(
        audio: BrioAudio | string,
        target: BrioSpatialTarget | undefined,
        position: Vec2 | Vec3 | undefined,
        options: BrioSpatialSoundOptions,
        offset: number = 0,
    ): BrioAudioEmitter {
        const resolved = typeof audio === "string" ? this.#host.getAudio(audio) : audio;
        this.#updateListener();
        const emitter = new BrioAudioEmitter(
            resolved,
            target,
            position,
            options,
            this.#remove,
            offset,
            this.#listenerState,
        );
        if (emitter.isPlaying) {
            this.#emitters.push(emitter);
            // Placed at once, so the first audible samples come from the right place
            emitter.update(this.#listenerState);
        }
        return emitter;
    }

    readonly #remove = (emitter: BrioAudioEmitter): void => {
        const emitters = this.#emitters;
        const index = emitters.indexOf(emitter);
        if (index === -1) return;
        emitters[index] = emitters[emitters.length - 1];
        emitters.pop();
    };

    /** Resolves the listener into `#listenerState` and writes its pose to the context listener when it changed. */
    #updateListener(): void {
        const source = this.#listener ?? this.#host.defaultListener();
        const state = this.#listenerState;
        let fx = 0;
        let fy = 0;
        let fz = -1;
        let ux = 0;
        let uy = 1;
        let uz = 0;
        if (source instanceof BrioCamera3D) {
            const p = source.position;
            const t = source.target;
            const u = source.up;
            state.x = p.x;
            state.y = p.y;
            state.z = p.z;
            fx = t.x - p.x;
            fy = t.y - p.y;
            fz = t.z - p.z;
            ux = u.x;
            uy = u.y;
            uz = u.z;
            state.halfWidth = this.#host.width() * 0.5;
        } else if (source instanceof BrioCamera2D) {
            const size = source.size;
            SCREEN_CENTER.x = size.x * 0.5;
            SCREEN_CENTER.y = size.y * 0.5;
            source.screenToWorld(SCREEN_CENTER, undefined, SCRATCH_2D);
            state.x = SCRATCH_2D.x;
            state.y = SCRATCH_2D.y;
            state.z = 0;
            state.halfWidth = (size.x * 0.5) / (source.zoom > 0 ? source.zoom : 1);
            // 2D worlds point Y down: the listener looks into the screen with up toward -Y
            uy = -1;
        } else if (source !== undefined) {
            state.x = source.position.x;
            state.y = source.position.y;
            state.z = source.position.z;
            fx = source.forward.x;
            fy = source.forward.y;
            fz = source.forward.z;
            ux = source.up.x;
            uy = source.up.y;
            uz = source.up.z;
            state.halfWidth = this.#host.width() * 0.5;
        } else {
            state.x = 0;
            state.y = 0;
            state.z = 0;
            state.halfWidth = this.#host.width() * 0.5;
        }
        const listener = BrioAudioMixer.context?.listener;
        if (!listener) return;
        const w = this.#written;
        if (
            w[0] === state.x &&
            w[1] === state.y &&
            w[2] === state.z &&
            w[3] === fx &&
            w[4] === fy &&
            w[5] === fz &&
            w[6] === ux &&
            w[7] === uy &&
            w[8] === uz
        ) {
            return;
        }
        w[0] = state.x;
        w[1] = state.y;
        w[2] = state.z;
        w[3] = fx;
        w[4] = fy;
        w[5] = fz;
        w[6] = ux;
        w[7] = uy;
        w[8] = uz;
        // Firefox has no listener AudioParams (bug 1283029): the deprecated setters are its only way
        if (hasParams(listener, "positionX")) {
            listener.positionX.value = state.x;
            listener.positionY.value = state.y;
            listener.positionZ.value = state.z;
            listener.forwardX.value = fx;
            listener.forwardY.value = fy;
            listener.forwardZ.value = fz;
            listener.upX.value = ux;
            listener.upY.value = uy;
            listener.upZ.value = uz;
        } else {
            listener.setPosition(state.x, state.y, state.z);
            listener.setOrientation(fx, fy, fz, ux, uy, uz);
        }
    }
}
