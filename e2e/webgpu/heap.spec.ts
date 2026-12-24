import { expect, test } from "../fixtures";
import { engineBytesPerFrame, PER_OBJECT_BUDGET, type Scenario } from "../heap";

// Allocation budget of the game loop on WebGPU (see ../heap.spec.ts). WebGPU needs new objects for every pass
// (encoder, pass descriptor, texture view, command buffer), so the fixed part has its own budget; nothing may grow
// with the object count.
const FIXED_BUDGET = 1536;

for (const [scenario, few, many] of [
    ["boxes3d", 5, 100],
    ["shadows3d", 6, 100],
    ["instances3d", 3, 20],
] as [Scenario, number, number][]) {
    test(`${scenario}: engine garbage does not grow with the object count`, async ({ page }) => {
        test.setTimeout(180_000);
        const small = await engineBytesPerFrame(page, scenario, few, "webgpu");
        const large = await engineBytesPerFrame(page, scenario, many, "webgpu");
        const perObject = (large - small) / (many - few);
        console.log(
            `${scenario}: ${small.toFixed(1)} B/frame with ${few}, ${large.toFixed(1)} with ${many} ` +
                `(${perObject.toFixed(2)} B per extra object)`,
        );
        expect(large).toBeLessThan(FIXED_BUDGET);
        expect(perObject).toBeLessThan(PER_OBJECT_BUDGET);
    });
}
