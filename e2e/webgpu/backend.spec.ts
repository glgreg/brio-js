import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import type { ParityPage } from "./page";

// Behavior of the WebGPU backend that a single frame of a scene does not show: how a game ends up on it, custom
// shaders, a lost device, render targets, sprites, resizes and timers.

declare global {
    interface Window {
        /** Module `parity.js`, set by `openParity()`. */
        __parity: ParityPage;
        /** Devices created by the page, set by `openParity()`. */
        __devices: GPUDevice[];
        /** Messages of `BrioConsole` of level warning and error, set by `openParity()`. */
        __reports: string[];
    }
}

/** Opens the blank page with the parity module loaded, recording GPU devices and engine reports. */
async function openParity(page: Page, options: { aliased?: boolean } = {}): Promise<void> {
    await page.addInitScript(() => {
        window.__devices = [];
        window.__reports = [];
        const requestDevice = GPUAdapter.prototype.requestDevice;
        GPUAdapter.prototype.requestDevice = async function (descriptor) {
            const device = await requestDevice.call(this, descriptor);
            window.__devices.push(device);
            return device;
        };
        // The console of the page fails the test (fixtures.ts): tests of failures read the reports instead
        for (const level of ["warn", "error"] as const) {
            console[level] = (...parts: unknown[]) =>
                void window.__reports.push(`${level}: ${parts.map(String).join(" ")}`);
        }
    });
    await page.goto("/e2e/pages/blank.html");
    await page.evaluate(async (aliased) => {
        window.__parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        if (aliased) window.__parity.disableAntialiasing();
    }, options.aliased === true);
}

function reports(page: Page): Promise<string[]> {
    return page.evaluate(() => window.__reports);
}

test("this browser has a WebGPU adapter", async ({ page }) => {
    // Without one every game of this project would silently run on WebGL2
    await page.goto("/e2e/pages/blank.html");
    expect(await page.evaluate(async () => (await navigator.gpu.requestAdapter()) !== null)).toBe(
        true,
    );
});

test.describe("backend cascade", () => {
    for (const dimension of ["2d", "3d"] as const) {
        test(`a ${dimension} game runs on WebGPU by default`, async ({ page }) => {
            await openParity(page);
            const type = await page.evaluate(async (dimension) => {
                const { B } = window.__parity;
                const container = document.createElement("div");
                const game = new B.BrioGame({ width: 64, height: 64, container, dimension });
                await game.ready();
                return game.renderBackend?.backendType;
            }, dimension);
            expect(type).toBe("webgpu");
            expect(await reports(page)).toEqual([]);
        });
    }

    for (const [failure, breakWebGPU] of [
        [
            "there is no adapter",
            () => void (GPU.prototype.requestAdapter = () => Promise.resolve(null)),
        ],
        [
            "the device is refused",
            () =>
                void (GPUAdapter.prototype.requestDevice = () =>
                    Promise.reject(new Error("refused"))),
        ],
        [
            "its frames do not reach the 2D canvas",
            () => {
                const drawImage = CanvasRenderingContext2D.prototype.drawImage;
                CanvasRenderingContext2D.prototype.drawImage = function (
                    this: CanvasRenderingContext2D,
                    image: CanvasImageSource,
                    ...rest: number[]
                ) {
                    const gpu = image instanceof HTMLCanvasElement && image.getContext("webgpu");
                    if (!gpu) Reflect.apply(drawImage, this, [image, ...rest]);
                } as typeof drawImage;
            },
        ],
    ] as const) {
        test(`falls back to WebGL2 when ${failure}`, async ({ page }) => {
            await openParity(page);
            await page.evaluate(breakWebGPU);
            const result = await page.evaluate(async () => {
                const { B, scenes, pixels, compare, start } = window.__parity;
                const container = document.createElement("div");
                const game = new B.BrioGame({
                    width: 240,
                    height: 180,
                    container,
                    dimension: "3d",
                    pixelRatio: 1,
                });
                game.preload(scenes.standard.preload);
                game.load(scenes.standard.load);
                await game.ready();
                game.renderFrame();
                const reference = await start(scenes.standard, "webgl2");
                return {
                    type: game.renderBackend?.backendType,
                    max: compare(pixels(reference), pixels(game)).max,
                };
            });
            expect(result).toEqual({ type: "webgl2", max: 0 });
        });
    }
});

