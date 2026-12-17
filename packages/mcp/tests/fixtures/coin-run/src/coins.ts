import { BrioCollision, BrioObject2D, type BrioGame } from "@brio-js/core";

export const COIN_COUNT = 8;
const COIN_SIZE = 12;
const SPACING = 60;
const FIRST_X = 80;
const STEP_HEIGHT = 30;

/** Places coin `index` along the run, jittered and raised by `game.random`, so a seed gives one layout. */
export function placeCoin(game: BrioGame, index: number, floorY: number): BrioObject2D {
    const coin = new BrioObject2D(`coin_${index}`, "", 1);
    coin.tag = "coin";
    coin.transform.size = { x: COIN_SIZE, y: COIN_SIZE };
    const jitter = game.random.int(-20, 20);
    const level = game.random.int(0, 3);
    coin.transform.position = {
        x: FIRST_X + index * SPACING + jitter,
        y: floorY - COIN_SIZE - level * STEP_HEIGHT,
    };
    BrioCollision.addRectangle({
        object: coin,
        colliderType: "trigger",
        pos: { x: 0, y: 0 },
        size: { x: COIN_SIZE, y: COIN_SIZE },
    });
    return coin;
}

/** Points of a coin: raised coins are worth more. */
export function coinValue(coin: BrioObject2D, floorY: number): number {
    return coin.transform.position.y < floorY - COIN_SIZE ? 25 : 10;
}
