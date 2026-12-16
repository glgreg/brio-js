import { BrioVec3, Vec3 } from "../math/vec3";
import type { BrioTransform2D } from "../objects/BrioTransform2D";
import type { BrioTransform3D } from "../objects/BrioTransform3D";
import {
    type ComponentStorage,
    RIGIDBODY_ACCELERATION_OFFSET,
    RIGIDBODY_FLAGS_OFFSET,
    RIGIDBODY_FRICTION_OFFSET,
    RIGIDBODY_MASS_OFFSET,
    RIGIDBODY_RESTITUTION_OFFSET,
    RIGIDBODY_VELOCITY_OFFSET,
    RigidBodyFlag,
} from "../ecs/ComponentStorage";

/**
 * Configuration options for initializing a `BrioRigidBody`.
 */
export interface BrioRigidBodyOptions {
    /** Mass of the body (defaults to `1`; values below `0.0001` are raised to it). */
    mass?: number;
    /** Gravity acceleration vector (defaults to `{ x: 0, y: 0, z: 0 }`). */
    gravity?: Vec3;
    /** Linear velocity damping / friction factor in `[0, 1]` applied per second (defaults to `0`). */
    friction?: number;
    /**
     * Bounciness / coefficient of restitution in `[0, 1]` used by
     * `BrioRigidBody.applyCollisionResponse` (defaults to `0`).
     */
    restitution?: number;
    /** If `true`, the body does not move under forces or impulses (defaults to `false`). */
    isStatic?: boolean;
}

/**
 * A rigid body and the settings the game keeps for it in checkpoints and saves (`captureState()` of
 * `BrioObject2D` and `BrioObject3D`). Velocity, acceleration, mass, friction, restitution and `isStatic` live in the
 * ECS slot, so the snapshot bytes carry them; gravity is a setting of the body and is kept here.
 */
export interface BrioRigidBodyState {
    /** The attached body. */
    readonly body: BrioRigidBody;
    /** A copy of its gravity. */
    readonly gravity: Vec3;
}

/**
 * Physical simulation profile (`BrioRigidBody`) governing velocity, acceleration, gravity, mass,
 * friction, and restitution for either a 2D (`BrioTransform2D`) or 3D (`BrioTransform3D`) object.
 *
 * Attached to an object (`object.body = new BrioRigidBody(...)`), the game simulates it in the fixed phase: it
 * integrates the body and separates it from solid colliders. While the object is registered, the body is a view of
 * the object's ECS `rigidBody` slot, so checkpoints, snapshots and saves carry its velocity and settings. A body
 * that is not attached can still be stepped by hand with `integrate2D` / `integrate3D`.
 *
 * @example
 * ```ts
 * player.body = new BrioRigidBody({ gravity: { x: 0, y: 980, z: 0 }, friction: 0.1 });
 * player.body.applyImpulse({ x: 0, y: -400, z: 0 });
 *
 * // or stepped by hand, without attaching it
 * const body = new BrioRigidBody({ gravity: { x: 0, y: 980, z: 0 } });
 * body.integrate2D(player.transform, dt);
 * ```
 */
export class BrioRigidBody {
    /** Linear velocity vector (`px/s` in 2D or `units/s` in 3D). */
    public readonly velocity: BrioVec3 = new BrioVec3(0, 0, 0);
    /** Linear acceleration accumulator (forces divided by mass), cleared by every `integrate2D`/`integrate3D`. */
    public readonly acceleration: BrioVec3 = new BrioVec3(0, 0, 0);
    /** Gravity acceleration vector applied each step. */
    public readonly gravity: BrioVec3;

    #mass: number = 0;
    #invMass: number = 0;
    #friction: number = 0;
    #restitution: number = 0;
    #isStatic: boolean;
    /** Storage and base index of the bound `rigidBody` slot (`undefined` while unbound). */
    #storage: ComponentStorage | undefined;
    #base: number = 0;
    /** Object this body is attached to (one object per body). */
    #owner: object | undefined;

