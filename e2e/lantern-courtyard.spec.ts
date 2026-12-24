import { advanceFrames, canvasStats, expect, hideTexts, openExample, test } from "./fixtures";

const PAGE = "/examples/3d-lantern-courtyard/";

test.describe("3d-lantern-courtyard", () => {
    test("loads the water shader and renders the lit scene on WebGL2 without errors", async ({
        page,
    }) => {
        test.setTimeout(90_000);
        await openExample(page, PAGE);
        // Shader compile or link errors are logged with console.error, which fails the test (fixtures.ts)
        // SwiftShader may need seconds for the first frames, so wait for one instead of a fixed time
        await page.waitForFunction(() => window.__game().time > 0, null, { timeout: 60_000 });
        const info = await page.evaluate(() => {
            const game = window.__game();
            return {
                backend: game.renderBackend?.backendType,
                shader: game.loadedShaders.get("shd_water")?.isLoaded,
                drawn: game.renderStats.objects3DDrawn,
                time: game.time,
            };
        });
        expect(info.backend).toBe("webgl2");
        expect(info.shader).toBe(true);
        expect(info.drawn).toBeGreaterThan(10);
        expect(info.time).toBeGreaterThan(0);
        const stats = await canvasStats(page);
        expect(stats.opaqueRatio).toBeGreaterThan(0.9);
        expect(stats.distinctColors).toBeGreaterThan(20);
    });

    test("drops balls from a 3D prefab with Space", async ({ page }) => {
        // SwiftShader renders this scene on the CPU, so each frame is slow: keep the frame count low
        test.setTimeout(90_000);
        await openExample(page, PAGE, { frozen: true });
        await advanceFrames(page, 2);
        const count = () =>
            page.evaluate(
                () =>
                    [...window.__game().gameObjects3D.keys()].filter((n) =>
                        n.startsWith("obj_ball-"),
                    ).length,
            );
        expect(await count()).toBe(0);
        await page.keyboard.press("Space");
        await advanceFrames(page, 2);
        await page.keyboard.press("Space");
        await advanceFrames(page, 2);
        expect(await count()).toBe(2);
    });

    test("matches the courtyard golden frame", async ({ page }) => {
        test.setTimeout(90_000);
        await openExample(page, PAGE, { frozen: true });
        await advanceFrames(page, 20);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("courtyard.png");
    });
});
