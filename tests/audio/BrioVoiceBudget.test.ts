import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioAudioMixer } from "../../src/audio/BrioAudioMixer";
import { BrioSpatialAudio } from "../../src/audio/BrioSpatialAudio";
import { BrioMusicPlayer } from "../../src/audio/BrioMusicPlayer";
import { BrioAudio } from "../../src/assets/BrioAudio";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { FakeAudioContext, FakeBufferSource } from "../helpers/fakeWebAudio";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake, must } from "../helpers/fake";
import { argsOf } from "../helpers/spies";

function ctx(): FakeAudioContext {
    return fake<FakeAudioContext>(BrioAudioMixer.context);
}

/** Sources that still play: started and neither stopped nor ended. */
function playing(): FakeBufferSource[] {
    return ctx().sources.filter((source) => !source.stopped && source.onended !== null);
}

/** Loaded through the fake context: every buffer lasts 10 seconds. */
async function loadedAudio(name: string, options = {}): Promise<BrioAudio> {
    const audio = new BrioAudio(name, `./${name}.wav`, options);
    await audio.load();
    return audio;
}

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

describe("BrioAudioMixer custom buses", () => {
    it("chains a bus under its parent, multiplies volumes down the chain and ducks it like a default bus", async () => {
        BrioAudioMixer.addBus("ambience", { parent: "sfx", volume: 0.5 });
        expect(BrioAudioMixer.buses).toEqual(["master", "bgm", "sfx", "ambience"]);
        const ambience = fake<{
            connections: unknown[];
        }>(BrioAudioMixer.busInput("ambience"));
        expect(ambience.connections[0]).toBe(BrioAudioMixer.busInput("sfx"));

        // Added after the context exists: its node is created at once
        BrioAudioMixer.addBus("voice");
        const voiceBus = fake<{ connections: unknown[] }>(BrioAudioMixer.busInput("voice"));
        expect(voiceBus.connections[0]).toBe(BrioAudioMixer.busInput("master"));

        BrioAudioMixer.setVolume("sfx", 0.8);
        BrioAudioMixer.setVolume("master", 0.5);
        expect(BrioAudioMixer.effectiveVolume("ambience")).toBeCloseTo(0.2);
        expect(must(BrioAudioMixer.busInput("ambience")).gain.value).toBeCloseTo(0.5);
        BrioAudioMixer.mute("sfx");
        expect(BrioAudioMixer.effectiveVolume("ambience")).toBe(0);
        BrioAudioMixer.mute("sfx", false);

        const wind = await loadedAudio("aud_wind", { bus: "ambience" });
        const line = await loadedAudio("aud_line", { bus: "voice" });
        wind.playLoop();
        expect(ctx().sources[0].connections[0]).toBeDefined();
        BrioAudioMixer.duck("ambience", { by: "voice", amount: 0.25, attack: 0 });
        line.playOnce();
        expect(must(BrioAudioMixer.busInput("ambience")).gain.value).toBeCloseTo(0.125);
        line.stop();
        expect(must(BrioAudioMixer.busInput("ambience")).gain.value).toBeCloseTo(0.5);

        expect(() => BrioAudioMixer.addBus("voice")).toThrow(/exists/);
        expect(() => BrioAudioMixer.addBus("x", { parent: "nope" })).toThrow(/does not exist/);
    });

    it("warns once about an unknown bus and plays it through master", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const audio = await loadedAudio("aud_typo", { bus: "ambeince" });
        audio.play();
        audio.play();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(argsOf(warn)[0]).toMatch(/unknown bus 'ambeince'/);
        expect(BrioAudioMixer.effectiveVolume("ambeince")).toBe(1);
    });
});

