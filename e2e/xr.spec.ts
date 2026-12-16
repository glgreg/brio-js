import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { installFakeXR } from "./tools/fakeXR";

// @brio-js/xr in a real browser (track V): headless Chromium has no headset, so e2e/tools/fakeXR.ts installs a WebXR
// runtime whose layer is the game's own WebGL2 canvas, two eyes side by side, copied onto a visible #xr-display after
// every frame. The spec checks what a headset would show: both eyes drawn, a horizontal disparity that matches the
// distance between the eyes and the depth of each object, the image following the head, and the page coming back
// when the session ends. Set BRIO_E2E_SHOTS to a folder to keep the stereo frames as PNG files.

/** Pixel statistics of one eye: centroid and count of the pixels of each marker color. */
interface Blob {
    x: number;
    y: number;
    count: number;
}
interface EyeStats {
    red: Blob;
    yellow: Blob;
    covered: number;
}

async function openScene(page: Page): Promise<void> {
    await page.addInitScript(installFakeXR);
    await page.goto("/e2e/pages/xr.html");
    await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const X = (await import(
            "/packages/xr/dist/index.js" as string
        )) as typeof import("../packages/xr/src/index");
        const container = window.__must(document.getElementById("game"), "#game");
        const game = new B.BrioGame({
            width: 480,
            height: 320,
            container,
            dimension: "3d",
            renderBackend: "webgl2",
            pauseWhenHidden: false,
        });
        game.preload(() => [
            B.BrioMesh.createPlane("floor", 20, 20, 4),
            B.BrioMesh.createBox("box", 0.5, 0.5, 0.5),
            B.BrioMesh.createSphere("ball", 0.15, 24),
            B.BrioMesh.createCylinder("pillar", 0.3, 0.3, 3, 24),
            new B.BrioMaterial("mat_floor", { color: "#55606e" }),
            new B.BrioMaterial("mat_red", { color: "#e0301e" }),
            new B.BrioMaterial("mat_blue", { color: "#2f6fe0" }),
            new B.BrioMaterial("mat_green", { color: "#3fae5a" }),
            // Unlit, so the marker keeps one exact color in every eye
            new B.BrioMaterial("mat_yellow", { color: "#ffd400", shading: "unlit" }),
        ]);
        const camera = new B.BrioCamera3D("cam", {
            position: { x: 0, y: 1.6, z: 0 },
            target: { x: 0, y: 1.6, z: -1 },
            clearColor: "#16202c",
            near: 0.05,
            far: 100,
        });
        game.load(() => {
            const place = (
                name: string,
                mesh: string,
                material: string,
                x: number,
                y: number,
                z: number,
            ) => {
                const object = new B.BrioObject3D(name, mesh, material);
                object.transform.position = { x, y, z };
                return object;
            };
            return [
                camera,
                new B.BrioLight("sun", "directional", {
                    intensity: 2,
                    direction: { x: -0.4, y: -1, z: -0.6 },
                }),
                new B.BrioLight("sky", "hemisphere", {
                    color: "#cfe0ff",
                    groundColor: "#3a3026",
                    intensity: 0.7,
                }),
                place("floor", "floor", "mat_floor", 0, 0, 0),
                place("red", "box", "mat_red", -0.5, 1.5, -2.5),
                place("blue", "box", "mat_blue", 0.7, 1.3, -3),
                place("pillar", "pillar", "mat_green", 0, 1.5, -6),
                place("ball", "ball", "mat_yellow", 0.05, 1.6, -1.2),
            ];
        });
        let updates = 0;
        game.update(() => {
            updates++;
        });
        await game.ready();
        const xr = new X.BrioXR(game, camera);
        window.brioGame = game;
        window.brioXR = xr;
        window.brioUpdates = () => updates;
        if (!(await xr.isSupported())) throw new Error("fake XR runtime not installed");
    });
}

function xrOf(page: Page) {
    return page.evaluate(() => window.brioXR !== undefined);
}

/** Runs `count` XR frames. */
async function waitFrames(page: Page, count: number): Promise<void> {
    const start = await page.evaluate(() => window.__must(window.__fakeXR, "__fakeXR").frames);
    await page.waitForFunction(
        (target) => window.__must(window.__fakeXR, "__fakeXR").frames >= target,
        start + count,
    );
}