    /**
     * Creates a new `BrioRigidBody` simulation profile.
     *
     * @param options Optional initial physics parameters
     */
    constructor(options: BrioRigidBodyOptions = {}) {
        this.#mass = Math.max(1e-4, options.mass ?? 1);
        this.#invMass = options.isStatic ? 0 : 1 / this.#mass;
        this.#friction = Math.max(0, Math.min(1, options.friction ?? 0));
        this.#restitution = Math.max(0, Math.min(1, options.restitution ?? 0));
        this.#isStatic = options.isStatic ?? false;
        const g = options.gravity ?? { x: 0, y: 0, z: 0 };
        this.gravity = new BrioVec3(g.x, g.y, g.z);
    }

    /** Mass of the rigid body (`> 0`). */
    public get mass(): number {
        return this.#mass;
    }
    public set mass(value: number) {
        this.#mass = Math.max(1e-4, value);
        this.#invMass = this.#isStatic ? 0 : 1 / this.#mass;
        if (this.#storage) this.#storage.rigidBody[this.#base + RIGIDBODY_MASS_OFFSET] = this.#mass;
    }

    /** Inverse mass (`1 / mass`, or `0` when `isStatic === true`). */
    public get inverseMass(): number {
        return this.#invMass;
    }

    /** Linear damping/friction coefficient in `[0, 1]`. */
    public get friction(): number {
        return this.#friction;
    }
    public set friction(value: number) {
        this.#friction = Math.max(0, Math.min(1, value));
        if (this.#storage) {
            this.#storage.rigidBody[this.#base + RIGIDBODY_FRICTION_OFFSET] = this.#friction;
        }
    }

    /**
     * Coefficient of restitution (bounciness) in `[0, 1]`, read by `applyCollisionResponse`:
     * `0` absorbs the normal velocity on contact, `1` reflects it fully.
     */
    public get restitution(): number {
        return this.#restitution;
    }
    public set restitution(value: number) {
        this.#restitution = Math.max(0, Math.min(1, value));
        if (this.#storage) {
            this.#storage.rigidBody[this.#base + RIGIDBODY_RESTITUTION_OFFSET] = this.#restitution;
        }
    }

    /** Indicates whether this body is immovable (`true`). */
    public get isStatic(): boolean {
        return this.#isStatic;
    }
    public set isStatic(value: boolean) {
        this.#isStatic = value;
        this.#invMass = value ? 0 : 1 / this.#mass;
        if (this.#storage) {
            this.#storage.rigidBody[this.#base + RIGIDBODY_FLAGS_OFFSET] = value
                ? RigidBodyFlag.STATIC
                : RigidBodyFlag.NONE;
        }
        if (value) {
            this.velocity.set(0, 0, 0);
            this.acceleration.set(0, 0, 0);
        }
    }

    /**
     * `rigidBody` buffer of the bound slot (`undefined` while unbound); the physics step reads and writes velocity
     * at `slotBase` directly.
     *
     * @internal
     */
    public get slotBuffer(): Float32Array | undefined {
        return this.#storage?.rigidBody;
    }

    /**
     * Index of the bound slot in `slotBuffer`.
     *
     * @internal
     */
    public get slotBase(): number {
        return this.#base;
    }

    /** Whether this body is a view of an ECS `rigidBody` slot (its object is registered in a game or scene). */
    public get isBound(): boolean {
        return this.#storage !== undefined;
    }

    /**
     * Binds this body to the `rigidBody` slot of `entityId`. Objects call it when their transform binds; game code
     * does not need it.
     *
     * @param storage Target ECS storage
     * @param entityId Slot of the owning object
     * @param adopt When `true`, reads the slot into the body (after a snapshot restore) instead of writing the body
     * into the slot
     * @returns This body
     * @internal
     */
    public bindECS(storage: ComponentStorage, entityId: number, adopt: boolean = false): this {
        if (this.#storage) this.unbindECS();
        const base = storage.getRigidBodyOffset(entityId);
        const buf = storage.rigidBody;
        this.velocity.bindBuffer(buf, base + RIGIDBODY_VELOCITY_OFFSET, adopt);
        this.acceleration.bindBuffer(buf, base + RIGIDBODY_ACCELERATION_OFFSET, adopt);
        if (adopt) {
            this.#mass = Math.max(1e-4, buf[base + RIGIDBODY_MASS_OFFSET]);
            this.#friction = Math.max(0, Math.min(1, buf[base + RIGIDBODY_FRICTION_OFFSET]));
            this.#restitution = Math.max(0, Math.min(1, buf[base + RIGIDBODY_RESTITUTION_OFFSET]));
            this.#isStatic = (buf[base + RIGIDBODY_FLAGS_OFFSET] & RigidBodyFlag.STATIC) !== 0;
            this.#invMass = this.#isStatic ? 0 : 1 / this.#mass;
        } else {
            buf[base + RIGIDBODY_MASS_OFFSET] = this.#mass;
            buf[base + RIGIDBODY_FRICTION_OFFSET] = this.#friction;
            buf[base + RIGIDBODY_RESTITUTION_OFFSET] = this.#restitution;
            buf[base + RIGIDBODY_FLAGS_OFFSET] = this.#isStatic
                ? RigidBodyFlag.STATIC
                : RigidBodyFlag.NONE;
        }
        this.#storage = storage;
        this.#base = base;
        storage.boundBodies++;
        return this;
    }

    /**
     * Detaches this body from its slot, keeping the last slot values as its own.
     *
     * @returns This body
     * @internal
     */
    public unbindECS(): this {
        const storage = this.#storage;
        if (!storage) return this;
        this.velocity.unbindBuffer();
        this.acceleration.unbindBuffer();
        storage.boundBodies--;
        this.#storage = undefined;
        return this;
    }

    /**
     * Records the object this body is attached to; attaching one body to two objects is an error.
     *
     * @param owner The new owner, or `undefined` to release the body
     * @internal
     */
    public attachTo(owner: object | undefined): void {
        if (owner && this.#owner && this.#owner !== owner) {
            throw new Error("This BrioRigidBody is already attached to another object.");
        }
        this.#owner = owner;
    }

    /**
     * Creates an unattached copy of this body with the same settings, velocity and acceleration.
     *
     * @returns A new `BrioRigidBody`
     * @example
     * ```ts
     * clone.body = enemy.body?.clone();
     * ```
     */
    public clone(): BrioRigidBody {
        const copy = new BrioRigidBody({
            mass: this.#mass,
            gravity: this.gravity,
            friction: this.#friction,
            restitution: this.#restitution,
            isStatic: this.#isStatic,
        });
        copy.velocity.set(this.velocity.x, this.velocity.y, this.velocity.z);
        copy.acceleration.set(this.acceleration.x, this.acceleration.y, this.acceleration.z);
        return copy;
    }

    /**
     * Applies a force vector $F$ to the body ($a += F / m$). The acceleration is cleared by the next
     * `integrate2D`/`integrate3D`, so a continuous force is applied again every step. Static bodies ignore it.
     *
     * @param force Force vector `{ x, y, z }`
     * @example
     * ```ts
     * body.applyForce({ x: 500, y: 0, z: 0 });
     * ```
     */
    public applyForce(force: { x: number; y: number; z?: number }): void {
        if (this.#isStatic) return;
        this.acceleration.x += force.x * this.#invMass;
        this.acceleration.y += force.y * this.#invMass;
        this.acceleration.z += (force.z ?? 0) * this.#invMass;
    }

    /**
     * Applies an instantaneous impulse vector $J$ to the body ($v += J / m$). Static bodies ignore it.
     *
     * @param impulse Impulse vector `{ x, y, z }`
     * @example
     * ```ts
     * body.applyImpulse({ x: 0, y: -350 });
     * ```
     */
    public applyImpulse(impulse: { x: number; y: number; z?: number }): void {
        if (this.#isStatic) return;
        this.velocity.x += impulse.x * this.#invMass;
        this.velocity.y += impulse.y * this.#invMass;
        this.velocity.z += (impulse.z ?? 0) * this.#invMass;
    }

    /**
     * Applies the velocity response of a contact, using `restitution` to decide how much of the
     * approach speed bounces back.
     *
     * `separation` is the vector that pushed this body out of the obstacle (for example the MTV
     * returned by `BrioCollision.resolveCollision(mover, obstacle)` for this body as `mover`); only
     * its direction is used. When the velocity points into the obstacle (`v . n < 0`), its normal
     * component is reflected and scaled: `v -= (1 + restitution) * (v . n) * n`. With
     * `restitution = 0` the body stops along the normal (slides along the surface); with `1` it
     * bounces back at the same speed. The obstacle is treated as immovable, the tangential
     * component is untouched, and a zero-length `separation` or a static body is a no-op.
     *
     * @param separation Separation direction `{ x, y, z? }` pointing from the obstacle to this body
     * @returns `true` if the velocity was changed, otherwise `false`
     * @example
     * ```ts
     * const mtv = BrioCollision.resolveCollision(ball, wall);
     * if (mtv) body.applyCollisionResponse(mtv);
     * ```
     */
    public applyCollisionResponse(separation: { x: number; y: number; z?: number }): boolean {
        if (this.#isStatic) return false;

        const sz = separation.z ?? 0;
        const len = Math.hypot(separation.x, separation.y, sz);
        if (len === 0) return false;

        const nx = separation.x / len;
        const ny = separation.y / len;
        const nz = sz / len;
        const vn = this.velocity.x * nx + this.velocity.y * ny + this.velocity.z * nz;
        if (vn >= 0) return false;

        const j = (1 + this.#restitution) * vn;
        this.velocity.set(
            this.velocity.x - j * nx,
            this.velocity.y - j * ny,
            this.velocity.z - j * nz,
        );
        return true;
    }

    /**
     * Integrates velocity and position for a 2D `BrioTransform2D` over `dt` seconds (Semi-Implicit Euler).
     *
     * @param transform Target 2D transform
     * @param dt Elapsed time step in seconds
     * @example
     * ```ts
     * body.integrate2D(player.transform, dt);
     * ```
     */
    public integrate2D(transform: BrioTransform2D, dt: number): void {
        if (this.#isStatic || dt <= 0) return;

        this.velocity.x += (this.acceleration.x + this.gravity.x) * dt;
        this.velocity.y += (this.acceleration.y + this.gravity.y) * dt;

        if (this.#friction > 0) {
            const damping = Math.max(0, 1 - this.#friction * dt);
            this.velocity.x *= damping;
            this.velocity.y *= damping;
        }

        transform.position.x += this.velocity.x * dt;
        transform.position.y += this.velocity.y * dt;

        this.acceleration.set(0, 0, 0);
    }

    /**
     * Integrates velocity and position for a 3D `BrioTransform3D` over `dt` seconds (Semi-Implicit Euler).
     *
     * @param transform Target 3D transform
     * @param dt Elapsed time step in seconds
     * @example
     * ```ts
     * body.integrate3D(crate.transform, dt);
     * ```
     */
    public integrate3D(transform: BrioTransform3D, dt: number): void {
        if (this.#isStatic || dt <= 0) return;

        this.velocity.x += (this.acceleration.x + this.gravity.x) * dt;
        this.velocity.y += (this.acceleration.y + this.gravity.y) * dt;
        this.velocity.z += (this.acceleration.z + this.gravity.z) * dt;

        if (this.#friction > 0) {
            const damping = Math.max(0, 1 - this.#friction * dt);
            this.velocity.x *= damping;
            this.velocity.y *= damping;
            this.velocity.z *= damping;
        }

        transform.position.x += this.velocity.x * dt;
        transform.position.y += this.velocity.y * dt;
        transform.position.z += this.velocity.z * dt;

        this.acceleration.set(0, 0, 0);
    }
}
