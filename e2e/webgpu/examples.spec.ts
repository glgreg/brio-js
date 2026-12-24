import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { advanceFrames, expect, hideTexts, openExample, test } from "../fixtures";
import type { ParityPage } from "./page";

// Golden frames of the examples on WebGPU, which `renderBackend: "auto"` picks in this project. Each frame is compared
// with its own golden and with the WebGL2 golden of the same step, so neither backend can drift from the other.

const EXAMPLES = [
    {
        name: "orbit-gallery",
        path: "/examples/3d-orbit-gallery/",
        frames: 60,
        hide: false,
        webgl2: "../orbit-gallery.spec.ts-snapshots/scene-webgl2-chromium-linux.png",
    },
    {
        name: "lantern-courtyard",
        path: "/examples/3d-lantern-courtyard/",
        frames: 20,
        hide: true,
        webgl2: "../lantern-courtyard.spec.ts-snapshots/courtyard-chromium-linux.png",
    },
    {
        name: "tile-platformer",
        path: "/examples/2d-tile-platformer/",
        frames: 30,
        hide: true,
        webgl2: "../tile-platformer.spec.ts-snapshots/level-chromium-linux.png",
    },
];

/** Fraction of pixels of the shown game canvas that differ by more than 8 levels from an image file. */
async function differenceFrom(page: Page, file: string): Promise<number> {
    const golden = readFileSync(fileURLToPath(new URL(file, import.meta.url)));
    const shown = await page.locator("#game canvas").screenshot({ scale: "css" });
    return page.evaluate(
        async ([golden, shown]) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            const result = parity.compare(
                await parity.decode(`data:image/png;base64,${golden}`),
                await parity.decode(`data:image/png;base64,${shown}`),
            );
            return result.off8 / result.pixels;
        },
        [golden.toString("base64"), shown.toString("base64")],
    );
}

for (const example of EXAMPLES) {
    test(`${example.name} matches its golden frame and the WebGL2 one`, async ({ page }) => {
        test.setTimeout(90_000);
        await openExample(page, example.path, { frozen: true });
        expect(await page.evaluate(() => window.__game().renderBackend?.backendType)).toBe(
            "webgpu",
        );
        await advanceFrames(page, example.frames);
        if (example.hide) await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot(`${example.name}.png`);
        const difference = await differenceFrom(page, example.webgl2);
        console.log(
            `${example.name}: ${(100 * difference).toFixed(2)}% of the WebGL2 golden differs`,
        );
        expect(difference).toBeLessThan(0.02);
    });
}
