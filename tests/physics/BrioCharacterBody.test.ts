import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioCollision } from "../../src/math/BrioCollision";
import { BrioCharacterBody2D, BrioCharacterBody3D } from "../../src/physics/BrioCharacterBody";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";

let container: HTMLDivElement;
const DT = 1 / 60;

function game2D() {
    return new BrioGame({ width: 200, height: 200, container, dimension: "2d" });
}

function game3D() {
    return new BrioGame({ width: 200, height: 200, container, dimension: "3d" });
}

function rect(name: string, x: number, y: number, w: number, h: number, oneWay = false) {
    const object = new BrioObject2D(name);
    BrioCollision.addRectangle({
        object,
        colliderType: "solid",
        pos: { x: 0, y: 0 },
        size: { x: w, y: h },
    });
    if (oneWay) must(object.collision).oneWay = true;
    object.transform.position = { x, y };
    return object;
}

function circle(name: string, cx: number, cy: number, r: number) {
    const object = new BrioObject2D(name);
    BrioCollision.addCircle({ object, colliderType: "solid", pos: { x: 0, y: 0 }, size: r * 2 });
    object.transform.position = { x: cx - r, y: cy - r };
    return object;
}

function box3D(name: string, x: number, y: number, z: number, sx: number, sy: number, sz: number) {
    const object = new BrioObject3D(name);
    object.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: sx, y: sy, z: sz });
    object.transform.position = { x, y, z };
    return object;
}

function sphere3D(name: string, cx: number, cy: number, cz: number, r: number) {
    const object = new BrioObject3D(name);
    object.addCollider3D("sphere", "solid", { x: 0, y: 0, z: 0 }, { x: 2 * r, y: 2 * r, z: 2 * r });
    object.transform.position = { x: cx - r, y: cy - r, z: cz - r };
    return object;
}

/** A 10 x 20 player standing with its feet at `feet` (y grows down). */
function player(game: BrioGame, x: number, feet: number) {
    return game.addObject(rect("obj_player", x, feet - 20, 10, 20));
}

/** Runs `steps` fixed steps with a constant gravity, setting the horizontal speed each step as input would. */
function fall(body: BrioCharacterBody2D, steps: number, vx?: number, gravity = 900) {
    for (let i = 0; i < steps; i++) {
        if (vx !== undefined) body.velocity.x = vx;
        body.velocity.y += gravity * DT;
        body.moveAndSlide(DT);
    }
}

