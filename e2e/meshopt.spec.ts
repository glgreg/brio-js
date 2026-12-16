import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { GLTFDocument } from "../src/assets/loaders/GLBLoader";
import { compressGltf, type CompressOptions } from "../tests/helpers/meshopt";

// The meshopt plugin in a real browser (R-11): a KayKit tree compressed with meshoptimizer renders like the original.
// The compressed files are made here with the meshoptimizer encoder (a devDependency) and served through page.route.

const MODELS = "/showcase/public/games/araucaria-run/assets/models";
const NAME = "Tree_1_B_Color1";
const WIDTH = 480;
const HEIGHT = 360;

function isDocument(value: unknown): value is GLTFDocument {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Serves `NAME` compressed with `options` at `/compressed/<tag>.gltf`. */
async function serveCompressed(page: Page, tag: string, options: CompressOptions): Promise<void> {
    const dir = fileURLToPath(new URL(`..${MODELS}`, import.meta.url));
    const json: unknown = JSON.parse(readFileSync(resolve(dir, `${NAME}.gltf`), "utf8"));
    if (!isDocument(json)) throw new Error(`${NAME}.gltf is not a glTF document`);
    const compressed = await compressGltf(
        json,
        new Uint8Array(readFileSync(resolve(dir, `${NAME}.bin`))),
        options,
    );
    const buffers = compressed.json.buffers ?? [];
    buffers[0] = { ...buffers[0], uri: `${tag}.bin` };
    for (const image of compressed.json.images ?? []) image.uri = `..${MODELS}/${image.uri ?? ""}`;
    await page.route(`**/compressed/${tag}.gltf`, (route) =>
        route.fulfill({ contentType: "model/gltf+json", body: JSON.stringify(compressed.json) }),
    );
    await page.route(`**/compressed/${tag}.bin`, (route) =>
        route.fulfill({
            contentType: "application/octet-stream",
            body: Buffer.from(compressed.bin),
        }),
    );
}

/** Renders the model at `url` with a fixed camera and lights, and returns the frame's RGBA pixels. */
async function renderModel(
    page: Page,
    url: string,
    register: boolean,
    shot?: string,
): Promise<Buffer> {
    await page.goto("/e2e/pages/blank.html");
    const base64 = await page.evaluate(
        async ({ url, register, width, height }) => {
            const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
            if (register) {
                const plugin = (await import(
                    "/dist/assets/plugins/meshopt.js" as string
                )) as typeof import("../src/assets/plugins/meshopt");
                plugin.registerMeshoptDecoder();
            }
            const container = window.__must(document.getElementById("game"), "#game");
            const game = new B.BrioGame({
                width,
                height,
                container,
                dimension: "3d",
                pauseWhenHidden: false,
            });
            const model = new B.BrioModel("m_tree", url);
            game.preload(() => [model]);
            game.load(() => {
                const tree = model.instantiate("tree");
                tree.transform.rotation.y = 0.6;
                return [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 2.6, z: 7 },
                        target: { x: 0, y: 2, z: 0 },
                        clearColor: "#1d2733",
                    }),
                    new B.BrioLight("sun", "directional", {
                        color: "#fff1d6",
                        intensity: 2.4,
                        direction: { x: -0.5, y: -1, z: -0.4 },
                    }),
                    new B.BrioLight("sky", "hemisphere", {
                        color: "#bcd4ff",
                        groundColor: "#3a3222",
                        intensity: 0.6,
                    }),
                    tree,
                ];
            });
            // The frame loop starts with the first update callback
            game.update(() => {});
            await game.ready();
            for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
            const bitmap = await createImageBitmap(await game.captureFrame());
            const canvas = new OffscreenCanvas(width, height);
            const ctx = window.__must(canvas.getContext("2d"), "2d context");
            ctx.drawImage(bitmap, 0, 0);
            const pixels = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
            let binary = "";
            for (let i = 0; i < pixels.length; i += 0x8000) {
                binary += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
            }
            return btoa(binary);
        },
        { url, register, width: WIDTH, height: HEIGHT },
    );
    if (shot) {
        await test.info().attach(shot, {
            body: await page.locator("#game canvas").screenshot(),
            contentType: "image/png",
        });
    }
    return Buffer.from(base64, "base64");
}

/** Share of pixels whose largest channel difference exceeds `threshold`. */
function differingRatio(a: Buffer, b: Buffer, threshold: number): number {
    let differing = 0;
    for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(
            Math.abs((a[i] ?? 0) - (b[i] ?? 0)),
            Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)),
            Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)),
        );
        if (d > threshold) differing++;
    }
    return differing / (a.length / 4);
}

/**
 * Share of pixels that are opaque and not the clear color: how much of the frame the tree covers. A transparent pixel
 * (nothing drawn at all) does not count.
 */
function coverage(pixels: Buffer): number {
    let covered = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        const clear = pixels[i] === 0x1d && pixels[i + 1] === 0x27 && pixels[i + 2] === 0x33;
        if (pixels[i + 3] === 255 && !clear) covered++;
    }
    return covered / (pixels.length / 4);
}

/** Number of distinct colors: a textured, lit tree has many, a flat silhouette few. */
function distinctColors(pixels: Buffer): number {
    const colors = new Set<number>();
    for (let i = 0; i < pixels.length; i += 4) colors.add(pixels.readUInt32LE(i));
    return colors.size;
}

test.describe("meshopt plugin", () => {
    test("a compressed KayKit tree renders like the original", async ({ page }) => {
        await serveCompressed(page, "ext", { extension: "EXT_meshopt_compression", version: 1 });
        await serveCompressed(page, "khr", {
            extension: "KHR_meshopt_compression",
            octahedralNormals: true,
        });

        const original = await renderModel(page, `${MODELS}/${NAME}.gltf`, false, "original.png");
        const ext = await renderModel(page, "/compressed/ext.gltf", true, "ext-meshopt.png");
        const khr = await renderModel(page, "/compressed/khr.gltf", true, "khr-octahedral.png");

        // The tree is drawn, and textured and lit: more than a flat silhouette
        expect(coverage(original)).toBeGreaterThan(0.05);
        expect(coverage(original)).toBeLessThan(0.6);
        expect(distinctColors(original)).toBeGreaterThan(200);
        // Lossless vertex and index codecs: the same pixels
        expect(differingRatio(ext, original, 2)).toBeLessThan(0.001);
        // 8-bit octahedral normals shade a little differently, never a different shape
        expect(differingRatio(khr, original, 24)).toBeLessThan(0.01);
        expect(Math.abs(coverage(khr) - coverage(original))).toBeLessThan(0.001);
    });

    test("without the plugin, a compressed file fails with a message naming the extension", async ({
        page,
        pageErrors,
    }) => {
        await serveCompressed(page, "ext", { extension: "EXT_meshopt_compression" });
        await page.goto("/e2e/pages/blank.html");
        const message = await page.evaluate(async () => {
            const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
            try {
                await B.GLTFLoader.load("/compressed/ext.gltf");
                return "loaded";
            } catch (error) {
                return String(error);
            }
        });
        expect(message).toMatch(/requires extension 'EXT_meshopt_compression'/);
        expect(pageErrors).toEqual([]);
    });
});
