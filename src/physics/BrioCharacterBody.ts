import { BrioCollision } from "../math/BrioCollision";
import type { Vec2 } from "../math/index";
import { ScratchVec2, ScratchVec3 } from "../math/scratch";
import type { Vec3 } from "../math/vec3";
import type { BrioObject2D } from "../objects/BrioObject2D";
import type { BrioObject3D } from "../objects/BrioObject3D";
import { Caster } from "./BrioPhysics";
import type {
    BrioPhysics,
    BrioQueryOptions,
    BrioRaycastHit2D,
    BrioRaycastHit3D,
} from "./BrioPhysics";

// #region --> TYPES-INTERFACES

/** Options shared by `BrioCharacterBody2D` and `BrioCharacterBody3D`. */
export interface BrioCharacterBodyOptions {
    /** Steepest surface still counted as floor, in degrees from the up direction (defaults to `45`). */
    maxSlope?: number;
    /**
     * Height of a ledge the character climbs while walking on a floor, without jumping (defaults to `0`: no
     * stepping).
     */
    stepHeight?: number;
    /**
     * Distance within which a character that was on a floor keeps to it when the floor drops away under it, such
     * as down a step or a slope, as long as it is not moving up (defaults to `2` pixels in 2D, `0.1` units in 3D;
     * `0` turns snapping off).
     */
    floorSnap?: number;
    /**
     * Gap kept between the character and what it touches, so the next move starts outside every collider (defaults
     * to `0.01` pixels in 2D, `0.001` units in 3D).
     */
    margin?: number;
    /** Most times one move slides along a surface and goes on (defaults to `4`). */
    maxSlides?: number;
    /** Collision groups the character collides with, as bit flags (defaults to every group). */
    groups?: number;
}

/** Options of `BrioCharacterBody2D`. */
export interface BrioCharacterBody2DOptions extends BrioCharacterBodyOptions {
    /** Up direction, which tells floors from ceilings (defaults to `{ x: 0, y: -1 }`: the screen's y grows down). */
    up?: Vec2;
}

/** Options of `BrioCharacterBody3D`. */
export interface BrioCharacterBody3DOptions extends BrioCharacterBodyOptions {
    /** Up direction, which tells floors from ceilings (defaults to `{ x: 0, y: 1, z: 0 }`). */
    up?: Vec3;
}

/** What a contact of the last move was: the floor, a wall or the ceiling, by `maxSlope`. */
export type BrioCharacterContactKind = "floor" | "wall" | "ceiling";

/** One contact of the last `moveAndSlide` of a `BrioCharacterBody2D`. Records are reused by the next move. */
export interface BrioCharacterContact2D {
    /** The object touched. */
    readonly object: BrioObject2D;
    /** Floor, wall or ceiling. */
    readonly kind: BrioCharacterContactKind;
    /** Unit normal of the touched surface, pointing toward the character. */
    readonly normal: Readonly<Vec2>;
    /** Point of contact on the touched surface. */
    readonly point: Readonly<Vec2>;
}

/** One contact of the last `moveAndSlide` of a `BrioCharacterBody3D`. Records are reused by the next move. */
export interface BrioCharacterContact3D {
    /** The object touched. */
    readonly object: BrioObject3D;
    /** Floor, wall or ceiling. */
    readonly kind: BrioCharacterContactKind;
    /** Unit normal of the touched surface, pointing toward the character. */
    readonly normal: Readonly<Vec3>;
    /** Point of contact on the touched surface. */
    readonly point: Readonly<Vec3>;
}

/** Shortest motion worth casting. */
const EPSILON = 1e-9;
/**
 * Smallest cosine between the motion and a surface's normal used to keep `margin` along that normal; below it the
 * move grazes the surface and backs off at most `margin / MIN_APPROACH`.
 */
const MIN_APPROACH = 0.05;

/** A contact record, with vectors of the body's dimension. */
class Contact<T, V> {
    public object: T = undefined as never;
    public kind: BrioCharacterContactKind = "floor";
    public constructor(
        public readonly normal: V,
        public readonly point: V,
    ) {}
}

/** Result of one cast of the character's shape. */
class CastHit<T> {
    public object: T = undefined as never;
    public t = 0;
    public readonly normal = new ScratchVec3();
    public readonly point = new ScratchVec3();

    public copy(from: CastHit<T>): void {
        this.object = from.object;
        this.t = from.t;
        this.normal.x = from.normal.x;
        this.normal.y = from.normal.y;
        this.normal.z = from.normal.z;
        this.point.x = from.point.x;
        this.point.y = from.point.y;
        this.point.z = from.point.z;
    }
}

