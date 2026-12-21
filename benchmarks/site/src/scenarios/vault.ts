// Emberhold: particles and effects. An underground treasure hall lit by torches, a fire pit and a magic portal. The
// same 8-second camera loop is flown four times while the effects grow: GPU flames and dust, then CPU sparks and
// smoke (one draw per particle, the way hand-written effects work), then the portal (a heavy procedural shader and
// 20,000 GPU particles), then large smoke billboards that fill the screen (overdraw).
import { BrioCamera3D, BrioLight, BrioMaterial, BrioMesh, BrioObject3D, BrioShader, type CSSColor } from "../brio";
import {
    BILLBOARD_VERTEX,
    GPU_PARTICLE_VERTEX,
    ModelLibrary,
    ParticlePool,
    cameraBasis,
    createGame,
    emitterParticleMesh,
    flatten,
    particleMesh,
    place,
    quadMesh,
    random,
    v3,
    type Vec3,
} from "./common";
import {
    FIRE_FRAGMENT,
    FIRE_PARTICLE,
    MOTE_FRAGMENT,
    MOTE_PARTICLE,
    PORTAL_FRAGMENT,
    PUFF_FRAGMENT,
    SPARK_FRAGMENT,
    TORCH_PARTICLE,
    VORTEX_PARTICLE,
} from "./shaders";
import { KAYKIT_LICENSE, type ScenarioDefinition } from "./types";

const LOOP = 8;
/** Hall interior: x in [-W, W], z in [-D, D]; walls are 4 m modules, two tiers high. */
const W = 14;
const D = 16;
const FILES = [
    "floor_tile_large",
    "floor_tile_large_rocks",
    "floor_tile_big_grate",
    "wall",
    "wall_arched",
    "wall_shelves",
    "wall_pillar",
    "wall_window_open",
    "wall_doorway",
    "pillar_decorated",
    "pillar",
    "column",
    "torch_mounted",
    "torch_lit",
    "banner_patternA_red",
    "banner_shield_blue",
    "banner_thin_red",
    "barrel_large",
    "barrel_small_stack",
    "box_stacked",
    "crates_stacked",
    "keg_decorated",
    "chest_gold",
    "coin_stack_large",
    "table_long_decorated_A",
    "table_medium_tablecloth_decorated_B",
    "chair",
    "stool",
    "candle_lit",
    "candle_triple",
    "bottle_A_green",
    "bottle_B_brown",
    "plate_food_A",
    "shelves",
    "trunk_large_A",
    "sword_shield",
    "rubble_large",
    "stairs",
];
const PIT = v3(0, 0, 1);
const PORTAL = v3(0, 2.5, -D + 1.1);

