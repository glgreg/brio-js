// Hollow Vigil: lights and shadows. A walled graveyard at night under a low moon. The same 8-second camera loop is
// rendered four times while the lighting grows, so every segment sees identical geometry and only the lighting cost
// changes: moon and sky only, then eight lanterns and spotlights, then moon shadows, then 4096² shadows with swinging
// lanterns and sweeping spotlights. The difference between segments is the price of each lighting feature.
import { BrioCamera3D, BrioLight, BrioMaterial, BrioMesh, BrioObject3D, BrioShader, type CSSColor } from "../brio";
import { GPU_PARTICLE_VERTEX, ModelLibrary, createGame, flatten, particleMesh, place, random, skyAssets, skyDome, uid, v3, type Vec3 } from "./common";
import { MOTE_FRAGMENT, MOTE_PARTICLE } from "./shaders";
import { KAYKIT_LICENSE, type ScenarioDefinition } from "./types";

const LOOP = 8;
const HALF = 28;
const FILES = [
    "floor_dirt",
    "path_A",
    "path_B",
    "path_C",
    "path_D",
    "fence",
    "fence_broken",
    "fence_pillar",
    "arch_gate",
    "crypt",
    "grave_A",
    "grave_A_destroyed",
    "grave_B",
    "gravestone",
    "gravemarker_A",
    "gravemarker_B",
    "coffin",
    "tree_dead_large",
    "tree_dead_large_decorated",
    "tree_dead_medium",
    "tree_dead_small",
    "tree_pine_orange_large",
    "tree_pine_orange_medium",
    "tree_pine_yellow_large",
    "tree_pine_yellow_medium",
    "pumpkin_orange",
    "pumpkin_orange_small",
    "pumpkin_yellow_small",
    "pumpkin_orange_jackolantern",
    "pumpkin_yellow_jackolantern",
    "post_lantern",
    "post_skull",
    "lantern_standing",
    "bench_decorated",
    "shrine_candles",
    "plaque_candles",
    "skull_candle",
    "candle_triple",
    "skull",
    "ribcage",
    "bone_A",
    "pillar",
];

/** Moonlight travels from behind the crypt toward the gate, so long shadows run toward the camera. */
const MOON = v3(-0.32, -0.42, 0.85);

