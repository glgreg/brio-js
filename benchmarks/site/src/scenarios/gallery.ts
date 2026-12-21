// Development aid (not listed in the suite): a row of tiles to check orientations.
import { BrioCamera3D, BrioLight, type BrioObject3D } from "../brio";
import { ModelLibrary, createGame, hexToWorld, place } from "./common";
import type { ScenarioDefinition } from "./types";

const FILES = ["A","B","C","D","E","F","G","H","I","J","K","L","M"].map((l) => `hex_road_${l}`).concat(["hex_river_crossing_A", "hex_river_crossing_B", "hex_river_B", "hex_river_C", "hex_river_D"]);

export const gallery: ScenarioDefinition = {
    id: "gallery",
    version: 1,
    title: "Gallery",
    subtitle: "",
    description: "",
    tags: [],
    accent: "#fff",
    poster: "",
    duration: 2,
    warmup: 0.5,
    segments: [{ name: "All", start: 0 }],
    spec: {},
    requires: { version: "0.3.0", features: '"standard" shading, shadow maps and tone mapping' },
    credits: [],
    async build(settings) {
        const game = createGame(settings, 200);
        const lib = new ModelLibrary("hx", "/assets/hexagon/", FILES);
        game.preload(() => lib.assets);
        const camera = new BrioCamera3D("cam", { position: { x: 17, y: 30, z: 0.1 }, target: { x: 17, y: 0, z: 0 }, fov: 0.9, aspect: settings.width / settings.height, clearColor: "#8fb8d8" });
        game.load(() => {
            const out: (BrioCamera3D | BrioLight | BrioObject3D)[] = [camera, new BrioLight("sun", "directional", { intensity: 2.5 }), new BrioLight("sky", "hemisphere", { intensity: 0.7 })];
            FILES.forEach((f, i) => {
                const p = hexToWorld(i, 0, 1);
                out.push(place(lib.object(f), p.x, 0, p.z));
            });
            return out;
        });
        await game.ready();
        return { game, update() {} };
    },
};
