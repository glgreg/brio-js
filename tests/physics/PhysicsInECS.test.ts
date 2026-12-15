import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioRigidBody } from "../../src/physics/BrioRigidBody";
import { BrioCollision } from "../../src/math/BrioCollision";
import { SpatialHash3D, SpatialOctree3D } from "../../src/physics/SpatialHash3D";
import { BrioStorage } from "../../src/storage/BrioStorage";
import {
    RIGIDBODY_FLAGS_OFFSET,
    RIGIDBODY_MASS_OFFSET,
    RIGIDBODY_RESTITUTION_OFFSET,
    RigidBodyFlag,
} from "../../src/ecs/ComponentStorage";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";

let container: HTMLDivElement;

function makeGame(dimension: "2d" | "3d" | "hybrid" = "2d", fixedTimestep = 0.01) {
    return new BrioGame({
        width: 200,
        height: 200,
        container,
        dimension,
        fixedTimestep,
        maxDeltaTime: 1,
    });
}

/** A square `size` px box collider of the given type. */
function box(object: BrioObject2D, size: number, colliderType: "solid" | "trigger" = "solid") {
    BrioCollision.addSquare({ object, colliderType, pos: { x: 0, y: 0 }, size });
    return object;
}

function floor(y = 100) {
    const object = new BrioObject2D("obj_floor");
    BrioCollision.addRectangle({
        object,
        colliderType: "solid",
        pos: { x: 0, y: 0 },
        size: { x: 400, y: 20 },
    });
    object.transform.position = { x: -100, y };
    return object;
}

