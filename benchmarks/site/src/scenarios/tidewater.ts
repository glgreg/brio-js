// Tidewater: heavy shaders where a game would naturally have them. An island in open sea on a windy afternoon: a
// 400 × 400 grid of ocean with Gerstner waves (three wave evaluations per vertex for the normal) and rippled water, a
// procedural terrain shader (fbm sand, grass and rock with a tide line), 90,000 grass blades bent by wind gusts in the
// vertex shader and a sky with fbm clouds over the whole screen. Three shots put each workload in front of the camera.
import { BrioCamera3D, BrioLight, BrioMaterial, BrioMesh, BrioObject3D, BrioShader } from "../brio";
import { CameraPath, ModelLibrary, createGame, flatten, place, random, skyAssets, skyDome, v3 } from "./common";
import { GRASS_FRAGMENT, GRASS_VERTEX, TERRAIN_FRAGMENT, WATER_FRAGMENT, WATER_VERTEX } from "./shaders";
import { KAYKIT_LICENSE, type ScenarioDefinition } from "./types";

const DURATION = 30;
/** Island radius in meters and the terrain grid. */
const R = 58;
const TERRAIN_SIZE = 150;
const TERRAIN_SEGMENTS = 220;
const BLADES = 90000;
const SEA_SEGMENTS = 400;
const FILES = [
    "tree_single_A",
    "tree_single_B",
    "rock_single_A",
    "rock_single_C",
    "rock_single_E",
    "building_tower_A_blue",
    "building_home_A_red",
    "building_home_B_blue",
    "building_well_blue",
    "building_windmill_red",
    "tent",
    "barrel",
    "crate_long_A",
    "flag_red",
];
const SUN = v3(0.55, -0.38, 0.74);

// ------------------------------------------------------------------------------------------------ terrain function
const hash = (x: number, y: number): number => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
};
const noise = (x: number, y: number): number => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy);
    const b = hash(ix + 1, iy);
    const c = hash(ix, iy + 1);
    const d = hash(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
};
const fbm = (x: number, y: number): number => {
    let v = 0;
    let a = 0.5;
    for (let i = 0; i < 5; i++) {
        v += a * noise(x, y);
        x = x * 2.03 + 3.1;
        y = y * 2.03 + 1.7;
        a *= 0.5;
    }
    return v;
};
const smoothstep = (a: number, b: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};
/** Height of the island at (x, z); the sea is at 0. A lighthouse hill in the north-east, a meadow in the west. */
export function islandHeight(x: number, z: number): number {
    const d = Math.hypot(x * 0.9, z * 1.1) / R;
    const n = fbm(x * 0.025 + 10, z * 0.025 + 4);
    let h = 6.5 * (1 - smoothstep(0.15, 1.0, d + (n - 0.5) * 0.35)) - 1.6;
    h += 9 * Math.exp(-((x - 22) ** 2 + (z + 18) ** 2) / 260);
    h += (n - 0.5) * 2.2 * (1 - smoothstep(0.6, 1, d));
    return h;
}
const slopeAt = (x: number, z: number): number => {
    const e = 0.5;
    const dx = islandHeight(x + e, z) - islandHeight(x - e, z);
    const dz = islandHeight(x, z + e) - islandHeight(x, z - e);
    return Math.hypot(dx, dz) / (2 * e);
};

/** Distance from (x, z) to the segment (ax, az)-(bx, bz). */
function nearSegment(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(x - ax - dx * t, z - az - dz * t);
}