test.describe("custom shaders", () => {
    const GLSL = "void surface(inout BrioSurface s) { s.baseColor = vec3(0.0, 1.0, 0.0); }";
    const SCENE = `async (options, backend) => {
        const { B, scenes } = window.__parity;
        const scene = {
            preload: () => [
                ...scenes.standard.preload().filter((asset) => asset.name !== "mat"),
                new B.BrioMaterial("mat", {
                    color: "#d08040",
                    ...(options ? { shader: new B.BrioShader("shd_test", options) } : {}),
                }),
            ],
            load: scenes.standard.load,
        };
        const container = document.createElement("div");
        const game = new B.BrioGame({
            width: 240, height: 180, container, dimension: "3d", renderBackend: backend, pixelRatio: 1,
            pauseWhenHidden: false,
        });
        game.preload(scene.preload);
        game.load(scene.load);
        await game.ready();
        game.renderFrame();
        await window.__parity.settle(game.renderBackend);
        game.renderFrame();
        return game;
    }`;

    test("a GLSL-only shader moves an automatic game to WebGL2 and says why", async ({ page }) => {
        await openParity(page);
        const result = await page.evaluate(
            async ({ scene, glsl }) => {
                const open = (0, eval)(`(${scene})`);
                const game = await open({ fragment: glsl }, "auto");
                const reference = await open({ fragment: glsl }, "webgl2");
                const { compare, pixels } = window.__parity;
                return {
                    type: game.renderBackend.backendType,
                    max: compare(pixels(reference), pixels(game)).max,
                };
            },
            { scene: SCENE, glsl: GLSL },
        );
        expect(result).toEqual({ type: "webgl2", max: 0 });
        const messages = await reports(page);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain("shd_test");
    });

    test("a game that asks for WebGPU keeps it and draws a GLSL-only shader as the built-in one", async ({
        page,
    }) => {
        await openParity(page);
        const result = await page.evaluate(
            async ({ scene, glsl }) => {
                const open = (0, eval)(`(${scene})`);
                const game = await open({ fragment: glsl }, "webgpu");
                const reference = await open(undefined, "webgpu");
                const { compare, pixels } = window.__parity;
                return {
                    type: game.renderBackend.backendType,
                    max: compare(pixels(reference), pixels(game)).max,
                };
            },
            { scene: SCENE, glsl: GLSL },
        );
        expect(result).toEqual({ type: "webgpu", max: 0 });
        const messages = await reports(page);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain("shd_test");
    });

    test("a WGSL hook that does not compile is reported with its lines and replaced", async ({
        page,
    }) => {
        await openParity(page);
        const result = await page.evaluate(async (scene) => {
            const open = (0, eval)(`(${scene})`);
            const broken = [
                "fn surface(s: ptr<function, BrioSurface>) {",
                "    (*s).baseColor = vec3f(1.0, nope, 0.0);",
                "}",
            ].join("\n");
            const game = await open({ wgsl: { fragment: broken } }, "webgpu");
            const reference = await open(undefined, "webgpu");
            const { compare, pixels } = window.__parity;
            return compare(pixels(reference), pixels(game)).max;
        }, SCENE);
        expect(result).toBe(0);
        const messages = await reports(page);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain("BrioShader 'shd_test' failed to compile");
        expect(messages[0]).toContain("fragment hook, line 2");
        expect(messages[0]).toContain("nope");
    });
});