describe("BrioCharacterBody2D (P-03)", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        container = document.createElement("div");
    });

    it("lands on a floor and stops falling", () => {
        const game = game2D();
        const floor = game.addObject(rect("obj_floor", -500, 100, 1000, 20));
        const hero = player(game, 0, 40);
        const body = new BrioCharacterBody2D(hero, game.physics);
        fall(body, 60);
        expect(body.isOnFloor).toBe(true);
        expect(body.floorObject).toBe(floor);
        expect(body.floorNormal).toEqual({ x: 0, y: -1 });
        expect(hero.transform.position.y + 20).toBeCloseTo(100 - 0.01, 3);
        // Gravity of the last step is taken away by the floor
        expect(body.velocity.y).toBe(0);
        expect(body.contactTotal).toBeGreaterThan(0);
        expect(body.contactAt(0).kind).toBe("floor");
        expect(body.contacts[0].object).toBe(floor);
    });

    it("stops at walls and ceilings, keeping the motion along them", () => {
        const game = game2D();
        game.addObject(rect("obj_floor", -500, 100, 1000, 20));
        game.addObject(rect("obj_wall", 50, -500, 20, 1000));
        game.addObject(rect("obj_ceiling", -500, 40, 1000, 10));
        const hero = player(game, 0, 99);
        const body = new BrioCharacterBody2D(hero, game.physics);
        fall(body, 6, 600);
        expect(body.isOnWall).toBe(true);
        expect(body.isOnFloor).toBe(true);
        expect(body.wallNormal).toEqual({ x: -1, y: 0 });
        expect(hero.transform.position.x + 10).toBeCloseTo(50 - 0.01, 3);
        expect(body.velocity.x).toBe(0);

        body.velocity.x = 0;
        body.velocity.y = -1200;
        body.moveAndSlide(DT);
        body.moveAndSlide(DT);
        expect(body.isOnCeiling).toBe(true);
        expect(body.ceilingNormal).toEqual({ x: 0, y: 1 });
        expect(hero.transform.position.y).toBeCloseTo(50 + 0.01, 3);
        expect(body.velocity.y).toBe(0);
    });

    it("slides along a floor when moving into it at an angle", () => {
        const game = game2D();
        game.addObject(rect("obj_floor", -500, 100, 1000, 20));
        const hero = player(game, 0, 99.99);
        const body = new BrioCharacterBody2D(hero, game.physics);
        body.velocity.x = 120;
        body.velocity.y = 120;
        body.moveAndSlide(DT);
        expect(hero.transform.position.x).toBeCloseTo(2, 3);
        expect(body.isOnFloor).toBe(true);
        expect(body.velocity).toEqual({ x: 120, y: 0 });
    });

    it("does not tunnel through a thin wall at any speed", () => {
        const game = game2D();
        game.addObject(rect("obj_thin", 100, -500, 1, 1000));
        const hero = player(game, 0, 50);
        const body = new BrioCharacterBody2D(hero, game.physics);
        body.velocity.x = 1_000_000;
        body.moveAndSlide(DT);
        expect(hero.transform.position.x + 10).toBeLessThanOrEqual(100);
        expect(body.isOnWall).toBe(true);
    });

    it("tells floors from walls on a curved surface by maxSlope", () => {
        const surface = (maxSlope: number) => {
            const game = game2D();
            game.addObject(circle("obj_hill", 0, 200, 100));
            // A ball of radius 5 dropping onto the hill where its normal is 30 degrees from up
            const ball = game.addObject(circle("obj_ball", 105 * Math.sin(Math.PI / 6), 50, 5));
            const body = new BrioCharacterBody2D(ball, game.physics, { maxSlope });
            body.velocity.y = 6000;
            body.moveAndSlide(DT);
            return body;
        };
        const gentle = surface(45);
        expect(gentle.isOnFloor).toBe(true);
        expect(gentle.floorNormal.x).toBeCloseTo(0.5, 3);
        expect(gentle.floorNormal.y).toBeCloseTo(-Math.sqrt(3) / 2, 3);
        const steep = surface(20);
        expect(steep.isOnFloor).toBe(false);
        expect(steep.isOnWall).toBe(true);
    });

    it("climbs a ledge up to stepHeight and is blocked by a taller one", () => {
        const climb = (stepHeight: number) => {
            const game = game2D();
            game.addObject(rect("obj_floor", -500, 100, 1000, 20));
            game.addObject(rect("obj_step", 20, 95, 100, 5));
            const hero = player(game, 0, 99.99);
            const body = new BrioCharacterBody2D(hero, game.physics, { stepHeight });
            fall(body, 1);
            fall(body, 10, 300);
            return { hero, body };
        };
        const { hero, body } = climb(6);
        expect(body.isOnFloor).toBe(true);
        expect(hero.transform.position.y + 20).toBeCloseTo(95, 1);
        expect(hero.transform.position.x).toBeGreaterThan(20);

        const blocked = climb(4);
        expect(blocked.hero.transform.position.x + 10).toBeCloseTo(20 - 0.01, 3);
        expect(blocked.body.isOnWall).toBe(true);
    });

    it("keeps to the floor down a small step and leaves it off a ledge", () => {
        const walk = (drop: number) => {
            const game = game2D();
            game.addObject(rect("obj_high", -500, 100, 520, 20));
            game.addObject(rect("obj_low", 20, 100 + drop, 500, 20));
            const hero = player(game, 0, 99.99);
            const body = new BrioCharacterBody2D(hero, game.physics, { floorSnap: 3 });
            fall(body, 1);
            body.velocity.x = 300;
            // No gravity: only the snap brings the character down
            for (let i = 0; i < 10; i++) body.moveAndSlide(DT);
            return { hero, body };
        };
        const small = walk(2);
        expect(small.body.isOnFloor).toBe(true);
        expect(small.hero.transform.position.y + 20).toBeCloseTo(102 - 0.01, 3);
        const ledge = walk(10);
        expect(ledge.body.isOnFloor).toBe(false);
    });

    it("passes up and sideways through a one-way platform and lands on its top", () => {
        const game = game2D();
        game.addObject(rect("obj_floor", -500, 100, 1000, 20));
        const ledge = game.addObject(rect("obj_ledge", -50, 60, 100, 5, true));
        const hero = player(game, 60, 99.99);
        const body = new BrioCharacterBody2D(hero, game.physics);
        fall(body, 1);
        // Sideways, under it
        body.velocity.x = -600;
        body.moveAndSlide(DT);
        body.moveAndSlide(DT);
        body.moveAndSlide(DT);
        expect(hero.transform.position.x).toBeCloseTo(30, 3);
        // Up through it, then down onto it
        body.velocity.x = 0;
        body.velocity.y = -600;
        fall(body, 120);
        expect(body.isOnFloor).toBe(true);
        expect(body.floorObject).toBe(ledge);
        expect(must(BrioObject2D.clone(ledge, "obj_ledge_copy").collision).oneWay).toBe(true);
        expect(hero.transform.position.y + 20).toBeCloseTo(60 - 0.01, 3);
    });

    it("rides a moving floor and reports its velocity", () => {
        const game = game2D();
        const lift = game.addObject(rect("obj_lift", -50, 100, 100, 10));
        const hero = player(game, 0, 99.99);
        const body = new BrioCharacterBody2D(hero, game.physics);
        fall(body, 1);
        expect(body.floorObject).toBe(lift);
        for (let i = 0; i < 5; i++) {
            lift.transform.position.x += 2;
            lift.transform.position.y -= 1;
            fall(body, 1);
        }
        expect(hero.transform.position.x).toBeCloseTo(10, 3);
        expect(hero.transform.position.y + 20).toBeCloseTo(95 - 0.01, 3);
        expect(body.platformVelocity.x).toBeCloseTo(2 / DT, 3);
        expect(body.platformVelocity.y).toBeCloseTo(-1 / DT, 3);
        expect(body.isOnFloor).toBe(true);
    });

    it("pushes itself out of a collider it starts inside", () => {
        const game = game2D();
        game.addObject(rect("obj_floor", -500, 100, 1000, 20));
        const hero = player(game, 0, 104);
        const body = new BrioCharacterBody2D(hero, game.physics);
        fall(body, 1);
        expect(hero.transform.position.y + 20).toBeLessThanOrEqual(100);
        expect(body.isOnFloor).toBe(true);
    });

    it("ignores triggers and colliders outside its groups, and checks its arguments", () => {
        const game = game2D();
        const water = new BrioObject2D("obj_water");
        BrioCollision.addRectangle({
            object: water,
            colliderType: "trigger",
            pos: { x: 0, y: 0 },
            size: { x: 1000, y: 20 },
        });
        water.transform.position = { x: -500, y: 60 };
        game.addObject(water);
        const glass = game.addObject(rect("obj_glass", -500, 80, 1000, 5));
        must(glass.collision).groups = 2;
        game.addObject(rect("obj_floor", -500, 100, 1000, 20));
        const hero = player(game, 0, 40);
        const body = new BrioCharacterBody2D(hero, game.physics, { groups: 1 });
        fall(body, 60);
        expect(hero.transform.position.y + 20).toBeCloseTo(100 - 0.01, 3);
        expect(() => body.contactAt(5)).toThrow(RangeError);
        expect(() => new BrioCharacterBody2D(hero, game.physics, { up: { x: 0, y: 0 } })).toThrow();
        // dt of zero changes nothing
        const y = hero.transform.position.y;
        body.velocity.y = 100;
        body.moveAndSlide(0);
        expect(hero.transform.position.y).toBe(y);
    });
});

