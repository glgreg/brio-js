import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioAudioMixer } from "../../src/audio/BrioAudioMixer";
import { BrioMusicPlayer } from "../../src/audio/BrioMusicPlayer";
import { BrioAudio } from "../../src/assets/BrioAudio";
import { BrioGame } from "../../src/game/BrioGame";
import { FakeAudioContext, FakeGain } from "../helpers/fakeWebAudio";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake, must } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";

function ctx(): FakeAudioContext {
    return fake<FakeAudioContext>(BrioAudioMixer.context);
}

async function loadedAudio(name: string, options = {}): Promise<BrioAudio> {
    const audio = new BrioAudio(name, `./${name}.wav`, options);
    await audio.load();
    return audio;
}

function useFakeWebAudio(): void {
    beforeEach(() => {
        BrioAudioMixer.reset();
        FakeAudioContext.instances = [];
        vi.stubGlobal("AudioContext", FakeAudioContext);
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => ({
                ok: true,
                status: 200,
                arrayBuffer: async () => new ArrayBuffer(100),
            })),
        );
    });
    afterEach(() => {
        BrioAudioMixer.reset();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });
}

/** Makes jsdom media elements report `paused` like a browser does. */
function fakeMediaPlayback(): void {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
        this: HTMLMediaElement,
    ) {
        Object.defineProperty(this, "paused", { value: false, configurable: true });
        return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
        this: HTMLMediaElement,
    ) {
        Object.defineProperty(this, "paused", { value: true, configurable: true });
    });
}

async function loadedElementAudio(name: string, options = {}): Promise<BrioAudio> {
    const audio = new BrioAudio(name, `./${name}.wav`, options);
    const loading = audio.load();
    audio.element.dispatchEvent(new Event("canplaythrough"));
    await loading;
    return audio;
}

describe("BrioAudioMixer.duck", () => {
    useFakeWebAudio();

    it("ramps the target bus down while the trigger bus plays and back up after its last voice", async () => {
        const hit = await loadedAudio("aud_hit");
        const bgm = fake<{
            events: unknown[];
            value: number;
        }>(must(BrioAudioMixer.busInput("bgm")).gain);
        BrioAudioMixer.setVolume("bgm", 0.8);
        const remove = BrioAudioMixer.duck("bgm", {
            by: "sfx",
            amount: 0.25,
            attack: 0.1,
            release: 0.5,
        });
        bgm.events.length = 0;
        ctx().currentTime = 3;

        hit.play();
        expect(bgm.events).toEqual([
            ["cancel", 3],
            ["set", 0.8, 3],
            ["ramp", 0.2, 3.1],
        ]);
        expect(BrioAudioMixer.effectiveVolume("bgm")).toBeCloseTo(0.2);

        // A second voice keeps the duck without a new ramp
        hit.play();
        expect(bgm.events).toHaveLength(3);
        ctx().sources[0].finish();
        expect(bgm.events).toHaveLength(3);

        // Volume changes while ducked keep the duck factor
        BrioAudioMixer.setVolume("bgm", 0.4);
        expect(bgm.value).toBeCloseTo(0.1);

        ctx().currentTime = 4;
        hit.stop(); // the last voice, stopped rather than finished, also releases
        expect(bgm.events.slice(-2)).toEqual([
            ["set", 0.1, 4],
            ["ramp", 0.4, 4.5],
        ]);
        expect(BrioAudioMixer.effectiveVolume("bgm")).toBeCloseTo(0.4);

        hit.play();
        expect(bgm.value).toBeCloseTo(0.1);
        remove();
        expect(bgm.value).toBeCloseTo(0.4);
        expect(() => BrioAudioMixer.duck("sfx", { by: "sfx" })).toThrow(/cannot duck itself/);
    });

    it("uses the lowest amount of the active rules", async () => {
        const voice = await loadedAudio("aud_voice", { bus: "sfx" });
        BrioAudioMixer.duck("bgm", { by: "sfx", amount: 0.5, attack: 0 });
        BrioAudioMixer.duck("bgm", { by: "sfx", amount: 0.2, attack: 0 });
        voice.play();
        expect(must(BrioAudioMixer.busInput("bgm")).gain.value).toBeCloseTo(0.2);
    });
});

describe("BrioMusicPlayer over Web Audio", () => {
    useFakeWebAudio();

    it("plays an intro then loops its region, and crossfades to the next track on the audio clock", async () => {
        const town = await loadedAudio("aud_town", { bus: "bgm" });
        const battle = await loadedAudio("aud_battle", { bus: "bgm" });
        const music = new BrioMusicPlayer((name) => (name === "aud_town" ? town : battle));

        music.play("aud_town", { loopStart: 2.5, loopEnd: 8, volume: 0.6 });
        const first = ctx().sources[0];
        expect(first).toMatchObject({ loop: true, loopStart: 2.5, loopEnd: 8 });
        const firstGain = first.connections[0] as FakeGain;
        expect(firstGain.gain.value).toBe(0.6);
        expect(music.current).toBe(town);

        // Same track: nothing restarts
        music.play(town);
        expect(ctx().sources).toHaveLength(1);

        ctx().currentTime = 10;
        music.play(battle, { fade: 2 });
        const second = ctx().sources[1];
        const secondGain = second.connections[0] as FakeGain;
        expect(firstGain.gain.events).toEqual([
            ["cancel", 10],
            ["set", 0.6, 10],
            ["ramp", 0, 12],
        ]);
        expect(first.stopAt).toBe(12);
        expect(first.stopped).toBe(false);
        expect(secondGain.gain.events).toEqual([
            ["set", 0, 10],
            ["ramp", 1, 12],
        ]);
        expect(music.current).toBe(battle);

        // The faded track ends at its scheduled stop and is released
        first.finish();
        expect(firstGain.connections).toEqual([]);

        music.play(battle, { restart: true });
        expect(ctx().sources).toHaveLength(3);
        expect(second.stopped).toBe(true);

        music.stop(1);
        expect(music.current).toBeUndefined();
        expect(ctx().sources[2].stopAt).toBe(11);
        music.stopAll();
        expect(ctx().sources[2].stopped).toBe(true);
    });

    it("plays once without loop, and forgets a track that ended", async () => {
        const jingle = await loadedAudio("aud_jingle", { bus: "bgm" });
        const music = new BrioMusicPlayer(() => jingle);
        music.play(jingle, { loop: false });
        expect(ctx().sources[0].loop).toBe(false);
        ctx().sources[0].finish();
        expect(music.current).toBeUndefined();
        // An audio that is not loaded plays nothing
        music.play(new BrioAudio("aud_missing", "./missing.wav"));
        expect(music.current).toBeUndefined();
    });
});

