// Bundle size entry for the "3d" preset: a minimal game with one lit cube. Measured by benchmarks/run.mjs.
import {
    BrioCamera3D,
    BrioGame,
    BrioLight,
    BrioMaterial,
    BrioMesh,
    BrioObject3D,
} from "../../dist/index.js";

const game = new BrioGame({ width: 320, height: 180, container: document.body, dimension: "3d" });
game.preload(() => [BrioMesh.createBox("box"), new BrioMaterial("mat", { color: "#f80" })]);
game.load(() => [
    new BrioCamera3D("cam", { position: { x: 0, y: 2, z: 5 } }),
    new BrioLight("sun", "directional"),
    new BrioObject3D("cube", "box", "mat"),
]);
game.update(() => {});
