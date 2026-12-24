import { expect, test } from "./fixtures";
import { engineBytesPerFrame, FIXED_BUDGET, PER_OBJECT_BUDGET, type Scenario } from "./heap";

// The game loop must not allocate per object (architecture constraint: no closures, arrays or objects created in
// hot paths). Each scenario builds a game with the public API, warms it up (pools grow, the JIT settles), then
// records every allocation made by engine code (`/dist/`) during many frames with the DevTools sampling heap
// profiler, which also counts objects already collected. It runs with few and with many objects: garbage that
// grows with the object count is a violation. A small fixed cost per frame remains (V8 boxes floating-point values
// that cross into the Canvas and WebGL APIs) and is capped separately. Chromium only (DevTools protocol).

test.describe("game loop allocation budget", () => {
    test.skip(({ browserName }) => browserName !== "chromium", "needs the DevTools protocol");

    for (const [scenario, few, many] of [
        ["sprites2d", 10, 200],
        ["collisions", 10, 200],
        ["text", 5, 100],
        ["tilemap", 2, 40],
        ["boxes3d", 5, 100],
        ["shadows3d", 6, 100],
        ["instances3d", 3, 20],
        ["physics", 10, 200],
    ] as [Scenario, number, number][]) {
        test(`${scenario}: engine garbage does not grow with the object count`, async ({
            page,
        }) => {
            test.setTimeout(90_000);
            const small = await engineBytesPerFrame(page, scenario, few);
            const large = await engineBytesPerFrame(page, scenario, many);
            const perObject = (large - small) / (many - few);
            console.log(
                `${scenario}: ${small.toFixed(1)} B/frame with ${few}, ${large.toFixed(1)} with ${many} ` +
                    `(${perObject.toFixed(2)} B per extra object)`,
            );
            expect(large).toBeLessThan(FIXED_BUDGET);
            expect(perObject).toBeLessThan(PER_OBJECT_BUDGET);
        });
    }
});