// #endregion --> TYPES-INTERFACES

/**
 * The move-and-slide loop shared by the 2D and 3D character bodies, written over `(x, y, z)` (`z` stays `0` in 2D).
 * Subclasses cast the character's own collider, move its transform and hold vectors `V` of their dimension.
 *
 * Numbers reach the subclasses through fields (`query`, `shift`) rather than arguments, and the move writes them at
 * each call site rather than through small helpers: in Chromium a fractional number passed to a call that is not
 * inlined is boxed, and `moveAndSlide` and `#step` are too large for such helpers to be inlined.
 */
abstract class CharacterCore<T, V> {
    /** Unit up direction. */
    readonly #up = new ScratchVec3();
    readonly #cosMaxSlope: number;
    readonly #stepHeight: number;
    readonly #floorSnap: number;
    /** @internal */
    protected readonly margin: number;
    readonly #maxSlides: number;
    /** Bit flags of the groups the character collides with. @internal */
    protected readonly groups: number;

    /** The cast in progress: the core sets its unit direction and `maxT`, `castQuery` its shape. @internal */
    protected readonly query = new Caster();
    /** The motion `applyShift` adds to the position. @internal */
    protected readonly shift = new ScratchVec3();
    /** @internal */
    protected readonly hit = new CastHit<T>();
    /** The hit that blocked the move, kept while a step is tried. */
    readonly #blocked = new CastHit<T>();
    readonly #contacts: Contact<T, V>[] = [];
    #contactCount = 0;

    #onFloor = false;
    #onWall = false;
    #onCeiling = false;
    /** @internal */
    protected readonly floorNormalVector: V = this.createVector();
    /** @internal */
    protected readonly wallNormalVector: V = this.createVector();
    /** @internal */
    protected readonly ceilingNormalVector: V = this.createVector();
    /** @internal */
    protected readonly platformVelocityVector: V = this.createVector();
    #floorObject: T | undefined;
    /** World position of `#floorObject` after the last move, to carry the character when it moves. */
    readonly #floorPosition = new ScratchVec3();
    readonly #scratch = new ScratchVec3();

    /** Velocity during a move. */
    #vx = 0;
    #vy = 0;
    #vz = 0;
    /** Motion left in the current move. */
    #mx = 0;
    #my = 0;
    #mz = 0;

    /** @internal */
    protected constructor(
        options: BrioCharacterBodyOptions,
        up: { x: number; y: number; z: number },
        defaults: { floorSnap: number; margin: number },
    ) {
        const length = Math.hypot(up.x, up.y, up.z);
        if (!(length > 0))
            throw new Error("The up direction of a character body must not be zero.");
        this.#up.x = up.x / length;
        this.#up.y = up.y / length;
        this.#up.z = up.z / length;
        const maxSlope = options.maxSlope ?? 45;
        this.#cosMaxSlope = Math.cos((Math.min(Math.max(maxSlope, 0), 90) * Math.PI) / 180);
        this.#stepHeight = Math.max(0, options.stepHeight ?? 0);
        this.#floorSnap = Math.max(0, options.floorSnap ?? defaults.floorSnap);
        this.margin = Math.max(0, options.margin ?? defaults.margin);
        this.#maxSlides = Math.max(1, Math.floor(options.maxSlides ?? 4));
        this.groups = options.groups ?? 0xffffffff;
    }

    /** Whether the last move ended on a floor. */
    public get isOnFloor(): boolean {
        return this.#onFloor;
    }

    /** Whether the last move touched a wall. */
    public get isOnWall(): boolean {
        return this.#onWall;
    }

    /** Whether the last move touched a ceiling. */
    public get isOnCeiling(): boolean {
        return this.#onCeiling;
    }

    /** The floor object the last move ended on, or `undefined`. */
    public get floorObject(): T | undefined {
        return this.#floorObject;
    }

    /** Number of contacts of the last move. @internal */
    protected get contactCount(): number {
        return this.#contactCount;
    }

    /** The contact records of the last move (only the first `contactCount` are current). @internal */
    protected get contactRecords(): readonly Contact<T, V>[] {
        return this.#contacts;
    }

    /** Unit up direction. @internal */
    protected get up(): Readonly<ScratchVec3> {
        return this.#up;
    }

