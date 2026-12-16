// Bundle size entry for the "2d" preset: a minimal game with one sprite. Measured by benchmarks/run.mjs.
import { BrioGame, BrioLayer, BrioObject2D, BrioSprite } from "../../dist/index.js";

const game = new BrioGame({ width: 320, height: 180, container: document.body, dimension: "2d" });
game.preload(() => [new BrioSprite("spr", "sprite.png")]);
game.load(() => {
    const layer = new BrioLayer({ name: "main", order: 1, policy: "dynamic" });
    const player = new BrioObject2D("player", "spr");
    layer.addObject(player);
    return [layer, player];
});
game.update(() => {});
