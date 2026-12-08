import type { BrioAudio, BrioRoutedVoice } from "../assets/BrioAudio";
import { BrioAudioMixer } from "./BrioAudioMixer";

/** Lowest priority of music voices under `BrioAudioMixer.voiceBudget`, above the default `0` of effects. */
const MUSIC_PRIORITY = 1000;

/**
 * How `game.music.play()` starts a track.
 *
 * @example
 * ```ts
 * const options: BrioMusicOptions = { fade: 2, loopStart: 8.5, loopEnd: 72 };
 * ```
 */
export interface BrioMusicOptions {
    /**
     * Seconds of the crossfade: the new track fades in while the current one fades out. `0` switches at once.
     * @default 0
     */
    readonly fade?: number;
    /**
     * Loops the track (the default for music).
     * @default true
     */
    readonly loop?: boolean;
    /**
     * Start of the looped region in seconds; the part before it plays once, as an intro.
     * @default 0
     */
    readonly loopStart?: number;
    /**
     * End of the looped region in seconds (`0` for the end of the track).
     * @default 0
     */
    readonly loopEnd?: number;
    /**
     * Gain of the track in `[0, 1]`, on top of the audio's own volume and its bus.
     * @default 1
     */
    readonly volume?: number;
    /**
     * Restarts the track when it is already the current one, instead of leaving it playing.
     * @default false
     */
    readonly restart?: boolean;
}

interface Track {
    readonly audio: BrioAudio;
    readonly volume: number;
    gain?: GainNode;
    voice?: BrioRoutedVoice;
    element?: HTMLAudioElement;
    release?: () => void;
}

const clampUnit = (value: number): number =>
    Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;

/**
 * Background music for a game (`game.music`): one current track, crossfades between tracks on the audio clock,
 * and loop regions with an intro (`loopStart` / `loopEnd`). Tracks play on their audio's bus (`"bgm"` for music
 * assets), so bus volume, mute and ducking (`BrioAudioMixer.duck`) apply. Without Web Audio, tracks switch at once
 * (no fade) and the loop region is followed from the element's `timeupdate` events, which fire a few times per
 * second, so the loop point is less precise.
 *
 * @example
 * ```ts
 * game.music.play("aud_town", { loopStart: 4.2 });
 * game.music.play("aud_battle", { fade: 1.5 }); // crossfade
 * game.music.stop(2);
 * ```
 */
export class BrioMusicPlayer {
    readonly #getAudio: (name: string) => BrioAudio;
    #current: Track | undefined = undefined;
    /** Tracks still fading out. */
    readonly #fading = new Set<Track>();

    /** @internal Created by `BrioGame`. */
    constructor(getAudio: (name: string) => BrioAudio) {
        this.#getAudio = getAudio;
    }

    /** The audio of the current track, or `undefined` when no music plays. */
    public get current(): BrioAudio | undefined {
        return this.#current?.audio;
    }

