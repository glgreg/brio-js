// Hearthvale: a complete game scene. A hexagon island village at golden hour turning into dusk: houses, a tavern,
// church, market, castle, windmill and watermill with turning parts, a river with bridges, forests and mountains,
// villagers walking the roads, a crowd cheering around a bonfire, chimney smoke, flames, embers, fireflies, clouds,
// animated sea, a sky with procedural clouds, a shadow-casting sun and eight lanterns that light up at dusk.
import { BrioCamera3D, BrioLight, BrioMaterial, BrioMesh, BrioObject3D, BrioShader } from "../brio";
import {
    BILLBOARD_VERTEX,
    CameraPath,
    GPU_PARTICLE_VERTEX,
    ModelLibrary,
    ParticlePool,
    cameraBasis,
    createGame,
    flatten,
    hexDistance,
    hexRange,
    hexToWorld,
    particleMesh,
    place,
    quadMesh,
    random,
    skyAssets,
    skyDome,
    uid,
    v3,
    type Vec3,
} from "./common";
import { Cast, Walker, type Character, type Person } from "./people";
import {
    FIRE_FRAGMENT,
    FIRE_PARTICLE,
    MOTE_FRAGMENT,
    MOTE_PARTICLE,
    PUFF_FRAGMENT,
    SPARK_FRAGMENT,
    WATER_FRAGMENT,
    WATER_VERTEX,
} from "./shaders";
import { KAYKIT_LICENSE, type ScenarioDefinition } from "./types";

/** World scale of the KayKit hexagon pack: one tile is 6 m wide. */
const S = 3;
const ISLAND = 7;
const RIVER_R = 4;
const CHARACTER_SCALE = 0.72;
const SEA_LEVEL = -0.55;
const DURATION = 50;

const TILES = ["hex_grass", "hex_road_A", "hex_road_L", "hex_road_M", "hex_river_A"];
const BUILDINGS = [
    "building_tavern_blue",
    "building_church_red",
    "building_market_blue",
    "building_blacksmith_red",
    "building_home_A_blue",
    "building_home_B_blue",
    "building_home_A_red",
    "building_home_B_red",
    "building_well_blue",
    "building_lumbermill_red",
    "building_barracks_blue",
    "building_tower_A_blue",
    "building_archeryrange_red",
    "building_castle_blue",
    "building_windmill_red",
    "building_watermill_blue",
    "building_mine_red",
    "building_grain",
    "building_bridge_A",
    "building_tower_B_red",
];
const NATURE = [
    "trees_A_large",
    "trees_A_medium",
    "trees_B_large",
    "trees_B_medium",
    "tree_single_A",
    "tree_single_B",
    "mountain_A_grass_trees",
    "mountain_B_grass_trees",
    "mountain_C_grass",
    "hills_A_trees",
    "hills_B_trees",
    "rock_single_A",
    "rock_single_C",
    "cloud_big",
    "cloud_small",
    "waterlily_A",
    "waterplant_B",
];
const PROPS = [
    "barrel",
    "crate_A_big",
    "crate_B_small",
    "sack",
    "wheelbarrow",
    "tent",
    "resource_lumber",
    "flag_blue",
    "flag_red",
    "bucket_water",
    "weaponrack",
    "fence_wood_straight",
];

/** Golden hour at t = 0, dusk at the end. */
const SUN_START = v3(-0.55, -0.42, -0.72);
const SUN_END = v3(-0.62, -0.16, -0.77);

