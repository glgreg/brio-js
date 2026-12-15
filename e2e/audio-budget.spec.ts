import { expect, test } from "./fixtures";

// The voice budget over a real AudioContext (S-02): 200 looping emitters keep at most 32 buffer sources playing,
// the 32 nearest to the listener, and a virtual voice resumes at the offset its clock reached.

test("200 looping emitters keep at most 32 sources, and a virtual voice resumes at its offset", async ({
    page,
}) => {
    await page.goto("/e2e/pages/blank.html");
    // A click unlocks audio, so the context clock runs
    await page.mouse.click(5, 5);
    const result = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        // One second of silence, 8 kHz mono, as a WAV file
        const samples = 8000;
        const view = new DataView(new ArrayBuffer(44 + samples * 2));
        const text = (offset: number, value: string) =>
            [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
        text(0, "RIFF");
        view.setUint32(4, 36 + samples * 2, true);
        text(8, "WAVEfmt ");
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, 8000, true);
        view.setUint32(28, 16000, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        text(36, "data");
        view.setUint32(40, samples * 2, true);
        const url = URL.createObjectURL(new Blob([view.buffer], { type: "audio/wav" }));

        // Count the sources that are playing: started and not yet stopped
        let live = 0;
        let maxLive = 0;
        const offsets: number[] = [];
        const counted = new WeakSet<AudioBufferSourceNode>();
        const proto = AudioBufferSourceNode.prototype;
        const start = proto.start;
        const stop = proto.stop;
        proto.start = function (this: AudioBufferSourceNode, when?: number, offset?: number) {
            live++;
            maxLive = Math.max(maxLive, live);
            offsets.push(offset ?? 0);
            counted.add(this);
            return start.call(this, when, offset);
        };
        proto.stop = function (this: AudioBufferSourceNode, when?: number) {
            if (counted.has(this) && !when) {
                counted.delete(this);
                live--;
            }
            return stop.call(this, when);
        };

        const container = window.__must(
            document.getElementById("game"),
            'document.getElementById("game")',
        );
        const game = new B.BrioGame({ width: 320, height: 180, container, pauseWhenHidden: false });
        game.preload(() => [new B.BrioAudio("aud_hum", url, { maxVoices: 500 })]);
        await game.ready();
        await B.BrioAudioMixer.unlock();
        const listener = {
            position: { x: 0, y: 0, z: 0 },
            forward: { x: 0, y: 0, z: -1 },
            up: { x: 0, y: -1, z: 0 },
        };
        game.audio.listener = listener;
        for (let i = 0; i < 200; i++)
            game.audio.playAt("aud_hum", { x: i * 50, y: 0 }, { loop: true });
        game.step(1 / 60);
        const first = { ...B.BrioAudioMixer.voiceStats, live };
        listener.position = { x: 199 * 50, y: 0, z: 0 };
        game.step(1 / 60);
        const moved = { ...B.BrioAudioMixer.voiceStats, live };

        // Budget of one: a priority sound takes the only source, then gives it back after 1.25 s of a 1 s loop
        game.audio.stopAll();
        B.BrioAudioMixer.voiceBudget = 1;
        const context = window.__must(B.BrioAudioMixer.context, "B.BrioAudioMixer.context");
        const rain = new B.BrioAudio("aud_rain", url);
        const alarm = new B.BrioAudio("aud_alarm", url, { priority: 5 });
        await Promise.all([rain.load(), alarm.load()]);
        rain.playLoop();
        const startedAt = context.currentTime;
        alarm.playLoop();
        const rainVirtual = rain.realVoices === 0 && rain.activeVoices === 1;
        const deadline = performance.now() + 5000;
        while (context.currentTime - startedAt < 1.25 && performance.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        const running = context.state === "running";
        alarm.stop();
        const elapsed = context.currentTime - startedAt;
        B.BrioAudioMixer.updateVoices();
        const resumedAt = offsets[offsets.length - 1];
        game.end();
        return {
            first,
            moved,
            maxLive,
            running,
            rainVirtual,
            rainReal: rain.realVoices,
            elapsed,
            resumedAt,
        };
    });

    expect(result.first).toMatchObject({ real: 32, virtual: 168, live: 32 });
    expect(result.moved).toMatchObject({ real: 32, virtual: 168, live: 32 });
    expect(result.maxLive).toBeLessThanOrEqual(32);
    expect(result.running, "the audio context must run for the clock check").toBe(true);
    expect(result.rainVirtual).toBe(true);
    expect(result.rainReal).toBe(1);
    // The audio clock may tick between the read and the restart: allow one render quantum or so
    expect(result.resumedAt).toBeCloseTo(result.elapsed % 1, 1);
});
