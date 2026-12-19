import { expect, test } from "./fixtures";

// Render targets in a real WebGL2 context (R-01 slice 3): a pass draws into a target, and a later pass samples the
// target through a material. The colors must survive the round trip: the shader writes linear values into the
// "srgba8" target, the GPU encodes them, sampling decodes them, and the canvas pass encodes them again.

test("a render target drawn in one pass is sampled by a material in the next, with its colors intact", async ({
    page,
}) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        document.body.append(canvas);
        const backend = new B.WebGL2Backend();
        if (!(await backend.init(canvas))) return { error: "no WebGL2" };

        const camera = new B.BrioCamera3D("cam", {
            position: { x: 0, y: 0, z: 3 },
            target: { x: 0, y: 0, z: 0 },
            aspect: 1,
        });
        const parameters = {
            cameraX: 0,
            cameraY: 0,
            cameraZ: 3,
            targetX: 0,
            targetY: 0,
            targetZ: 0,
            time: 0,
            toneMapping: "none" as const,
            exposure: 1,
            fogMode: 0,
            fogColor: "#000000",
            fogNear: 10,
            fogFar: 50,
            fogDensity: 0,
        };
        const viewport = { x: 0, y: 0, width: 1, height: 1 };
        // A box much larger than the view: its front face covers every pixel with UVs from 0 to 1
        const wall = B.BrioMesh.createBox("wall", 8, 8, 0.1);
        const world = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
        const submission = new B.RenderSubmission();
        const target = new B.BrioRenderTarget("rt", { width: 16, height: 16 });
        const screen = new B.BrioMaterial("mat_screen", {
            texture: target.texture(),
            shading: "unlit",
        });

        const centerOf = (
            color: "#ff0000" | "#808080" | "rgba(255, 0, 0, 0.5)",
            clearOnly: boolean,
        ): number[] => {
            // Pass 1: into the target, either just cleared to `color` or covered by a wall of `color`
            backend.beginPass({
                target,
                viewport,
                clearColor: clearOnly ? color : "#000000",
                viewProjection: camera.viewProjectionMatrix,
                parameters,
            });
            submission.reset();
            if (!clearOnly) {
                const paint = new B.BrioMaterial(`mat_${color}`, { color, shading: "unlit" });
                submission.add(wall, paint, world, 1, 0, false);
            }
            backend.submit(submission);
            backend.endPass();
            // Pass 2: onto the canvas, a wall that samples the target
            backend.beginPass({
                viewport,
                clearColor: "#ffffff",
                viewProjection: camera.viewProjectionMatrix,
                parameters,
            });
            submission.reset();
            submission.add(wall, screen, world, 1, 0, false);
            backend.submit(submission);
            backend.endPass();
            backend.present();
            const ctx = canvas.getContext("2d");
            if (!ctx) return [];
            return Array.from(ctx.getImageData(32, 32, 1, 1).data);
        };

        return {
            red: centerOf("#ff0000", false),
            gray: centerOf("#808080", false),
            clearedGray: centerOf("#808080", true),
            // Half-transparent red: the target holds premultiplied color, which the sampling program turns back
            // to straight alpha. The wall writes (0.5, 0, 0, 0.5) premultiplied, and present() blends it over the
            // mid-gray left on the 2D canvas by the case above: (192, 64, 64). Alpha applied twice gives about 158
            halfRed: centerOf("rgba(255, 0, 0, 0.5)", true),
            drawCalls: backend.stats.drawCalls,
        };
    });

    expect(result.error).toBeUndefined();
    const near = (actual: number[] | undefined, expected: number[]): void => {
        expect(actual).toHaveLength(4);
        for (let i = 0; i < 4; i++) {
            expect(Math.abs((actual ?? [])[i] - expected[i])).toBeLessThanOrEqual(3);
        }
    };
    near(result.red, [255, 0, 0, 255]);
    near(result.gray, [128, 128, 128, 255]);
    near(result.clearedGray, [128, 128, 128, 255]);
    near(result.halfRed, [192, 64, 64, 255]);
    expect(result.drawCalls).toBe(1);
});