/** Statistics of both eyes of the stereo display. */
function stereoStats(page: Page): Promise<[EyeStats, EyeStats]> {
    return page.evaluate(() => {
        const display = window.__must(document.getElementById("xr-display"), "#xr-display");
        if (!(display instanceof HTMLCanvasElement)) throw new Error("#xr-display is not a canvas");
        const ctx = window.__must(display.getContext("2d"), "2d");
        const { width, height } = display;
        const data = ctx.getImageData(0, 0, width, height).data;
        const eye = (left: number) => {
            const red = { x: 0, y: 0, count: 0 };
            const yellow = { x: 0, y: 0, count: 0 };
            let covered = 0;
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width / 2; x++) {
                    const i = (y * width + left + x) * 4;
                    const r = data[i] ?? 0;
                    const g = data[i + 1] ?? 0;
                    const b = data[i + 2] ?? 0;
                    if ((data[i + 3] ?? 0) === 255 && !(r === 0x16 && g === 0x20 && b === 0x2c))
                        covered++;
                    if (r > 230 && g > 190 && b < 60) {
                        yellow.x += x;
                        yellow.y += y;
                        yellow.count++;
                    } else if (r > 90 && r > g * 2.2 && r > b * 2.2) {
                        red.x += x;
                        red.y += y;
                        red.count++;
                    }
                }
            }
            const center = (blob: { x: number; y: number; count: number }) => ({
                x: blob.count ? blob.x / blob.count : NaN,
                y: blob.count ? blob.y / blob.count : NaN,
                count: blob.count,
            });
            return {
                red: center(red),
                yellow: center(yellow),
                covered: covered / ((width / 2) * height),
            };
        };
        return [eye(0), eye(width / 2)];
    });
}

async function keepShot(page: Page, name: string): Promise<void> {
    const body = await page.locator("#xr-display").screenshot();
    await test.info().attach(name, { body, contentType: "image/png" });
    const dir = process.env.BRIO_E2E_SHOTS;
    if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, name), body);
    }
}