describe("Physics in the ECS (P-01)", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        container = document.createElement("div");
    });

    it("makes an attached body a view of the object's rigidBody slot", () => {
        const game = makeGame();
        const ball = game.addObject(new BrioObject2D("obj_ball"));
        const storage = game.ecsWorld.storage;
        const base = storage.getRigidBodyOffset(ball.entityId);
        expect(storage.boundBodies).toBe(0);

        ball.body = new BrioRigidBody({ mass: 2, restitution: 0.5 });
        ball.body.velocity.x = 7;
        expect(ball.body.isBound).toBe(true);
        expect(storage.boundBodies).toBe(1);
        expect(storage.rigidBody[base]).toBe(7);
        expect(storage.rigidBody[base + RIGIDBODY_MASS_OFFSET]).toBe(2);
        expect(storage.rigidBody[base + RIGIDBODY_RESTITUTION_OFFSET]).toBe(0.5);

        ball.body.isStatic = true;
        expect(storage.rigidBody[base + RIGIDBODY_FLAGS_OFFSET]).toBe(RigidBodyFlag.STATIC);

        // Writes into the slot show through the facade
        ball.body.isStatic = false;
        storage.rigidBody[base + 1] = -3;
        expect(ball.body.velocity.y).toBe(-3);

        // Removing the object keeps the last values in the body and releases the slot
        const body = ball.body;
        game.destroy(ball);
        expect(body.isBound).toBe(false);
        expect(storage.boundBodies).toBe(0);
        // `isStatic = true` stopped the body, so only the later slot write remains
        expect([body.velocity.x, body.velocity.y, body.mass]).toEqual([0, -3, 2]);
    });

    it("binds a body attached before registration, swaps bodies, and refuses one body on two objects", () => {
        const game = makeGame();
        const first = new BrioRigidBody({ mass: 3 });
        const ball = new BrioObject2D("obj_ball");
        ball.body = first;
        expect(first.isBound).toBe(false);
        game.addObject(ball);
        expect(first.isBound).toBe(true);

        const second = new BrioRigidBody();
        ball.body = second;
        expect(first.isBound).toBe(false);
        expect(second.isBound).toBe(true);
        expect(game.ecsWorld.storage.boundBodies).toBe(1);

        expect(() => (new BrioObject2D("obj_other").body = second)).toThrow(/another object/);
        // The released body can go elsewhere
        const other = new BrioObject2D("obj_other");
        other.body = first;
        expect(other.body).toBe(first);
    });

    it("integrates bodies in the fixed phase without any fixedUpdate, like a body stepped by hand", () => {
        const game = makeGame();
        const ball = game.addObject(new BrioObject2D("obj_ball"));
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: 980, z: 0 }, friction: 0.1 });
        ball.body.velocity.x = 50;
        const still = game.addObject(new BrioObject2D("obj_still"));

        const reference = new BrioRigidBody({ gravity: { x: 0, y: 980, z: 0 }, friction: 0.1 });
        reference.velocity.x = 50;
        const ghost = new BrioObject2D("obj_ghost");
        for (let i = 0; i < 10; i++) reference.integrate2D(ghost.transform, 0.01);

        for (let i = 0; i < 10; i++) game.step(0.01);
        expect(ball.transform.position.x).toBeCloseTo(ghost.transform.position.x, 3);
        expect(ball.transform.position.y).toBeCloseTo(ghost.transform.position.y, 3);
        expect(ball.body.velocity.y).toBeCloseTo(reference.velocity.y, 3);
        expect([still.transform.position.x, still.transform.position.y]).toEqual([0, 0]);
    });

    it("uses the default 1/60 step when only bodies need the fixed phase", () => {
        const game = new BrioGame({ width: 100, height: 100, container, maxDeltaTime: 1 });
        expect(game.fixedTimestep).toBe(0);
        const ball = game.addObject(new BrioObject2D("obj_ball"));
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: 100, z: 0 } });
        game.step(0.1);
        expect(game.fixedTimestep).toBeCloseTo(1 / 60);
        expect(ball.transform.position.y).toBeGreaterThan(0);
    });

    it("rests a falling body on a solid floor and bounces it with restitution", () => {
        const game = makeGame();
        game.addObject(floor(100));
        const ball = game.addObject(box(new BrioObject2D("obj_ball"), 10));
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: 980, z: 0 } });
        const bouncy = game.addObject(box(new BrioObject2D("obj_bouncy"), 10));
        bouncy.transform.position.x = 50;
        bouncy.body = new BrioRigidBody({ gravity: { x: 0, y: 980, z: 0 }, restitution: 1 });

        let bounced = false;
        for (let i = 0; i < 100; i++) {
            game.step(0.01);
            if (bouncy.body.velocity.y < 0) bounced = true;
        }
        // The ball sits on the floor's top edge (y = 100) and stops falling
        expect(ball.transform.position.y + 10).toBeCloseTo(100, 3);
        expect(Math.abs(ball.body.velocity.y)).toBeLessThan(10);
        expect(bounced).toBe(true);
        expect(bouncy.transform.position.y + 10).toBeLessThanOrEqual(100.001);
    });

    it("lets trigger colliders through and leaves pairs without a body alone", () => {
        const game = makeGame();
        const zone = new BrioObject2D("obj_zone");
        BrioCollision.addRectangle({
            object: zone,
            colliderType: "trigger",
            pos: { x: 0, y: 0 },
            size: { x: 400, y: 20 },
        });
        zone.transform.position = { x: -100, y: 50 };
        game.addObject(zone);
        const ball = game.addObject(box(new BrioObject2D("obj_ball"), 10));
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: 980, z: 0 } });
        // Two overlapping solid objects without bodies stay where they are
        const a = game.addObject(box(new BrioObject2D("obj_a"), 10));
        const b = game.addObject(box(new BrioObject2D("obj_b"), 10));
        a.transform.position = { x: 150, y: 0 };
        b.transform.position = { x: 155, y: 0 };

        for (let i = 0; i < 50; i++) game.step(0.01);
        expect(ball.transform.position.y).toBeGreaterThan(70);
        expect([a.transform.position.x, b.transform.position.x]).toEqual([150, 155]);
    });

    it("exchanges velocities between two equal dynamic bodies in an elastic head-on contact", () => {
        const game = makeGame();
        const left = game.addObject(box(new BrioObject2D("obj_left"), 10));
        const right = game.addObject(box(new BrioObject2D("obj_right"), 10));
        left.transform.position = { x: 0, y: 0 };
        right.transform.position = { x: 30, y: 0 };
        left.body = new BrioRigidBody({ restitution: 1 });
        right.body = new BrioRigidBody({ restitution: 1 });
        left.body.velocity.x = 100;
        right.body.velocity.x = -100;

        for (let i = 0; i < 20; i++) game.step(0.01);
        expect(left.body.velocity.x).toBeCloseTo(-100, 3);
        expect(right.body.velocity.x).toBeCloseTo(100, 3);
        // Separated, and the momentum is unchanged
        expect(right.transform.position.x - left.transform.position.x).toBeGreaterThanOrEqual(10);
        expect(left.body.velocity.x + right.body.velocity.x).toBeCloseTo(0, 3);
    });

    it("shares the push by inverse mass: a heavy body barely moves", () => {
        const game = makeGame();
        const light = game.addObject(box(new BrioObject2D("obj_light"), 10));
        const heavy = game.addObject(box(new BrioObject2D("obj_heavy"), 10));
        light.transform.position = { x: 0, y: 0 };
        heavy.transform.position = { x: 8, y: 0 };
        light.body = new BrioRigidBody({ mass: 1 });
        heavy.body = new BrioRigidBody({ mass: 99 });

        game.step(0.01);
        expect(heavy.transform.position.x - light.transform.position.x).toBeCloseTo(10, 4);
        expect(heavy.transform.position.x).toBeCloseTo(8.02, 4);
        expect(light.transform.position.x).toBeCloseTo(-1.98, 4);
    });

    it("replays the same run after restoring a checkpoint (determinism through snapshots)", () => {
        const game = makeGame();
        game.addObject(floor(100));
        const ball = game.addObject(box(new BrioObject2D("obj_ball"), 10));
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: 980, z: 0 }, restitution: 0.5 });
        ball.body.velocity.x = 30;
        const body = ball.body;
        for (let i = 0; i < 5; i++) game.step(0.01);

        game.createCheckpoint();
        const run = () => {
            const trace: number[] = [];
            for (let i = 0; i < 60; i++) {
                game.step(0.01);
                trace.push(ball.transform.position.x, ball.transform.position.y, body.velocity.y);
            }
            return trace;
        };
        const first = run();
        // Changes after the capture are undone: settings, and even the body's removal
        body.restitution = 0;
        body.gravity.y = 10;
        ball.body = undefined;
        game.restoreCheckpoint();
        expect(ball.body).toBe(body);
        expect(body.restitution).toBe(0.5);
        expect(body.gravity.y).toBe(980);
        expect(run()).toEqual(first);
    });

    it("simulates the bodies of the active scene", async () => {
        const game = makeGame();
        const scene = new BrioScene("level");
        const ball = new BrioObject2D("obj_scene_ball");
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: 100, z: 0 } });
        scene.addObject2D(ball);
        game.addScene(scene);
        game.setScene("level");
        await game.ready();
        game.step(0.1);
        expect(scene.world.storage.boundBodies).toBe(1);
        expect(ball.transform.position.y).toBeGreaterThan(0);
    });

    it("clones a body with the object, as an independent copy", () => {
        const source = new BrioObject2D("obj_src");
        source.body = new BrioRigidBody({ mass: 4, gravity: { x: 0, y: 9, z: 0 } });
        source.body.velocity.x = 5;
        const copy = BrioObject2D.clone(source, "obj_copy");
        expect(copy.body).not.toBe(source.body);
        expect([
            must(copy.body).mass,
            must(copy.body).gravity.y,
            must(copy.body).velocity.x,
        ]).toEqual([4, 9, 5]);
        const copy3D = BrioObject3D.clone(
            Object.assign(new BrioObject3D("obj_3d"), { body: new BrioRigidBody({ mass: 2 }) }),
        );
        expect(copy3D.body?.mass).toBe(2);
    });

    it("rests a falling 3D crate on a solid floor box and pushes spheres out of boxes", () => {
        const game = makeGame("3d");
        const ground = new BrioObject3D("obj_ground");
        ground.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: 10, y: 1, z: 10 });
        ground.transform.position = { x: -5, y: -1, z: -5 };
        game.addObject(ground);
        const crate = new BrioObject3D("obj_crate");
        crate.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 });
        crate.transform.position = { x: 0, y: 3, z: 0 };
        crate.body = new BrioRigidBody({ gravity: { x: 0, y: -9.8, z: 0 } });
        game.addObject(crate);
        const ball = new BrioObject3D("obj_ball");
        ball.addCollider3D("sphere", "solid", { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 });
        ball.transform.position = { x: 2, y: 2, z: 2 };
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: -9.8, z: 0 } });
        game.addObject(ball);

        for (let i = 0; i < 200; i++) game.step(0.01);
        expect(crate.transform.position.y).toBeCloseTo(0, 3);
        expect(ball.transform.position.y).toBeCloseTo(0, 3);
        expect(Math.abs(crate.body.velocity.y)).toBeLessThan(0.2);
    });

    it("computes 3D minimum translation vectors for every shape pair", () => {
        const make = (shape: "box" | "sphere", x: number, y: number, z: number, size = 2) => {
            const o = new BrioObject3D(`obj_${shape}_${x}`);
            o.addCollider3D(shape, "solid", { x: 0, y: 0, z: 0 }, { x: size, y: size, z: size });
            o.transform.position = { x, y, z };
            return o;
        };
        // Boxes overlapping by 0.5 on x and 1.5 on y and z push along x
        expect(
            BrioCollision.computeMTV3D(make("box", 0, 0, 0), make("box", 1.5, 0.5, 0.5)),
        ).toEqual({
            x: -0.5,
            y: 0,
            z: 0,
        });
        expect(BrioCollision.computeMTV3D(make("box", 0, 0, 0), make("box", 5, 0, 0))).toBeNull();
        // Spheres of radius 1 with centers 1.5 apart on z
        const mtv = must(
            BrioCollision.computeMTV3D(make("sphere", 0, 0, 1.5), make("sphere", 0, 0, 0)),
        );
        expect([mtv.x, mtv.y, mtv.z]).toEqual([0, 0, 0.5]);
        // Sphere center inside a box leaves through the nearest face (top), and the box gets the opposite push
        const big = make("box", 0, 0, 0, 10);
        const inside = make("sphere", 4, 8, 4);
        // Its center (5, 9, 5) is 1 below the top face, so it moves by that distance plus its radius
        expect(BrioCollision.computeMTV3D(inside, big)).toEqual({ x: 0, y: 2, z: 0 });
        expect(BrioCollision.computeMTV3D(big, inside)).toEqual({ x: 0, y: -2, z: 0 });
        // Sphere outside a box corner region but within its radius
        const out = { x: 0, y: 0, z: 0 };
        const near = make("sphere", -1.5, 0, 0);
        expect(BrioCollision.computeMTV3D(near, make("box", 0, -1, -1), out)).toBe(out);
        expect(out.x).toBeCloseTo(-0.5);
        // Triggers are not resolved
        const trigger = make("box", 0, 0, 0);
        must(trigger.collision).colliderType = "trigger";
        expect(BrioCollision.resolveCollision3D(make("box", 1, 0, 0), trigger)).toBeNull();
    });

    it("keeps SpatialOctree3D as a deprecated alias of SpatialHash3D", () => {
        expect(SpatialOctree3D).toBe(SpatialHash3D);
        expect(new SpatialOctree3D(8)).toBeInstanceOf(SpatialHash3D);
    });

    it("saves the body and restores it after a reload, with its velocity and gravity", async () => {
        const target = BrioStorage.namespace(`physics_saves_${Date.now()}`);
        const build = async (withBody: boolean) => {
            const game = makeGame();
            game.saves.configure({ storage: target });
            const ball = new BrioObject2D("obj_ball");
            if (withBody)
                ball.body = new BrioRigidBody({ gravity: { x: 0, y: 50, z: 0 }, mass: 3 });
            game.load(() => [ball]);
            await game.ready();
            return { game, ball };
        };

        const first = await build(true);
        must(first.ball.body).velocity.set(4, 5, 0);
        await first.game.saves.save("slot");

        // The page reloads into code that attaches no body: the save brings it back
        const second = await build(false);
        await second.game.saves.load("slot");
        const body = must(second.ball.body);
        expect(body.isBound).toBe(true);
        expect([body.velocity.x, body.velocity.y, body.mass, body.gravity.y]).toEqual([
            4, 5, 3, 50,
        ]);
    });
});
