// Bundle size entry for the "hybrid" preset: one sprite over one lit cube. Measured by benchmarks/run.mjs.
import {
    BrioCamera3D,
    BrioGame,
    BrioLayer,
    BrioLight,
    BrioMaterial,
    BrioMesh,
    BrioObject2D,
    BrioObject3D,
    BrioSprite,
} from "../../dist/index.js";

const game = new BrioGame({
    width: 320,
    height: 180,
    container: document.body,
    dimension: "hybrid",
});
game.preload(() => [
    new BrioSprite("spr", "sprite.png"),
    BrioMesh.createBox("box"),
    new BrioMaterial("mat", { color: "#f80" }),
]);
game.load(() => {
    const layer = new BrioLayer({ name: "hud", order: 10, policy: "ui" });
    const icon = new BrioObject2D("icon", "spr");
    layer.addObject(icon);
    return [
        layer,
        icon,
        new BrioCamera3D("cam", { position: { x: 0, y: 2, z: 5 } }),
        new BrioLight("sun", "directional"),
        new BrioObject3D("cube", "box", "mat"),
    ];
});
game.update(() => {});
