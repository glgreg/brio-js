import { expect, test } from "./fixtures";

// Automatic instancing (R-08 slice 1) in a real WebGL2 context: the same frame drawn with `autoInstancing` on and
// off must be the same image, with far fewer draw calls when it is on. The scene covers what an instanced draw has
// to reproduce: lit and standard shading, a mirrored transform (flipped winding), a custom shader with
// a vertex hook that reads uWorld, shadow casting into and receiving from the shadow map, and a transparent
// material, which is never instanced.

test("autoInstancing draws the same image with fewer draw calls", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const container = window.__must(document.getElementById("game"), "#game");
        const game = new B.BrioGame({
            width: 240,
            height: 180,
            container,
            dimension: "3d",
            renderBackend: "webgl2",
            pixelRatio: 1,
            pauseWhenHidden: false,
        });
        const wave = new B.BrioShader("shader_wave", {
            // Reads uWorld, which the instanced variant maps to the per-instance attribute
            vertex: `void vertex(inout vec3 position, inout vec3 normal) {
    position.y += 0.15 * sin(uWorld[3].x * 3.0 + position.x * 4.0);
}`,
        });
        game.preload(() => [
            B.BrioMesh.createPlane("mesh_floor", 30, 30, 2),
            B.BrioMesh.createBox("mesh_box", 0.7, 0.7, 0.7),
            B.BrioMesh.createSphere("mesh_ball", 0.4, 12),
            new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
            new B.BrioMaterial("mat_box", {
                color: "#5b8bd8",
                shading: "standard",
                roughness: 0.6,
            }),
            new B.BrioMaterial("mat_wave", { color: "#e07a3f", shader: wave }),
            new B.BrioMaterial("mat_glass", { color: "#40c070", opacity: 0.5 }),
            wave,
        ]);
        game.load(() => {
            const out: ReturnType<Parameters<typeof game.load>[0]> = [
                new B.BrioCamera3D("cam", {
                    position: { x: 0, y: 8, z: 11 },
                    target: { x: 0, y: 0, z: 0 },
                    clearColor: "#101418",
                }),
                new B.BrioLight("sun", "directional", {
                    intensity: 1.8,
                    direction: { x: 0.6, y: -1, z: -0.4 },
                    castShadow: true,
                    shadow: { size: 12, resolution: 1024 },
                }),
                new B.BrioLight("fill", "ambient", { intensity: 0.25 }),
                new B.BrioObject3D("floor", "mesh_floor", "mat_floor"),
            ];
            for (let i = 0; i < 48; i++) {
                const box = new B.BrioObject3D(`box_${i}`, "mesh_box", "mat_box");
                box.transform.position = { x: (i % 8) - 3.5, y: 0.35, z: Math.floor(i / 8) - 2.5 };
                box.transform.rotation = { x: 0, y: i * 0.3, z: 0 };
                // Every fifth box mirrored: its faces wind clockwise
                if (i % 5 === 0) box.transform.scale = { x: -1, y: 1.4, z: 1 };
                out.push(box);
            }
            for (let i = 0; i < 12; i++) {
                const ball = new B.BrioObject3D(`ball_${i}`, "mesh_ball", "mat_wave");
                ball.transform.position = { x: i - 5.5, y: 1.4, z: 3.5 };
                out.push(ball);
            }
            for (let i = 0; i < 4; i++) {
                const glass = new B.BrioObject3D(`glass_${i}`, "mesh_box", "mat_glass");
                glass.transform.position = { x: i * 2 - 3, y: 1.2, z: -3.8 };
                out.push(glass);
            }
            return out;
        });
        await game.ready();

        const canvas = window.__must(container.querySelector("canvas"), "game canvas");
        const frame = (instancing: boolean) => {
            game.rendering.autoInstancing = instancing;
            game.renderFrame();
            const ctx = window.__must(canvas.getContext("2d"), "2d context");
            const pixels = Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
            return { pixels, stats: { ...game.renderStats } };
        };
        const on = frame(true);
        const off = frame(false);
        let differing = 0;
        let maxDiff = 0;
        for (let i = 0; i < on.pixels.length; i += 4) {
            let diff = 0;
            for (let c = 0; c < 4; c++)
                diff = Math.max(diff, Math.abs(on.pixels[i + c] - off.pixels[i + c]));
            maxDiff = Math.max(maxDiff, diff);
            if (diff > 2) differing++;
        }
        let distinct = 0;
        const seen = new Set<number>();
        for (let i = 0; i < on.pixels.length; i += 4) {
            const key = (on.pixels[i] << 16) | (on.pixels[i + 1] << 8) | on.pixels[i + 2];
            if (!seen.has(key)) {
                seen.add(key);
                distinct++;
            }
        }
        return { differing, maxDiff, distinct, on: on.stats, off: off.stats };
    });

    // Instanced: boxes (mirrored ones apart), balls, and the shadow casters merge; glass and floor stay single
    expect(result.on.instances3D).toBeGreaterThan(100);
    expect(result.on.drawCalls3D).toBeLessThan(30);
    expect(result.off.instances3D).toBe(0);
    expect(result.off.drawCalls3D).toBeGreaterThan(120);
    expect(result.on.objects3DDrawn).toBe(result.off.objects3DDrawn);
    // A real scene (shading, shadows, several colors), drawn identically both ways
    expect(result.distinct).toBeGreaterThan(200);
    expect(result.differing).toBe(0);
    expect(result.maxDiff).toBe(0);
});
