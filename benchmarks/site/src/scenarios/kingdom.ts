// Kingdom: many objects. A hexagon continent of 2,791 tiles and about 3,500 buildings, forests and props, all
// individual draws (BrioJS has no instancing yet, package R-08). Stresses scene traversal, frustum culling, draw call
// submission and the shadow pass, the "lots of objects" case of engine benchmarks (Godot's culling and
// lights_and_meshes scenes, Unity's draw call tests).
import { BrioCamera3D, BrioLight, BrioMaterial, BrioMesh, BrioObject3D, BrioShader } from "../brio";
import { CameraPath, ModelLibrary, createGame, hexDistance, hexRange, hexToWorld, place, random, skyAssets, skyDome, v3 } from "./common";
import { WATER_FRAGMENT, WATER_VERTEX } from "./shaders";
import { KAYKIT_LICENSE, type ScenarioDefinition } from "./types";

const S = 3;
const RADIUS = 30;

const GROUND = ["hex_grass", "hex_road_A", "hex_road_L"];
const DECOR = [
    "building_home_A_blue", "building_home_B_red", "building_home_A_red", "building_home_B_blue", "building_tavern_blue",
    "building_church_red", "building_market_blue", "building_blacksmith_red", "building_windmill_red", "building_well_blue",
    "building_barracks_blue", "building_tower_A_blue", "building_castle_blue", "building_lumbermill_red", "building_mine_red",
    "building_grain", "trees_A_large", "trees_B_large", "trees_A_medium", "trees_B_medium", "tree_single_A", "tree_single_B",
    "mountain_A_grass_trees", "mountain_B_grass_trees", "mountain_C_grass", "hills_A_trees", "hills_B_trees", "hills_C_trees",
    "rock_single_A", "rock_single_C", "rock_single_E", "barrel", "crate_A_big", "sack", "tent", "flag_red", "flag_blue",
    "resource_lumber", "wheelbarrow", "cloud_big", "cloud_small",
];

