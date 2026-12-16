import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioAudioMixer } from "../../src/audio/BrioAudioMixer";
import { BrioAudio } from "../../src/assets/BrioAudio";
import {
    BrioSpatialAudio,
    distanceGain,
    type BrioSpatialAudioHost,
} from "../../src/audio/BrioSpatialAudio";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import {
    FakeAudioContext,
    FakeGain,
    FakeLegacyListener,
    FakeLegacyPanner,
    FakeListener,
    FakePanner,
} from "../helpers/fakeWebAudio";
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

function hostWith(
    listener: BrioCamera2D | BrioCamera3D | undefined,
    audios: BrioAudio[],
    width = 640,
): BrioSpatialAudioHost {
    return {
        defaultListener: () => listener,
        width: () => width,
        getAudio: (name) => must(audios.find((a) => a.name === name)),
    };
}

describe("distanceGain", () => {
    it("follows the Web Audio distance models", () => {
        expect(distanceGain("inverse", 4, 1, 10000, 1)).toBe(0.25);
        expect(distanceGain("inverse", 0.5, 1, 10000, 1)).toBe(1);
        expect(distanceGain("inverse", 300, 100, 10000, 2)).toBeCloseTo(0.2);
        expect(distanceGain("linear", 55, 10, 100, 1)).toBeCloseTo(0.5);
        expect(distanceGain("linear", 500, 10, 100, 0.5)).toBeCloseTo(0.5);
        expect(distanceGain("exponential", 4, 1, 10000, 2)).toBeCloseTo(1 / 16);
        expect(distanceGain("inverse", 5, 0, 10000, 1)).toBe(0);
    });
});