    /**
     * Plays `audio` as the music, crossfading from the current track over `fade` seconds. Playing the current track
     * again does nothing unless `restart` is set.
     *
     * @param audio Preloaded audio or its name
     * @param options Fade, loop region, volume
     * @example
     * ```ts
     * game.music.play("aud_boss", { fade: 1, loopStart: 12.75, loopEnd: 96 });
     * ```
     */
    public play(audio: BrioAudio | string, options: BrioMusicOptions = {}): void {
        const resolved = typeof audio === "string" ? this.#getAudio(audio) : audio;
        if (this.#current?.audio === resolved && !options.restart) return;
        const fade = Math.max(0, options.fade ?? 0);
        const previous = this.#current;
        this.#current = undefined;
        if (previous) this.#fadeOut(previous, fade);

        const track: Track = { audio: resolved, volume: clampUnit(options.volume ?? 1) };
        const loop = options.loop !== false;
        const loopStart = Math.max(0, options.loopStart ?? 0);
        const loopEnd = Math.max(0, options.loopEnd ?? 0);
        if (resolved.usesWebAudio) {
            track.voice = resolved.startRoutedVoice(
                loop,
                (output, context) => {
                    const gain = context.createGain();
                    if (fade > 0) {
                        const now = context.currentTime;
                        gain.gain.setValueAtTime(0, now);
                        gain.gain.linearRampToValueAtTime(track.volume, now + fade);
                    } else {
                        gain.gain.value = track.volume;
                    }
                    gain.connect(output);
                    track.gain = gain;
                    return gain;
                },
                () => this.#ended(track),
                // Music keeps its source before sound effects under the voice budget
                { loopStart, loopEnd, priority: Math.max(resolved.priority, MUSIC_PRIORITY) },
            );
            if (track.voice === undefined) return;
        } else if (resolved.isLoaded) {
            this.#playElement(track, loop, loopStart, loopEnd);
        } else {
            return;
        }
        this.#current = track;
    }

    /**
     * Stops the music, fading it out over `fade` seconds.
     *
     * @param fade Seconds of the fade-out (`0` stops at once)
     * @example
     * ```ts
     * game.music.stop(1.5);
     * ```
     */
    public stop(fade: number = 0): void {
        const track = this.#current;
        this.#current = undefined;
        if (track) this.#fadeOut(track, Math.max(0, fade));
    }

    /**
     * Stops the current track and every track still fading out, at once.
     *
     * @internal Called by `BrioGame.end()`.
     */
    public stopAll(): void {
        this.stop(0);
        for (const track of [...this.#fading]) this.#fadeOut(track, 0);
    }

    #fadeOut(track: Track, fade: number): void {
        const voice = track.voice;
        if (voice !== undefined) {
            const context = BrioAudioMixer.context;
            const param = track.gain?.gain;
            if (fade > 0 && context && param) {
                const now = context.currentTime;
                param.cancelScheduledValues(now);
                param.setValueAtTime(param.value, now);
                param.linearRampToValueAtTime(0, now + fade);
                this.#fading.add(track);
                track.audio.stopRoutedVoice(voice, now + fade);
            } else {
                track.audio.stopRoutedVoice(voice);
            }
            return;
        }
        // Fallback: no automation, so the element stops at once
        track.element?.pause();
        this.#ended(track);
    }

    /** Releases a track once its voice ended or was stopped. */
    #ended(track: Track): void {
        this.#fading.delete(track);
        track.gain?.disconnect();
        track.gain = undefined;
        track.voice = undefined;
        track.release?.();
        track.release = undefined;
        track.element = undefined;
        if (this.#current === track) this.#current = undefined;
    }

    #playElement(track: Track, loop: boolean, loopStart: number, loopEnd: number): void {
        const source = track.audio.element;
        const element = source.cloneNode(true) as HTMLAudioElement;
        const applyVolume = (): void => {
            element.volume = clampUnit(source.volume * track.volume);
        };
        applyVolume();
        const regioned = loop && (loopStart > 0 || loopEnd > 0);
        element.loop = loop && !regioned;
        const onTime = (): void => {
            if (loopEnd > 0 && element.currentTime >= loopEnd) element.currentTime = loopStart;
        };
        const onEnded = (): void => {
            if (regioned) {
                element.currentTime = loopStart;
                playQuietly(element);
            } else {
                this.#ended(track);
            }
        };
        if (regioned) element.addEventListener("timeupdate", onTime);
        element.addEventListener("ended", onEnded);
        const untrack = BrioAudioMixer.trackElement(element);
        const unsubscribe = BrioAudioMixer.onVolumeChange(applyVolume);
        track.element = element;
        track.release = () => {
            element.removeEventListener("timeupdate", onTime);
            element.removeEventListener("ended", onEnded);
            untrack();
            unsubscribe();
        };
        playQuietly(element);
    }
}

function playQuietly(element: HTMLAudioElement): void {
    try {
        const result = element.play() as Promise<void> | undefined;
        result?.catch(() => undefined);
    } catch {
        // Autoplay blocked or no media support
    }
}
