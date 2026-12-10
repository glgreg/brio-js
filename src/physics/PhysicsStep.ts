import { BrioCollision } from "../math/BrioCollision";
import type { Vec2 } from "../math/index";
import type { Vec3 } from "../math/vec3";
import type { BrioObject2D } from "../objects/BrioObject2D";
import type { BrioObject3D } from "../objects/BrioObject3D";
import type { BrioRigidBody } from "./BrioRigidBody";
import { SpatialHash2D } from "./SpatialHash2D";
import { SpatialHash3D } from "./SpatialHash3D";

/** Moves a position by `(x, y, z)`. */
function translate(position: Vec3, x: number, y: number, z: number): void {
    position.x += x;
    position.y += y;
    position.z += z;
}

/** Whether `body` moves: attached and not static. */
function isDynamic(body: BrioRigidBody | undefined): body is BrioRigidBody {
    return body !== undefined && !body.isStatic;
}

/**
 * Applies the velocity change of a contact between two dynamic bodies along the unit normal `(nx, ny, nz)`, which
 * points from `b` to `a`. Bodies that already separate are left alone; the bounce uses the larger restitution.
 */
function exchangeImpulse(
    a: BrioRigidBody,
    b: BrioRigidBody,
    nx: number,
    ny: number,
    nz: number,
): void {
    const va = a.velocity;
    const vb = b.velocity;
    const approach = (va.x - vb.x) * nx + (va.y - vb.y) * ny + (va.z - vb.z) * nz;
    if (approach >= 0) return;
    const ia = a.inverseMass;
    const ib = b.inverseMass;
    const j = (-(1 + Math.max(a.restitution, b.restitution)) * approach) / (ia + ib);
    va.set(va.x + j * ia * nx, va.y + j * ia * ny, va.z + j * ia * nz);
    vb.set(vb.x - j * ib * nx, vb.y - j * ib * ny, vb.z - j * ib * nz);
}

/**
 * The game's physics step in the fixed phase. Each step, the game hands it the objects of the game and of the active
 * scene; it integrates every dynamic body, then finds the solid collider pairs through a uniform grid and separates
 * every pair with a dynamic body in it:
 *
 * - against a static obstacle (no body, or `isStatic`), the body takes the whole push and `applyCollisionResponse`;
 * - between two dynamic bodies, the push is shared by inverse mass and an impulse along the contact normal changes
 *   both velocities.
 *
 * One pass per step, in the order objects were added, so a replay of the same inputs gives the same result. Trigger
 * colliders are left to the collision events. Lists, pairs and vectors are reused, so a step does not allocate once
 * they have grown.
 *
 * @internal
 */
export class PhysicsStep {
    readonly #bodies2D: BrioObject2D[] = [];
    readonly #solids2D: BrioObject2D[] = [];
    readonly #pairs2D: [BrioObject2D, BrioObject2D][] = [];
    readonly #grid2D = new SpatialHash2D(128);
    readonly #mtv2D: Vec2 = { x: 0, y: 0 };
    #count2D = 0;
    #solidCount2D = 0;

    readonly #bodies3D: BrioObject3D[] = [];
    readonly #solids3D: BrioObject3D[] = [];
    readonly #pairs3D: [BrioObject3D, BrioObject3D][] = [];
    readonly #grid3D = new SpatialHash3D(32);
    readonly #mtv3D: Vec3 = { x: 0, y: 0, z: 0 };
    #count3D = 0;
    #solidCount3D = 0;

    /** Visitors bound once, so the game can pass them to `Map.forEach` without allocating. */
    public readonly add2D = (object: BrioObject2D): void => {
        const body = object.body;
        if (isDynamic(body)) this.#bodies2D[this.#count2D++] = object;
        const collision = object.collision;
        if (collision && collision.enabled && collision.colliderType === "solid") {
            this.#solids2D[this.#solidCount2D++] = object;
        }
    };
    public readonly add3D = (object: BrioObject3D): void => {
        const body = object.body;
        if (isDynamic(body)) this.#bodies3D[this.#count3D++] = object;
        const collision = object.collision;
        if (collision && collision.enabled && collision.colliderType === "solid") {
            this.#solids3D[this.#solidCount3D++] = object;
        }
    };

    /** Starts collecting the objects of one step. */
    public begin(): void {
        this.#count2D = 0;
        this.#solidCount2D = 0;
        this.#count3D = 0;
        this.#solidCount3D = 0;
    }