describe("BrioSpatialAudio over Web Audio", () => {
    beforeEach(() => {
        BrioAudioMixer.reset();
        FakeAudioContext.instances = [];
        FakeAudioContext.legacy = false;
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
        FakeAudioContext.legacy = false;
        vi.unstubAllGlobals();
    });

    it("routes a 3D voice through a configured panner and follows its object", async () => {
        const audio = await loadedAudio("aud_growl", { volume: 0.5 });
        const camera = new BrioCamera3D("cam", {
            position: { x: 0, y: 2, z: 10 },
            target: { x: 0, y: 2, z: 0 },
        });
        const spatial = new BrioSpatialAudio(hostWith(camera, [audio]));
        const enemy = new BrioObject3D("enemy", "mesh", "mat");
        enemy.transform.position = { x: -3, y: 0, z: 1 };

        const emitter = spatial.playOn(enemy, "aud_growl", {
            loop: true,
            refDistance: 2,
            maxDistance: 30,
            rolloffFactor: 0.5,
            distanceModel: "linear",
            panningModel: "HRTF",
            volume: 0.8,
        });
        expect(emitter.is3D).toBe(true);
        expect(spatial.emitters).toEqual([emitter]);
        const panner = ctx().panners[0] as FakePanner;
        expect(emitter.node).toBe(panner);
        expect(panner).toMatchObject({
            panningModel: "HRTF",
            distanceModel: "linear",
            refDistance: 2,
            maxDistance: 30,
            rolloffFactor: 0.5,
        });
        // source -> panner -> emitter gain -> audio gain -> sfx bus
        const source = ctx().sources[0];
        expect(source.loop).toBe(true);
        expect(source.connections).toEqual([panner]);
        const emitterGain = panner.connections[0] as FakeGain;
        expect(emitterGain.gain.value).toBe(0.8);
        expect((emitterGain.connections[0] as FakeGain).gain.value).toBe(0.5);
        // Placed at once, before the first frame
        expect([panner.positionX.value, panner.positionY.value, panner.positionZ.value]).toEqual([
            -3, 0, 1,
        ]);

        enemy.transform.position.x = 4;
        spatial.update();
        expect(panner.positionX.value).toBe(4);
        // Without cones, orientation is never written
        expect(panner.orientationX.value).toBe(1);

        const listener = ctx().listener as FakeListener;
        expect([
            listener.positionX.value,
            listener.positionY.value,
            listener.positionZ.value,
        ]).toEqual([0, 2, 10]);
        expect([listener.forwardX.value, listener.forwardY.value, listener.forwardZ.value]).toEqual(
            [0, 0, -10],
        );
        expect([listener.upX.value, listener.upY.value, listener.upZ.value]).toEqual([0, 1, 0]);
    });

    it("points the cones of a directional emitter along the object's forward axis", async () => {
        const audio = await loadedAudio("aud_speaker");
        const spatial = new BrioSpatialAudio(hostWith(undefined, [audio]));
        const speaker = new BrioObject3D("speaker", "mesh", "mat");
        spatial.playOn(speaker, audio, {
            loop: true,
            coneInnerAngle: 60,
            coneOuterAngle: 180,
            coneOuterGain: 0.2,
        });
        const panner = ctx().panners[0] as FakePanner;
        expect(panner).toMatchObject({
            coneInnerAngle: 60,
            coneOuterAngle: 180,
            coneOuterGain: 0.2,
        });
        expect(panner.orientationZ.value).toBeCloseTo(-1);

        speaker.transform.rotation.y = Math.PI / 2; // -Z turns to -X
        spatial.update();
        expect(panner.orientationX.value).toBeCloseTo(-1);
        expect(panner.orientationZ.value).toBeCloseTo(0);
    });

    it("uses the deprecated setters where the AudioParams are missing and skips unchanged listener poses", async () => {
        FakeAudioContext.legacy = true;
        const audio = await loadedAudio("aud_hum");
        const camera = new BrioCamera3D("cam", {
            position: { x: 1, y: 2, z: 3 },
            target: { x: 1, y: 2, z: 0 },
        });
        const spatial = new BrioSpatialAudio(hostWith(camera, [audio]));
        const box = new BrioObject3D("box", "mesh", "mat");
        box.transform.position = { x: 5, y: 6, z: 7 };
        spatial.playOn(box, audio, { loop: true, coneInnerAngle: 90 });

        const listener = ctx().listener as FakeLegacyListener;
        const panner = ctx().panners[0] as FakeLegacyPanner;
        expect(listener.position).toEqual([1, 2, 3]);
        expect(listener.orientation).toEqual([0, 0, -3, 0, 1, 0]);
        expect(panner.position).toEqual([5, 6, 7]);
        expect(panner.orientation[2]).toBeCloseTo(-1);
        const writes = listener.writes;
        spatial.update();
        spatial.update();
        expect(listener.writes).toBe(writes);
        camera.position.x = 4;
        spatial.update();
        expect(listener.position).toEqual([4, 2, 3]);
    });

    it("pans 2D sounds by the horizontal offset to the camera and fades them with distance", async () => {
        const audio = await loadedAudio("aud_coin");
        const camera = new BrioCamera2D("cam", { x: 0, y: 0 }, { x: 400, y: 300 });
        const spatial = new BrioSpatialAudio(hostWith(camera, [audio]));
        // Camera center: (200, 150); half visible width 200
        const left = spatial.playAt(audio, { x: 100, y: 150 });
        const right = spatial.playAt(audio, { x: 600, y: 150 });
        expect(left.is3D).toBe(false);
        const [leftPan, rightPan] = ctx().stereoPanners;
        expect(left.node).toBe(leftPan);
        expect(leftPan.pan.value).toBeCloseTo(-0.5);
        expect(rightPan.pan.value).toBe(1);
        const leftGain = leftPan.connections[0] as FakeGain;
        const rightGain = rightPan.connections[0] as FakeGain;
        // Default 2D refDistance is 100 world pixels
        expect(leftGain.gain.value).toBe(1);
        expect(rightGain.gain.value).toBeCloseTo(100 / 400);

        camera.zoom = 2; // half visible width 100, center (100, 75)
        right.setPosition(150, 75);
        spatial.update();
        expect(rightPan.pan.value).toBeCloseTo(0.5);
        expect(rightGain.gain.value).toBe(1);
    });

    it("follows a 2D object and ends emitters on stop, natural end, audio.stop() and the voice limit", async () => {
        const audio = await loadedAudio("aud_step", { maxVoices: 2 });
        const spatial = new BrioSpatialAudio(
            hostWith(new BrioCamera2D("cam", { x: 0, y: 0 }, { x: 200, y: 100 }), [audio]),
        );
        const player = new BrioObject2D("player", "", 1);
        player.transform.position = { x: 150, y: 50 };
        const a = spatial.playOn(player, audio, { loop: true });
        expect(ctx().stereoPanners[0].pan.value).toBeCloseTo(0.5);

        const b = spatial.playOn(player, audio, { loop: true });
        const c = spatial.playAt(audio, { x: 0, y: 0 });
        // The voice limit evicted the oldest voice, which ends its emitter
        expect(a.isPlaying).toBe(false);
        expect(ctx().sources[0].stopped).toBe(true);
        expect(ctx().stereoPanners[0].connections).toEqual([]);
        expect(spatial.emitters).toHaveLength(2);

        ctx().sources[2].finish();
        expect(c.isPlaying).toBe(false);
        spatial.stopAll(player);
        expect(b.isPlaying).toBe(false);
        expect(spatial.emitters).toHaveLength(0);

        const d = spatial.playAt(audio, { x: 0, y: 0 }, { loop: true });
        audio.stop();
        expect(d.isPlaying).toBe(false);
        d.stop(); // no-op once ended
        expect(spatial.emitters).toHaveLength(0);
    });

    it("returns a stopped emitter for an audio that cannot play", () => {
        const spatial = new BrioSpatialAudio(hostWith(undefined, []));
        const emitter = spatial.playAt(new BrioAudio("aud_missing", "./missing.wav"), {
            x: 0,
            y: 0,
            z: 0,
        });
        expect(emitter.isPlaying).toBe(false);
        expect(spatial.emitters).toHaveLength(0);
    });
});