test.describe("@brio-js/xr", () => {
    test("renders the scene in stereo, follows the head and returns to the page", async ({
        page,
    }) => {
        await openScene(page);
        expect(await xrOf(page)).toBe(true);
        await page.evaluate(() =>
            window.__must(window.__fakeXR, "__fakeXR").setHead(0, 1.6, 0, 0, 0),
        );
        await page.evaluate(() => window.__must(window.brioXR, "brioXR").enterVR());
        const updatesBefore = await page.evaluate(() =>
            window.__must(window.brioUpdates, "brioUpdates")(),
        );
        await waitFrames(page, 8);
        await keepShot(page, "xr-stereo.png");

        // The headset drives the game loop
        const updatesAfter = await page.evaluate(() =>
            window.__must(window.brioUpdates, "brioUpdates")(),
        );
        expect(updatesAfter - updatesBefore).toBeGreaterThanOrEqual(8);
        expect(await page.evaluate(() => window.__game().frameDriver !== undefined)).toBe(true);

        const [left, right] = await stereoStats(page);
        // Both eyes show the scene and both markers
        for (const eye of [left, right]) {
            expect(eye.covered).toBeGreaterThan(0.4);
            expect(eye.red.count).toBeGreaterThan(200);
            expect(eye.yellow.count).toBeGreaterThan(200);
        }
        // Disparity: the left eye sees objects further right; it is f * ipd / depth, with f = 240 px for a 90 degree
        // view 480 px wide (1.2 m: 12.8 px; 2.5 m: 6.1 px), and the same row in both eyes
        const ballDisparity = left.yellow.x - right.yellow.x;
        const boxDisparity = left.red.x - right.red.x;
        expect(ballDisparity).toBeGreaterThan(10);
        expect(ballDisparity).toBeLessThan(16);
        expect(boxDisparity).toBeGreaterThan(4);
        expect(boxDisparity).toBeLessThan(8.5);
        expect(Math.abs(left.yellow.y - right.yellow.y)).toBeLessThan(1);
        expect(Math.abs(left.red.y - right.red.y)).toBeLessThan(1);

        // Turning the head left by 0.2 rad moves the world right by about f * tan(0.2) = 49 px
        await page.evaluate(() =>
            window.__must(window.__fakeXR, "__fakeXR").setHead(0, 1.6, 0, 0.2, 0),
        );
        await waitFrames(page, 3);
        await keepShot(page, "xr-head-turned.png");
        const [turned] = await stereoStats(page);
        expect(turned.red.x - left.red.x).toBeGreaterThan(38);
        expect(turned.red.x - left.red.x).toBeLessThan(60);

        // Moving the origin (locomotion) one meter back puts the red box at 3.5 m: smaller, with less disparity
        await page.evaluate(() => {
            window.__must(window.__fakeXR, "__fakeXR").setHead(0, 1.6, 0, 0, 0);
            window.__must(window.brioXR, "brioXR").origin.position.z = 1;
        });
        await waitFrames(page, 3);
        await keepShot(page, "xr-walked.png");
        const [walkedLeft, walkedRight] = await stereoStats(page);
        // Area scales with (2.5 / 3.5)^2 = 0.51, disparity with 2.5 / 3.5 = 0.71
        expect(walkedLeft.red.count / left.red.count).toBeGreaterThan(0.4);
        expect(walkedLeft.red.count / left.red.count).toBeLessThan(0.65);
        expect(walkedLeft.red.x - walkedRight.red.x).toBeLessThan(boxDisparity * 0.85);
        expect(walkedLeft.red.x - walkedRight.red.x).toBeGreaterThan(2.5);

        // Ending the session gives the loop and the canvas back to the page
        await page.evaluate(() => window.__must(window.brioXR, "brioXR").exit());
        expect(await page.evaluate(() => window.__game().frameDriver)).toBeUndefined();
        expect(await page.evaluate(() => window.__must(window.__fakeXR, "__fakeXR").active)).toBe(
            false,
        );
        const pageUpdates = await page.evaluate(() =>
            window.__must(window.brioUpdates, "brioUpdates")(),
        );
        await page.waitForFunction(
            (n) => window.__must(window.brioUpdates, "brioUpdates")() > n + 5,
            pageUpdates,
        );
        const pageFrame = await page.evaluate(() => {
            const canvas = window.__game().canvas;
            const ctx = window.__must(canvas.getContext("2d"), "2d");
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            let red = 0;
            for (let i = 0; i < data.length; i += 4) {
                const r = data[i] ?? 0;
                if (r > 90 && r > (data[i + 1] ?? 0) * 2.2 && r > (data[i + 2] ?? 0) * 2.2) red++;
            }
            return red;
        });
        expect(pageFrame).toBeGreaterThan(100);
        await test.info().attach("page-after-exit.png", {
            body: await page.locator("#game canvas").first().screenshot(),
            contentType: "image/png",
        });
    });
    test("the VR gallery example enters VR from its button and moves with the thumbsticks", async ({
        page,
    }) => {
        await page.addInitScript(installFakeXR);
        await page.goto("/examples/3d-vr-gallery/");
        await expect(page.locator("#enter")).toBeEnabled();
        await page.click("#enter");
        await expect(page.locator("#enter")).toHaveText("Exit VR");
        await waitFrames(page, 8);
        await keepShot(page, "xr-example.png");

        // Both eyes show the ring of plinths over the clear color
        const covered = await page.evaluate(() => {
            const display = window.__must(document.getElementById("xr-display"), "#xr-display");
            if (!(display instanceof HTMLCanvasElement))
                throw new Error("#xr-display is not a canvas");
            const ctx = window.__must(display.getContext("2d"), "2d");
            const { width, height } = display;
            const data = ctx.getImageData(0, 0, width, height).data;
            const eye = (left: number) => {
                let count = 0;
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width / 2; x++) {
                        const i = (y * width + left + x) * 4;
                        const clear =
                            data[i] === 0x0f && data[i + 1] === 0x17 && data[i + 2] === 0x2a;
                        if ((data[i + 3] ?? 0) === 255 && !clear) count++;
                    }
                }
                return count / ((width / 2) * height);
            };
            return [eye(0), eye(width / 2)];
        });
        for (const ratio of covered) expect(ratio).toBeGreaterThan(0.3);

        const origin = () =>
            page.evaluate(() => {
                const { position, yaw } = window.__must(window.brioXR, "brioXR").origin;
                return { x: position.x, z: position.z, yaw };
            });
        const start = await origin();
        expect(start.yaw).toBeCloseTo(0, 5);

        // Left stick forward walks where the head looks (-z)
        await page.evaluate(() =>
            window.__must(window.__fakeXR, "__fakeXR").setStick("left", 0, -1),
        );
        await waitFrames(page, 10);
        await page.evaluate(() =>
            window.__must(window.__fakeXR, "__fakeXR").setStick("left", 0, 0),
        );
        const walked = await origin();
        expect(walked.z).toBeLessThan(start.z - 0.05);
        expect(Math.abs(walked.x - start.x)).toBeLessThan(0.01);

        // Right stick turns in one 30 degree snap until it is released
        await page.evaluate(() =>
            window.__must(window.__fakeXR, "__fakeXR").setStick("right", 1, 0),
        );
        await waitFrames(page, 10);
        expect((await origin()).yaw).toBeCloseTo(-Math.PI / 6, 5);
        await page.evaluate(() =>
            window.__must(window.__fakeXR, "__fakeXR").setStick("right", 0, 0),
        );
        await waitFrames(page, 2);
        await page.evaluate(() =>
            window.__must(window.__fakeXR, "__fakeXR").setStick("right", 1, 0),
        );
        await waitFrames(page, 4);
        expect((await origin()).yaw).toBeCloseTo(-Math.PI / 3, 5);
        await keepShot(page, "xr-example-turned.png");

        await page.click("#enter");
        await expect(page.locator("#enter")).toHaveText("Enter VR");
        expect(await page.evaluate(() => window.__must(window.__fakeXR, "__fakeXR").active)).toBe(
            false,
        );
    });
});