    /**
     * Integrates the collected bodies over `dt` seconds and separates the solid pairs, then drops the references it
     * collected.
     *
     * @param dt Fixed step in seconds
     */
    public run(dt: number): void {
        this.#step2D(dt);
        this.#step3D(dt);
        this.#bodies2D.fill(undefined as never, 0, this.#count2D);
        this.#solids2D.fill(undefined as never, 0, this.#solidCount2D);
        this.#bodies3D.fill(undefined as never, 0, this.#count3D);
        this.#solids3D.fill(undefined as never, 0, this.#solidCount3D);
    }

    #step2D(dt: number): void {
        const bodies = this.#bodies2D;
        for (let i = 0; i < this.#count2D; i++)
            bodies[i].body!.integrate2D(bodies[i].transform, dt);
        if (this.#count2D === 0 || this.#solidCount2D < 2) return;

        const solids = this.#solids2D;
        solids.length = this.#solidCount2D;
        const pairs = this.#grid2D.getPotentialPairs(solids, this.#pairs2D);
        const mtv = this.#mtv2D;
        for (let i = 0; i < pairs.length; i++) {
            const [a, b] = pairs[i];
            const bodyA = a.body;
            const bodyB = b.body;
            const dynamicA = isDynamic(bodyA);
            const dynamicB = isDynamic(bodyB);
            if (!dynamicA && !dynamicB) continue;
            if (!BrioCollision.computeMTV(a, b, mtv)) continue;
            const length = Math.hypot(mtv.x, mtv.y);
            if (length === 0) continue;
            if (dynamicA && dynamicB) {
                const share = bodyA.inverseMass / (bodyA.inverseMass + bodyB.inverseMass);
                const pa = a.transform.position;
                const pb = b.transform.position;
                pa.x += mtv.x * share;
                pa.y += mtv.y * share;
                pb.x -= mtv.x * (1 - share);
                pb.y -= mtv.y * (1 - share);
                exchangeImpulse(bodyA, bodyB, mtv.x / length, mtv.y / length, 0);
            } else if (dynamicA) {
                const pa = a.transform.position;
                pa.x += mtv.x;
                pa.y += mtv.y;
                bodyA.applyCollisionResponse(mtv);
            } else {
                const pb = b.transform.position;
                mtv.x = -mtv.x;
                mtv.y = -mtv.y;
                pb.x += mtv.x;
                pb.y += mtv.y;
                bodyB!.applyCollisionResponse(mtv);
            }
        }
    }

    #step3D(dt: number): void {
        const bodies = this.#bodies3D;
        for (let i = 0; i < this.#count3D; i++)
            bodies[i].body!.integrate3D(bodies[i].transform, dt);
        if (this.#count3D === 0 || this.#solidCount3D < 2) return;

        const solids = this.#solids3D;
        solids.length = this.#solidCount3D;
        const pairs = this.#grid3D.getPotentialPairs(solids, this.#pairs3D);
        const mtv = this.#mtv3D;
        for (let i = 0; i < pairs.length; i++) {
            const [a, b] = pairs[i];
            const bodyA = a.body;
            const bodyB = b.body;
            const dynamicA = isDynamic(bodyA);
            const dynamicB = isDynamic(bodyB);
            if (!dynamicA && !dynamicB) continue;
            if (!BrioCollision.computeMTV3D(a, b, mtv)) continue;
            const length = Math.hypot(mtv.x, mtv.y, mtv.z);
            if (length === 0) continue;
            if (dynamicA && dynamicB) {
                const share = bodyA.inverseMass / (bodyA.inverseMass + bodyB.inverseMass);
                const pa = a.transform.position;
                const pb = b.transform.position;
                translate(pa, mtv.x * share, mtv.y * share, mtv.z * share);
                const rest = 1 - share;
                translate(pb, -mtv.x * rest, -mtv.y * rest, -mtv.z * rest);
                exchangeImpulse(bodyA, bodyB, mtv.x / length, mtv.y / length, mtv.z / length);
            } else if (dynamicA) {
                translate(a.transform.position, mtv.x, mtv.y, mtv.z);
                bodyA.applyCollisionResponse(mtv);
            } else {
                mtv.x = -mtv.x;
                mtv.y = -mtv.y;
                mtv.z = -mtv.z;
                translate(b.transform.position, mtv.x, mtv.y, mtv.z);
                bodyB!.applyCollisionResponse(mtv);
            }
        }
    }
}