describe("BrioCharacterBody3D (P-03)", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        container = document.createElement("div");
    });

    it("lands a box on a floor, slides along a wall and climbs a step", () => {
        const game = game3D();
        game.addObject(box3D("obj_floor", -50, -1, -50, 100, 1, 100));
        game.addObject(box3D("obj_wall", 3, 0, -50, 1, 10, 100));
        game.addObject(box3D("obj_step", -5, 0, -3, 10, 0.2, 1));
        const hero = game.addObject(box3D("obj_hero", 0, 2, 0, 0.5, 1.8, 0.5));
        const body = new BrioCharacterBody3D(hero, game.physics, { stepHeight: 0.3 });
        for (let i = 0; i < 60; i++) {
            body.velocity.y -= 20 * DT;
            body.moveAndSlide(DT);
        }
        expect(body.isOnFloor).toBe(true);
        expect(body.floorNormal).toEqual({ x: 0, y: 1, z: 0 });
        expect(hero.transform.position.y).toBeCloseTo(0.001, 3);

        // Diagonal into the wall: x stops, z goes on
        for (let i = 0; i < 30; i++) {
            body.velocity.x = 6;
            body.velocity.z = 3;
            body.velocity.y -= 20 * DT;
            body.moveAndSlide(DT);
        }
        expect(hero.transform.position.x + 0.5).toBeCloseTo(3 - 0.001, 3);
        expect(body.isOnWall).toBe(true);
        expect(hero.transform.position.z).toBeCloseTo(1.5, 1);

        // Back across the step on -z
        body.velocity.x = 0;
        for (let i = 0; i < 40; i++) {
            body.velocity.z = -6;
            body.velocity.y -= 20 * DT;
            body.moveAndSlide(DT);
        }
        expect(hero.transform.position.z).toBeLessThan(-2.3);
        expect(hero.transform.position.y).toBeCloseTo(0.2 + 0.001, 3);
        expect(body.isOnFloor).toBe(true);
    });

    it("moves a sphere and classifies a ceiling", () => {
        const game = game3D();
        game.addObject(box3D("obj_roof", -10, 3, -10, 20, 1, 20));
        const ball = game.addObject(sphere3D("obj_ball", 0, 0, 0, 0.5));
        const body = new BrioCharacterBody3D(ball, game.physics);
        body.velocity.y = 600;
        body.moveAndSlide(DT);
        expect(body.isOnCeiling).toBe(true);
        expect(body.ceilingNormal).toEqual({ x: 0, y: -1, z: 0 });
        expect(ball.transform.position.y + 1).toBeCloseTo(3 - 0.001, 3);
        expect(body.velocity.y).toBe(0);
    });
});