export const vault: ScenarioDefinition = {
    id: "vault",
    version: 1,
    title: "Emberhold",
    subtitle: "Particles and effects",
    description:
        "An underground treasure hall lit by torches, a fire pit and a magic portal. The same 8-second camera loop is flown four times while the effects grow: GPU flames and dust, then CPU sparks and smoke, then the portal with a procedural shader and 20,000 GPU particles, then large smoke billboards that fill the screen.",
    tags: ["GPU particles", "CPU particles", "Overdraw", "Procedural shader", "8 point lights"],
    accent: "#b07cff",
    poster: "/posters/vault.jpg",
    duration: LOOP * 4,
    warmup: 3,
    segments: [
        { name: "Torchlight", start: 0, detail: "1,920 GPU flame quads on 24 torches + fire pit, 3,000 GPU dust motes" },
        { name: "Sparks and smoke", start: LOOP, detail: "+ ≈900 CPU sparks and ≈260 CPU smoke puffs (one draw each)" },
        { name: "Portal", start: LOOP * 2, detail: "+ portal shader (12 fbm octaves per pixel) and 20,000 GPU vortex particles" },
        { name: "Smoke-filled hall", start: LOOP * 3, detail: "+ ≈280 large translucent billboards: overdraw" },
    ],
    spec: {
        assets: "KayKit Dungeon Remastered",
        hall: "28 × 32 m, two tiers of 4 m wall modules, 10 decorated pillars, ≈300 props",
        lights: "hemisphere + 8 point lights (fire pit, portal, 6 torches)",
        gpuParticles: "24 torches × 60 + fire pit 480, dust 3,000, vortex 20,000 (quads animated in the vertex shader)",
        cpuParticles: "sparks (gravity), smoke and fog billboards simulated in JavaScript, one object each",
        camera: "the same 8 s loop in every segment",
        toneMapping: "AgX, linear fog 10–60 m",
    },
    requires: { version: "0.3.0", features: "BrioShader GPU particles, point lights, shadow maps and tone mapping" },
    credits: [{ what: "Dungeon Remastered Pack", author: "Kay Lousberg (KayKit)", url: "https://kaylousberg.itch.io/kaykit-dungeon-remastered", license: KAYKIT_LICENSE }],

    async build(settings) {
        const game = createGame(settings, 4000, 41);
        const lib = new ModelLibrary("dv", "/assets/dungeon/", FILES, ".glb");
        const rnd = random(777);

        // Torches: mounted on the walls (flame 0.45 m in front of the wall, 2.9 m up) and standing by the pillars
        const torches: Vec3[] = [];
        const torchMounts: [number, number, number][] = [];
        for (const z of [-11, -3, 5, 12]) {
            torchMounts.push([-W + 0.5, z, Math.PI / 2], [W - 0.5, z, -Math.PI / 2]);
        }
        for (const x of [-8, 8]) torchMounts.push([x, -D + 0.5, 0]);
        for (const [x, z, a] of torchMounts) torches.push(v3(x + Math.sin(a) * 0.42, 2.95, z + Math.cos(a) * 0.42));
        const pillars: [number, number][] = [];
        for (const z of [-10, -4, 2, 8, 13]) pillars.push([-6, z], [6, z]);
        for (const [x, z] of pillars) torches.push(v3(x + (x > 0 ? -1.15 : 1.15), 3.05, z));
        // 10 mounted + 10 by the pillars + 4 on the stairs side
        for (const x of [-10, 10]) for (const z of [14.6, 10]) torches.push(v3(x, 1.55, z));

        const camRight = [1, 0, 0];
        const camUp = [0, 1, 0];
        const sparkMaterial = new BrioMaterial("dv_mat_spark", {
            shading: "unlit",
            color: "#ffae4a",
            opacity: 0.999,
            shader: "dv_shd_spark",
            parameters: { uCamRight: camRight, uCamUp: camUp },
        });
        const smokeMaterial = new BrioMaterial("dv_mat_smoke", {
            shading: "lambert",
            color: "#6b625c",
            opacity: 0.999,
            shader: "dv_shd_puff",
            parameters: { uSoftness: 0.1, uCamRight: camRight, uCamUp: camUp },
        });
        const fogMaterial = new BrioMaterial("dv_mat_fog", {
            shading: "lambert",
            color: "#8a7f9c",
            opacity: 0.999,
            shader: "dv_shd_puff",
            parameters: { uSoftness: 0.0, uCamRight: camRight, uCamUp: camUp },
        });

        game.preload(() => [
            ...lib.assets,
            quadMesh("dv_mesh_quad"),
            new BrioShader("dv_shd_spark", { fragment: SPARK_FRAGMENT, vertex: BILLBOARD_VERTEX }),
            new BrioShader("dv_shd_puff", { fragment: PUFF_FRAGMENT, vertex: BILLBOARD_VERTEX }),
            sparkMaterial,
            smokeMaterial,
            fogMaterial,
            new BrioShader("dv_shd_torch", { fragment: FIRE_FRAGMENT, vertex: GPU_PARTICLE_VERTEX(TORCH_PARTICLE) }),
            emitterParticleMesh("dv_mesh_torches", torches, 60, 0.07, 3),
            new BrioMaterial("dv_mat_torches", {
                shading: "unlit",
                opacity: 0.999,
                doubleSided: true,
                shader: "dv_shd_torch",
                parameters: { uSize: 1, uHeight: 0.55, uCore: "#ffc061", uTip: "#ff4a14" },
            }),
            new BrioShader("dv_shd_pit", { fragment: FIRE_FRAGMENT, vertex: GPU_PARTICLE_VERTEX(FIRE_PARTICLE) }),
            particleMesh("dv_mesh_pit", 480, 8, v3(PIT.x, 0.2, PIT.z), v3(0.9, 0, 0.9)),
            new BrioMaterial("dv_mat_pit", {
                shading: "unlit",
                opacity: 0.999,
                doubleSided: true,
                shader: "dv_shd_pit",
                parameters: { uSize: 1.3, uOrigin: [PIT.x, 0.2, PIT.z], uHeight: 2.2, uCore: "#ffb347", uTip: "#ff3010" },
            }),
            new BrioShader("dv_shd_dust", { fragment: MOTE_FRAGMENT, vertex: GPU_PARTICLE_VERTEX(MOTE_PARTICLE) }),
            particleMesh("dv_mesh_dust", 3000, 12, v3(0, 0.3, 0), v3(W - 1, 5, D - 1)),
            new BrioMaterial("dv_mat_dust", {
                shading: "unlit",
                opacity: 0.999,
                doubleSided: true,
                shader: "dv_shd_dust",
                parameters: { uSize: 0.2, uWander: 0.9, uGlow: "#9c7448" },
            }),
            new BrioShader("dv_shd_vortex", { fragment: MOTE_FRAGMENT, vertex: GPU_PARTICLE_VERTEX(VORTEX_PARTICLE) }),
            particleMesh("dv_mesh_vortex", 20000, 15, v3(PORTAL.x, PORTAL.y - 2, PORTAL.z + 2), v3(3, 4, 2)),
            new BrioMaterial("dv_mat_vortex", {
                shading: "unlit",
                opacity: 0.999,
                doubleSided: true,
                shader: "dv_shd_vortex",
                parameters: { uSize: 1, uCenter: [PORTAL.x, PORTAL.y, PORTAL.z], uRadius: 3.4, uGlow: "#9a5cff" },
            }),
            BrioMesh.createPlane("dv_mesh_portal", 4.6, 4.6, 1),
            new BrioShader("dv_shd_portal", { fragment: PORTAL_FRAGMENT }),
            new BrioMaterial("dv_mat_portal", {
                shading: "unlit",
                opacity: 0.999,
                doubleSided: true,
                shader: "dv_shd_portal",
                parameters: { uInner: "#c792ff", uOuter: "#5a1fff" },
            }),
        ]);

        const camera = new BrioCamera3D("dv_cam", {
            fov: 0.95,
            near: 0.2,
            far: 90,
            aspect: settings.width / settings.height,
            clearColor: "#09070c",
            toneMapping: "agx",
            exposure: 1.25,
            fog: { mode: "linear", color: "#0d0a12", near: 10, far: 60 },
        });
        const ambient = new BrioLight("dv_ambient", "hemisphere", { color: "#4a3f66", groundColor: "#1a120c", intensity: 0.55 });

        const lights: { light: BrioLight; base: number; flicker: number }[] = [];
        const gpu: { object: BrioObject3D; count: number; from: number }[] = [];
        let portalLight: BrioLight;
        let portalObject: BrioObject3D;
        const sparks = new ParticlePool("dv_spark", 1000, "dv_mesh_quad", "dv_mat_spark");
        const smoke = new ParticlePool("dv_smoke", 280, "dv_mesh_quad", "dv_mat_smoke");
        const fog = new ParticlePool("dv_fog", 300, "dv_mesh_quad", "dv_mat_fog");

        game.load(() => {
            const out: (BrioObject3D | BrioLight | BrioCamera3D)[] = [camera, ambient];
            const add = (object: BrioObject3D): BrioObject3D => {
                out.push(object);
                return object;
            };
            const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];

            // ---------------------------------------------------------------- floor and walls
            for (let x = -W + 2; x < W; x += 4)
                for (let z = -D + 2; z < D; z += 4) {
                    const pit = Math.abs(x - PIT.x) < 2.5 && Math.abs(z - PIT.z) < 2.5;
                    const file = pit ? "floor_tile_big_grate" : rnd() < 0.15 ? "floor_tile_large_rocks" : "floor_tile_large";
                    add(place(lib.object(file), x, 0, z, pit ? 0 : Math.floor(rnd() * 4) * (Math.PI / 2))).castShadow = false;
                }
            // Vaulted ceiling: the same tiles turned upside down
            for (let x = -W + 2; x < W; x += 4)
                for (let z = -D + 2; z < D; z += 4) {
                    const tile = add(place(lib.object("floor_tile_large"), x, 8, z, Math.floor(rnd() * 4) * (Math.PI / 2)));
                    tile.transform.rotation.x = Math.PI;
                    tile.castShadow = false;
                }
            const walls = ["wall", "wall", "wall_shelves", "wall_pillar", "wall_window_open"];
            for (let tier = 0; tier < 2; tier++) {
                const y = tier * 4;
                for (let x = -W + 2; x < W; x += 4) {
                    const back = tier === 0 && Math.abs(x) < 1 ? "wall_arched" : tier === 0 ? pick(walls) : "wall";
                    add(place(lib.object(back), x, y, -D, 0));
                    add(place(lib.object(tier === 0 && Math.abs(x) < 1 ? "wall_doorway" : "wall"), x, y, D, Math.PI));
                }
                for (let z = -D + 2; z < D; z += 4) {
                    add(place(lib.object(tier === 0 ? pick(walls) : "wall"), -W, y, z, Math.PI / 2));
                    add(place(lib.object(tier === 0 ? pick(walls) : "wall"), W, y, z, -Math.PI / 2));
                }
            }
            for (const [x, z] of pillars) add(place(lib.object("pillar_decorated"), x, 0, z, x > 0 ? -Math.PI / 2 : Math.PI / 2));
            for (const [x, z, a] of torchMounts) add(place(lib.object("torch_mounted"), x, 2.3, z, a));
            for (const [x, z] of pillars) add(place(lib.object("torch_mounted"), x + (x > 0 ? -0.75 : 0.75), 2.4, z, x > 0 ? -Math.PI / 2 : Math.PI / 2));
            for (const x of [-10, 10]) for (const z of [14.6, 10]) add(place(lib.object("torch_lit"), x, 0.82, z));
            // Banners between the wall torches
            for (const z of [-7, 1, 9]) {
                add(place(lib.object(pick(["banner_patternA_red", "banner_shield_blue", "banner_thin_red"])), -W, 1.2, z, Math.PI / 2));
                add(place(lib.object(pick(["banner_patternA_red", "banner_shield_blue", "banner_thin_red"])), W, 1.2, z, -Math.PI / 2));
            }

            // ---------------------------------------------------------------- the hall's contents
            // Treasure before the portal
            for (const part of flatten(place(lib.tree("chest_gold"), -2.6, 0, -11.5, 0.3))) out.push(part);
            add(place(lib.object("coin_stack_large"), 2.4, 0, -11.2, -0.4));
            add(place(lib.object("coin_stack_large"), -4.2, 0, -12.6, 0.8));
            add(place(lib.object("coin_stack_large"), 4.0, 0, -13, 2.1));
            for (const x of [-2.6, 2.6]) add(place(lib.object("column"), x, 0, -13.6));
            // Feast tables along the nave
            for (const [x, z] of [[-10, -5], [10, -5], [-10, 4], [10, 4]] as const) {
                add(place(lib.object("table_long_decorated_A"), x, 0, z));
                for (const dz of [-1.2, 0, 1.2]) {
                    add(place(lib.object(pick(["chair", "stool"])), x - 1.4, 0, z + dz, Math.PI / 2));
                    add(place(lib.object(pick(["chair", "stool"])), x + 1.4, 0, z + dz, -Math.PI / 2));
                }
            }
            add(place(lib.object("table_medium_tablecloth_decorated_B"), -3.5, 0, 8, 0.2));
            add(place(lib.object("table_medium_tablecloth_decorated_B"), 3.8, 0, 9, -0.3));
            // Stores along the walls
            const stores = ["barrel_large", "barrel_small_stack", "box_stacked", "crates_stacked", "keg_decorated", "trunk_large_A"];
            for (let i = 0; i < 18; i++) {
                const side = i % 2 ? 1 : -1;
                const z = -13 + Math.floor(i / 2) * 3.2 + (rnd() - 0.5);
                if (Math.abs(z - 4) < 3.2 || Math.abs(z + 5) < 3.2) continue;
                add(place(lib.object(pick(stores)), side * (W - 1.6 - rnd() * 0.6), 0, z, rnd() * 6, 0.9));
            }
            for (let i = 0; i < 26; i++) {
                const x = (rnd() - 0.5) * (W * 2 - 6);
                const z = (rnd() - 0.5) * (D * 2 - 6);
                if (Math.abs(x) < 4 && z > -14) continue;
                add(place(lib.object(pick(["bottle_A_green", "bottle_B_brown", "candle_triple", "candle_lit", "plate_food_A", "sword_shield"])), x, 0, z, rnd() * 6));
            }
            add(place(lib.object("rubble_large"), W - 4, 0, D - 3, 0.3, 0.8));
            add(place(lib.object("stairs"), -W + 3.5, 0, D - 4.5, Math.PI / 2, 0.8));

            // ---------------------------------------------------------------- effects
            const effect = (name: string, mesh: string, material: string, count: number, from: number): BrioObject3D => {
                const object = add(new BrioObject3D(name, mesh, material));
                object.castShadow = false;
                object.receiveShadow = false;
                gpu.push({ object, count, from });
                return object;
            };
            effect("dv_torches", "dv_mesh_torches", "dv_mat_torches", torches.length * 60, 0);
            effect("dv_pit", "dv_mesh_pit", "dv_mat_pit", 480, 0);
            effect("dv_dust", "dv_mesh_dust", "dv_mat_dust", 3000, 0);
            effect("dv_vortex", "dv_mesh_vortex", "dv_mat_vortex", 20000, 2);
            portalObject = effect("dv_portal", "dv_mesh_portal", "dv_mat_portal", 0, 2);
            place(portalObject, PORTAL.x, PORTAL.y, PORTAL.z);
            portalObject.transform.rotation.x = Math.PI / 2;
            for (const object of [...sparks.objects, ...smoke.objects, ...fog.objects]) add(object);

            // ---------------------------------------------------------------- lights
            const point = (name: string, color: CSSColor, intensity: number, range: number, at: Vec3, flicker: number): BrioLight => {
                const light = new BrioLight(name, "point", { color, intensity, range, position: at });
                lights.push({ light, base: intensity, flicker });
                out.push(light);
                return light;
            };
            point("dv_pit_light", "#ff8a3c", 30, 18, v3(PIT.x, 1.4, PIT.z), 0.25);
            portalLight = point("dv_portal_light", "#9b6bff", 26, 16, v3(PORTAL.x, PORTAL.y, PORTAL.z + 1.2), 0.08);
            for (const i of [0, 1, 4, 5, 8, 9]) point(`dv_torch_light_${i}`, "#ffad5a", 9, 9, torches[i], 0.18);
            return out;
        });
        await game.ready();

        const cameraAt = (time: number): void => {
            const w = ((((time % LOOP) + LOOP) % LOOP) / LOOP) * Math.PI * 2;
            camera.position = v3(Math.sin(w) * 3.2, 3.2 + Math.sin(w * 2 + 0.4) * 0.8, 11.5 + Math.cos(w) * 1.8);
            camera.lookAt(v3(Math.sin(w) * 1.6, 2.1, -9));
        };
        const sparkRnd = random(5);
        let segment = -1;
        let fogDebt = 0;

        return {
            game,
            update(time, dt) {
                const t = Math.max(0, time);
                cameraAt(t);
                const s = Math.min(3, Math.floor(t / LOOP));
                if (s !== segment) {
                    segment = s;
                    for (const g of gpu) g.object.transform.visibility = s >= g.from;
                    portalLight.enabled = s >= 2;
                }
                for (let i = 0; i < lights.length; i++) {
                    const l = lights[i];
                    l.light.intensity = l.base * (1 - l.flicker * 0.5 + Math.sin(t * 17 + i * 2.3) * l.flicker * 0.3 + Math.sin(t * 31 + i) * l.flicker * 0.2);
                }
                if (time >= 0 && s >= 1) {
                    // Sparks burst from the fire pit and fall back; smoke rises from it
                    for (let k = 0; k < 15; k++) {
                        const a = sparkRnd() * Math.PI * 2;
                        const v = 0.8 + sparkRnd() * 2.6;
                        sparks.spawn(PIT.x + Math.cos(a) * 0.5, 0.6, PIT.z + Math.sin(a) * 0.5, Math.cos(a) * v, 4 + sparkRnd() * 5, Math.sin(a) * v, 0.7 + sparkRnd() * 0.6, 0.07, -0.03);
                    }
                    if (sparkRnd() < 0.55)
                        smoke.spawn(PIT.x + (sparkRnd() - 0.5), 2.2, PIT.z + (sparkRnd() - 0.5), (sparkRnd() - 0.5) * 0.4, 1.2, (sparkRnd() - 0.5) * 0.4, 7, 0.9, 3.2, 0.5);
                }
                if (time >= 0 && s >= 3) {
                    fogDebt += dt * 48;
                    while (fogDebt >= 1) {
                        fogDebt -= 1;
                        fog.spawn((sparkRnd() - 0.5) * (W * 2 - 4), 0.6 + sparkRnd() * 1.5, -D + 2 + sparkRnd() * (D * 2 - 6), (sparkRnd() - 0.5) * 0.5, 0.15, (sparkRnd() - 0.5) * 0.5, 6, 2.5, 3.5, 0.45);
                    }
                }
                sparks.update(dt, 0.35, -9.8);
                smoke.update(dt, 0.1, 0.1);
                fog.update(dt, 0.05, 0);
                cameraBasis(camera, camRight, camUp);
            },
            counters() {
                let gpuParticles = 0;
                for (const g of gpu) if (segment >= g.from) gpuParticles += g.count;
                return { cpuParticles: sparks.alive + smoke.alive + fog.alive, gpuParticles };
            },
        };
    },
};
