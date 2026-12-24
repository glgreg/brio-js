import { test } from "../fixtures";
import { expectSpritesMatchCanvas, SPRITE_VARIANTS } from "../spriteScene";

// GPU 2D renderer (T-01) on WebGPU: the GPU sprite batcher and the 2D canvas draw the same image
for (const variant of SPRITE_VARIANTS) {
    test(`the WebGPU 2D renderer draws the same image as the 2D canvas (${variant})`, async ({
        page,
    }) => {
        await expectSpritesMatchCanvas(page, variant, "webgpu");
    });
}