describe("HTMLAudioElement fallback", () => {
    beforeEach(() => {
        BrioAudioMixer.reset();
        fakeMediaPlayback();
    });
    afterEach(() => {
        vi.restoreAllMocks();
        BrioAudioMixer.reset();
    });

    it("stops the clones of play() on stop() and dispose(), and ignores play() after dispose()", async () => {
        const shot = await loadedElementAudio("aud_shot");
        const clones: HTMLAudioElement[] = [];
        const clone = HTMLAudioElement.prototype.cloneNode;
        vi.spyOn(HTMLAudioElement.prototype, "cloneNode").mockImplementation(function (
            this: HTMLAudioElement,
        ) {
            const copy = clone.call(this) as HTMLAudioElement;
            clones.push(copy);
            return copy;
        });
        shot.play();
        shot.play();
        expect(clones.map((c) => c.paused)).toEqual([false, false]);
        shot.stop();
        expect(clones.map((c) => c.paused)).toEqual([true, true]);

        shot.play();
        shot.dispose();
        expect(clones[2].paused).toBe(true);

        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        shot.play();
        shot.playLoop();
        shot.resume();
        expect(clones).toHaveLength(3);
        expect(shot.element.paused).toBe(true);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("pauses playing elements on suspend() and restarts only those on resume()", async () => {
        const theme = await loadedElementAudio("aud_theme", { bus: "bgm" });
        const idle = await loadedElementAudio("aud_idle");
        theme.playLoop();
        expect(theme.element.paused).toBe(false);
        expect(idle.element.paused).toBe(true);

        await BrioAudioMixer.suspend();
        expect(theme.element.paused).toBe(true);
        await BrioAudioMixer.suspend(); // a second hold does not forget what the first paused
        await BrioAudioMixer.resume();
        expect(theme.element.paused).toBe(false);
        expect(idle.element.paused).toBe(true);
    });

    it("switches music at once and follows the loop region from timeupdate", async () => {
        const town = await loadedElementAudio("aud_town", { bus: "bgm", volume: 0.5 });
        const battle = await loadedElementAudio("aud_battle", { bus: "bgm" });
        const clones: HTMLAudioElement[] = [];
        const clone = HTMLAudioElement.prototype.cloneNode;
        vi.spyOn(HTMLAudioElement.prototype, "cloneNode").mockImplementation(function (
            this: HTMLAudioElement,
        ) {
            const copy = clone.call(this) as HTMLAudioElement;
            clones.push(copy);
            return copy;
        });
        const music = new BrioMusicPlayer(() => town);
        music.play(town, { loopStart: 2, loopEnd: 6, volume: 0.8, fade: 3 });
        const element = clones[0];
        expect(element.loop).toBe(false);
        expect(element.volume).toBeCloseTo(0.4);
        expect(element.paused).toBe(false);

        element.currentTime = 6.1;
        element.dispatchEvent(new Event("timeupdate"));
        expect(element.currentTime).toBe(2);
        element.currentTime = 7;
        element.dispatchEvent(new Event("ended"));
        expect(element.currentTime).toBe(2);

        BrioAudioMixer.setVolume("bgm", 0.5);
        expect(element.volume).toBeCloseTo(0.2);

        await BrioAudioMixer.suspend();
        expect(element.paused).toBe(true);
        await BrioAudioMixer.resume();
        expect(element.paused).toBe(false);

        music.play(battle, { fade: 2 });
        expect(element.paused).toBe(true);
        expect(clones[1].loop).toBe(true);
        expect(music.current).toBe(battle);
    });
});

describe("game.music", () => {
    let container: HTMLDivElement;
    useFakeWebAudio();

    beforeEach(() => {
        container = document.createElement("div");
        stubCanvasContext(() => createRecordingContext().ctx);
    });

    it("plays preloaded tracks by name and stops them, fading ones included, on end()", async () => {
        const game = new BrioGame(320, 240, container);
        game.preload(() => [
            new BrioAudio("aud_a", "./a.wav", { bus: "bgm" }),
            new BrioAudio("aud_b", "./b.wav", { bus: "bgm" }),
        ]);
        await game.ready();
        game.music.play("aud_a");
        game.music.play("aud_b", { fade: 4 });
        expect(game.music.current?.name).toBe("aud_b");
        game.end();
        expect(game.music.current).toBeUndefined();
        expect(ctx().sources.every((source) => source.stopped)).toBe(true);
    });
});
