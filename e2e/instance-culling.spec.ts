import { expect, test } from "./fixtures";

// Grid culling of BrioInstancedMesh (R-08 slice 4) in a real WebGL2 context: a field of tinted boxes, larger than
// the view, must draw the same image as the same boxes placed as separate objects (each culled on its own). The view
// sees a corner of the field; boxes out of view still cast shadows into it, from the shadow-only cells.

test("a grid-culled instanced mesh draws the same image as separate objects", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const container = window.__must(document.getElementById("game"), "#game");
        const game = new B.BrioGame({
            width: 200,
            height: 150,
            container,
            dimension: "3d",
            renderBackend: "webgl2",
            pixelRatio: 1,
            pauseWhenHidden: false,
        });
        const tints = ["#ffffff", "#5b8bd8", "#e07a3f", "#40c070"] as const;
        game.preload(() => [
            B.BrioMesh.createPlane("mesh_floor", 140, 140, 2),
            B.BrioMesh.createBox("mesh_box", 0.8, 0.8, 0.8),
            new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
            new B.BrioMaterial("mat_white", { color: "#ffffff" }),
            ...tints.map((color, i) => new B.BrioMaterial(`mat_tint_${i}`, { color })),
        ]);
        const side = 40;
        let set: InstanceType<typeof B.BrioInstancedMesh> | undefined;
        let group: InstanceType<typeof B.BrioObject3D> | undefined;
        game.load(() => {
            set = new B.BrioInstancedMesh("set", "mesh_box", "mat_white", side * side);
            group = new B.BrioObject3D("group");
            const m = new Float32Array(16);
            for (let i = 0; i < set.capacity; i++) {
                const box = new B.BrioObject3D(
                    `box_${i}`,
                    "mesh_box",
                    `mat_tint_${i % tints.length}`,
                );
                // A 40 x 40 field, 1.5 apart, centered on the origin: about 60 units across
                box.transform.position = {
                    x: ((i % side) - side / 2) * 1.5,
                    y: 0.4,
                    z: (Math.floor(i / side) - side / 2) * 1.5,
                };
                box.transform.rotation = { x: 0, y: i * 0.3, z: 0 };
                // Every seventh box tall and mirrored: long shadows, faces wound clockwise
                if (i % 7 === 0) box.transform.scale = { x: -1, y: 4, z: 1 };
                group.addChild(box);
                m.set(box.transform.localMatrix);
                set.setMatrixAt(i, m);
                set.setColorAt(i, tints[i % tints.length]);
            }
            return [
                new B.BrioCamera3D("cam", {
                    position: { x: 1, y: 14, z: 4 },
                    target: { x: 0, y: 0, z: 0 },
                    fov: Math.PI / 3.5,
                    clearColor: "#101418",
                }),
                // A low sun from the far side: boxes behind the view cast into it
                new B.BrioLight("sun", "directional", {
                    intensity: 1.8,
                    direction: { x: 0.3, y: -0.5, z: 1 },
                    castShadow: true,
                    shadow: { size: 8, distance: 24, resolution: 1024 },
                }),
                new B.BrioLight("fill", "ambient", { intensity: 0.3 }),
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
        const cells = window.__must(set, "set").cellCount;
        return {
            differing,
            maxDiff,
            cells,
            distinct: seen.size,
            separate: separate.stats,
            instanced: instanced.stats,
        };
    });

    // 1,600 instances in at most 100 cells: the frame draws and casts a few cells. Without culling, the shadow map and
    // the color pass would draw the whole field: 3,200 instances
    expect(result.cells).toBeGreaterThanOrEqual(36);
    expect(result.cells).toBeLessThanOrEqual(100);
    expect(result.instanced.objects3DDrawn).toBe(2);
    expect(result.instanced.objects3DShadowOnly).toBe(1);
    expect(result.instanced.instances3D).toBeGreaterThan(0);
    expect(result.instanced.instances3D).toBeLessThan(1600);
    // The separate boxes cull one by one: the reference for what the view and the shadow map hold
    expect(result.separate.objects3DShadowOnly).toBeGreaterThan(0);
    expect(result.distinct).toBeGreaterThan(100);
    expect(result.differing).toBe(0);
    expect(result.maxDiff).toBe(0);
});
