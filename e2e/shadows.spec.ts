import { expect, test } from "./fixtures";

// Directional shadows in a real WebGL2 context: a caster outside the camera frustum still darkens the visible floor.
// Before the fix the compositor dropped culled meshes before the shadow pass, so the shadow of anything just past
// the edge of the view vanished (seen at the edges of each eye on a Meta Quest 3S).

test("a caster outside the view still shadows the visible floor", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const container = window.__must(document.getElementById("game"), "#game");
        const game = new B.BrioGame({
            width: 320,
            height: 240,
            container,
            dimension: "3d",
            renderBackend: "webgl2",
            pauseWhenHidden: false,
        });
        game.preload(() => [
            B.BrioMesh.createPlane("floor", 40, 40, 4),
            B.BrioMesh.createBox("pillar", 1, 6, 1),
            new B.BrioMaterial("mat_floor", { color: "#c8c8c8" }),
        ]);
        const pillar = new B.BrioObject3D("pillar", "pillar", "mat_floor");
        // Left of the view; the low sun throws its shadow 12 units to the right, across the middle of the image
        pillar.transform.position = { x: -9, y: 3, z: 0 };
        game.load(() => [
            new B.BrioCamera3D("cam", {
                position: { x: 0, y: 7, z: 5 },
                target: { x: 0, y: 0, z: 0 },
                clearColor: "#000000",
            }),
            new B.BrioLight("sun", "directional", {
                intensity: 2,
                direction: { x: 1, y: -0.5, z: 0 },
                castShadow: true,
                shadow: { size: 15, resolution: 1024 },
            }),
            new B.BrioLight("fill", "ambient", { intensity: 0.2 }),
            new B.BrioObject3D("floor", "floor", "mat_floor"),
            pillar,
        ]);
        await game.ready();

        const canvas = window.__must(container.querySelector("canvas"), "game canvas");
        const meanLuminance = (): number => {
            game.renderFrame();
            const ctx = window.__must(canvas.getContext("2d"), "2d context");
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            let sum = 0;
            for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
            return sum / (data.length / 4) / 3;
        };
        const shadowed = meanLuminance();
        const stats = { ...game.renderStats };
        pillar.castShadow = false;
        const lit = meanLuminance();
        return {
            shadowed,
            lit,
            drawn: stats.objects3DDrawn,
            culled: stats.objects3DCulled,
            shadowOnly: stats.objects3DShadowOnly,
        };
    });

    // The pillar is outside the view (only the floor is drawn) and is queued for the shadow map alone
    expect(result.drawn).toBe(1);
    expect(result.culled).toBe(1);
    expect(result.shadowOnly).toBe(1);
    // Its shadow darkens the image compared with the same frame where it casts nothing
    expect(result.lit - result.shadowed).toBeGreaterThan(5);
});
