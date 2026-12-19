import { expect, test } from "./fixtures";

// GPU 2D renderer (T-01): the same scene drawn by the GPU sprite batcher and by the 2D canvas must match within
// filtering differences. The scene covers what a sprite frame can hold: rotation around a pivot, flip, skew, scale,
// opacity, a sprite sheet cell, a child of a rotated parent and text between sprites (order). The "split" variant
// draws it at pixel ratio 2 through two cameras (viewports, zoom, rotation), a parallax layer and a ui layer, so the
// compositor's canvas matrix is checked against the 2D canvas transform for each kind of pass.

for (const variant of ["single", "split"] as const) {
    test(`the GPU 2D renderer draws the same image as the 2D canvas (${variant})`, async ({
        page,
    }) => {
        await page.goto("/e2e/pages/blank.html");
        const result = await page.evaluate(async (variant) => {
            const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");

            // A 16x16 image with four colored quadrants, so flips and rotations show
            const art = document.createElement("canvas");
            art.width = 32;
            art.height = 16;
            const actx = art.getContext("2d");
            if (!actx) return { error: "no 2D context" };
            const colors = ["#e63946", "#2a9d8f", "#e9c46a", "#264653"];
            for (let i = 0; i < 4; i++) {
                actx.fillStyle = colors[i];
                actx.fillRect((i % 2) * 8, Math.floor(i / 2) * 8, 8, 8);
            }
            // Second cell of the sheet: a solid color
            actx.fillStyle = "#8338ec";
            actx.fillRect(16, 0, 16, 16);
            const url = art.toDataURL("image/png");

            const render = async (renderer2D: "gpu" | "canvas2d") => {
                const container = document.createElement("div");
                document.body.append(container);
                const game = new B.BrioGame({
                    width: 160,
                    height: 120,
                    container,
                    pixelRatio: variant === "split" ? 2 : 1,
                    renderer2D,
                    pauseWhenHidden: false,
                });
                game.preload(() => {
                    const quad = new B.BrioSprite("spr_quad", url);
                    quad.sourceRect = { x: 0, y: 0, width: 16, height: 16 };
                    const cell = new B.BrioSprite("spr_cell", url);
                    cell.sourceRect = { x: 16, y: 0, width: 16, height: 16 };
                    return [quad, cell];
                });
                game.load(() => {
                    const out: InstanceType<typeof B.BrioObject2D>[] = [];
                    const add = (
                        name: string,
                        sprite: string,
                        x: number,
                        y: number,
                        depth: number,
                    ) => {
                        const obj = new B.BrioObject2D(name, sprite, depth);
                        obj.transform.position = { x, y };
                        obj.transform.size = { x: 16, y: 16 };
                        obj.transform.renderSize.x = 24;
                        obj.transform.renderSize.y = 24;
                        out.push(obj);
                        return obj;
                    };
                    add("obj_plain", "spr_quad", 4, 4, 1);
                    add("obj_flip", "spr_quad", 36, 4, 2).transform.flip = { x: true, y: true };
                    const turned = add("obj_turn", "spr_quad", 68, 4, 3);
                    turned.transform.rotation = Math.PI / 2;
                    turned.transform.pivot = { x: 0.5, y: 0.5 };
                    const faded = add("obj_fade", "spr_cell", 100, 4, 4);
                    faded.transform.opacity = 0.5;
                    const skewed = add("obj_skew", "spr_quad", 4, 44, 5);
                    skewed.transform.skew = { x: 0.3, y: 0 };
                    skewed.transform.pivot = { x: 0, y: 0 };
                    const big = add("obj_big", "spr_cell", 40, 44, 6);
                    big.transform.scale = { x: 1.5, y: 0.5 };
                    const parent = add("obj_parent", "spr_quad", 90, 50, 7);
                    parent.transform.rotation = Math.PI;
                    parent.transform.pivot = { x: 0.5, y: 0.5 };
                    const child = add("obj_child", "spr_cell", 30, 0, 8);
                    child.transform.parent = parent.transform;
                    const label = new B.BrioText("txt_mid", "MID", { depth: 9 });
                    label.transform.position = { x: 4, y: 84 };
                    out.push(label);
                    add("obj_over", "spr_quad", 12, 80, 10);
                    return out;
                });
                await game.ready();
                if (variant === "split") {
                    const left = new B.BrioCamera2D("cam_left", { x: 0, y: 0 }, { x: 80, y: 120 });
                    left.viewport = new B.BrioViewport(0, 0, 0.5, 1);
                    const right = new B.BrioCamera2D(
                        "cam_right",
                        { x: 40, y: 10 },
                        { x: 80, y: 120 },
                    );
                    right.viewport = new B.BrioViewport(0.5, 0, 0.5, 1);
                    right.zoom = 1.5;
                    right.rotation = 0.2;
                    game.addCamera(left);
                    game.addCamera(right);
                    game.addLayer(
                        new B.BrioLayer({
                            name: "far",
                            order: -1,
                            policy: "parallax",
                            scrollFactor: { x: 0.5, y: 0.25 },
                        }),
                    );
                    game.addLayer(new B.BrioLayer({ name: "hud", order: 10, policy: "ui" }));
                    for (const [name, x, y, layer] of [
                        ["obj_far_a", 10, 60, "far"],
                        ["obj_far_b", 70, 90, "far"],
                        ["obj_hud", 120, 96, "hud"],
                    ] as const) {
                        const obj = new B.BrioObject2D(name, "spr_cell", 0);
                        obj.transform.position = { x, y };
                        obj.transform.size = { x: 16, y: 16 };
                        game.addObject(obj, layer);
                    }
                }
                // ready() resolves when assets are loaded; give the image decode one more tick
                await new Promise((resolve) => setTimeout(resolve, 50));
                game.renderFrame();
                const ctx = game.canvas.getContext("2d");
                const width = game.canvas.width;
                const height = game.canvas.height;
                const pixels = ctx ? Array.from(ctx.getImageData(0, 0, width, height).data) : [];
                const stats = { ...game.renderStats };
                const backend = game.renderBackend?.backendType;
                game.end();
                container.remove();
                return {
                    pixels,
                    gpuSprites: stats.gpuSprites2D,
                    drawn: stats.objectsDrawn,
                    runs: stats.spriteRuns2D,
                    backend,
                    width,
                };
            };

            const gpu = await render("gpu");
            const canvas = await render("canvas2d");
            let differing = 0;
            let maxDiff = 0;
            for (let i = 0; i < gpu.pixels.length; i += 4) {
                let diff = 0;
                for (let c = 0; c < 4; c++)
                    diff = Math.max(diff, Math.abs(gpu.pixels[i + c] - canvas.pixels[i + c]));
                maxDiff = Math.max(maxDiff, diff);
                if (diff > 48) differing++;
            }
            let painted = 0;
            for (let i = 3; i < canvas.pixels.length; i += 4) if (canvas.pixels[i] > 0) painted++;
            return {
                gpuSprites: gpu.gpuSprites,
                canvasSprites: canvas.gpuSprites,
                drawn: gpu.drawn,
                canvasDrawn: canvas.drawn,
                runs: gpu.runs,
                backend: gpu.backend,
                width: gpu.width,
                painted,
                differing,
                total: gpu.pixels.length / 4,
                maxDiff,
            };
        }, variant);

        if (result.error !== undefined) throw new Error(result.error);
        expect(result.backend).toBe("webgl2");
        // Every sprite but the text went through the GPU path; the 2D canvas game drew none there
        expect(result.canvasSprites).toBe(0);
        expect(result.drawn).toBe(result.canvasDrawn);
        expect(result.gpuSprites).toBe(result.drawn - (variant === "split" ? 2 : 1));
        if (variant === "single") {
            expect(result.drawn).toBe(10);
            expect(result.runs).toBe(2);
        } else {
            expect(result.width).toBe(320);
            // Each camera splits at the text; the ui layer adds a run
            expect(result.runs).toBeGreaterThanOrEqual(4);
        }
        // The scene paints a good part of the canvas, and both paths agree except along filtered edges
        expect(result.painted).toBeGreaterThan(2000);
        expect(result.differing / result.painted).toBeLessThan(0.03);
    });
}
