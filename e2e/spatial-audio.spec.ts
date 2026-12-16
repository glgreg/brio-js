import { expect, test } from "./fixtures";

// Positional audio in a real browser (S-01): the engine drives real Web Audio nodes. A sound that follows an object
// moving left to right must move its PannerNode (3D) and turn its StereoPannerNode from left to right (2D). The
// audio is a short generated WAV, so no asset or user gesture is needed (a suspended context still decodes, and
// the node parameters change whether or not anything is heard).

test("a sound moving left to right moves its panner and its stereo pan", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");

        // 0.5 s of a 440 Hz tone, 8 kHz mono 16-bit PCM
        const rate = 8000;
        const samples = rate / 2;
        const bytes = new DataView(new ArrayBuffer(44 + samples * 2));
        const text = (offset: number, value: string) => {
            for (let i = 0; i < value.length; i++) bytes.setUint8(offset + i, value.charCodeAt(i));
        };
        text(0, "RIFF");
        bytes.setUint32(4, 36 + samples * 2, true);
        text(8, "WAVEfmt ");
        bytes.setUint32(16, 16, true);
        bytes.setUint16(20, 1, true);
        bytes.setUint16(22, 1, true);
        bytes.setUint32(24, rate, true);
        bytes.setUint32(28, rate * 2, true);
        bytes.setUint16(32, 2, true);
        bytes.setUint16(34, 16, true);
        text(36, "data");
        bytes.setUint32(40, samples * 2, true);
        for (let i = 0; i < samples; i++) {
            bytes.setInt16(44 + i * 2, Math.sin((2 * Math.PI * 440 * i) / rate) * 8000, true);
        }
        const url = URL.createObjectURL(new Blob([bytes.buffer], { type: "audio/wav" }));

        const game = new B.BrioGame({
            width: 400,
            height: 300,
            container: window.__must(
                document.getElementById("game"),
                'document.getElementById("game")',
            ),
            pauseWhenHidden: false,
        });
        game.preload(() => [new B.BrioAudio("aud_tone", url)]);
        await game.ready();
        game.addCamera(new B.BrioCamera2D("cam", { x: 0, y: 0 }, { x: 400, y: 300 }));

        const ship = new B.BrioObject3D("ship", "mesh", "mat");
        ship.transform.position = { x: -10, y: 0, z: -5 };
        const sound3D = game.audio.playOn(ship, "aud_tone", { loop: true });
        const panner = sound3D.node as PannerNode;

        const runner = game.addObject(new B.BrioObject2D("runner", "", 1));
        runner.transform.position = { x: 0, y: 150 };
        const sound2D = game.audio.playOn(runner, "aud_tone", { loop: true, refDistance: 400 });
        const stereo = sound2D.node as StereoPannerNode;

        const xs: number[] = [];
        const pans: number[] = [];
        for (let step = 0; step <= 4; step++) {
            ship.transform.position.x = -10 + step * 5;
            runner.transform.position.x = step * 100;
            game.step(1 / 60);
            xs.push(panner.positionX.value);
            pans.push(stereo.pan.value);
        }
        const kinds = [panner.constructor.name, stereo.constructor.name];
        game.end();
        URL.revokeObjectURL(url);
        return { kinds, stoppedOnEnd: game.audio.emitters.length === 0, xs, pans };
    });

    expect(result.kinds).toEqual(["PannerNode", "StereoPannerNode"]);
    expect(result.stoppedOnEnd).toBe(true);
    expect(result.xs).toEqual([-10, -5, 0, 5, 10]);
    expect(result.pans[0]).toBeCloseTo(-1);
    expect(result.pans[2]).toBeCloseTo(0);
    expect(result.pans[4]).toBeCloseTo(1);
    for (let i = 1; i < result.pans.length; i++)
        expect(result.pans[i]).toBeGreaterThan(result.pans[i - 1]);
});