function terrainMesh(name: string): BrioMesh {
    const n = TERRAIN_SEGMENTS + 1;
    const positions = new Float32Array(n * n * 3);
    const normals = new Float32Array(n * n * 3);
    const uvs = new Float32Array(n * n * 2);
    const step = TERRAIN_SIZE / TERRAIN_SEGMENTS;
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
            const x = -TERRAIN_SIZE / 2 + i * step;
            const z = -TERRAIN_SIZE / 2 + j * step;
            const v = j * n + i;
            positions.set([x, islandHeight(x, z), z], v * 3);
            const dx = islandHeight(x + step, z) - islandHeight(x - step, z);
            const dz = islandHeight(x, z + step) - islandHeight(x, z - step);
            const l = Math.hypot(dx, 2 * step, dz);
            normals.set([-dx / l, (2 * step) / l, -dz / l], v * 3);
            uvs.set([i / TERRAIN_SEGMENTS, j / TERRAIN_SEGMENTS], v * 2);
        }
    const indices = new Uint32Array(TERRAIN_SEGMENTS * TERRAIN_SEGMENTS * 6);
    let k = 0;
    for (let j = 0; j < TERRAIN_SEGMENTS; j++)
        for (let i = 0; i < TERRAIN_SEGMENTS; i++) {
            const a = j * n + i;
            indices.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k);
            k += 6;
        }
    return new BrioMesh(name, positions, normals, uvs, indices);
}

/** One triangle per blade on grassy ground; the normal encodes (tip factor, random, 0), the uv the height along it. */
function grassMesh(name: string, seed: number): BrioMesh {
    const rnd = random(seed);
    const positions = new Float32Array(BLADES * 9);
    const normals = new Float32Array(BLADES * 9);
    const uvs = new Float32Array(BLADES * 6);
    let b = 0;
    let tries = 0;
    while (b < BLADES && tries < BLADES * 8) {
        tries++;
        const x = (rnd() * 2 - 1) * R * 1.15;
        const z = (rnd() * 2 - 1) * R * 1.15;
        const h = islandHeight(x, z);
        // Grass grows above the beach and off the steep rock; denser in the meadow
        if (h < 1.1 + rnd() * 0.6 || slopeAt(x, z) > 0.8) continue;
        if (fbm(x * 0.05, z * 0.05) < 0.36 && rnd() < 0.7) continue;
        const a = rnd() * Math.PI;
        const w = 0.07 + rnd() * 0.05;
        const tall = 0.45 + rnd() * 0.55;
        const cx = Math.cos(a) * w;
        const cz = Math.sin(a) * w;
        const r = rnd();
        positions.set([x - cx, h - 0.05, z - cz, x + cx, h - 0.05, z + cz, x + (rnd() - 0.5) * 0.15, h + tall, z + (rnd() - 0.5) * 0.15], b * 9);
        normals.set([0, r, 0, 0, r, 0, 1, r, 0], b * 9);
        uvs.set([0, 0, 1, 0, 0.5, 1], b * 6);
        b++;
    }
    const used = b;
    const indices = new Uint32Array(used * 3);
    for (let i = 0; i < used * 3; i++) indices[i] = i;
    return new BrioMesh(name, positions.slice(0, used * 9), normals.slice(0, used * 9), uvs.slice(0, used * 6), indices);
}