export const kingdom: ScenarioDefinition = {
    id: "kingdom",
    version: 1,
    title: "Kingdom",
    subtitle: "Thousands of objects",
    description:
        "A whole continent of 2,791 hexagon tiles with towns, castles, farms, forests and mountain ranges: about 6,500 separate objects drawn one by one. The camera starts with everything in view, dives to treetop height where culling removes most of the map, then pulls back to the horizon.",
    tags: ["Draw calls", "Culling", "CPU submission", "Shadows"],
    accent: "#7cc4a0",
    poster: "/posters/kingdom.jpg",
    duration: 36,
    warmup: 3,
    segments: [
        { name: "Whole continent", start: 0, detail: "Every object in view: the draw-call ceiling" },
        { name: "Treetop flight", start: 12, detail: "Low altitude: frustum culling removes most objects" },
        { name: "Horizon", start: 24, detail: "Long view to the horizon: many small, distant objects" },
    ],
    spec: {
        assets: "KayKit Medieval Hexagon",
        tiles: "hexagon map, radius 30 (2,791 tiles), 6 m per tile",
        objects: "≈6,500 static objects, one draw call each, one shared material and texture",
        lights: "1 directional sun with 2048² shadow map (box ±60 m) + hemisphere",
        camera: "scripted spline, 36 s",
    },
    requires: { version: "0.3.0", features: '"standard" shading, shadow maps, a BrioShader sky and tone mapping' },
    credits: [{ what: "Medieval Hexagon Pack", author: "Kay Lousberg (KayKit)", url: "https://kaylousberg.itch.io/kaykit-medieval-hexagon", license: KAYKIT_LICENSE }],

    async build(settings) {
        const game = createGame(settings, 9000, 5);
        const lib = new ModelLibrary("kg", "/assets/hexagon/", [...GROUND, ...DECOR]);
        const rnd = random(777);
        game.preload(() => [
            ...lib.assets,
            ...skyAssets("k", { top: "#1d58c2", horizon: "#86bbeb", ground: "#7fb4d6", sun: "#fff1d6", sunDirection: v3(0.5, 0.6, 0.4), clouds: 0.7, fog: { color: "#93c2ea", near: 260, far: 900, radius: 400 } }),
            BrioMesh.createPlane("k_mesh_sea", 1700, 1700, 140),
            new BrioShader("k_shd_sea", { fragment: WATER_FRAGMENT, vertex: WATER_VERTEX }),
            new BrioMaterial("k_mat_sea", {
                shading: "standard",
                color: "#2d7fa0",
                shader: "k_shd_sea",
                parameters: { uDeep: "#1a4f73", uShallow: "#46a8c4", uFoam: "#eef8fa", uSkyTint: "#bfe0f5", uLevel: -0.55, uWaveHeight: 0.3, uWaveScale: 0.8 },
            }),
        ]);
        const camera = new BrioCamera3D("k_cam", {
            fov: 0.95,
            near: 0.5,
            far: 1000,
            aspect: settings.width / settings.height,
            clearColor: "#cfe3f2",
            toneMapping: "agx",
            exposure: 1.12,
            fog: { mode: "linear", color: "#93c2ea", near: 260, far: 900 },
        });
        const sun = new BrioLight("k_sun", "directional", {
            color: "#fff1d6",
            intensity: 3.2,
            direction: v3(-0.5, -0.6, -0.4),
            castShadow: true,
            shadow: { size: 60, distance: 200, resolution: 2048, strength: 0.7, normalBias: 0.08 },
        });
        const sky = new BrioLight("k_sky", "hemisphere", { color: "#cfe0ff", groundColor: "#4a5a40", intensity: 1.0 });
        const dome = skyDome("k", 400);

        game.load(() => {
            const out: (BrioObject3D | BrioLight | BrioCamera3D)[] = [camera, sun, sky, dome.object];
            const towns: [number, number][] = [];
            for (let i = 0; i < 26; i++) {
                const a = rnd() * Math.PI * 2;
                const d = 4 + rnd() * (RADIUS - 8);
                towns.push([Math.round(Math.cos(a) * d), Math.round(Math.sin(a) * d)]);
            }
            const town = (q: number, r: number): number => {
                let best = 99;
                for (const [tq, tr] of towns) best = Math.min(best, hexDistance(q - tq, r - tr));
                return best;
            };
            const buildings = DECOR.slice(0, 16);
            const forest = ["trees_A_large", "trees_B_large", "trees_A_medium", "trees_B_medium"];
            const mountains = ["mountain_A_grass_trees", "mountain_B_grass_trees", "mountain_C_grass", "hills_A_trees", "hills_B_trees", "hills_C_trees"];
            const props = ["barrel", "crate_A_big", "sack", "tent", "flag_red", "flag_blue", "resource_lumber", "wheelbarrow"];
            for (const [q, r] of hexRange(RADIUS)) {
                const p = hexToWorld(q, r, S);
                const tile = lib.object(r === 0 || q === 0 ? (q === 0 && r === 0 ? "hex_road_L" : "hex_road_A") : "hex_grass");
                place(tile, p.x, 0, p.z, r === 0 ? 0 : q === 0 ? -Math.PI / 3 : 0, S);
                tile.castShadow = false;
                out.push(tile);
                if (r === 0 || q === 0) continue;
                const angle = Math.floor(rnd() * 6) * (Math.PI / 3);
                const n = (Math.sin(q * 0.31 + r * 0.17) + Math.sin(q * 0.11 - r * 0.29 + 2)) * 0.5;
                const near = town(q, r);
                if (near <= 1) {
                    out.push(place(lib.object(buildings[Math.floor(rnd() * buildings.length)]), p.x, 0, p.z, angle, S));
                    for (let k = 0; k < 2; k++) out.push(place(lib.object(props[Math.floor(rnd() * props.length)]), p.x + (rnd() - 0.5) * 4.5, 0, p.z + (rnd() - 0.5) * 4.5, rnd() * 6, S));
                } else if (n > 0.55) {
                    out.push(place(lib.object(mountains[Math.floor(rnd() * mountains.length)]), p.x, 0, p.z, angle, S));
                } else if (n > -0.1) {
                    out.push(place(lib.object(forest[Math.floor(rnd() * forest.length)]), p.x, 0, p.z, angle, S));
                } else if (rnd() < 0.5) {
                    out.push(place(lib.object(rnd() < 0.5 ? "tree_single_A" : "tree_single_B"), p.x + (rnd() - 0.5) * 3, 0, p.z + (rnd() - 0.5) * 3, rnd() * 6, S));
                    out.push(place(lib.object("rock_single_" + "ACE"[Math.floor(rnd() * 3)]), p.x + (rnd() - 0.5) * 4, 0, p.z + (rnd() - 0.5) * 4, rnd() * 6, S));
                }
            }
            for (let i = 0; i < 40; i++) {
                const cloud = place(lib.object(i % 2 ? "cloud_big" : "cloud_small"), -300 + rnd() * 600, 45 + rnd() * 25, -300 + rnd() * 600, rnd() * 6, S * (1.5 + rnd() * 1.5));
                cloud.castShadow = false;
                out.push(cloud);
            }
            const sea = new BrioObject3D("k_sea", "k_mesh_sea", "k_mat_sea");
            sea.transform.position.y = -0.55;
            sea.castShadow = false;
            out.push(sea);
            return out;
        });
        await game.ready();

        const path = new CameraPath([
            { t: 0, position: v3(-150, 150, 190), target: v3(0, 0, 0) },
            { t: 6, position: v3(40, 170, 210), target: v3(0, 0, 0) },
            { t: 11, position: v3(110, 90, 120), target: v3(0, 0, 0) },
            { t: 15, position: v3(60, 16, 40), target: v3(20, 4, -10) },
            { t: 19, position: v3(0, 12, -20), target: v3(-30, 4, -50) },
            { t: 23, position: v3(-60, 18, -60), target: v3(-90, 5, -40) },
            { t: 28, position: v3(-120, 30, -10), target: v3(0, 5, 60) },
            { t: 32, position: v3(-150, 24, 70), target: v3(80, 0, 10) },
            { t: 36, position: v3(-190, 36, 130), target: v3(60, 0, -40) },
        ]);
        return {
            game,
            update(time) {
                path.apply(camera, Math.max(0, time));
                dome.follow(camera);
            },
        };
    },
};
