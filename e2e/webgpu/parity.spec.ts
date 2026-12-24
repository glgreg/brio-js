import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../fixtures";
import type { Comparison, ParityPage } from "./page";

// Visual regression of the WebGPU backend: every scene is drawn by WebGL2, whose own golden frames guard it, and by
// WebGPU, in the same page, and the two images must agree. Without antialiasing they match pixel by pixel but for the
// rounding of lines and filtered textures; with it (what games use) only edges may differ.

const SCENES = [
    "unlit",
    "smooth",
    "flat",
    "standard",
    "emissive",
    "wireframe",
    "texture",
    "texture-nearest",
    "texture-clamp",
    "alpha-test",
    "transparent",
    "double-sided",
    "shadow",
    "lamps",
    "translucent-clear",
    "no-clear",
    "custom-shader",
    "bare-mesh",
    "instances",
    "split",
    "split-odd",
    "fog-linear",
    "fog-exponential",
    "fog-exponential2",
    "tone-reinhard",
    "tone-aces",
    "tone-agx",
    "tone-neutral",
];

type Mode = "aliased" | "antialiased" | "compatibility";

async function compareScene(
    page: Page,
    info: TestInfo,
    scene: string,
    mode: Mode,
): Promise<Comparison> {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(
        async ({ scene, mode }) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            if (mode === "aliased") parity.disableAntialiasing();
            if (mode === "compatibility") parity.useCompatibilityDevice();
            return parity.compareScene(scene);
        },
        { scene, mode },
    );
    const [webgl2, webgpu] = result.images;
    for (const [name, url] of [
        ["webgl2", webgl2],
        ["webgpu", webgpu],
    ]) {
        await info.attach(`${scene}-${name}.png`, {
            body: Buffer.from(url.slice(url.indexOf(",") + 1), "base64"),
            contentType: "image/png",
        });
    }
    // The scene is on screen, and both backends did the same work to draw it
    expect(result.colors).toBeGreaterThan(2);
    expect(result.drawCalls[1]).toBe(result.drawCalls[0]);
    expect(result.triangles[1]).toBe(result.triangles[0]);
    return result;
}

test("lists every scene of the parity page", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const names = await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        return Object.keys(parity.scenes);
    });
    expect([...names].sort()).toEqual([...SCENES].sort());
});

for (const scene of SCENES) {
    test(`${scene}: WebGPU draws the pixels of WebGL2`, async ({ page }, info) => {
        const result = await compareScene(page, info, scene, "aliased");
        console.log(`${scene}: ${result.off2} px > 2, ${result.off8} px > 8, max ${result.max}`);
        // 0.15% of the image: end points of lines and texels between two mip levels
        expect(result.off2 / result.pixels).toBeLessThan(0.0015);
    });

    test(`${scene}: antialiased WebGPU differs from WebGL2 only at edges`, async ({
        page,
    }, info) => {
        const result = await compareScene(page, info, scene, "antialiased");
        console.log(
            `${scene}: ${((100 * result.off8) / result.pixels).toFixed(2)}% > 8, flat areas ${result.flatMax}`,
        );
        expect(result.off8 / result.pixels).toBeLessThan(0.025);
        expect(result.flatMax).toBeLessThanOrEqual(8);
    });
}

for (const scene of ["standard", "texture", "shadow", "instances", "custom-shader"]) {
    test(`${scene}: a compatibility-level device draws the same`, async ({ page }, info) => {
        const result = await compareScene(page, info, scene, "compatibility");
        expect(result.off8 / result.pixels).toBeLessThan(0.025);
        expect(result.flatMax).toBeLessThanOrEqual(8);
    });
}
