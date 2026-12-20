import { expect, test } from "./fixtures";

// BrioInstancedMesh (R-08 slice 2) in a real WebGL2 context: a set of tinted boxes under a moved and rotated object
// must draw the same image as the same boxes placed as separate child objects with one material per tint. The scene
// covers mirrored instances (clockwise winding), shadows cast by the instances, and standard shading.

test("an instanced mesh draws the same image as separate objects", async ({ page }) => {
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
        const tints = ["#ffffff", "#5b8bd8", "#e07a3f", "#40c070"] as const;
        game.preload(() => [
            B.BrioMesh.createPlane("mesh_floor", 30, 30, 2),
            B.BrioMesh.createBox("mesh_box", 0.7, 0.7, 0.7),
            new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
            new B.BrioMaterial("mat_white", {
                color: "#ffffff",
                shading: "standard",
                roughness: 0.6,
            }),
            ...tints.map(
                (color, i) =>
                    new B.BrioMaterial(`mat_tint_${i}`, {
                        color,
                        shading: "standard",
                        roughness: 0.6,
                    }),
            ),
        ]);
        let set: InstanceType<typeof B.BrioInstancedMesh> | undefined;
        let group: InstanceType<typeof B.BrioObject3D> | undefined;
        game.load(() => {
            set = new B.BrioInstancedMesh("set", "mesh_box", "mat_white", 40);
            group = new B.BrioObject3D("group");
            for (const holder of [set, group]) {
                holder.transform.position = { x: 0.5, y: 0, z: -0.5 };
                holder.transform.rotation = { x: 0, y: 0.35, z: 0 };
            }
            const m = new Float32Array(16);
            for (let i = 0; i < set.capacity; i++) {
                const box = new B.BrioObject3D(
                    `box_${i}`,
                    "mesh_box",
                    `mat_tint_${i % tints.length}`,
                );
                box.transform.position = { x: (i % 8) - 3.5, y: 0.35, z: Math.floor(i / 8) - 2 };
                box.transform.rotation = { x: 0, y: i * 0.3, z: 0 };
                // Every fifth box mirrored: its faces wind clockwise
                if (i % 5 === 0) box.transform.scale = { x: -1, y: 1.4, z: 1 };
                group.addChild(box);
                m.set(box.transform.localMatrix);
                set.setMatrixAt(i, m);
                set.setColorAt(i, tints[i % tints.length]);
            }
            return [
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
                set,
                group,
            ];
        });
        await game.ready();

        const canvas = window.__must(container.querySelector("canvas"), "game canvas");
        const frame = (instanced: boolean) => {
            window.__must(set, "set").transform.visibility = instanced;
            window.__must(group, "group").transform.visibility = !instanced;
            game.renderFrame();
            const ctx = window.__must(canvas.getContext("2d"), "2d context");
            const pixels = Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
            return { pixels, stats: { ...game.renderStats } };
        };
        const separate = frame(false);
        const instanced = frame(true);
        let differing = 0;
        let maxDiff = 0;
        for (let i = 0; i < instanced.pixels.length; i += 4) {
            let diff = 0;
            for (let c = 0; c < 4; c++) {
                diff = Math.max(diff, Math.abs(instanced.pixels[i + c] - separate.pixels[i + c]));
            }
            maxDiff = Math.max(maxDiff, diff);
            if (diff > 2) differing++;
        }
        const seen = new Set<number>();
        for (let i = 0; i < instanced.pixels.length; i += 4) {
            seen.add(
                (instanced.pixels[i] << 16) |
                    (instanced.pixels[i + 1] << 8) |
                    instanced.pixels[i + 2],
            );
        }
        return {
            differing,
            maxDiff,
            distinct: seen.size,
            separate: separate.stats,
            instanced: instanced.stats,
        };
    });

    // One object for 40 instances: shadow map and color pass each draw them in two calls (front-facing, mirrored).
    // Grid culling splits them into cells, and a cell out of view is only cast: at most 80 instances drawn in all
    expect(result.instanced.objects3DDrawn).toBe(2);
    expect(result.instanced.instances3D).toBeGreaterThan(40);
    expect(result.instanced.instances3D).toBeLessThanOrEqual(80);
    expect(result.instanced.drawCalls3D).toBeLessThanOrEqual(6);
    expect(result.separate.objects3DDrawn).toBe(41);
    // A real scene (four tints, shading, shadows), drawn the same both ways
    expect(result.distinct).toBeGreaterThan(200);
    expect(result.differing).toBe(0);
    expect(result.maxDiff).toBe(0);
});
