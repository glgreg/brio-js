import { expect, test } from "./fixtures";

// BrioStaticBatch (R-08 slice 3) in a real WebGL2 context: copies of a template (a body, a rotated and offset child
// of another mesh, a child that casts no shadow and a hidden one) must draw the same image as the same template
// cloned once per placement. The placements cover rotation, uniform and non-uniform scale and a mirrored copy, under
// shadows and standard shading.

test("a static batch draws the same image as separate copies of its template", async ({ page }) => {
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
        game.preload(() => [
            B.BrioMesh.createPlane("mesh_floor", 30, 30, 2),
            B.BrioMesh.createBox("mesh_body", 0.6, 0.5, 0.9),
            B.BrioMesh.createSphere("mesh_top", 0.3, 12),
            new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
            new B.BrioMaterial("mat_body", {
                color: "#5b8bd8",
                shading: "standard",
                roughness: 0.6,
            }),
            new B.BrioMaterial("mat_top", {
                color: "#e07a3f",
                shading: "standard",
                roughness: 0.4,
            }),
        ]);
        let batch: InstanceType<typeof B.BrioStaticBatch> | undefined;
        let group: InstanceType<typeof B.BrioObject3D> | undefined;
        game.load(() => {
            const template = new B.BrioObject3D("prop", "mesh_body", "mat_body");
            const top = new B.BrioObject3D("prop/top", "mesh_top", "mat_top");
            top.transform.position = { x: 0.15, y: 0.45, z: 0.2 };
            top.transform.rotation = { x: 0.4, y: 0, z: 0.3 };
            top.transform.scale = { x: 1, y: 0.6, z: 1 };
            template.addChild(top);
            // A part that casts no shadow, and a hidden one: both carried over the same way by the clones
            const flag = new B.BrioObject3D("prop/flag", "mesh_top", "mat_body");
            flag.transform.position = { x: -0.2, y: 0.4, z: -0.3 };
            flag.transform.scale = { x: 0.4, y: 0.4, z: 0.4 };
            flag.castShadow = false;
            template.addChild(flag);
            const hidden = new B.BrioObject3D("prop/hidden", "mesh_body", "mat_top");
            hidden.transform.position = { x: 0, y: 1, z: 0 };
            hidden.transform.visibility = false;
            template.addChild(hidden);

            const placements = [];
            for (let i = 0; i < 24; i++) {
                placements.push({
                    position: { x: (i % 6) * 1.3 - 3.2, y: 0.25, z: Math.floor(i / 6) * 1.3 - 2 },
                    rotation: { x: 0, y: i * 0.45, z: 0 },
                    // Every seventh copy mirrored (clockwise faces), others scaled up and down
                    scale: i % 7 === 0 ? { x: -1, y: 1, z: 1 } : 0.8 + (i % 3) * 0.2,
                });
            }
            batch = new B.BrioStaticBatch("batch", template, placements);
            group = new B.BrioObject3D("group");
            for (const holder of [batch, group]) {
                holder.transform.position = { x: 0.4, y: 0, z: -0.3 };
                holder.transform.rotation = { x: 0, y: 0.25, z: 0 };
            }
            placements.forEach((placement, i) => {
                const copy = B.BrioObject3D.clone(template, `prop_${i}`);
                copy.transform.position = placement.position;
                copy.transform.rotation = placement.rotation;
                const s = placement.scale;
                copy.transform.scale = typeof s === "number" ? { x: s, y: s, z: s } : s;
                group?.addChild(copy);
            });
            return [
                new B.BrioCamera3D("cam", {
                    position: { x: 0, y: 7, z: 9 },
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
                batch,
                group,
            ];
        });
        await game.ready();

        const canvas = window.__must(container.querySelector("canvas"), "game canvas");
        const frame = (batched: boolean) => {
            window.__must(batch, "batch").transform.visibility = batched;
            window.__must(group, "group").transform.visibility = !batched;
            game.renderFrame();
            const ctx = window.__must(canvas.getContext("2d"), "2d context");
            const pixels = Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
            return { pixels, stats: { ...game.renderStats } };
        };
        const separate = frame(false);
        const batched = frame(true);
        let differing = 0;
        let maxDiff = 0;
        for (let i = 0; i < batched.pixels.length; i += 4) {
            let diff = 0;
            for (let c = 0; c < 4; c++) {
                diff = Math.max(diff, Math.abs(batched.pixels[i + c] - separate.pixels[i + c]));
            }
            maxDiff = Math.max(maxDiff, diff);
            if (diff > 2) differing++;
        }
        const seen = new Set<number>();
        for (let i = 0; i < batched.pixels.length; i += 4) {
            seen.add(
                (batched.pixels[i] << 16) | (batched.pixels[i + 1] << 8) | batched.pixels[i + 2],
            );
        }
        return {
            differing,
            maxDiff,
            distinct: seen.size,
            parts: window.__must(batch, "batch").parts.length,
            separate: separate.stats,
            batched: batched.stats,
        };
    });

    // The floor and three parts (body, top, the shadowless flag) for 24 copies; the hidden node is left out
    expect(result.parts).toBe(3);
    expect(result.batched.objects3DDrawn).toBe(4);
    expect(result.separate.objects3DDrawn).toBe(73);
    expect(result.distinct).toBeGreaterThan(200);
    expect(result.differing).toBe(0);
    expect(result.maxDiff).toBe(0);
});