describe("BrioAudioMixer voice budget", () => {
    /** A spatial audio whose listener is a pose at `listener.x`. */
    function spatial(audio: BrioAudio, listener: { x: number }): BrioSpatialAudio {
        const audioSystem = new BrioSpatialAudio({
            defaultListener: () => undefined,
            width: () => 400,
            getAudio: () => audio,
        });
        audioSystem.listener = {
            get position() {
                return { x: listener.x, y: 0, z: 0 };
            },
            forward: { x: 0, y: 0, z: -1 },
            up: { x: 0, y: -1, z: 0 },
        };
        return audioSystem;
    }

    it("keeps 200 looping emitters to 32 source nodes, the nearest ones, as the listener moves", async () => {
        const hum = await loadedAudio("aud_hum", { maxVoices: 500 });
        const listener = { x: 0 };
        const audio = spatial(hum, listener);
        const emitters = [];
        for (let i = 0; i < 200; i++) {
            emitters.push(audio.playAt(hum, { x: i * 50, y: 0 }, { loop: true }));
            expect(playing().length).toBeLessThanOrEqual(32);
        }
        audio.update();
        BrioAudioMixer.updateVoices();
        expect(BrioAudioMixer.voiceStats).toMatchObject({
            budget: 32,
            real: 32,
            virtual: 168,
            buses: { sfx: { real: 32, virtual: 168 } },
        });
        expect(hum.activeVoices).toBe(200);
        expect(hum.realVoices).toBe(32);
        expect(playing()).toHaveLength(32);
        // Equal at the start, the first 32 kept their sources: no churn
        expect(ctx().sources).toHaveLength(32);

        // The listener walks to the far end: the 32 nearest there take the sources
        listener.x = 199 * 50;
        ctx().currentTime = 1;
        audio.update();
        BrioAudioMixer.updateVoices();
        expect(playing()).toHaveLength(32);
        expect(ctx().sources).toHaveLength(64);
        const nearest = new Set(playing().map((source) => source.connections[0]));
        for (let i = 168; i < 200; i++) expect(nearest.has(emitters[i].node as never)).toBe(true);

        // A frame with nothing changed creates nothing
        BrioAudioMixer.updateVoices();
        expect(ctx().sources).toHaveLength(64);

        BrioAudioMixer.voiceBudget = 8;
        BrioAudioMixer.updateVoices();
        expect(playing()).toHaveLength(8);
        audio.stopAll();
        expect(BrioAudioMixer.voiceStats).toMatchObject({ real: 0, virtual: 0 });
        expect(() => (BrioAudioMixer.voiceBudget = 0)).toThrow(RangeError);
    });

    it("resumes a virtual voice at the offset it would have reached, and ranks priority before loudness", async () => {
        BrioAudioMixer.voiceBudget = 1;
        const rain = await loadedAudio("aud_rain", { volume: 1 });
        const alarm = await loadedAudio("aud_alarm", { volume: 0.1, priority: 5 });

        rain.playLoop();
        expect(playing()).toHaveLength(1);
        ctx().currentTime = 2;
        // Quieter but more important: takes the only source at once
        alarm.playLoop();
        expect(ctx().sources[0].stopped).toBe(true);
        expect(rain.realVoices).toBe(0);
        expect(rain.activeVoices).toBe(1);
        expect(alarm.realVoices).toBe(1);

        ctx().currentTime = 13.5;
        alarm.stop();
        BrioAudioMixer.updateVoices();
        const resumed = ctx().sources[2];
        expect(resumed.loop).toBe(true);
        // 13.5 s of a 10 s loop
        expect(must(resumed.started).offset).toBeCloseTo(3.5);
        expect(rain.realVoices).toBe(1);

        // Pausing a virtual voice keeps its clock too
        alarm.playLoop();
        ctx().currentTime = 15;
        rain.pause();
        rain.resume();
        BrioAudioMixer.updateVoices();
        expect(rain.realVoices).toBe(0);
        alarm.stop();
        BrioAudioMixer.updateVoices();
        expect(must(must(ctx().sources.at(-1)).started).offset).toBeCloseTo(5);
    });

    it("ends a virtual one-shot when its sound would have finished, without a source", async () => {
        BrioAudioMixer.voiceBudget = 1;
        const theme = await loadedAudio("aud_theme", { bus: "bgm" });
        const step = await loadedAudio("aud_step");
        const music = new BrioMusicPlayer(() => theme);
        music.play("aud_theme");
        let ended = false;
        // Resolves on the voice's natural end
        void BrioAudio.playInSequence([step]).then(() => (ended = true));
        expect(step.activeVoices).toBe(1);
        expect(step.realVoices).toBe(0);
        // Music outranks effects of the default priority
        expect(music.current).toBe(theme);
        expect(ctx().sources).toHaveLength(1);

        ctx().currentTime = 9;
        BrioAudioMixer.updateVoices();
        expect(step.activeVoices).toBe(1);
        ctx().currentTime = 10.5;
        BrioAudioMixer.updateVoices();
        expect(step.activeVoices).toBe(0);
        expect(step.isPaused).toBe(true);
        expect(ctx().sources).toHaveLength(1);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(ended).toBe(true);
    });
});

describe("Positional sounds in checkpoints", () => {
    it("plays the sounds of a checkpoint again from where they were, and stops later ones", async () => {
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        const container = document.createElement("div");
        const game = new BrioGame(400, 300, container);
        game.preload(() => [
            new BrioAudio("aud_engine", "./engine.wav"),
            new BrioAudio("aud_horn", "./horn.wav"),
        ]);
        await game.ready();
        const car = game.addObject(new BrioObject2D("car", "", 1));
        const engine = game.audio.playOn(car, "aud_engine", { loop: true, volume: 0.7 });

        ctx().currentTime = 4;
        game.createCheckpoint();
        ctx().currentTime = 6;
        engine.stop();
        const horn = game.audio.playAt("aud_horn", { x: 10, y: 10 });

        game.restoreCheckpoint();
        expect(horn.isPlaying).toBe(false);
        expect(game.audio.emitters).toHaveLength(1);
        const restored = game.audio.emitters[0];
        expect(restored.target).toBe(car);
        expect(restored.audio.name).toBe("aud_engine");
        const source = must(ctx().sources.at(-1));
        expect(source.loop).toBe(true);
        expect(must(source.started).offset).toBeCloseTo(4);
        game.end();
    });
});