export const tidewater: ScenarioDefinition = {
    id: "tidewater",
    version: 1,
    title: "Tidewater",
    subtitle: "Heavy shaders",
    description:
        "An island in open sea on a windy afternoon. Every surface runs a shader a game would really use: Gerstner ocean waves on a 400 × 400 grid with rippled, fresnel-lit water, a procedural terrain shader with a moving tide line, 90,000 grass blades bent by wind gusts and an fbm cloud sky over the whole screen.",
    tags: ["Vertex shaders", "Fragment shaders", "Dense geometry", "Shadows", "Fill rate"],
    accent: "#4fc3d9",
    poster: "/posters/tidewater.jpg",
    duration: DURATION,
    warmup: 3,
    segments: [
        { name: "Open water", start: 0, detail: "Low over the waves: ocean vertex and fragment shaders fill the screen" },
        { name: "Meadow", start: 10, detail: "Through the wind-swept grass: 90,000 animated blades and the terrain shader" },
        { name: "Coastline", start: 20, detail: "Rising wide shot: everything at once, with shadows" },
    ],
    spec: {
        assets: "KayKit Medieval Hexagon (trees, rocks, buildings) on procedural terrain",
        ocean: "700 × 700 m plane, 400 × 400 quads (≈320k triangles), 4 Gerstner waves evaluated 3 times per vertex",
        terrain: "150 × 150 m heightfield, 220² quads, 5-octave fbm terrain shader",
        grass: "90,000 single-triangle blades in one draw, 2 noise fields per vertex",
        sky: "dome with 5-octave fbm clouds",
        lights: "sun with 2048² shadow map + hemisphere",
        camera: "scripted spline, 30 s",
        toneMapping: "AgX, linear fog 140–650 m",
    },
    requires: { version: "0.3.0", features: 'BrioShader hooks for the ocean, terrain, grass and sky, "standard" shading, shadow maps and tone mapping' },
    credits: [{ what: "Medieval Hexagon Pack", author: "Kay Lousberg (KayKit)", url: "https://kaylousberg.itch.io/kaykit-medieval-hexagon", license: KAYKIT_LICENSE }],

    async build(settings) {
        const game = createGame(settings, 900, 51);
        const lib = new ModelLibrary("tw", "/assets/hexagon/", FILES);
        const rnd = random(2024);

        game.preload(() => [
            ...lib.assets,
            ...skyAssets("tw", {
                top: "#2a6fd1",
                horizon: "#a9d3f2",
                ground: "#5d8fb0",
                sun: "#fff0d0",
                sunDirection: v3(-SUN.x, -SUN.y, -SUN.z),
                clouds: 1,
                fog: { color: "#b5d8f0", near: 140, far: 650, radius: 420 },
            }),
            BrioMesh.createPlane("tw_mesh_sea", 700, 700, SEA_SEGMENTS),
            new BrioShader("tw_shd_sea", { fragment: WATER_FRAGMENT, vertex: WATER_VERTEX }),
            new BrioMaterial("tw_mat_sea", {
                shading: "standard",
                color: "#2d7fa0",
                shader: "tw_shd_sea",
                parameters: { uDeep: "#073a5c", uShallow: "#1d8aa8", uFoam: "#f2fbff", uSkyTint: "#9cc8ea", uLevel: 0.42, uWaveHeight: 0.75, uWaveScale: 0.85 },
            }),
            terrainMesh("tw_mesh_terrain"),
            new BrioShader("tw_shd_terrain", { fragment: TERRAIN_FRAGMENT }),
            new BrioMaterial("tw_mat_terrain", {
                shading: "standard",
                shader: "tw_shd_terrain",
                parameters: { uSand: "#e6d3a1", uGrass: "#6ea83c", uRock: "#8c8a82", uWet: "#a08a62" },
            }),
            grassMesh("tw_mesh_grass", 99),
            new BrioShader("tw_shd_grass", { fragment: GRASS_FRAGMENT, vertex: GRASS_VERTEX }),
            new BrioMaterial("tw_mat_grass", {
                shading: "lambert",
                doubleSided: true,
                shader: "tw_shd_grass",
                parameters: { uWind: 1, uRoot: "#2f5a1c", uTip: "#9ccc55", uDry: "#d1c46a" },
            }),
        ]);

        const camera = new BrioCamera3D("tw_cam", {
            fov: 0.9,
            near: 0.2,
            far: 760,
            aspect: settings.width / settings.height,
            clearColor: "#b5d8f0",
            toneMapping: "agx",
            exposure: 1.1,
            fog: { mode: "linear", color: "#b5d8f0", near: 140, far: 650 },
        });
        const sun = new BrioLight("tw_sun", "directional", {
            color: "#fff1dc",
            intensity: 3.2,
            direction: SUN,
            castShadow: true,
            shadow: { size: 45, distance: 160, resolution: 2048, strength: 0.7, normalBias: 0.08 },
        });
        const sky = new BrioLight("tw_sky", "hemisphere", { color: "#bcd8f5", groundColor: "#56664a", intensity: 1.1 });
        const dome = skyDome("tw", 420);
        const turning: BrioObject3D[] = [];

        game.load(() => {
            const out: (BrioObject3D | BrioLight | BrioCamera3D)[] = [camera, sun, sky, dome.object];
            const add = (object: BrioObject3D): BrioObject3D => {
                out.push(object);
                return object;
            };
            const sea = add(new BrioObject3D("tw_sea", "tw_mesh_sea", "tw_mat_sea"));
            sea.castShadow = false;
            add(new BrioObject3D("tw_terrain", "tw_mesh_terrain", "tw_mat_terrain")).castShadow = false;
            const grass = add(new BrioObject3D("tw_grass", "tw_mesh_grass", "tw_mat_grass"));
            grass.castShadow = false;

            const at = (file: string, x: number, z: number, angle: number, scale: number): BrioObject3D => {
                const object = place(lib.object(file), x, islandHeight(x, z) - 0.15, z, angle, scale);
                return add(object);
            };
            // The lighthouse on the hill, a hamlet below it, a windmill in the meadow
            for (const part of flatten(place(lib.tree("building_tower_A_blue"), 22, islandHeight(22, -18) - 0.3, -18, 2.4, 6.5))) out.push(part);
            const hamlet: [string, number, number, number][] = [
                ["building_home_A_red", 4, -6, 0.4],
                ["building_home_B_blue", 11, -2, -0.5],
                ["building_home_A_red", -2, 3, 1.2],
                ["building_well_blue", 5, 1, 0],
            ];
            for (const [file, x, z, a] of hamlet) at(file, x, z, a, 6);
            const mill = place(lib.tree("building_windmill_red"), -24, islandHeight(-24, 8) - 0.1, 8, 0.9, 6);
            for (const part of flatten(mill)) {
                out.push(part);
                if (part.name.endsWith("top_fan_red")) turning.push(part);
            }
            at("tent", -8, 22, 0.5, 5);
            at("flag_red", -5, 24, 0.2, 6);
            at("barrel", 8, 0, 0, 6);
            at("crate_long_A", 9.5, 1.5, 0.6, 6);
            // Trees in clusters, rocks on the shore
            let trees = 0;
            for (let i = 0; i < 900 && trees < 110; i++) {
                const x = (rnd() * 2 - 1) * R;
                const z = (rnd() * 2 - 1) * R;
                const h = islandHeight(x, z);
                if (h < 2 || slopeAt(x, z) > 0.5 || fbm(x * 0.04 + 7, z * 0.04) < 0.5) continue;
                if (Math.hypot(x - 5, z + 1) < 13 || Math.hypot(x + 24, z - 8) < 9 || Math.hypot(x - 22, z + 18) < 7) continue;
                // Keep the meadow flight clear
                if (nearSegment(x, z, -6, 26, -30, 20) < 7 || nearSegment(x, z, -30, 20, -34, -6) < 7) continue;
                at(rnd() < 0.5 ? "tree_single_A" : "tree_single_B", x, z, rnd() * 6, 4.5 + rnd() * 2.5);
                trees++;
            }
            for (let i = 0; i < 400; i++) {
                const a = rnd() * Math.PI * 2;
                const d = R * (0.75 + rnd() * 0.3);
                const x = (Math.cos(a) * d) / 0.9;
                const z = (Math.sin(a) * d) / 1.1;
                const h = islandHeight(x, z);
                if (h < -0.4 || h > 1.4) continue;
                at(["rock_single_A", "rock_single_C", "rock_single_E"][i % 3], x, z, rnd() * 6, 6 + rnd() * 9);
            }
            return out;
        });
        await game.ready();

        const H = (x: number, z: number, above: number) => v3(x, Math.max(0.8, islandHeight(x, z)) + above, z);
        const path = new CameraPath([
            { t: 0, position: v3(150, 4.5, 120), target: v3(60, 2, 60) },
            { t: 5, position: v3(110, 3.2, 70), target: v3(40, 3, 20) },
            { t: 10, position: v3(66, 3.8, 34), target: v3(10, 4, 0) },
            { t: 13, position: H(-6, 26, 2.2), target: H(-24, 8, 4) },
            { t: 17, position: H(-30, 20, 2.4), target: H(-20, -8, 2) },
            { t: 20, position: H(-34, -6, 3.5), target: H(10, -10, 4) },
            { t: 25, position: v3(-60, 34, -70), target: v3(5, 2, -5) },
            { t: 30, position: v3(-10, 62, -130), target: v3(0, 0, 0) },
        ]);

        return {
            game,
            update(time) {
                const t = Math.max(0, time);
                path.apply(camera, t);
                dome.follow(camera);
                for (const fan of turning) fan.transform.rotation.z = t * 1.4;
            },
        };
    },
};
