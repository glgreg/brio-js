// @vitest-environment node
// Runs in plain Node, without jsdom: a headless game must need no DOM at all.
import { afterEach, describe, expect, it } from "vitest";
import {
    BRIO_DEVTOOLS_PROTOCOL,
    BRIO_INTROSPECTION_VERSION,
    BrioGame,
    BrioLayer,
    BrioObject2D,
    BrioObject3D,
    BrioRigidBody,
    BrioSerializer,
    type BrioDevtoolsHook,
} from "../../src/index";

function makeGame(seed: number = 7): BrioGame {
    const game = new BrioGame({ width: 320, height: 240, headless: true, seed });
    game.load(() => {
        const ball = new BrioObject2D("ball", "", 1);
        ball.transform.position = { x: 10, y: 20 };
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: 0, z: 0 } });
        ball.body.velocity.set(30, 0, 0);
        const wall = new BrioObject2D("wall", "", 1);
        wall.tag = "solid";
        return [new BrioLayer({ name: "world", order: 1 }), ball, wall];
    });
    game.update(() => {
        const ball = game.gameObjects.get("ball");
        if (ball) ball.transform.position.y += game.random.float(0, 1);
    });
    return game;
}

describe("headless BrioGame", () => {
    afterEach(() => {
        globalThis.__BRIO_DEVTOOLS_HOOK__ = undefined;
    });

    it("runs in Node without a DOM and advances only through step()", async () => {
        expect(typeof document).toBe("undefined");
        const game = makeGame();
        await game.ready();
        expect(game.headless).toBe(true);
        expect(game.isRunning).toBe(true);
        const before = game.introspect();
        expect(before.game.time).toBe(0);
        for (let i = 0; i < 60; i++) game.step(1 / 60);
        const after = game.introspect();
        expect(after.game.time).toBeCloseTo(1, 6);
        const ball = after.objects2D.find((o) => o.name === "ball");
        expect(ball?.position.x).toBeCloseTo(40, 3);
        expect(() => game.canvas).toThrow(/headless/);
        await expect(game.captureFrame()).rejects.toThrow(/headless/);
        expect(() => game.useMouse()).toThrow(/inject/);
        game.end();
    });

    it("produces identical states for the same seed and steps", async () => {
        const a = makeGame(42);
        const b = makeGame(42);
        await Promise.all([a.ready(), b.ready()]);
        for (let i = 0; i < 600; i++) {
            a.step(1 / 60);
            b.step(1 / 60);
        }
        expect(BrioSerializer.captureSnapshot(a.ecsWorld)).toEqual(
            BrioSerializer.captureSnapshot(b.ecsWorld),
        );
        expect(a.introspect().objects2D).toEqual(b.introspect().objects2D);
        a.end();
        b.end();
    });

    it("rejects a game without container unless it is headless", () => {
        expect(() => new BrioGame({ width: 10, height: 10 })).toThrow(/HTMLElement/);
    });
});

describe("game.introspect()", () => {
    it("returns versioned copies of the game state", async () => {
        const game = makeGame();
        game.state.define("score", { defaults: { points: 0, name: "p1" } });
        await game.ready();
        game.step(1 / 60);
        const info = game.introspect();
        expect(info.version).toBe(BRIO_INTROSPECTION_VERSION);
        expect(info.game).toMatchObject({
            dimension: "2d",
            width: 320,
            height: 240,
            headless: true,
        });
        expect(info.game.state).toBe("update");
        expect(info.layers.map((l) => l.name)).toEqual(["default", "world"]);
        const wall = info.objects2D.find((o) => o.name === "wall");
        expect(wall).toMatchObject({ tag: "solid", owner: "game", layer: "default" });
        const ball = info.objects2D.find((o) => o.name === "ball");
        expect(ball?.body?.velocity.x).toBe(30);
        expect(info.state.score).toEqual({ points: 0, name: "p1" });
        expect(info.ecs.activeEntities).toBe(2);
        // A copy: changing it leaves the game alone, and it survives JSON
        if (ball) ball.position.x = 9999;
        expect(game.gameObjects.get("ball")?.transform.position.x).not.toBe(9999);
        const roundTrip: unknown = JSON.parse(JSON.stringify(info));
        expect(roundTrip).toEqual(info);
        game.end();
    });

    it("describes 3D objects of a hybrid game", async () => {
        const game = new BrioGame({ width: 64, height: 64, headless: true, dimension: "3d" });
        game.load(() => {
            const cube = new BrioObject3D("cube", "mesh_cube", "mat_red");
            cube.transform.position = { x: 1, y: 2, z: 3 };
            return [cube];
        });
        await game.ready();
        const info = game.introspect();
        expect(info.game.renderBackend).toBeNull();
        expect(info.objects3D[0]).toMatchObject({
            name: "cube",
            mesh: "mesh_cube",
            material: "mat_red",
            position: { x: 1, y: 2, z: 3 },
        });
        game.end();
    });
});

describe("checkpoint handles", () => {
    it("restores any of several checkpoints", async () => {
        const game = makeGame();
        await game.ready();
        const start = game.createCheckpoint();
        for (let i = 0; i < 30; i++) game.step(1 / 60);
        const middle = game.createCheckpoint();
        const xMiddle = game.gameObjects.get("ball")?.transform.position.x;
        for (let i = 0; i < 30; i++) game.step(1 / 60);
        expect(game.restoreCheckpoint(start)).toBe(true);
        expect(game.gameObjects.get("ball")?.transform.position.x).toBeCloseTo(10, 5);
        expect(game.restoreCheckpoint(middle)).toBe(true);
        expect(game.gameObjects.get("ball")?.transform.position.x).toBeCloseTo(xMiddle ?? NaN, 5);
        // The most recent checkpoint stays the default
        game.step(1 / 60);
        expect(game.restoreCheckpoint()).toBe(true);
        expect(game.gameObjects.get("ball")?.transform.position.x).toBeCloseTo(xMiddle ?? NaN, 5);
        expect(game.restoreCheckpoint({ time: 0 })).toBe(false);
        game.end();
    });
});

describe("devtools hook", () => {
    it("announces every game to an installed hook, and survives a failing one", () => {
        const attached: BrioGame[] = [];
        const detached: BrioGame[] = [];
        const hook: BrioDevtoolsHook = {
            protocol: BRIO_DEVTOOLS_PROTOCOL,
            attach: (g) => attached.push(g),
            detach: (g) => detached.push(g),
        };
        globalThis.__BRIO_DEVTOOLS_HOOK__ = hook;
        const game = new BrioGame({ width: 8, height: 8, headless: true });
        expect(attached).toEqual([game]);
        game.end();
        expect(detached).toEqual([game]);

        globalThis.__BRIO_DEVTOOLS_HOOK__ = {
            protocol: BRIO_DEVTOOLS_PROTOCOL,
            attach: () => {
                throw new Error("broken tool");
            },
        };
        expect(() => new BrioGame({ width: 8, height: 8, headless: true })).not.toThrow();
    });
});
