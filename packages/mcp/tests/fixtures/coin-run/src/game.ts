// Coin Run: a small 2D platformer used as the test fixture of @brio-js/mcp (original design).
// Run right, jump over the slime, collect coins. Coins on the ground are worth 10 points, raised coins 25.
import {
    BrioCollision,
    BrioGame,
    BrioLayer,
    BrioObject2D,
    type BrioGameConfig,
} from "@brio-js/core";
import { COIN_COUNT, coinValue, placeCoin } from "./coins";

export const WIDTH = 640;
export const HEIGHT = 360;
export const FLOOR_Y = 300;
const GRAVITY = 900;
const RUN_SPEED = 150;
const JUMP_SPEED = 420;
const SLIME_MIN_X = 320;
const SLIME_MAX_X = 520;
const SLIME_SPEED = 70;
const KNOCKBACK = 30;
const INVULNERABLE_SECONDS = 1;

export function createGame(options: Partial<BrioGameConfig> = {}): BrioGame {
    const game = new BrioGame({ width: WIDTH, height: HEIGHT, fixedTimestep: 1 / 60, ...options });
    game.useKeyboard();
    game.input
        .bind("left", "ArrowLeft", "a")
        .bind("right", "ArrowRight", "d")
        .bind("jump", " ", "ArrowUp");

    const hud = game.state.define("hud", { defaults: { score: 0, coins: 0, lives: 3, hits: 0 } });

    let velocityY = 0;
    let onGround = true;
    let slimeDirection = 1;
    let invulnerable = 0;
    let player: BrioObject2D | undefined;
    let slime: BrioObject2D | undefined;

    game.load(() => {
        const world = new BrioLayer({ name: "world", order: 1 });

        player = new BrioObject2D("player", "", 1);
        player.tag = "player";
        player.transform.size = { x: 24, y: 32 };
        player.transform.position = { x: 40, y: FLOOR_Y - 32 };
        BrioCollision.addRectangle({
            object: player,
            colliderType: "trigger",
            pos: { x: 0, y: 0 },
            size: { x: 24, y: 32 },
        });

        slime = new BrioObject2D("slime", "", 1);
        slime.tag = "enemy";
        slime.transform.size = { x: 28, y: 20 };
        slime.transform.position = { x: SLIME_MIN_X, y: FLOOR_Y - 20 };
        BrioCollision.addRectangle({
            object: slime,
            colliderType: "trigger",
            pos: { x: 4, y: 4 },
            size: { x: 20, y: 16 },
        });

        const coins: BrioObject2D[] = [];
        for (let i = 0; i < COIN_COUNT; i++) coins.push(placeCoin(game, i, FLOOR_Y));

        player.onCollisionEnter((other) => {
            if (other.tag === "coin") {
                hud.set("coins", hud.get("coins") + 1);
                hud.set("score", hud.get("score") + coinValue(other, FLOOR_Y));
                game.destroy(other);
            } else if (other.tag === "enemy" && invulnerable <= 0 && player) {
                hud.set("lives", Math.max(0, hud.get("lives") - 1));
                hud.set("hits", hud.get("hits") + 1);
                invulnerable = INVULNERABLE_SECONDS;
                velocityY = -260;
                onGround = false;
                player.transform.position.x = Math.max(0, player.transform.position.x - KNOCKBACK);
            }
        });

        return [world, player, slime, ...coins];
    });

    game.fixedUpdate((_updater, dt) => {
        if (!player || !slime) return;
        const p = player.transform.position;
        if (hud.get("lives") > 0) {
            const direction = game.input.axis("left", "right");
            p.x = Math.min(WIDTH - 24, Math.max(0, p.x + direction * RUN_SPEED * dt));
            if (onGround && game.input.isDown("jump")) {
                velocityY = -JUMP_SPEED;
                onGround = false;
            }
        }
        velocityY += GRAVITY * dt;
        p.y += velocityY * dt;
        if (p.y >= FLOOR_Y - 32) {
            p.y = FLOOR_Y - 32;
            velocityY = 0;
            onGround = true;
        }

        const s = slime.transform.position;
        s.x += slimeDirection * SLIME_SPEED * dt;
        if (s.x >= SLIME_MAX_X) {
            s.x = SLIME_MAX_X;
            slimeDirection = -1;
        } else if (s.x <= SLIME_MIN_X) {
            s.x = SLIME_MIN_X;
            slimeDirection = 1;
        }
    });

    game.update((_updater, dt) => {
        if (invulnerable > 0) invulnerable = Math.max(0, invulnerable - dt);
    });

    return game;
}
