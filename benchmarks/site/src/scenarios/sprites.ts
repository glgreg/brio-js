// Sprite Storm: the 2D renderer under a growing load, the classic "bunnymark" test every 2D engine publishes (Pixi,
// Phaser, Godot, Unity and others). Bouncing sprites with gravity are added in steps; each segment holds one count,
// so the results read as frames per second at 1,000, 5,000, 10,000, 20,000 and 30,000 sprites. Everything is seeded,
// so every run moves the same sprites the same way.
import { BrioGame, BrioObject2D, BrioSprite } from "../brio";
import { random } from "./common";
import type { ScenarioDefinition } from "./types";

const STEP = 6;
const COUNTS = [1000, 5000, 10000, 20000, 30000];
const KINDS = ["gem", "alien", "gear", "grass"] as const;
const BASE = 720;

export const sprites: ScenarioDefinition = {
    id: "sprites",
    version: 1,
    title: "Sprite Storm",
    subtitle: "2D sprites",
    description:
        "The 2D renderer under a growing load: bouncing, spinning sprites with gravity, added in five steps from 1,000 to 30,000, over a full-screen background. The same test every 2D engine publishes, so the count each device holds at 60 fps compares directly.",
    tags: ["2D", "Sprites", "Draw calls", "Game logic"],
    accent: "#9d7bff",
    poster: "/posters/sprites.jpg",
    duration: STEP * COUNTS.length,
    warmup: 2,
    segments: COUNTS.map((count, i) => ({
        name: `${count.toLocaleString("en-US")} sprites`,
        start: i * STEP,
        detail: i === 0 ? "Bouncing 2D sprites with gravity, a quarter of them spinning" : `+ ${(count - COUNTS[i - 1]).toLocaleString("en-US")} sprites`,
    })),
    spec: {
        assets: "Kenney Starter Kit Match-3 sprites (128 px tiles drawn at 44 px on a 720 px tall screen)",
        sprites: COUNTS.join(" / ") + " (6 s each)",
        motion: "x velocity ±250 px/s, gravity 1800 px/s², floor bounce 0.85 with a seeded kick, a quarter rotate",
        background: "1 full-screen image",
        dimension: "BrioJS 2D (BrioObject2D + BrioSprite)",
    },
    requires: { version: "0.1.0", features: "2D sprites on layers and game.step(), in every release" },
    credits: [{ what: "Starter Kit Match-3 sprites", author: "Kenney", url: "https://github.com/KenneyNL/Starter-Kit-Match-3", license: "CC0 1.0" }],

    async build(settings) {
        const max = COUNTS[COUNTS.length - 1];
        const game = new BrioGame({
            width: settings.width,
            height: settings.height,
            container: settings.container,
            dimension: "2d",
            pixelRatio: settings.pixelRatio,
            maxEntities: max + 16,
            pauseWhenHidden: false,
            seed: 61,
        });
        game.background.color = "#c9b8f2";
        const k = settings.height / BASE;
        const size = 44 * k;
        const width = settings.width;
        const height = settings.height;

        game.preload(() => [
            new BrioSprite("ss_background", "/assets/sprites/background.png"),
            ...KINDS.map((kind) => new BrioSprite(`ss_${kind}`, `/assets/sprites/${kind}.png`)),
        ]);

        const rnd = random(8080);
        const n = max;
        const x = new Float32Array(n);
        const y = new Float32Array(n);
        const vx = new Float32Array(n);
        const vy = new Float32Array(n);
        const spin = new Float32Array(n);
        const objects: BrioObject2D[] = [];
        const transforms: BrioObject2D["transform"][] = [];

        game.load(() => {
            const background = new BrioObject2D("ss_bg", "ss_background", 0);
            background.transform.size = { x: width, y: height };
            const out: BrioObject2D[] = [background];
            for (let i = 0; i < n; i++) {
                const kind = KINDS[i % KINDS.length];
                const object = new BrioObject2D(`ss_${i}`, `ss_${kind}`, 1);
                object.transform.size = { x: size, y: size };
                object.transform.pivot = { x: 0.5, y: 0.5 };
                object.transform.visibility = false;
                spin[i] = kind === "gear" ? (rnd() - 0.5) * 8 : 0;
                objects.push(object);
                transforms.push(object.transform);
                out.push(object);
            }
            return out;
        });
        await game.ready();

        let active = 0;
        const activate = (count: number): void => {
            for (let i = active; i < count; i++) {
                // Sprites pour in from the top-left corner, as in the original test
                x[i] = rnd() * 40 * k;
                y[i] = rnd() * 40 * k;
                vx[i] = (rnd() * 250 + 30) * k;
                vy[i] = (rnd() * 200 - 100) * k;
                transforms[i].visibility = true;
            }
            active = count;
        };
        const gravity = 1800 * k;
        const floor = height - size;
        const right = width - size;
        const kick = random(99);

        return {
            game,
            update(time, dt) {
                const segment = Math.min(COUNTS.length - 1, Math.floor(Math.max(0, time) / STEP));
                if (active < COUNTS[segment]) activate(COUNTS[segment]);
                for (let i = 0; i < active; i++) {
                    let px = x[i] + vx[i] * dt;
                    let py = y[i] + vy[i] * dt;
                    vy[i] += gravity * dt;
                    if (px > right) {
                        vx[i] = -vx[i];
                        px = right;
                    } else if (px < 0) {
                        vx[i] = -vx[i];
                        px = 0;
                    }
                    if (py > floor) {
                        vy[i] = -vy[i] * 0.85;
                        py = floor;
                        if (kick() > 0.5) vy[i] -= kick() * 360 * k;
                    } else if (py < 0) {
                        vy[i] = 0;
                        py = 0;
                    }
                    x[i] = px;
                    y[i] = py;
                    const p = transforms[i].position;
                    p.x = px;
                    p.y = py;
                    if (spin[i] !== 0) transforms[i].rotation = time * spin[i];
                }
            },
            counters() {
                return { sprites: active };
            },
        };
    },
};