test.describe("lost device", () => {
    test("draws the same frame on a new device", async ({ page }) => {
        await openParity(page);
        const result = await page.evaluate(async () => {
            const { start, scenes, pixels, compare } = window.__parity;
            const game = await start(scenes.shadow, "webgpu");
            const before = pixels(game);
            const devices = window.__devices.length;
            window.__devices[devices - 1].destroy();
            await window.__devices[devices - 1].lost;
            // Frames without a device are skipped, not thrown
            game.renderFrame();
            while (window.__devices.length === devices) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
            game.renderFrame();
            return {
                type: game.renderBackend?.backendType,
                max: compare(before, pixels(game)).max,
            };
        });
        expect(result).toEqual({ type: "webgpu", max: 0 });
        expect(await reports(page)).toEqual([]);
    });

    test("hands the game over to WebGL2 when there is no new device", async ({ page }) => {
        await openParity(page, { aliased: true });
        const result = await page.evaluate(async () => {
            const { start, scenes, pixels, compare } = window.__parity;
            const game = await start(scenes.standard, "webgpu");
            const before = pixels(game);
            GPU.prototype.requestAdapter = () => Promise.resolve(null);
            window.__devices[window.__devices.length - 1].destroy();
            while (game.renderBackend?.backendType !== "webgl2") {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            game.renderFrame();
            return compare(before, pixels(game)).off2;
        });
        expect(result).toBe(0);
        const messages = (await reports(page)).join("\n");
        expect(messages).toContain("the GPU device was lost");
    });
});

test("a resized game draws like one created with that size", async ({ page }) => {
    await openParity(page);
    const result = await page.evaluate(async () => {
        const { start, scenes, pixels, compare } = window.__parity;
        const game = await start(scenes.shadow, "webgpu");
        game.canvas.width = 301;
        game.canvas.height = 200;
        game.renderFrame();
        const shown = pixels(game);
        const reference = await start(scenes.shadow, "webgpu");
        reference.canvas.width = 301;
        reference.canvas.height = 200;
        reference.renderFrame();
        reference.renderFrame();
        return { width: shown.width, ...compare(shown, pixels(reference)) };
    });
    expect(result.width).toBe(301);
    expect(result.max).toBe(0);
    expect(result.colors).toBeGreaterThan(100);
    expect(await reports(page)).toEqual([]);
});

test.describe("passes and render targets", () => {
    /** Runs `body` with a small harness over one bare backend of each type, and returns both results. */
    async function onBoth(page: Page, body: string): Promise<{ webgl2: unknown; webgpu: unknown }> {
        await openParity(page);
        const result = await page.evaluate(async (body) => {
            const { B, WebGPUBackend } = window.__parity;
            const run = async (backend: import("../../src/index").RenderBackend) => {
                const canvas = document.createElement("canvas");
                canvas.width = canvas.height = 64;
                if (!(await backend.init(canvas))) throw new Error("init() failed");
                const ctx = window.__must(canvas.getContext("2d"), "2D context");
                const camera = new B.BrioCamera3D("cam", {
                    position: { x: 0, y: 0, z: 3 },
                    target: { x: 0, y: 0, z: 0 },
                    aspect: 1,
                });
                const at = (x: number, y: number, z: number) =>
                    new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
                const harness = {
                    B,
                    backend,
                    ctx,
                    at,
                    wall: B.BrioMesh.createBox("wall", 8, 8, 0.1),
                    box: B.BrioMesh.createBox("box", 2, 2, 0.1),
                    paint: (color: `#${string}`, options = {}) =>
                        new B.BrioMaterial(color, { color, shading: "unlit", ...options }),
                    pixel: (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data].join(),
                    pass: (options: object, draws: [never, never, Float32Array?][] = []) => {
                        backend.beginPass({
                            viewport: { x: 0, y: 0, width: 1, height: 1 },
                            clearColor: "#000000",
                            viewProjection: camera.viewProjectionMatrix,
                            parameters: {
                                cameraX: 0,
                                cameraY: 0,
                                cameraZ: 3,
                                targetX: 0,
                                targetY: 0,
                                targetZ: 0,
                                time: 0,
                                toneMapping: "none",
                                exposure: 1,
                                fogMode: 0,
                                fogColor: "#000000",
                                fogNear: 10,
                                fogFar: 50,
                                fogDensity: 0,
                            },
                            ...options,
                        });
                        const submission = new B.RenderSubmission();
                        for (const [mesh, material, world] of draws) {
                            submission.add(mesh, material, world ?? at(0, 0, 0), 1, 0, false);
                        }
                        backend.submit(submission);
                        backend.endPass();
                    },
                };
                return (0, eval)(`(async (h) => { ${body} })`)(harness);
            };
            return {
                webgl2: await run(new B.WebGL2Backend()),
                webgpu: await run(new WebGPUBackend()),
            };
        }, body);
        expect(await reports(page)).toEqual([]);
        return result;
    }

    test("a render target is sampled upright, like an image", async ({ page }) => {
        const { webgl2, webgpu } = await onBoth(
            page,
            `const target = new h.B.BrioRenderTarget("rt", { width: 32, height: 32 });
            h.pass({ target }, [
                [h.wall, h.paint("#ff0000"), h.at(0, 4, 0)],
                [h.wall, h.paint("#0000ff"), h.at(0, -4, 0)],
            ]);
            h.pass({}, [[h.box, h.paint("#ffffff", { texture: target.texture() })]]);
            h.backend.present();
            return [h.pixel(32, 24), h.pixel(32, 40)];`,
        );
        expect(webgpu).toEqual(["255,0,0,255", "0,0,255,255"]);
        expect(webgpu).toEqual(webgl2);
    });

    test("fills several color attachments of different formats", async ({ page }) => {
        const { webgl2, webgpu } = await onBoth(
            page,
            `const target = new h.B.BrioRenderTarget("rt", {
                width: 32, height: 32, colors: ["srgba8", "rgba16f", "rgba8"],
            });
            h.pass({ target, clearColor: "#408020" }, [[h.box, h.paint("#ff0000")]]);
            const out = [];
            for (let i = 0; i < 3; i++) {
                h.pass({ clearColor: "#ffffff" }, [[h.box, h.paint("#ffffff", { texture: target.texture(i) })]]);
                h.backend.present();
                out.push(h.pixel(32, 32), h.pixel(16, 16));
            }
            return out;`,
        );
        expect(webgpu).toEqual(webgl2);
    });

    test("clears only the viewport of a pass", async ({ page }) => {
        const { webgl2, webgpu } = await onBoth(
            page,
            `const target = new h.B.BrioRenderTarget("rt", {
                width: 32, height: 32, colors: ["rgba16f"], depth: false,
            });
            h.pass({ target, clearColor: "#ff0000" });
            h.pass({ target, clearColor: "#00ff00", viewport: { x: 0, y: 0, width: 0.5, height: 1 } });
            h.pass({}, [[h.box, h.paint("#ffffff", { texture: target.texture() })]]);
            h.backend.present();
            return [h.pixel(24, 32), h.pixel(40, 32)];`,
        );
        expect(webgpu).toEqual(["0,255,0,255", "255,0,0,255"]);
        expect(webgpu).toEqual(webgl2);
    });

    test("composites every pass and sprite run of a frame in order", async ({ page }) => {
        const { webgl2, webgpu } = await onBoth(
            page,
            `const out = [];
            h.pass({ clearColor: "#ff0000" });
            h.backend.present();
            out.push(h.pixel(10, 10));
            const canvas = new OffscreenCanvas(8, 8);
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#00ff00";
            ctx.fillRect(0, 0, 8, 8);
            const image = await createImageBitmap(canvas);
            for (let i = 0; i < 16; i++) {
                h.backend.beginSprites(0, 0, 64, 64, false);
                h.backend.drawSprite({
                    image, x: i * 4, y: 0, ux: 3, uy: 0, vx: 0, vy: 8, sx: 0, sy: 0, sw: 0, sh: 0, opacity: 1,
                });
                h.backend.endSprites();
            }
            for (let i = 0; i < 16; i++) out.push(h.pixel(i * 4 + 1, 4));
            h.pass({ clearColor: "#0000ff", viewport: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 } });
            h.backend.present();
            out.push(h.pixel(3, 40), h.pixel(50, 50));
            return out;`,
        );
        expect(webgpu).toEqual([
            "255,0,0,255",
            ...Array.from({ length: 16 }, () => "0,255,0,255"),
            "255,0,0,255",
            "0,0,255,255",
        ]);
        expect(webgpu).toEqual(webgl2);
    });

    test("uploads a resource again after release()", async ({ page }) => {
        const { webgl2, webgpu } = await onBoth(
            page,
            `const material = h.paint("#ff8000");
            const out = [];
            for (let i = 0; i < 2; i++) {
                h.pass({}, [[h.box, material]]);
                h.backend.present();
                out.push(h.pixel(32, 32), h.backend.stats.drawCalls, h.backend.stats.triangles);
                h.backend.release(h.box);
            }
            return out;`,
        );
        expect(webgpu).toEqual(webgl2);
    });
});

test("compiles every shader variant of the engine", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const wgsl = (await import(
            "/dist/rendering/webgpu/WebGPUShaders.js" as string
        )) as typeof import("../../src/rendering/webgpu/WebGPUShaders");
        const { SHADER_FEATURE_COMBINATIONS } = (await import(
            "/dist/rendering/gpu/MaterialFeatures.js" as string
        )) as typeof import("../../src/rendering/gpu/MaterialFeatures");
        const adapter = window.__must(await navigator.gpu.requestAdapter(), "WebGPU adapter");
        const device = await adapter.requestDevice();
        const messages: string[] = [];
        let modules = 0;
        const check = async (name: string, code: string) => {
            modules++;
            device.pushErrorScope("validation");
            const module = device.createShaderModule({ code });
            await device.popErrorScope();
            const info = await module.getCompilationInfo();
            for (const m of info.messages) messages.push(`${name}:${m.lineNum}: ${m.message}`);
        };
        for (const combination of SHADER_FEATURE_COMBINATIONS) {
            for (const features of [combination, combination | wgsl.FEATURE_TINT]) {
                const sources = wgsl.buildWgslSources(features);
                await check(`vertex ${features}`, sources.vertex);
                await check(`fragment ${features}`, sources.fragment);
            }
        }
        for (const name of [
            "DEPTH_WGSL",
            "ERROR_MATERIAL_WGSL",
            "FILL_WGSL",
            "MIPMAP_WGSL",
            "SPRITE_WGSL",
        ] as const) {
            await check(name, wgsl[name]);
        }
        return { modules, messages, combinations: SHADER_FEATURE_COMBINATIONS.length };
    });
    expect(result.messages).toEqual([]);
    expect(result.combinations).toBeGreaterThan(20);
    expect(result.modules).toBe(result.combinations * 4 + 5);
});

test("finish() waits for the GPU and the timer measures its frames", async ({ page }) => {
    await openParity(page);
    const result = await page.evaluate(async () => {
        const { start, scenes } = window.__parity;
        const game = await start(scenes.shadow, "webgpu");
        const backend = window.__must(game.renderBackend, "render backend");
        const supported = backend.capabilities.gpuTimer;
        for (let i = 0; i < 20 && !(backend.gpuTime ?? 0 > 0); i++) {
            backend.beginGpuTimer?.();
            game.renderFrame();
            backend.endGpuTimer?.();
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        game.renderFrame();
        backend.finish?.();
        const start0 = performance.now();
        await window.__devices[window.__devices.length - 1].queue.onSubmittedWorkDone();
        return { supported, time: backend.gpuTime, left: performance.now() - start0 };
    });
    // SwiftShader offers timestamp queries; a device without them reports no time
    if (result.supported) expect(result.time).toBeGreaterThan(0);
    else expect(result.time).toBeUndefined();
    expect(result.left).toBeLessThan(50);
    expect(await reports(page)).toEqual([]);
});