    /** A new vector of the body's dimension. @internal */
    protected abstract createVector(): V;
    /** Copies `from` into a vector of the body's dimension. @internal */
    protected abstract setVector(out: V, from: ScratchVec3): void;
    /** Reads the public velocity into `out`. @internal */
    protected abstract readVelocity(out: ScratchVec3): void;
    /** Writes the move's velocity back to the public velocity. @internal */
    protected abstract writeVelocity(from: ScratchVec3): void;
    /**
     * Casts the character's collider along `query`'s unit direction for `query.maxT`, after setting `query`'s shape
     * from the collider; fills `hit` on a hit.
     * @internal
     */
    protected abstract castQuery(): boolean;
    /** Moves the character's transform by `shift`. @internal */
    protected abstract applyShift(): void;
    /** Pushes the character out of every solid collider it overlaps, then keeps `margin` from them. @internal */
    protected abstract depenetrate(): void;
    /** World position of an object, for platform tracking. @internal */
    protected abstract positionOf(object: T, out: ScratchVec3): void;
    /** Whether `object` is still registered, so its platform motion is meaningful. @internal */
    protected abstract isLive(object: T): boolean;

    /** Floor, wall or ceiling, by the normal of `hit`. */
    #classifyHit(): BrioCharacterContactKind {
        const n = this.hit.normal;
        const up = this.#up;
        const along = n.x * up.x + n.y * up.y + n.z * up.z;
        if (along >= this.#cosMaxSlope - 1e-9) return "floor";
        if (-along >= this.#cosMaxSlope - 1e-9) return "ceiling";
        return "wall";
    }

    /** Records the current `hit` as a contact of the given kind and updates the flags. */
    #record(kind: BrioCharacterContactKind): void {
        const hit = this.hit;
        const contact = (this.#contacts[this.#contactCount] ??= new Contact<T, V>(
            this.createVector(),
            this.createVector(),
        ));
        this.#contactCount++;
        contact.object = hit.object;
        contact.kind = kind;
        this.setVector(contact.normal, hit.normal);
        this.setVector(contact.point, hit.point);
        if (kind === "floor") {
            this.#onFloor = true;
            this.#floorObject = hit.object;
            this.setVector(this.floorNormalVector, hit.normal);
        } else if (kind === "wall") {
            this.#onWall = true;
            this.setVector(this.wallNormalVector, hit.normal);
        } else {
            this.#onCeiling = true;
            this.setVector(this.ceilingNormalVector, hit.normal);
        }
    }

    /**
     * Moves the character by its velocity over `dt` seconds: it slides along what it hits, climbs ledges up to
     * `stepHeight`, keeps to the floor within `floorSnap`, and rides the floor it stands on when that floor moves.
     * Velocity loses the part that points into each surface it touches. Call it once per fixed step.
     *
     * @param dt Step in seconds
     */
    public moveAndSlide(dt: number): void {
        if (!(dt > 0)) return;
        const v = this.#scratch;
        this.readVelocity(v);
        this.#vx = v.x;
        this.#vy = v.y;
        this.#vz = v.z;
        const up = this.#up;
        const query = this.query;
        const shift = this.shift;
        const hit = this.hit;
        const margin = this.margin;
        const wasOnFloor = this.#onFloor;
        const previousFloor = this.#floorObject;
        this.#onFloor = false;
        this.#onWall = false;
        this.#onCeiling = false;
        this.#floorObject = undefined;
        for (let i = 0; i < this.#contactCount; i++) this.#contacts[i].object = undefined as never;
        this.#contactCount = 0;

        // Ride the floor: its displacement since the last move is applied first
        shift.x = 0;
        shift.y = 0;
        shift.z = 0;
        if (wasOnFloor && previousFloor !== undefined && this.isLive(previousFloor)) {
            this.positionOf(previousFloor, v);
            shift.x = v.x - this.#floorPosition.x;
            shift.y = v.y - this.#floorPosition.y;
            shift.z = v.z - this.#floorPosition.z;
        }
        v.x = shift.x / dt;
        v.y = shift.y / dt;
        v.z = shift.z / dt;
        this.setVector(this.platformVelocityVector, v);
        if (shift.x !== 0 || shift.y !== 0 || shift.z !== 0) this.applyShift();

        this.depenetrate();

        this.#mx = this.#vx * dt;
        this.#my = this.#vy * dt;
        this.#mz = this.#vz * dt;
        for (let slide = 0; slide < this.#maxSlides; slide++) {
            const length = Math.hypot(this.#mx, this.#my, this.#mz);
            if (length < EPSILON) break;
            const ux = this.#mx / length;
            const uy = this.#my / length;
            const uz = this.#mz / length;
            query.dx = ux;
            query.dy = uy;
            query.dz = uz;
            query.maxT = length + margin;
            if (!this.castQuery()) {
                shift.x = this.#mx;
                shift.y = this.#my;
                shift.z = this.#mz;
                this.applyShift();
                break;
            }
            const n = hit.normal;
            // Back off so the gap along the normal is `margin` (capped for moves that graze the surface)
            const approach = Math.max(-(ux * n.x + uy * n.y + uz * n.z), MIN_APPROACH);
            const travel = Math.min(length, Math.max(0, hit.t - margin / approach));
            if (travel > 0) {
                shift.x = ux * travel;
                shift.y = uy * travel;
                shift.z = uz * travel;
                this.applyShift();
            }
            const kind = this.#classifyHit();
            const remaining = length - travel;
            this.#mx = ux * remaining;
            this.#my = uy * remaining;
            this.#mz = uz * remaining;
            if (kind === "wall" && this.#stepHeight > 0 && (wasOnFloor || this.#onFloor)) {
                this.#blocked.copy(hit);
                if (this.#step()) break;
                hit.copy(this.#blocked);
            }
            this.#record(kind);
            // The rest of the motion and the velocity lose their part into the surface
            const into = this.#mx * n.x + this.#my * n.y + this.#mz * n.z;
            if (into < 0) {
                this.#mx -= n.x * into;
                this.#my -= n.y * into;
                this.#mz -= n.z * into;
            }
            const speed = this.#vx * n.x + this.#vy * n.y + this.#vz * n.z;
            if (speed < 0) {
                this.#vx -= n.x * speed;
                this.#vy -= n.y * speed;
                this.#vz -= n.z * speed;
            }
        }

        // Keep to a floor that drops away (a step down, a slope), unless moving up
        if (
            wasOnFloor &&
            !this.#onFloor &&
            this.#floorSnap > 0 &&
            this.#vx * up.x + this.#vy * up.y + this.#vz * up.z <= 0
        ) {
            query.dx = -up.x;
            query.dy = -up.y;
            query.dz = -up.z;
            query.maxT = this.#floorSnap + margin;
            if (this.castQuery() && this.#classifyHit() === "floor") {
                const drop = Math.max(0, hit.t - margin);
                shift.x = -up.x * drop;
                shift.y = -up.y * drop;
                shift.z = -up.z * drop;
                this.applyShift();
                this.#record("floor");
            }
        }

        if (this.#floorObject !== undefined)
            this.positionOf(this.#floorObject, this.#floorPosition);
        v.x = this.#vx;
        v.y = this.#vy;
        v.z = this.#vz;
        this.writeVelocity(v);
    }

    /**
     * Tries to climb a ledge with the blocked motion left in `#m*`: up by at most `stepHeight`, forward, then down
     * onto a floor. Keeps the climb and returns `true` when it lands on a floor after moving forward; otherwise
     * puts the character back and returns `false`.
     */
    #step(): boolean {
        const up = this.#up;
        const query = this.query;
        const shift = this.shift;
        const hit = this.hit;
        const margin = this.margin;
        // Forward is the motion without its vertical part
        const vertical = this.#mx * up.x + this.#my * up.y + this.#mz * up.z;
        const fx = this.#mx - up.x * vertical;
        const fy = this.#my - up.y * vertical;
        const fz = this.#mz - up.z * vertical;
        const forward = Math.hypot(fx, fy, fz);
        if (forward < EPSILON) return false;

        let rise = this.#stepHeight;
        query.dx = up.x;
        query.dy = up.y;
        query.dz = up.z;
        query.maxT = rise + margin;
        if (this.castQuery()) rise = Math.max(0, hit.t - margin);
        if (rise < EPSILON) return false;
        shift.x = up.x * rise;
        shift.y = up.y * rise;
        shift.z = up.z * rise;
        this.applyShift();

        const ux = fx / forward;
        const uy = fy / forward;
        const uz = fz / forward;
        let advance = forward;
        query.dx = ux;
        query.dy = uy;
        query.dz = uz;
        query.maxT = forward + margin;
        if (this.castQuery()) advance = Math.max(0, hit.t - margin);
        if (advance >= EPSILON) {
            shift.x = ux * advance;
            shift.y = uy * advance;
            shift.z = uz * advance;
            this.applyShift();
            query.dx = -up.x;
            query.dy = -up.y;
            query.dz = -up.z;
            query.maxT = rise + margin;
            if (this.castQuery() && this.#classifyHit() === "floor") {
                const drop = Math.max(0, hit.t - margin);
                shift.x = -up.x * drop;
                shift.y = -up.y * drop;
                shift.z = -up.z * drop;
                this.applyShift();
                this.#record("floor");
                return true;
            }
        } else {
            advance = 0;
        }
        // No floor on top: back to where the step started
        shift.x = -ux * advance - up.x * rise;
        shift.y = -uy * advance - up.y * rise;
        shift.z = -uz * advance - up.z * rise;
        this.applyShift();
        return false;
    }
}

/**
 * A kinematic character controller for a `BrioObject2D` with a solid collider (rectangle, square or circle), in the
 * shape of Godot's `CharacterBody2D`. The game sets `velocity` and calls `moveAndSlide(dt)` once per fixed step; the
 * body moves the object, slides it along solid colliders, and reports what it touched (`isOnFloor`, `isOnWall`,
 * `isOnCeiling`, their normals, `contacts`).
 *
 * - It collides with the solid colliders that `game.physics` sees (the game's and the active scene's), through
 *   shape casts, so it does not tunnel through thin walls at any speed. Triggers are ignored; they still raise
 *   collision events.
 * - Surfaces within `maxSlope` of `up` are floors, the opposite ones are ceilings, the rest are walls.
 * - `stepHeight` climbs ledges while walking; `floorSnap` keeps to the floor down steps and slopes; a floor that
 *   moves carries the character (its displacement shows in `platformVelocity`).
 * - A collider with `collision.oneWay` blocks the character only when it comes down onto its top.
 * - The object should be a root (no parent): the body moves `transform.position`.
 * - Rules such as wall jumps, coyote time or jump buffering are game code over the reported contacts.
 * - A move allocates nothing once its contact records exist.
 *
 * Do not give the object a `BrioRigidBody` too: the physics step would move it as well.
 *
 * @example
 * ```ts
 * const body = new BrioCharacterBody2D(player, game.physics, { stepHeight: 6 });
 * game.fixedUpdate((updater, dt) => {
 *     body.velocity.x = game.input.axis("left", "right") * 120;
 *     body.velocity.y += 900 * dt;
 *     if (body.isOnFloor && game.input.isDown("jump")) body.velocity.y = -320;
 *     body.moveAndSlide(dt);
 * });
 * ```
 */
export class BrioCharacterBody2D extends CharacterCore<BrioObject2D, ScratchVec2> {
    /** Velocity in pixels per second, changed by the game and by the surfaces the body slides along. */
    public readonly velocity: Vec2 = new ScratchVec2();
    /** The moved object. */
    public readonly object: BrioObject2D;
    readonly #physics: BrioPhysics;

    readonly #castHit: BrioRaycastHit2D;
    /** The character's collider box: top-left corner and size. */
    readonly #corner = new ScratchVec2();
    readonly #size = new ScratchVec2();
    readonly #world = new ScratchVec2();
    readonly #other = new ScratchVec2();
    readonly #mtv = new ScratchVec2();
    readonly #overlaps: BrioObject2D[] = [];
    /** Options of the casts: one-way platforms only stop a character coming down onto them. */
    readonly #options: BrioQueryOptions<BrioObject2D>;
    /** Options of the depenetration overlap: one-way platforms are never pushed out of. */
    readonly #overlapOptions: BrioQueryOptions<BrioObject2D>;

    /**
     * Creates a character body for `object`.
     *
     * @param object The moved object; it needs a solid collider
     * @param physics The game's queries (`game.physics`)
     * @param options Slope, step, snap, margin, groups and up direction
     */
    constructor(
        object: BrioObject2D,
        physics: BrioPhysics,
        options: BrioCharacterBody2DOptions = {},
    ) {
        const up = options.up ?? { x: 0, y: -1 };
        super(options, { x: up.x, y: up.y, z: 0 }, { floorSnap: 2, margin: 0.01 });
        this.object = object;
        this.#physics = physics;
        this.#castHit = {
            object,
            point: new ScratchVec2(),
            normal: new ScratchVec2(),
            distance: 0,
        };
        this.#options = {
            groups: this.groups,
            triggers: false,
            exclude: object,
            filter: this.#acceptOneWay,
        };
        this.#overlapOptions = {
            groups: this.groups,
            triggers: false,
            exclude: object,
            filter: this.#skipOneWay,
        };
    }

    /** Unit normal of the floor of the last move (meaningful while `isOnFloor`). */
    public get floorNormal(): Readonly<Vec2> {
        return this.floorNormalVector;
    }

    /** Unit normal of the last wall touched (meaningful while `isOnWall`). */
    public get wallNormal(): Readonly<Vec2> {
        return this.wallNormalVector;
    }

    /** Unit normal of the ceiling touched (meaningful while `isOnCeiling`). */
    public get ceilingNormal(): Readonly<Vec2> {
        return this.ceilingNormalVector;
    }

    /** Velocity of the floor that carried the character during the last move, in pixels per second. */
    public get platformVelocity(): Readonly<Vec2> {
        return this.platformVelocityVector;
    }

    /**
     * Contacts of the last move, in the order they happened. Returns a new array of reused records: copy what you
     * keep, and prefer `contactTotal` / `contactAt` in code that runs every step.
     */
    public get contacts(): readonly BrioCharacterContact2D[] {
        return this.contactRecords.slice(0, this.contactCount);
    }

    /** Number of contacts of the last move. */
    public get contactTotal(): number {
        return this.contactCount;
    }

    /**
     * One contact of the last move.
     *
     * @param index Position in `[0, contactTotal)`
     * @returns The contact record (reused by the next move)
     */
    public contactAt(index: number): BrioCharacterContact2D {
        if (index < 0 || index >= this.contactCount) {
            throw new RangeError(
                `Contact ${index} is out of range (${this.contactCount} contacts).`,
            );
        }
        return this.contactRecords[index];
    }

    /** @internal */
    protected createVector(): ScratchVec2 {
        return new ScratchVec2();
    }

    /** @internal */
    protected setVector(out: ScratchVec2, from: ScratchVec3): void {
        out.x = from.x;
        out.y = from.y;
    }

    /** @internal */
    protected readVelocity(out: ScratchVec3): void {
        out.x = this.velocity.x;
        out.y = this.velocity.y;
        out.z = 0;
    }

    /** @internal */
    protected writeVelocity(from: ScratchVec3): void {
        this.velocity.x = from.x;
        this.velocity.y = from.y;
    }

    /** Sets `#corner` / `#size` and the shape of `query` from the collider; `false` without an enabled one. */
    #shape(): boolean {
        const collision = this.object.collision;
        if (!collision || !collision.enabled) return false;
        const world = this.object.transform.getWorldPosition(this.#world);
        const corner = this.#corner;
        const size = this.#size;
        const query = this.query;
        corner.x = world.x + collision.pos.x;
        corner.y = world.y + collision.pos.y;
        if (collision.shape === "circle") {
            const diameter = Math.min(collision.size.x, collision.size.y);
            size.x = diameter;
            size.y = diameter;
            query.radius = diameter / 2;
            query.hx = 0;
            query.hy = 0;
        } else {
            size.x = collision.size.x;
            size.y = collision.size.y;
            query.radius = 0;
            query.hx = Math.abs(size.x) / 2;
            query.hy = Math.abs(size.y) / 2;
        }
        query.cx = corner.x + size.x / 2;
        query.cy = corner.y + size.y / 2;
        query.cz = 0;
        query.hz = 0;
        return true;
    }

    /** @internal */
    protected castQuery(): boolean {
        if (!this.#shape()) return false;
        const out = this.#physics.castShape2D(this.query, this.#options, this.#castHit);
        if (out === null) return false;
        const hit = this.hit;
        hit.object = out.object;
        hit.t = out.distance;
        hit.normal.x = out.normal.x;
        hit.normal.y = out.normal.y;
        hit.normal.z = 0;
        hit.point.x = out.point.x;
        hit.point.y = out.point.y;
        hit.point.z = 0;
        return true;
    }

    /** @internal */
    protected applyShift(): void {
        const transform = this.object.transform;
        const buffer = transform.ecsBuffer;
        if (buffer !== undefined) {
            // Straight into the ECS slot, as the physics step does: no boxed number through the vector's setters
            const base = transform.ecsOffset;
            buffer[base] += this.shift.x;
            buffer[base + 1] += this.shift.y;
            transform.markDirty();
        } else {
            const position = transform.position;
            position.x += this.shift.x;
            position.y += this.shift.y;
        }
    }

    /** @internal */
    protected depenetrate(): void {
        if (!this.#shape()) return;
        const overlaps = this.#overlaps;
        const count = this.#physics.overlapShape2D(this.query, this.#overlapOptions, overlaps);
        for (let i = 0; i < count; i++) {
            const mtv = BrioCollision.computeMTV(this.object, overlaps[i], this.#mtv);
            overlaps[i] = undefined as never;
            if (!mtv) continue;
            const length = Math.hypot(mtv.x, mtv.y);
            if (length === 0) continue;
            const scale = (length + this.margin) / length;
            this.shift.x = mtv.x * scale;
            this.shift.y = mtv.y * scale;
            this.applyShift();
        }
    }

    /** One-way platforms are never pushed out of: the character passes through them from below and the sides. */
    readonly #skipOneWay = (other: BrioObject2D): boolean => other.collision?.oneWay !== true;

    /**
     * Whether a cast reports `other`: always for an ordinary collider; for a one-way platform, only when the cast
     * goes down (against `up`) and the character's feet are not below the platform's top.
     */
    readonly #acceptOneWay = (other: BrioObject2D): boolean => {
        const collision = other.collision;
        if (!collision || collision.oneWay !== true) return true;
        const up = this.up;
        const query = this.query;
        if (query.dx * up.x + query.dy * up.y >= 0) return false;
        // Feet: the lowest point of the character along up; top: the highest point of the platform
        const corner = this.#corner;
        const size = this.#size;
        const feet =
            corner.x * up.x +
            corner.y * up.y +
            Math.min(0, size.x * up.x) +
            Math.min(0, size.y * up.y);
        const world = other.transform.getWorldPosition(this.#other);
        const x = world.x + collision.pos.x;
        const y = world.y + collision.pos.y;
        const top =
            x * up.x +
            y * up.y +
            Math.max(0, collision.size.x * up.x) +
            Math.max(0, collision.size.y * up.y);
        return feet >= top - 2 * this.margin;
    };

    /** @internal */
    protected positionOf(object: BrioObject2D, out: ScratchVec3): void {
        const world = object.transform.getWorldPosition(this.#other);
        out.x = world.x;
        out.y = world.y;
        out.z = 0;
    }

    /** @internal */
    protected isLive(object: BrioObject2D): boolean {
        return object.entityId >= 0;
    }
}

/**
 * The 3D counterpart of `BrioCharacterBody2D`, for a `BrioObject3D` with a solid box or sphere collider: the same
 * move-and-slide loop, floor, wall and ceiling contacts, steps, floor snapping and moving platforms, through the
 * box and sphere casts of `game.physics`. The object should be a registered root. A capsule shape comes with P-04.
 *
 * @example
 * ```ts
 * const body = new BrioCharacterBody3D(player, game.physics, { maxSlope: 45, stepHeight: 0.3 });
 * game.fixedUpdate((updater, dt) => {
 *     body.velocity.y -= 20 * dt;
 *     body.moveAndSlide(dt);
 * });
 * ```
 */
export class BrioCharacterBody3D extends CharacterCore<BrioObject3D, ScratchVec3> {
    /** Velocity in units per second, changed by the game and by the surfaces the body slides along. */
    public readonly velocity: Vec3 = new ScratchVec3();
    /** The moved object. */
    public readonly object: BrioObject3D;
    readonly #physics: BrioPhysics;

    readonly #castHit: BrioRaycastHit3D;
    readonly #position = new ScratchVec3();
    readonly #mtv = new ScratchVec3();
    readonly #overlaps: BrioObject3D[] = [];
    readonly #options: BrioQueryOptions<BrioObject3D>;

    /**
     * Creates a character body for `object`.
     *
     * @param object The moved object; it needs a solid box or sphere collider
     * @param physics The game's queries (`game.physics`)
     * @param options Slope, step, snap, margin, groups and up direction
     */
    constructor(
        object: BrioObject3D,
        physics: BrioPhysics,
        options: BrioCharacterBody3DOptions = {},
    ) {
        super(options, options.up ?? { x: 0, y: 1, z: 0 }, { floorSnap: 0.1, margin: 0.001 });
        this.object = object;
        this.#physics = physics;
        this.#castHit = {
            object,
            point: new ScratchVec3(),
            normal: new ScratchVec3(),
            distance: 0,
        };
        this.#options = { groups: this.groups, triggers: false, exclude: object };
    }

    /** Unit normal of the floor of the last move (meaningful while `isOnFloor`). */
    public get floorNormal(): Readonly<Vec3> {
        return this.floorNormalVector;
    }

    /** Unit normal of the last wall touched (meaningful while `isOnWall`). */
    public get wallNormal(): Readonly<Vec3> {
        return this.wallNormalVector;
    }

    /** Unit normal of the ceiling touched (meaningful while `isOnCeiling`). */
    public get ceilingNormal(): Readonly<Vec3> {
        return this.ceilingNormalVector;
    }

    /** Velocity of the floor that carried the character during the last move, in units per second. */
    public get platformVelocity(): Readonly<Vec3> {
        return this.platformVelocityVector;
    }

    /**
     * Contacts of the last move, in the order they happened. Returns a new array of reused records: copy what you
     * keep, and prefer `contactTotal` / `contactAt` in code that runs every step.
     */
    public get contacts(): readonly BrioCharacterContact3D[] {
        return this.contactRecords.slice(0, this.contactCount);
    }

    /** Number of contacts of the last move. */
    public get contactTotal(): number {
        return this.contactCount;
    }

    /**
     * One contact of the last move.
     *
     * @param index Position in `[0, contactTotal)`
     * @returns The contact record (reused by the next move)
     */
    public contactAt(index: number): BrioCharacterContact3D {
        if (index < 0 || index >= this.contactCount) {
            throw new RangeError(
                `Contact ${index} is out of range (${this.contactCount} contacts).`,
            );
        }
        return this.contactRecords[index];
    }

    /** @internal */
    protected createVector(): ScratchVec3 {
        return new ScratchVec3();
    }

    /** @internal */
    protected setVector(out: ScratchVec3, from: ScratchVec3): void {
        out.x = from.x;
        out.y = from.y;
        out.z = from.z;
    }

    /** @internal */
    protected readVelocity(out: ScratchVec3): void {
        out.x = this.velocity.x;
        out.y = this.velocity.y;
        out.z = this.velocity.z;
    }

    /** @internal */
    protected writeVelocity(from: ScratchVec3): void {
        this.velocity.x = from.x;
        this.velocity.y = from.y;
        this.velocity.z = from.z;
    }

    /** Sets the shape of `query` from the collider; `false` without an enabled one. */
    #shape(): boolean {
        const collision = this.object.collision;
        if (!collision || !collision.enabled) return false;
        const p = this.object.transform.copyPosition(this.#position);
        const query = this.query;
        if (collision.shape === "sphere") {
            const radius = collision.size.x / 2;
            query.radius = radius;
            query.hx = 0;
            query.hy = 0;
            query.hz = 0;
            query.cx = p.x + collision.pos.x + radius;
            query.cy = p.y + collision.pos.y + radius;
            query.cz = p.z + collision.pos.z + radius;
        } else {
            query.radius = 0;
            query.hx = Math.abs(collision.size.x) / 2;
            query.hy = Math.abs(collision.size.y) / 2;
            query.hz = Math.abs(collision.size.z) / 2;
            query.cx = p.x + collision.pos.x + collision.size.x / 2;
            query.cy = p.y + collision.pos.y + collision.size.y / 2;
            query.cz = p.z + collision.pos.z + collision.size.z / 2;
        }
        return true;
    }

    /** @internal */
    protected castQuery(): boolean {
        if (!this.#shape()) return false;
        const out = this.#physics.castShape3D(this.query, this.#options, this.#castHit);
        if (out === null) return false;
        const hit = this.hit;
        hit.object = out.object;
        hit.t = out.distance;
        hit.normal.x = out.normal.x;
        hit.normal.y = out.normal.y;
        hit.normal.z = out.normal.z;
        hit.point.x = out.point.x;
        hit.point.y = out.point.y;
        hit.point.z = out.point.z;
        return true;
    }

    /** @internal */
    protected applyShift(): void {
        const transform = this.object.transform;
        const buffer = transform.ecsBuffer;
        if (buffer !== undefined) {
            const base = transform.ecsOffset;
            buffer[base] += this.shift.x;
            buffer[base + 1] += this.shift.y;
            buffer[base + 2] += this.shift.z;
            transform.positionWritten();
        } else {
            const position = transform.position;
            position.x += this.shift.x;
            position.y += this.shift.y;
            position.z += this.shift.z;
        }
    }

    /** @internal */
    protected depenetrate(): void {
        if (!this.#shape()) return;
        const overlaps = this.#overlaps;
        const count = this.#physics.overlapShape3D(this.query, this.#options, overlaps);
        for (let i = 0; i < count; i++) {
            const mtv = BrioCollision.computeMTV3D(this.object, overlaps[i], this.#mtv);
            overlaps[i] = undefined as never;
            if (!mtv) continue;
            const length = Math.hypot(mtv.x, mtv.y, mtv.z);
            if (length === 0) continue;
            const scale = (length + this.margin) / length;
            this.shift.x = mtv.x * scale;
            this.shift.y = mtv.y * scale;
            this.shift.z = mtv.z * scale;
            this.applyShift();
        }
    }

    /** @internal */
    protected positionOf(object: BrioObject3D, out: ScratchVec3): void {
        object.transform.copyPosition(out);
    }

    /** @internal */
    protected isLive(object: BrioObject3D): boolean {
        return object.entityId >= 0;
    }
}