export const graveyard: ScenarioDefinition = {
    id: "graveyard",
    version: 1,
    title: "Hollow Vigil",
    subtitle: "Lights and shadows",
    description:
        "A walled graveyard at night under a low moon: 700 objects, eight point and spot lights and a shadow-casting moon. The same 8-second camera loop is flown four times while the lighting grows, so the cost of each lighting feature is the difference between two segments.",
    tags: ["Point lights", "Spot lights", "Shadow maps", "Night", "Fog"],
    accent: "#8fa8ff",
    poster: "/posters/graveyard.jpg",
    duration: LOOP * 4,
    warmup: 3,
    segments: [
        { name: "Moonlight", start: 0, detail: "Directional moon and hemisphere only, no shadows" },
        { name: "Lanterns", start: LOOP, detail: "+ 6 point lights and 2 spot lights" },
        { name: "Moon shadows", start: LOOP * 2, detail: "+ moon shadow map 2048²" },
        { name: "4K shadows, moving lights", start: LOOP * 3, detail: "Shadow map 4096², lanterns swing, spotlights sweep" },
    ],
    spec: {
        assets: "KayKit Halloween Bits",
        objects: "≈700 static meshes on a 56 × 56 m walled yard, ≈140 trees around it",
        lights: "moon (directional) + hemisphere, then 6 point (range 11–13) + 2 spot (cone 26°–30°)",
        shadows: "moon only: off, 2048², 4096² (box 36 m)",
        particles: "500 GPU wisps",
        camera: "the same 8 s loop in every segment (periodic arc around the crypt)",
        toneMapping: "AgX, linear fog 18–150 m",
    },
    requires: { version: "0.3.0", features: "point and spot lights, shadow maps, BrioShader hooks, emissive materials and tone mapping" },
    credits: [{ what: "Halloween Bits", author: "Kay Lousberg (KayKit)", url: "https://kaylousberg.itch.io/halloween-bits", license: KAYKIT_LICENSE }],

    async build(settings) {
        const game = createGame(settings, 1800, 31);
        const lib = new ModelLibrary("gy", "/assets/halloween/", FILES);
        const rnd = random(4242);
        const flameMaterial = new BrioMaterial("gy_mat_flame", { shading: "unlit", color: "#ffcf7a", emissive: "#ff9d3a", emissiveIntensity: 0 });

        game.preload(() => [
            ...lib.assets,
            ...skyAssets("gy", {
                top: "#060a1c",
                horizon: "#26345e",
                ground: "#121828",
                sun: "#c8d4ff",
                sunDirection: v3(-MOON.x, -MOON.y, -MOON.z),
                clouds: 0.45,
                fog: { color: "#1b2544", near: 18, far: 150, radius: 110 },
            }),
            BrioMesh.createPlane("gy_mesh_ground", 400, 400, 4),
            new BrioMaterial("gy_mat_ground", { shading: "lambert", color: "#3a4232" }),
            BrioMesh.createSphere("gy_mesh_flame", 1, 8),
            flameMaterial,
            particleMesh("gy_mesh_wisps", 500, 5, v3(0, 0.4, 0), v3(22, 3, 22)),
            new BrioShader("gy_shd_wisps", { fragment: MOTE_FRAGMENT, vertex: GPU_PARTICLE_VERTEX(MOTE_PARTICLE) }),
            new BrioMaterial("gy_mat_wisps", {
                shading: "unlit",
                opacity: 0.999,
                doubleSided: true,
                shader: "gy_shd_wisps",
                parameters: { uSize: 1.4, uWander: 1.6, uGlow: "#7fffd0" },
            }),
        ]);

        const camera = new BrioCamera3D("gy_cam", {
            fov: 0.85,
            near: 0.3,
            far: 260,
            aspect: settings.width / settings.height,
            clearColor: "#1b2544",
            toneMapping: "agx",
            exposure: 1.3,
            fog: { mode: "linear", color: "#1b2544", near: 18, far: 150 },
        });
        const moon = new BrioLight("gy_moon", "directional", {
            color: "#a9bcff",
            intensity: 1.15,
            direction: MOON,
            castShadow: false,
            shadow: { size: 36, distance: 110, resolution: 2048, strength: 0.85, normalBias: 0.05 },
        });
        const sky = new BrioLight("gy_sky", "hemisphere", { color: "#30447a", groundColor: "#151a12", intensity: 0.55 });
        const dome = skyDome("gy", 110);

        interface Lantern {
            light: BrioLight;
            base: Vec3;
            intensity: number;
            angle: number;
            swing?: BrioObject3D;
            flame?: BrioObject3D;
        }
        const lanterns: Lantern[] = [];
        const spots: { light: BrioLight; position: Vec3; aim: Vec3; sweep: number; intensity: number }[] = [];
        const flames: BrioObject3D[] = [];

        game.load(() => {
            const out: (BrioObject3D | BrioLight | BrioCamera3D)[] = [camera, moon, sky, dome.object];
            const add = (object: BrioObject3D): BrioObject3D => {
                out.push(object);
                return object;
            };
            const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
            const flame = (x: number, y: number, z: number, size = 0.06): void => {
                const f = add(place(new BrioObject3D(uid("gy_flame"), "gy_mesh_flame", "gy_mat_flame"), x, y, z));
                f.transform.scale = { x: size, y: size * 1.7, z: size };
                f.castShadow = false;
                f.receiveShadow = false;
                flames.push(f);
            };

            // ---------------------------------------------------------------- ground, paths, walls
            const ground = add(new BrioObject3D("gy_ground", "gy_mesh_ground", "gy_mat_ground"));
            ground.transform.position.y = -0.04;
            ground.castShadow = false;
            for (let x = -HALF + 2; x < HALF; x += 4)
                for (let z = -HALF + 2; z < HALF; z += 4) add(place(lib.object("floor_dirt"), x, 0, z, Math.floor(rnd() * 4) * (Math.PI / 2))).castShadow = false;
            const paths = ["path_A", "path_B", "path_C", "path_D"];
            const onPath = (x: number, z: number): boolean => (Math.abs(x) < 2.6 && z > -17) || (Math.abs(z - 2) < 2.6 && Math.abs(x) < 22);
            for (let z = -16; z <= HALF; z += 2) add(place(lib.object(pick(paths)), 0, 0.01, z, rnd() * 6)).castShadow = false;
            for (let x = -21; x <= 21; x += 2) if (Math.abs(x) > 1) add(place(lib.object(pick(paths)), x, 0.01, 2, rnd() * 6)).castShadow = false;
            // Fence around the yard, broken here and there, a gate arch at the front
            for (let i = -HALF + 2; i < HALF; i += 4) {
                const sides: [number, number, number][] = [
                    [i, -HALF, 0],
                    [-HALF, i, Math.PI / 2],
                    [HALF, i, Math.PI / 2],
                ];
                if (Math.abs(i) > 3) sides.push([i, HALF, 0]);
                for (const [x, z, a] of sides) add(place(lib.object(rnd() < 0.2 ? "fence_broken" : "fence"), x, 0, z, a));
            }
            for (let i = -HALF; i <= HALF; i += 8)
                for (const [x, z] of [[i, -HALF], [i, HALF], [-HALF, i], [HALF, i]] as const) add(place(lib.object("fence_pillar"), x, 0, z));
            for (const part of flatten(place(lib.tree("arch_gate"), 0, 0, HALF))) out.push(part);

            // ---------------------------------------------------------------- crypt and its court
            add(place(lib.object("crypt"), 0, 0, -22));
            for (const x of [-4.2, 4.2]) add(place(lib.object("pillar"), x, 0, -16.5));
            add(place(lib.object("shrine_candles"), -3, 0, -15.2, 0.3));
            add(place(lib.object("shrine_candles"), 3, 0, -15.2, -0.3));
            for (const [x, z] of [[-3, -15.2], [3, -15.2]]) for (let k = 0; k < 3; k++) flame(x - 0.25 + k * 0.25, 1.85, z, 0.05);
            add(place(lib.object("coffin"), -6.5, 0, -14, 0.25));
            add(place(lib.object("plaque_candles"), 6.5, 0, -13.5, -0.4));
            flame(6.5, 1.2, -13.5, 0.06);
            for (const x of [-10, 10]) add(place(lib.object("tree_dead_large_decorated"), x, 0, -19, rnd() * 6));

            // ---------------------------------------------------------------- graves in four fields
            const graves = ["grave_A", "grave_A", "grave_B", "gravestone", "gravestone", "gravemarker_A", "gravemarker_B", "grave_A_destroyed"];
            for (let x = -23; x <= 23; x += 3.1) {
                for (let z = -12; z <= 24; z += 3.6) {
                    if (onPath(x, z) || Math.abs(x) < 4 || rnd() < 0.12) continue;
                    const jx = x + (rnd() - 0.5) * 0.5;
                    const jz = z + (rnd() - 0.5) * 0.5;
                    add(place(lib.object(pick(graves)), jx, 0, jz, (rnd() - 0.5) * 0.3));
                    const r = rnd();
                    if (r < 0.1) {
                        add(place(lib.object("candle_triple"), jx + 0.7, 0, jz + 0.7, rnd() * 6));
                        flame(jx + 0.75, 0.85, jz + 0.75, 0.05);
                    } else if (r < 0.18) add(place(lib.object(pick(["skull", "bone_A", "ribcage"])), jx + (rnd() - 0.5), 0.1, jz + 1, rnd() * 6, 0.8));
                    else if (r < 0.3) add(place(lib.object(pick(["pumpkin_orange", "pumpkin_orange_small", "pumpkin_yellow_small"])), jx + (rnd() - 0.5) * 1.4, 0, jz + 0.9, rnd() * 6));
                }
            }
            // Dead trees inside the walls
            for (const [x, z] of [[-18, 26], [17, 25], [-25, 8], [25, -3], [-24, -10], [23, 14], [-14, -6], [15, 6]])
                add(place(lib.object(pick(["tree_dead_large", "tree_dead_medium", "tree_dead_small"])), x, 0, z, rnd() * 6, 1.3));
            for (const [x, z, a] of [[-6, 8, 0], [6, 8, Math.PI], [-6, -4, 0]] as const) add(place(lib.object("bench_decorated"), x, 0, z, a + Math.PI / 2));
            for (const [x, z] of [[-3.5, 24], [3.5, 24], [-20, 2], [20, 2]]) add(place(lib.object("post_skull"), x, 0, z, x > 0 ? -Math.PI / 2 : Math.PI / 2));

            // ---------------------------------------------------------------- forest outside the walls
            const pines = ["tree_pine_orange_large", "tree_pine_orange_medium", "tree_pine_yellow_large", "tree_pine_yellow_medium"];
            for (let i = 0; i < 140; i++) {
                const a = rnd() * Math.PI * 2;
                const d = 33 + Math.sqrt(rnd()) * 34;
                const x = Math.cos(a) * d;
                const z = Math.sin(a) * d;
                if (z > HALF && Math.abs(x) < 7) continue;
                add(place(lib.object(rnd() < 0.82 ? pick(pines) : "tree_dead_large"), x, 0, z, rnd() * 6, 1.2 + rnd() * 0.6));
            }

            // ---------------------------------------------------------------- the lights
            // Four lantern posts along the main path: the lantern hangs from the arm and swings in the last segment
            const posts: [number, number][] = [[2.2, 19], [-2.2, 11], [2.2, -3], [-2.2, -10]];
            for (const [x, z] of posts) {
                const angle = x > 0 ? -Math.PI / 2 : Math.PI / 2;
                const post = place(lib.tree("post_lantern"), x, 0, z, angle);
                for (const part of flatten(post)) out.push(part);
                const swing = post.children[0];
                // The hanging lantern sits 1 m along the arm and its body is ≈1 m below the hook
                const lx = x + Math.sin(angle) * 1;
                const lz = z + Math.cos(angle) * 1;
                const f = add(place(new BrioObject3D(uid("gy_flame"), "gy_mesh_flame", "gy_mat_flame"), 0, -0.85, 0));
                f.transform.scale = { x: 0.12, y: 0.2, z: 0.12 };
                f.castShadow = false;
                // The flame is a child of the swinging lantern, so it moves with it
                swing.addChild(f);
                const light = new BrioLight(uid("gy_lantern"), "point", { color: "#ffb35c", intensity: 0, range: 12, position: v3(lx, 2.1, lz) });
                lanterns.push({ light, base: v3(lx, 2.1, lz), intensity: 9, angle, swing, flame: f });
                out.push(light);
            }
            // Two jack-o'-lantern clusters
            for (const [x, z] of [[-9, 5], [10, -6]]) {
                add(place(lib.object("pumpkin_orange_jackolantern"), x, 0, z, Math.atan2(-x, 16 - z)));
                add(place(lib.object("pumpkin_yellow_jackolantern"), x + 1.4, 0, z + 0.6, Math.atan2(-x, 16 - z) + 0.4, 0.8));
                add(place(lib.object("pumpkin_orange_small"), x - 1, 0, z + 0.9, rnd() * 6));
                add(place(lib.object("lantern_standing"), x - 0.6, 0, z - 1.2, rnd() * 6, 1.4));
                flame(x - 0.6, 0.75, z - 1.2, 0.1);
                const light = new BrioLight(uid("gy_pumpkin"), "point", { color: "#ff7424", intensity: 0, range: 13, position: v3(x, 0.9, z + 0.8) });
                lanterns.push({ light, base: v3(x, 0.9, z + 0.8), intensity: 7, angle: 0 });
                out.push(light);
            }
            // Spotlights: one from the crypt door down the path, one from the gate arch into the graves
            const spotDefs: [Vec3, Vec3, CSSColor, number, number][] = [
                [v3(0, 6.4, -17.5), v3(0, 0, -4), "#86ffd2", 0.46, 170],
                [v3(0, 4.6, HALF - 0.6), v3(-8, 0, 12), "#ffe2b0", 0.52, 130],
            ];
            for (const [position, aim, color, angle, intensity] of spotDefs) {
                const dir = v3(aim.x - position.x, aim.y - position.y, aim.z - position.z);
                const light = new BrioLight(uid("gy_spot"), "spot", { color, intensity: 0, range: 34, angle, penumbra: 0.45, position, direction: dir });
                spots.push({ light, position, aim, sweep: 0, intensity });
                out.push(light);
            }

            const wisps = add(new BrioObject3D("gy_wisps", "gy_mesh_wisps", "gy_mat_wisps"));
            wisps.castShadow = false;
            wisps.receiveShadow = false;
            return out;
        });
        await game.ready();

        // One periodic arc: the camera returns to the same pose every LOOP seconds
        const cameraAt = (time: number): void => {
            const u = ((time % LOOP) + LOOP) % LOOP / LOOP;
            const w = u * Math.PI * 2;
            const angle = Math.sin(w) * 0.85;
            const radius = 27 + Math.cos(w) * 5;
            const height = 7.5 + Math.sin(w * 2 + 0.6) * 2;
            camera.position = v3(Math.sin(angle) * radius, height, 2 + Math.cos(angle) * radius);
            camera.lookAt(v3(Math.sin(angle) * 4, 2.4, -6));
        };
        const dir = v3(0, 0, 0);
        let segment = -1;

        return {
            game,
            update(time) {
                const t = Math.max(0, time);
                cameraAt(t);
                dome.follow(camera);
                const s = Math.min(3, Math.floor(t / LOOP));
                if (s !== segment) {
                    segment = s;
                    moon.castShadow = s >= 2;
                    moon.shadow = { resolution: s >= 3 ? 4096 : 2048 };
                    for (const l of lanterns) l.light.enabled = s >= 1;
                    for (const sp of spots) sp.light.enabled = s >= 1;
                    flameMaterial.emissiveIntensity = s >= 1 ? 4 : 0;
                }
                if (s === 0) return;
                const moving = s >= 3;
                const tm = moving ? t - LOOP * 3 : 0;
                for (let i = 0; i < lanterns.length; i++) {
                    const l = lanterns[i];
                    const flicker = 0.86 + Math.sin(t * 13 + i * 1.7) * 0.08 + Math.sin(t * 29 + i * 3.1) * 0.06;
                    l.light.intensity = l.intensity * flicker;
                    if (!l.swing) continue;
                    // Pendulum around the hook (1 m above the lantern body)
                    const a = moving ? Math.sin(tm * 2.1 + i * 1.3) * 0.38 : 0;
                    l.swing.transform.rotation.x = a;
                    // Rotating about the post's local x axis moves the lantern along the arm (local z)
                    const p = l.base;
                    const along = -Math.sin(a) * 0.9;
                    l.light.position = v3(p.x + along * Math.sin(l.angle), p.y + (1 - Math.cos(a)) * 0.9, p.z + along * Math.cos(l.angle));
                }
                for (let i = 0; i < spots.length; i++) {
                    const sp = spots[i];
                    const sweep = moving ? Math.sin(tm * 0.9 + i * 2) * 9 : 0;
                    dir.x = sp.aim.x + sweep - sp.position.x;
                    dir.y = sp.aim.y - sp.position.y;
                    dir.z = sp.aim.z + (moving ? Math.cos(tm * 0.7 + i) * 4 : 0) - sp.position.z;
                    sp.light.direction = dir;
                    sp.light.intensity = sp.intensity;
                }
            },
            counters() {
                return { punctualLights: segment >= 1 ? lanterns.length + spots.length : 0, shadowMap: segment >= 2 ? (segment >= 3 ? 4096 : 2048) : 0 };
            },
        };
    },
};