export const village: ScenarioDefinition = {
    id: "village",
    version: 1,
    title: "Hearthvale",
    subtitle: "A complete game scene",
    description:
        "A hexagon island village from golden hour to dusk: 50 buildings, forests and mountains, about 90 villagers walking, cheering and resting, chimney smoke, a bonfire, fireflies, an animated sea and sky, a shadow-casting sun and eight lanterns. The camera flies from a wide establishing shot down the main street, around the festival and over the river.",
    tags: ["Full game scene", "Characters", "Shadows", "8 point lights", "Particles", "Shaders"],
    accent: "#f2a65a",
    poster: "/posters/village.jpg",
    duration: DURATION,
    warmup: 3,
    segments: [
        { name: "Establishing shot", start: 0, detail: "Whole island in view: most objects and triangles" },
        { name: "Main street", start: 12, detail: "Street level among houses and walkers: overdraw, near shadows" },
        { name: "Festival", start: 24, detail: "Around the bonfire crowd at dusk: particles, flames, lanterns" },
        { name: "Riverside", start: 35, detail: "Watermill, bridges and fireflies over the water" },
        { name: "Night falls", start: 43, detail: "Rising wide shot, lanterns and the sea at dusk" },
    ],
    spec: {
        assets: "KayKit Medieval Hexagon, Adventurers (baked poses), Halloween Bits",
        tiles: "hexagon island, radius 7 (169 tiles), 6 m per tile",
        people: "≈90 (48 walking, 16 idle, 16 cheering, 8 sitting)",
        lights: "1 directional sun with 2048² shadow map + hemisphere + 8 point lights",
        particles: "600 GPU flame quads, 400 GPU fireflies, 260 CPU smoke and ember billboards",
        shaders: "sky (fbm clouds), sea (4 Gerstner waves + ripples), fire, motes",
        camera: "scripted spline, 50 s at 1/60 s steps",
        toneMapping: "AgX, exponential² fog",
    },
    requires: { version: "0.3.0", features: 'point lights, shadow maps, BrioShader hooks, emissive "standard" materials, tone mapping and exposure' },
    credits: [
        { what: "Medieval Hexagon Pack", author: "Kay Lousberg (KayKit)", url: "https://kaylousberg.itch.io/kaykit-medieval-hexagon", license: KAYKIT_LICENSE },
        { what: "Adventurers Character Pack", author: "Kay Lousberg (KayKit)", url: "https://kaylousberg.itch.io/kaykit-adventurers", license: KAYKIT_LICENSE },
        { what: "Halloween Bits", author: "Kay Lousberg (KayKit)", url: "https://kaylousberg.itch.io/kaykit-halloween", license: KAYKIT_LICENSE },
    ],

    async build(settings) {
        const game = createGame(settings, 2600, 21);
        const tiles = new ModelLibrary("vt", "/assets/hexagon/", [...TILES, ...BUILDINGS, ...NATURE, ...PROPS]);
        const halloween = new ModelLibrary("vh", "/assets/halloween/", ["post_lantern", "lantern_standing"]);
        const cast = new Cast("vc");
        const rnd = random(1234);

        const smokeMaterial = new BrioMaterial("v_mat_smoke", {
            shading: "lambert",
            color: "#cfc6bd",
            opacity: 0.999,
            shader: "v_shd_puff",
            parameters: { uSoftness: 0.15, uCamRight: [1, 0, 0], uCamUp: [0, 1, 0] },
        });
        const emberMaterial = new BrioMaterial("v_mat_ember", {
            shading: "unlit",
            color: "#ff9a3c",
            opacity: 0.999,
            shader: "v_shd_spark",
            parameters: { uCamRight: [1, 0, 0], uCamUp: [0, 1, 0] },
        });
        const bulbMaterial = new BrioMaterial("v_mat_bulb", { shading: "unlit", color: "#ffd08a", emissive: "#ffb054", emissiveIntensity: 0 });

        game.preload(() => [
            ...tiles.assets,
            ...halloween.assets,
            ...cast.assets,
            ...skyAssets("v", {
                top: "#4a62a8",
                horizon: "#ffb27a",
                ground: "#2c3a4a",
                sun: "#ffd7a0",
                sunDirection: v3(-SUN_START.x, -SUN_START.y, -SUN_START.z),
                clouds: 0.9,
                fog: { color: "#f4b994", near: 80, far: 540, radius: 300 },
            }),
            BrioMesh.createPlane("v_mesh_sea", 1000, 1000, 200),
            new BrioShader("v_shd_sea", { fragment: WATER_FRAGMENT, vertex: WATER_VERTEX }),
            new BrioMaterial("v_mat_sea", {
                shading: "standard",
                color: "#2d7fa0",
                shader: "v_shd_sea",
                parameters: {
                    uDeep: "#0f3d5c",
                    uShallow: "#3a9cb5",
                    uFoam: "#e8f4f0",
                    uSkyTint: "#ffb985",
                    uLevel: SEA_LEVEL,
                    uWaveHeight: 0.35,
                    uWaveScale: 1.0,
                },
            }),
            quadMesh("v_mesh_quad"),
            new BrioShader("v_shd_puff", { fragment: PUFF_FRAGMENT, vertex: BILLBOARD_VERTEX }),
            new BrioShader("v_shd_spark", { fragment: SPARK_FRAGMENT, vertex: BILLBOARD_VERTEX }),
            smokeMaterial,
            emberMaterial,
            bulbMaterial,
            particleMesh("v_mesh_fire", 600, 9, BONFIRE_POS, v3(0.55, 3.6, 0.55)),
            new BrioShader("v_shd_fire", { fragment: FIRE_FRAGMENT, vertex: GPU_PARTICLE_VERTEX(FIRE_PARTICLE) }),
            new BrioMaterial("v_mat_fire", {
                shading: "unlit",
                opacity: 0.999,
                doubleSided: true,
                shader: "v_shd_fire",
                parameters: { uSize: 1, uOrigin: [BONFIRE_POS.x, BONFIRE_POS.y + 0.3, BONFIRE_POS.z], uHeight: 2.4, uCore: "#ffb347", uTip: "#ff3a12" },
            }),
            particleMesh("v_mesh_flies", 400, 17, v3(-6, 0.6, RIVER_Z), v3(28, 2.5, 5)),
            new BrioShader("v_shd_flies", { fragment: MOTE_FRAGMENT, vertex: GPU_PARTICLE_VERTEX(MOTE_PARTICLE) }),
            new BrioMaterial("v_mat_flies", {
                shading: "unlit",
                opacity: 0.999,
                doubleSided: true,
                shader: "v_shd_flies",
                parameters: { uSize: 1, uWander: 1.2, uGlow: "#c8ff6a" },
            }),
            BrioMesh.createSphere("v_mesh_bulb", 1, 12),
        ]);

        const camera = new BrioCamera3D("v_cam", {
            fov: 0.9,
            near: 0.3,
            far: 700,
            aspect: settings.width / settings.height,
            clearColor: "#ffb27a",
            toneMapping: "agx",
            exposure: 1.05,
            fog: { mode: "linear", color: "#f4b994", near: 80, far: 540 },
        });
        const sun = new BrioLight("v_sun", "directional", {
            color: "#ffe0bd",
            intensity: 3.1,
            direction: SUN_START,
            castShadow: true,
            shadow: { size: 34, distance: 120, resolution: 2048, strength: 0.75, normalBias: 0.06 },
        });
        const sky = new BrioLight("v_sky", "hemisphere", { color: "#c9d8f5", groundColor: "#4a5a40", intensity: 1.0 });
        const dome = skyDome("v", 300);

        const lanterns: BrioLight[] = [];
        const bulbs: BrioObject3D[] = [];
        const walkers: Walker[] = [];
        const animated: Person[] = [];
        const turning: { object: BrioObject3D; axis: "x" | "z"; speed: number }[] = [];
        const clouds: { object: BrioObject3D; speed: number; x0: number }[] = [];
        const chimneys: Vec3[] = [];
        const smoke = new ParticlePool("v_smoke", 200, "v_mesh_quad", "v_mat_smoke");
        const embers = new ParticlePool("v_ember", 70, "v_mesh_quad", "v_mat_ember");
        const camRight = [1, 0, 0];
        const camUp = [0, 1, 0];
        for (const material of [smokeMaterial, emberMaterial]) {
            material.parameters.uCamRight = camRight;
            material.parameters.uCamUp = camUp;
        }

        game.load(() => {
            const out: (BrioObject3D | BrioLight | BrioCamera3D)[] = [camera, sun, sky, dome.object];
            const add = (object: BrioObject3D): BrioObject3D => {
                out.push(object);
                return object;
            };
            const occupied = new Set<string>();
            const key = (q: number, r: number): string => `${q},${r}`;

            // ---------------------------------------------------------------- terrain: roads, river, grass
            const roadAngle = [0, -Math.PI / 3, (-2 * Math.PI) / 3];
            const isRoad = (q: number, r: number): number => {
                if (q === 0 && r === 0) return 3;
                if (r === 0 && q <= 3) return 0;
                if (q === 0 && r < RIVER_R) return 1;
                if (q === -r && r < RIVER_R && r > -6) return 2;
                if (q === 0 && r > RIVER_R) return 1;
                return -1;
            };
            for (const [q, r] of hexRange(ISLAND)) {
                const p = hexToWorld(q, r, S);
                const road = isRoad(q, r);
                let tile = "hex_grass";
                let angle = 0;
                if (r === RIVER_R) tile = "hex_river_A";
                else if (road === 3) tile = "hex_road_L";
                else if (road >= 0) {
                    tile = "hex_road_A";
                    angle = roadAngle[road];
                }
                add(place(tiles.object(tile), p.x, 0, p.z, angle, S)).castShadow = false;
                if (tile !== "hex_grass") occupied.add(key(q, r));
            }
            // Bridges where the north-south road crosses the river
            for (const [q, angle] of [[0, Math.PI / 6]] as const) {
                const p = hexToWorld(q, RIVER_R, S);
                add(place(tiles.object("building_bridge_A"), p.x, 0, p.z, angle, S));
            }

            // ---------------------------------------------------------------- buildings
            const facing = (q: number, r: number): number => {
                // Face the plaza
                const p = hexToWorld(q, r, S);
                return Math.atan2(-p.x, -p.z);
            };
            const building = (file: string, q: number, r: number, angle = facing(q, r), scale = S): BrioObject3D => {
                const p = hexToWorld(q, r, S);
                occupied.add(key(q, r));
                const object = file === "building_windmill_red" || file === "building_watermill_blue" ? tiles.tree(file) : tiles.object(file);
                place(object, p.x, 0, p.z, angle, scale);
                for (const part of flatten(object)) out.push(part);
                return object;
            };
            const centerBuildings: [string, number, number][] = [
                ["building_tavern_blue", 1, 1],
                ["building_market_blue", 2, -1],
                ["building_church_red", -1, -1],
                ["building_blacksmith_red", -2, 1],
                ["building_home_A_blue", 1, -2],
                ["building_home_B_red", -1, 2],
            ];
            for (const [file, q, r] of centerBuildings) building(file, q, r);
            const homes = ["building_home_A_blue", "building_home_B_blue", "building_home_A_red", "building_home_B_red"];
            const ring3: [number, number][] = [
                [3, -1], [3, -2], [2, -3], [1, -3], [-1, -2], [-2, -1],
                [-3, 1], [-3, 2], [-2, 3], [-1, 3], [2, 1], [1, 2],
            ];
            ring3.forEach(([q, r], i) => {
                const file = i === 4 ? "building_lumbermill_red" : i === 9 ? "building_well_blue" : homes[i % homes.length];
                const house = building(file, q, r);
                if (file.includes("home")) {
                    // The chimney is the highest vertex of the house mesh
                    const mesh = tiles.model(file).primaryMesh!;
                    let top = 0;
                    for (let v = 1; v < mesh.vertexCount; v++) if (mesh.positions[v * 3 + 1] > mesh.positions[top * 3 + 1]) top = v;
                    const lx = mesh.positions[top * 3] * S;
                    const lz = mesh.positions[top * 3 + 2] * S;
                    const a = house.transform.rotation.y;
                    const p = house.transform.position;
                    chimneys.push(v3(p.x + lx * Math.cos(a) + lz * Math.sin(a), mesh.positions[top * 3 + 1] * S + 0.2, p.z - lx * Math.sin(a) + lz * Math.cos(a)));
                }
            });
            building("building_barracks_blue", 4, -3);
            building("building_tower_A_blue", 5, -2);
            building("building_archeryrange_red", 3, -4);
            // The festival meadow stays open
            for (const [q, r] of [[4, 0], [5, 0], [6, 0], [4, 1], [5, 1], [5, -1], [6, -1], [4, -1]]) occupied.add(key(q, r));
            building("building_castle_blue", 2, -6, Math.PI * 0.85, S * 1.05);
            building("building_tower_B_red", 0, -6);
            building("building_windmill_red", -4, 0, 0.6);
            building("building_mine_red", 6, -6);
            const watermill = building("building_watermill_blue", -3, RIVER_R, 0);
            for (const [q, r] of [[-5, 2], [-4, 2], [-5, 3], [-6, 3], [-3, 3]] as const) building("building_grain", q, r, 0);
            void watermill;
            // Moving parts
            for (const object of out) {
                if (!(object instanceof BrioObject3D)) continue;
                if (object.name.endsWith("top_fan_red")) turning.push({ object, axis: "z", speed: 0.9 });
                if (object.name.endsWith("wheel_blue")) turning.push({ object, axis: "z", speed: -0.7 });
            }

            // ---------------------------------------------------------------- nature
            for (const [q, r] of hexRange(ISLAND)) {
                if (occupied.has(key(q, r))) continue;
                const d = hexDistance(q, r);
                const p = hexToWorld(q, r, S);
                const angle = Math.floor(rnd() * 6) * (Math.PI / 3);
                if (d >= 6 && r <= -2) {
                    const m = ["mountain_A_grass_trees", "mountain_B_grass_trees", "mountain_C_grass"][Math.floor(rnd() * 3)];
                    add(place(tiles.object(m), p.x, 0, p.z, angle, S));
                } else if (d >= 5 || (d >= 4 && rnd() < 0.5)) {
                    const m = ["trees_A_large", "trees_B_large", "trees_A_medium", "trees_B_medium", "hills_A_trees", "hills_B_trees"][Math.floor(rnd() * 6)];
                    add(place(tiles.object(m), p.x, 0, p.z, angle, S));
                } else if (d >= 2) {
                    // Gardens: a couple of single trees and props
                    const n = 1 + Math.floor(rnd() * 2);
                    for (let i = 0; i < n; i++) {
                        const m = rnd() < 0.5 ? "tree_single_A" : "tree_single_B";
                        add(place(tiles.object(m), p.x + (rnd() - 0.5) * 3.5, 0, p.z + (rnd() - 0.5) * 3.5, rnd() * 6, S * (0.8 + rnd() * 0.4)));
                    }
                    if (rnd() < 0.6) add(place(tiles.object("rock_single_A"), p.x + (rnd() - 0.5) * 4, 0, p.z + (rnd() - 0.5) * 4, rnd() * 6, S));
                }
            }
            // Lilies and reeds along the river
            for (let i = 0; i < 16; i++) {
                const q = -7 + Math.floor(rnd() * 10);
                const p = hexToWorld(q, RIVER_R, S);
                add(place(tiles.object(i % 3 ? "waterlily_A" : "waterplant_B"), p.x + (rnd() - 0.5) * 4, 0.02, p.z + (rnd() - 0.5) * 1.6, rnd() * 6, S)).castShadow = false;
            }

            // ---------------------------------------------------------------- props and market
            const scatter = (q: number, r: number, files: string[], count: number): void => {
                const p = hexToWorld(q, r, S);
                for (let i = 0; i < count; i++) {
                    const a = rnd() * Math.PI * 2;
                    const d = 1.6 + rnd() * 1.1;
                    add(place(tiles.object(files[i % files.length]), p.x + Math.cos(a) * d, 0, p.z + Math.sin(a) * d, rnd() * 6, S));
                }
            };
            scatter(1, 1, ["barrel", "barrel", "crate_A_big", "sack"], 6);
            scatter(2, -1, ["crate_B_small", "sack", "barrel", "crate_A_big"], 7);
            scatter(-2, 1, ["resource_lumber", "weaponrack", "bucket_water", "wheelbarrow"], 5);
            scatter(3, -2, ["sack", "barrel"], 3);
            scatter(-1, 3, ["bucket_water", "crate_B_small"], 3);
            // Festival ground: tents and flags around the bonfire
            for (let i = 0; i < 6; i++) {
                const a = (i / 6) * Math.PI * 2 + 0.3;
                add(place(tiles.object("tent"), BONFIRE_POS.x + Math.cos(a) * 9.5, 0, BONFIRE_POS.z + Math.sin(a) * 9.5, Math.atan2(-Math.cos(a), -Math.sin(a)), S * 0.9));
                add(place(tiles.object(i % 2 ? "flag_red" : "flag_blue"), BONFIRE_POS.x + Math.cos(a + 0.5) * 7, 0, BONFIRE_POS.z + Math.sin(a + 0.5) * 7, a, S));
            }
            add(place(tiles.object("resource_lumber"), BONFIRE_POS.x, 0, BONFIRE_POS.z, 0, S * 0.55));
            add(place(tiles.object("resource_lumber"), BONFIRE_POS.x, 0.12, BONFIRE_POS.z, Math.PI / 2, S * 0.5));
            const fire = add(new BrioObject3D("v_fire", "v_mesh_fire", "v_mat_fire"));
            fire.castShadow = false;
            fire.receiveShadow = false;
            const flies = add(new BrioObject3D("v_flies", "v_mesh_flies", "v_mat_flies"));
            flies.castShadow = false;
            flies.receiveShadow = false;

            // ---------------------------------------------------------------- lanterns (8 point lights)
            const lanternSpots: [number, number, number][] = [
                [BONFIRE_POS.x, 1.4, BONFIRE_POS.z],
                ...[[1, 1], [2, -1], [-1, -1], [-2, 1], [0, 3], [-3, 3], [1, -3]].map(([q, r]) => {
                    const p = hexToWorld(q, r, S);
                    const toPlaza = Math.hypot(p.x, p.z);
                    return [p.x - (p.x / toPlaza) * 2.6, 0, p.z - (p.z / toPlaza) * 2.6] as [number, number, number];
                }),
            ];
            lanternSpots.forEach(([x, y, z], i) => {
                let lightY = y;
                if (i > 0) {
                    const post = add(place(halloween.object("lantern_standing"), x, 0, z, rnd() * 6, 1.6));
                    post.castShadow = true;
                    lightY = 1.5;
                    const bulb = add(place(new BrioObject3D(uid("v_bulb"), "v_mesh_bulb", "v_mat_bulb"), x, lightY, z, 0, 0.14));
                    bulb.castShadow = false;
                    bulbs.push(bulb);
                }
                const light = new BrioLight(`v_lantern_${i}`, "point", {
                    color: i === 0 ? "#ff8a3c" : "#ffb35c",
                    intensity: 0,
                    range: i === 0 ? 16 : 11,
                    position: { x, y: lightY, z },
                });
                lanterns.push(light);
                out.push(light);
            });

            // ---------------------------------------------------------------- people
            const characters: Character[] = ["rogue", "hooded", "barbarian", "mage", "knight"];
            const villagers: Character[] = ["rogue", "hooded", "barbarian", "mage", "hooded", "rogue"];
            const roadLine = (axis: number, from: number, to: number): [Vec3, Vec3] => {
                const at = (t: number): Vec3 => {
                    const [q, r] = axis === 0 ? [t, 0] : axis === 1 ? [0, t] : [-t, t];
                    const p = hexToWorld(q, r, S);
                    return v3(p.x, 0.02, p.z);
                };
                return [at(from), at(to)];
            };
            const lines: [Vec3, Vec3][] = [roadLine(0, -6.4, 3.4), roadLine(1, -6.2, RIVER_R - 0.7), roadLine(2, -5.2, RIVER_R - 0.7)];
            for (let i = 0; i < 48; i++) {
                const [a, b] = lines[i % 3];
                const c = i % 11 === 0 ? "knight" : villagers[i % villagers.length];
                const person = cast.person(c, "walk", CHARACTER_SCALE, rnd());
                walkers.push(new Walker(person, a, b, 1.1 + rnd() * 0.5, rnd(), 0.6 + rnd() * 0.9));
                add(person.object);
            }
            const group = (count: number, cx: number, cz: number, radius: number, pose: "idle" | "cheer" | "sit", lookAt?: Vec3): void => {
                for (let i = 0; i < count; i++) {
                    const a = (i / count) * Math.PI * 2 + rnd() * 0.3;
                    const r = radius * (0.85 + rnd() * 0.3);
                    const person = cast.person(characters[(i * 3 + count) % characters.length], pose, CHARACTER_SCALE, rnd());
                    const x = cx + Math.cos(a) * r;
                    const z = cz + Math.sin(a) * r;
                    const target = lookAt ?? v3(cx, 0, cz);
                    place(person.object, x, pose === "sit" ? 0.02 : 0.02, z, Math.atan2(target.x - x, target.z - z), CHARACTER_SCALE);
                    animated.push(person);
                    add(person.object);
                }
            };
            group(16, BONFIRE_POS.x, BONFIRE_POS.z, 4.6, "cheer");
            group(8, BONFIRE_POS.x, BONFIRE_POS.z, 2.9, "sit");
            const market = hexToWorld(2, -1, S);
            group(6, market.x - 1.5, market.z + 1.6, 1.4, "idle");
            const tavern = hexToWorld(1, 1, S);
            group(5, tavern.x - 2.2, tavern.z - 1.2, 1.2, "idle");
            const church = hexToWorld(-1, -1, S);
            group(5, church.x + 2.4, church.z + 0.8, 1.3, "idle");

            // ---------------------------------------------------------------- sky, sea, clouds, particles
            const sea = add(new BrioObject3D("v_sea", "v_mesh_sea", "v_mat_sea"));
            sea.transform.position.y = SEA_LEVEL;
            sea.castShadow = false;
            for (let i = 0; i < 14; i++) {
                const object = tiles.object(i % 2 ? "cloud_big" : "cloud_small");
                const x0 = -160 + rnd() * 320;
                place(object, x0, 34 + rnd() * 22, -150 + rnd() * 260, rnd() * 6, S * (1.4 + rnd() * 1.4));
                object.castShadow = false;
                clouds.push({ object, speed: 0.8 + rnd() * 0.9, x0 });
                add(object);
            }
            for (const object of [...smoke.objects, ...embers.objects]) add(object);
            return out;
        });
        await game.ready();

        const B = BONFIRE_POS;
        const path = new CameraPath([
            { t: 0, position: v3(-46, 38, 58), target: v3(2, 0, 2) },
            { t: 6, position: v3(-8, 34, 62), target: v3(2, 2, 2) },
            { t: 12, position: v3(10, 9, 30), target: v3(0, 3, 0) },
            { t: 17, position: v3(6, 2.2, 12), target: v3(-2, 2, -6) },
            { t: 21, position: v3(9, 3.5, -4), target: v3(B.x, 1.5, B.z) },
            { t: 25, position: v3(B.x - 8.5, 3.2, B.z + 2), target: v3(B.x, 1.3, B.z) },
            { t: 29, position: v3(B.x - 2.5, 3.6, B.z - 8.5), target: v3(B.x, 1.3, B.z) },
            { t: 33, position: v3(B.x + 7.5, 4, B.z - 4.5), target: v3(B.x, 1.4, B.z) },
            { t: 36, position: v3(26, 4, RIVER_Z), target: v3(10, 1.5, RIVER_Z) },
            { t: 41, position: v3(4, 3.2, RIVER_Z - 0.5), target: v3(-10, 1.5, RIVER_Z) },
            { t: 46, position: v3(-24, 22, 52), target: v3(0, 1, 2) },
            { t: 50, position: v3(-58, 36, 34), target: v3(4, 0, -2) },
        ]);

        const smokeTimers = chimneys.map(() => 0);
        const emberRnd = random(99);
        const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
        const sunDir = v3(0, 0, 0);

        return {
            game,
            update(time, dt) {
                const t = Math.max(0, time);
                path.apply(camera, t);
                dome.follow(camera);
                // Golden hour to dusk
                const dusk = Math.min(1, t / DURATION);
                sunDir.x = lerp(SUN_START.x, SUN_END.x, dusk);
                sunDir.y = lerp(SUN_START.y, SUN_END.y, dusk);
                sunDir.z = lerp(SUN_START.z, SUN_END.z, dusk);
                sun.direction = sunDir;
                sun.intensity = lerp(3.1, 1.2, dusk);
                sky.intensity = lerp(1.0, 0.5, dusk);
                camera.exposure = lerp(1.05, 1.35, dusk);
                const glow = Math.min(1, Math.max(0, (t - 14) / 12));
                for (let i = 0; i < lanterns.length; i++) {
                    const flicker = 0.88 + Math.sin(t * 11 + i * 2.1) * 0.06 + Math.sin(t * 23 + i) * 0.04;
                    lanterns[i].intensity = (i === 0 ? 14 : 7) * Math.max(i === 0 ? 0.5 : 0, glow) * flicker;
                }
                bulbMaterial.emissiveIntensity = 3.5 * glow;
                for (const w of walkers) w.update(t);
                for (const p of animated) p.animate(t);
                for (const m of turning) m.object.transform.rotation[m.axis] = t * m.speed;
                for (const c of clouds) c.object.transform.position.x = ((c.x0 + t * c.speed + 200) % 400) - 200;

                // Chimney smoke and bonfire embers (CPU particles)
                for (let i = 0; i < chimneys.length; i++) {
                    smokeTimers[i] -= dt;
                    if (smokeTimers[i] <= 0) {
                        smokeTimers[i] = 0.32;
                        const c = chimneys[i];
                        smoke.spawn(c.x, c.y, c.z, 0.35, 0.9, 0.15, 6.5, 0.5, 2.6, 0.55);
                    }
                }
                for (let k = 0; k < 2; k++) {
                    embers.spawn(
                        BONFIRE_POS.x + (emberRnd() - 0.5) * 1.2,
                        BONFIRE_POS.y + 0.8,
                        BONFIRE_POS.z + (emberRnd() - 0.5) * 1.2,
                        (emberRnd() - 0.5) * 1.6,
                        2.2 + emberRnd() * 2.2,
                        (emberRnd() - 0.5) * 1.6,
                        1.2 + emberRnd() * 0.8,
                        0.09,
                        -0.05,
                    );
                }
                smoke.update(dt, 0.05, 0.05);
                embers.update(dt, 0.6, -0.4);
                cameraBasis(camera, camRight, camUp);
            },
            counters() {
                return { cpuParticles: smoke.alive + embers.alive, people: walkers.length + animated.length };
            },
        };
    },
};

/** The festival ground east of the plaza. */
const BONFIRE_POS = (() => {
    const p = hexToWorld(5, 0, S);
    return v3(p.x, 0, p.z);
})();
const RIVER_Z = hexToWorld(0, RIVER_R, S).z;