describe("BrioSpatialAudio without Web Audio", () => {
    beforeEach(() => {
        BrioAudioMixer.reset();
        vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
        vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        BrioAudioMixer.reset();
    });

    it("fades a cloned element by volume", async () => {
        const audio = new BrioAudio("aud_bell", "./bell.wav", { volume: 0.5 });
        const loading = audio.load();
        audio.element.dispatchEvent(new Event("canplaythrough"));
        await loading;
        expect(audio.usesWebAudio).toBe(false);
        const cloneSpy = vi.spyOn(audio.element, "cloneNode");

        const spatial = new BrioSpatialAudio(
            hostWith(new BrioCamera2D("cam", { x: 0, y: 0 }, { x: 200, y: 200 }), [audio]),
        );
        const emitter = spatial.playAt(audio, { x: 300, y: 100 }, { loop: true });
        const element = cloneSpy.mock.results[0].value as HTMLAudioElement;
        expect(element.loop).toBe(true);
        expect(emitter.node).toBeUndefined();
        // 200 px from the camera center: 0.5 (audio volume) * 100 / 200
        expect(element.volume).toBeCloseTo(0.25);
        emitter.stop();
        expect(element.pause).toHaveBeenCalled();
        expect(spatial.emitters).toHaveLength(0);
    });
});

describe("game.audio", () => {
    let container: HTMLDivElement;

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
        container = document.createElement("div");
        stubCanvasContext(() => createRecordingContext().ctx);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        BrioAudioMixer.reset();
    });

    it("hears from the game camera by default, updates every step and stops sounds on end()", async () => {
        const game = new BrioGame(400, 300, container);
        game.preload(() => [new BrioAudio("aud_engine", "./engine.wav")]);
        await game.ready();
        const camera = new BrioCamera2D("cam", { x: 0, y: 0 }, { x: 400, y: 300 });
        game.addCamera(camera);
        const car = game.addObject(new BrioObject2D("car", "", 1));
        car.transform.position = { x: 200, y: 150 };
        const engine = game.audio.playOn(car, "aud_engine", { loop: true });
        const pan = ctx().stereoPanners[0].pan;
        expect(pan.value).toBe(0);

        car.transform.position.x = 300;
        game.step(1 / 60);
        expect(pan.value).toBeCloseTo(0.5);

        game.audio.listener = {
            position: { x: 400, y: 150, z: 0 },
            forward: { x: 0, y: 0, z: -1 },
            up: { x: 0, y: -1, z: 0 },
        };
        game.step(1 / 60);
        expect(pan.value).toBeCloseTo(-0.5);

        game.end();
        expect(engine.isPlaying).toBe(false);
        expect(game.audio.emitters).toHaveLength(0);
    });
});
