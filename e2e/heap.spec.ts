import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";

// The game loop must not allocate per object (architecture constraint: no closures, arrays or objects created in
// hot paths). Each scenario builds a game with the public API, warms it up (pools grow, the JIT settles), then
// records every allocation made by engine code (`/dist/`) during many frames with the DevTools sampling heap
// profiler, which also counts objects already collected. It runs with few and with many objects: garbage that
// grows with the object count is a violation. A small fixed cost per frame remains (V8 boxes floating-point values
// that cross into the Canvas and WebGL APIs) and is capped separately. Chromium only (DevTools protocol).

const FRAMES = 1000;
/** Engine bytes per frame tolerated whatever the scene (number boxing at API boundaries). */
const FIXED_BUDGET = 512;
/**
 * Extra engine bytes per frame tolerated per added object. Below the 16 bytes of the smallest heap object, so any
 * object, array or closure created per object fails; boxed coordinates of one `drawImage` per tile map chunk
 * (about 1 byte per map per frame) pass.
 */
const PER_OBJECT_BUDGET = 4;

type Scenario =
    | "sprites2d"
    | "collisions"
    | "text"
    | "tilemap"
    | "boxes3d"
    | "shadows3d"
    | "instances3d"
    | "physics";

async function engineBytesPerFrame(page: Page, scenario: Scenario, count: number): Promise<number> {
    await page.goto("/e2e/pages/blank.html");
    await page.evaluate(
        async ({ scenario, count }) => {
            const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
            // Boxes with a shadow-casting sun, half of them outside the view: they still reach the shadow map
            const shadows = scenario === "shadows3d";
            // One instanced mesh (34 instances, 2 grid cells) per object, all under a parent that moves every frame,
            // seen by a panning camera: every set is rebuilt, culled cell by cell and packed again (R-08 slice 4)
            const instanced = scenario === "instances3d";
            const is3D = scenario === "boxes3d" || shadows || instanced;
            const svg = (w: number, h: number) =>
                "data:image/svg+xml," +
                encodeURIComponent(
                    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="red"/></svg>`,
                );
            // The instanced scene draws hundreds of boxes near the camera: a small canvas keeps SwiftShader fast
            const game = new B.BrioGame({
                width: instanced ? 160 : 640,
                height: instanced ? 90 : 360,
                container: window.__must(
                    document.getElementById("game"),
                    'document.getElementById("game")',
                ),
                dimension: is3D ? "3d" : "2d",
                pixelRatio: 1,
                pauseWhenHidden: false,
            });
            const sheet = new B.BrioSpriteSheet("sht", svg(64, 16), 16, 16, 4, 1);
            game.preload(() =>
                is3D
                    ? [B.BrioMesh.createBox("box"), new B.BrioMaterial("mat", { color: "#f80" })]
                    : [new B.BrioSprite("spr", svg(16, 16)), sheet],
            );
            const moving: (
                | InstanceType<typeof B.BrioObject2D>
                | InstanceType<typeof B.BrioObject3D>
            )[] = [];
            // A character that walks back and forth over the floor and a one-way ledge (P-03)
            const hero = new B.BrioObject2D("hero");
            let pan: InstanceType<typeof B.BrioCamera3D> | undefined;
            let field: InstanceType<typeof B.BrioObject3D> | undefined;
            game.load(() => {
                const out: unknown[] = [];
                if (instanced) {
                    pan = new B.BrioCamera3D("cam", { position: { x: 0, y: 12, z: 10 } });
                    field = new B.BrioObject3D("field");
                    const m = new Float32Array(16);
                    m[0] = m[5] = m[10] = m[15] = 1;
                    for (let k = 0; k < count; k++) {
                        const set = new B.BrioInstancedMesh(`set${k}`, "box", "mat", 34);
                        set.castShadow = true;
                        for (let i = 0; i < set.capacity; i++) {
                            m[12] = i * 1.5 - 25;
                            m[14] = -k * 2;
                            set.setMatrixAt(i, m);
                        }
                        field.addChild(set);
                    }
                    const sun = new B.BrioLight("sun", "directional", {
                        direction: { x: 0.3, y: -0.6, z: -1 },
                        castShadow: true,
                        shadow: { size: 8, distance: 30, resolution: 256 },
                    });
                    return [pan, sun, field] as never[];
                }
                const ui = new B.BrioLayer({ name: "objects", order: 1, policy: "dynamic" });
                out.push(ui);
                for (let i = 0; i < count; i++) {
                    if (is3D) {
                        if (i === 0) {
                            out.push(
                                new B.BrioCamera3D("cam", { position: { x: 0, y: 5, z: 30 } }),
                            );
                            out.push(
                                new B.BrioLight("sun", "directional", {
                                    castShadow: shadows,
                                    shadow: { size: 100, distance: 200 },
                                }),
                            );
                        }
                        const cube = new B.BrioObject3D(`b${i}`, "box", "mat");
                        cube.transform.position.x =
                            (i % 20) - 10 + (shadows && i % 2 === 0 ? 60 : 0);
                        cube.transform.position.z = -Math.floor(i / 20) * 2;
                        out.push(cube);
                        moving.push(cube);
                    } else if (scenario === "tilemap") {
                        const map = new B.BrioTileMap(
                            `map${i}`,
                            16,
                            16,
                            Array.from({ length: 4 }, (_, r) =>
                                Array.from({ length: 4 }, (_, c) => ((r + c) % 4) + 1),
                            ),
                        );
                        map.tileset = sheet;
                        map.position = { x: (i * 70) % 600, y: Math.floor(i / 9) * 70 };
                        ui.addTileMap(map);
                        out.push(map);
                    } else {
                        const object =
                            scenario === "text"
                                ? new B.BrioText(`t${i}`, `Label ${i}`, { strokeWidth: 2 })
                                : new B.BrioObject2D(`o${i}`, "spr");
                        object.transform.position = { x: (i * 37) % 600, y: (i * 53) % 340 };
                        if (scenario === "collisions") {
                            B.BrioCollision.addRectangle({
                                object,
                                colliderType: "trigger",
                                pos: { x: 0, y: 0 },
                                size: { x: 16, y: 16 },
                            });
                            object.onCollisionStay(() => {});
                        } else if (scenario === "physics") {
                            // Bodies that fall, land on each other and on the floor: every frame integrates and
                            // separates solid pairs (P-01)
                            B.BrioCollision.addRectangle({
                                object,
                                colliderType: "solid",
                                pos: { x: 0, y: 0 },
                                size: { x: 16, y: 16 },
                            });
                            object.body = new B.BrioRigidBody({
                                gravity: { x: 0, y: 600, z: 0 },
                                restitution: 0.2,
                            });
                        }
                        ui.addObject(object);
                        out.push(object);
                        moving.push(object);
                    }
                }
                if (scenario === "physics") {
                    const floor = new B.BrioObject2D("floor");
                    B.BrioCollision.addRectangle({
                        object: floor,
                        colliderType: "solid",
                        pos: { x: 0, y: 0 },
                        size: { x: 640, y: 20 },
                    });
                    floor.transform.position = { x: 0, y: 340 };
                    ui.addObject(floor);
                    out.push(floor);
                    const ledge = new B.BrioObject2D("ledge");
                    B.BrioCollision.addRectangle({
                        object: ledge,
                        colliderType: "solid",
                        pos: { x: 0, y: 0 },
                        size: { x: 40, y: 6 },
                    });
                    window.__must(ledge.collision, "ledge.collision").oneWay = true;
                    ledge.transform.position = { x: 300, y: 320 };
                    B.BrioCollision.addRectangle({
                        object: hero,
                        colliderType: "solid",
                        pos: { x: 0, y: 0 },
                        size: { x: 10, y: 18 },
                    });
                    hero.transform.position = { x: 250.5, y: 300.25 };
                    ui.addObject(ledge);
                    ui.addObject(hero);
                    out.push(ledge, hero);
                }
                return out as never[];
            });
            await game.ready();
            const body = new B.BrioCharacterBody2D(hero, game.physics, { stepHeight: 4 });
            let frame = 0;
            const walk = () => {
                body.velocity.x = frame++ % 240 < 120 ? 90 : -90;
                body.velocity.y += 600 / 60;
                if (body.isOnFloor && frame % 90 === 0) body.velocity.y = -200;
                body.moveAndSlide(1 / 60);
            };
            // Queries every frame (P-02): their records and lists are reused after the first frames
            const origin = { x: 0, y: 170 };
            const right = { x: 1, y: 0 };
            const down = { x: 0, y: 1 };
            const query = () => {
                const physics = game.physics;
                physics.raycast2D(origin, right);
                physics.raycastAll2D(origin, right, 640);
                physics.overlapCircle2D(origin, 120);
                physics.circleCast2D(origin, 8, down, 300);
                physics.rectCast2D(origin, { x: 16, y: 16 }, right, 640);
            };
            const move = () => {
                if (pan) {
                    const x = Math.sin(frame++ * 0.02) * 30;
                    pan.position.x = x;
                    pan.target.x = x;
                }
                if (field) field.transform.position.y = Math.sin(frame * 0.05) * 0.1;
                for (let i = 0; i < moving.length; i++) {
                    const t = moving[i].transform;
                    // Keep one loop over both kinds: with a loop per kind, V8 stopped inlining the 3D rotation getter
                    // into this test code and its boxed return values counted as engine garbage (about 400 B per frame)
                    if (is3D) {
                        if (typeof t.rotation !== "number") t.rotation.y += 0.01;
                    } else if (scenario !== "physics") t.position.x = (t.position.x + 1) % 600;
                }
                if (scenario === "physics") {
                    query();
                    walk();
                }
            };
            window.__run = (n) => {
                for (let i = 0; i < n; i++) {
                    move();
                    game.step(1 / 60);
                }
            };
            // The character body and the shadow map setup (light matrices) run once per frame, not once per object,
            // so the JIT reaches its optimizing tier (where their fractional numbers stop being boxed) later than the
            // per-object paths: warm them up longer. The instanced scene rebuilds every set each frame, so its frames
            // are costly: a shorter warm-up keeps it inside the test timeout on CI runners
            window.__must(
                window.__run,
                "window.__run",
            )(scenario === "physics" || shadows ? 2400 : instanced ? 1200 : 300);
        },
        { scenario, count },
    );

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.startSampling", {
        samplingInterval: 64,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
    });
    await page.evaluate((frames) => window.__must(window.__run, "window.__run")(frames), FRAMES);
    const { profile } = await cdp.send("HeapProfiler.stopSampling");

    interface Node {
        callFrame: { url: string };
        selfSize: number;
        children: Node[];
    }
    let bytes = 0;
    const visit = (node: Node): void => {
        if (node.callFrame.url.includes("/dist/")) bytes += node.selfSize;
        for (const child of node.children) visit(child);
    };
    visit(profile.head);
    return bytes / FRAMES;
}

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
