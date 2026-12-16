import type { BrioMesh } from "../assets/BrioMesh";
import type { BrioCamera3D, BrioRay3D } from "../cameras/BrioCamera3D";
import type { Vec2 } from "../math/index";
import * as Matrix4 from "../math/mat4";
import type { Mat4 } from "../math/mat4";
import { ScratchVec2, ScratchVec3 } from "../math/scratch";
import type { Vec3 } from "../math/vec3";
import type { BrioObject2D, CollisionType } from "../objects/BrioObject2D";
import type { BrioObject3D, Collision3DType } from "../objects/BrioObject3D";

/** Every collision group bit: the default `groups` of a query. */
const ALL_GROUPS = 0xffffffff;

/** Iterations of the ternary and bisection searches of shape casts against boxes (well below `1e-9` of the range). */
const SEARCH_STEPS = 64;

/**
 * Filters shared by every query of `game.physics`.
 *
 * @typeParam T Object type of the query (`BrioObject2D` or `BrioObject3D`)
 */
export interface BrioQueryOptions<T> {
    /**
     * Collision groups to report, as bit flags (defaults to every group). A collider is reported when its own
     * `collision.groups` (default `1`) shares a bit with this mask.
     */
    groups?: number;
    /** Whether `"trigger"` colliders are reported (defaults to `true`). */
    triggers?: boolean;
    /** An object to leave out, such as the one casting the ray. */
    exclude?: T;
    /**
     * Called for each collider that passed the other options; returning `false` leaves it out. Pass a function
     * created once (not a new closure per query) to keep queries free of allocation.
     */
    filter?: (object: T) => boolean;
}

/** One hit of a 2D query. Records returned by `game.physics` are reused by the next query of the same kind. */
export interface BrioRaycastHit2D {
    /** The object whose collider was hit. */
    object: BrioObject2D;
    /** Point of contact in world space. */
    point: Vec2;
    /** Unit normal of the hit surface, pointing back toward the query (`-direction` when it starts inside). */
    normal: Vec2;
    /** Distance travelled along the direction before the hit (`0` when the query starts inside the collider). */
    distance: number;
}

/** One hit of a 3D query. Records returned by `game.physics` are reused by the next query of the same kind. */
export interface BrioRaycastHit3D {
    /** The object whose collider (or, for `pick`, mesh) was hit. */
    object: BrioObject3D;
    /** Point of contact in world space. */
    point: Vec3;
    /** Unit normal of the hit surface, pointing back toward the query (`-direction` when it starts inside). */
    normal: Vec3;
    /** Distance travelled along the direction before the hit (`0` when the query starts inside). */
    distance: number;
}

/** Options of `game.pick`. */
export interface BrioPickOptions {
    /** Camera whose view is picked (defaults to the active 3D camera). */
    camera?: BrioCamera3D;
    /**
     * Test the triangles of the meshes whose bounds the ray crosses (defaults to `false`: the mesh bounding box is
     * the hit). Slower, and exact for meshes that do not fill their box.
     */
    triangles?: boolean;
    /** Return `false` to skip an object. */
    filter?: (object: BrioObject3D) => boolean;
}

/** A hit of `game.pick`: the closest visible 3D object under a canvas point. */
export interface BrioPickHit extends BrioRaycastHit3D {
    /** Index of the hit triangle in the mesh, or `-1` when the bounding box was the hit. */
    triangle: number;
}

/**
 * What `BrioPhysics` reads from the game: the registered objects of the game and of the active scene, the meshes
 * and the camera.
 *
 * @internal
 */
export interface BrioPhysicsHost {
    /** Calls `visit` for every registered 2D object. */
    forEachObject2D(visit: (object: BrioObject2D) => void): void;
    /** Calls `visit` for every registered 3D object (roots; parts are reached through `forEachDescendant`). */
    forEachObject3D(visit: (object: BrioObject3D) => void): void;
    /** The registered mesh named `name`. */
    mesh(name: string): BrioMesh | undefined;
    /** The active 3D camera, if any. */
    camera3D(): BrioCamera3D | undefined;
    /** Canvas size in CSS pixels. */
    readonly width: number;
    readonly height: number;
}

/*
 * Every number that the per-collider helpers read or write travels in the fields of the class instances below,
 * never as a loose argument or return value: V8 boxes a floating-point argument or result whenever a call is not
 * inlined, and a plain `{ ... }` literal may share a hidden class whose fields are tagged. Each class has a map of
 * its own, so its numeric fields stay unboxed doubles and the queries do not allocate per collider.
 */

/** Result of the ray tests: entry distance and the normal at the entry point. */
class RayResult {
    public t = 0;
    public nx = 0;
    public ny = 0;
    public nz = 0;
}

/** An axis-aligned box `[min, max]`, reused by the queries; `radius` marks a round shape inside it. */
class Box {
    public minX = 0;
    public minY = 0;
    public minZ = 0;
    public maxX = 0;
    public maxY = 0;
    public maxZ = 0;
    /** Radius of the sphere (circle) centered in the box, or `-1` for the box itself; for a query, its radius. */
    public radius = -1;
}

/** Cached local bounds of a mesh, rebuilt when its positions array changes. */
class MeshBox extends Box {
    public empty = true;
    constructor(public readonly positions: Float32Array) {
        super();
    }
}

/** A ray `o + t d` (`0 <= t <= maxT`), and the sphere `(c, r)` that `raySphere` tests it against. */
class Ray {
    public ox = 0;
    public oy = 0;
    public oz = 0;
    public dx = 0;
    public dy = 0;
    public dz = 0;
    public maxT = 0;
    public cx = 0;
    public cy = 0;
    public cz = 0;
    public r = 0;
}

/** A point `p + t v` that must come within `r` of a box, for `t` in `[0, maxT]` (`castPointBox`). */
class PointCast {
    public px = 0;
    public py = 0;
    public pz = 0;
    public vx = 0;
    public vy = 0;
    public vz = 0;
    public r = 0;
    public maxT = 0;
    /** Travel at which `measure` reads the distance, and that distance. */
    public t = 0;
    public distance = 0;
}

/**
 * A shape cast or overlap: a sphere of radius `radius` (no half extents) or a box of half extents `h*`
 * (`radius = 0`), centered at `c` and moving along the direction `d` by at most `maxT`. Callers on hot paths, such
 * as the character bodies, fill one and pass it to `castShape2D` and its kin instead of number arguments: in
 * Chromium, a fractional number passed to a call that is not inlined is boxed.
 *
 * @internal
 */
export class Caster {
    public cx = 0;
    public cy = 0;
    public cz = 0;
    public dx = 0;
    public dy = 0;
    public dz = 0;
    public radius = 0;
    public hx = 0;
    public hy = 0;
    public hz = 0;
    public maxT = 0;
}

/** Scratch rays and casts of the helpers (the queries run one at a time on the main thread). */
const RAY = new Ray();
const POINT_CAST = new PointCast();

/**
 * Slab test of `ray` against `box`. On a hit, `out.t` is the entry distance and `out.n*` the outward normal of the
 * entered face; a ray starting inside hits at `t = 0` with the normal `-d`.
 */
function rayBox(ray: Ray, box: Box, out: RayResult): boolean {
    let enter = -Infinity;
    let exit = Infinity;
    let axis = -1;
    let sign = 0;
    for (let a = 0; a < 3; a++) {
        const o = a === 0 ? ray.ox : a === 1 ? ray.oy : ray.oz;
        const d = a === 0 ? ray.dx : a === 1 ? ray.dy : ray.dz;
        const min = a === 0 ? box.minX : a === 1 ? box.minY : box.minZ;
        const max = a === 0 ? box.maxX : a === 1 ? box.maxY : box.maxZ;
        if (d === 0) {
            if (o < min || o > max) return false;
            continue;
        }
        const t1 = (min - o) / d;
        const t2 = (max - o) / d;
        const near = t1 < t2 ? t1 : t2;
        const far = t1 < t2 ? t2 : t1;
        if (near > enter) {
            enter = near;
            axis = a;
            sign = d > 0 ? -1 : 1;
        }
        if (far < exit) exit = far;
        if (enter > exit) return false;
    }
    if (exit < 0) return false;
    if (enter <= 0) {
        // The ray starts inside (or on) the box
        out.t = 0;
        out.nx = -ray.dx;
        out.ny = -ray.dy;
        out.nz = -ray.dz;
        return true;
    }
    if (enter > ray.maxT) return false;
    out.t = enter;
    out.nx = axis === 0 ? sign : 0;
    out.ny = axis === 1 ? sign : 0;
    out.nz = axis === 2 ? sign : 0;
    return true;
}

/** `ray` (unit `d`) against its sphere `(c, r)`; same output rules as `rayBox`. */
function raySphere(ray: Ray, out: RayResult): boolean {
    const dx = ray.dx;
    const dy = ray.dy;
    const dz = ray.dz;
    const r = ray.r;
    const mx = ray.ox - ray.cx;
    const my = ray.oy - ray.cy;
    const mz = ray.oz - ray.cz;
    const c = mx * mx + my * my + mz * mz - r * r;
    if (c <= 0) {
        out.t = 0;
        out.nx = -dx;
        out.ny = -dy;
        out.nz = -dz;
        return true;
    }
    const b = mx * dx + my * dy + mz * dz;
    if (b > 0) return false;
    const disc = b * b - c;
    if (disc < 0) return false;
    const t = -b - Math.sqrt(disc);
    if (t > ray.maxT) return false;
    out.t = t;
    out.nx = (mx + t * dx) / r;
    out.ny = (my + t * dy) / r;
    out.nz = (mz + t * dz) / r;
    return true;
}

/** Distance from `(x, y, z)` to `box` (`0` inside). */
function distanceToBox(x: number, y: number, z: number, box: Box): number {
    const dx = x < box.minX ? box.minX - x : x > box.maxX ? x - box.maxX : 0;
    const dy = y < box.minY ? box.minY - y : y > box.maxY ? y - box.maxY : 0;
    const dz = z < box.minZ ? box.minZ - z : z > box.maxZ ? z - box.maxZ : 0;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Squared distance from `(px, py, pz)` to the segment from `a` to `b`. */
function segmentDistanceSq(
    px: number,
    py: number,
    pz: number,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
): number {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const len = ux * ux + uy * uy + uz * uz;
    let t = len > 0 ? ((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / len : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = ax + t * ux - px;
    const dy = ay + t * uy - py;
    const dz = az + t * uz - pz;
    return dx * dx + dy * dy + dz * dz;
}

/** Distance from the point of `cast` at travel `cast.t` to `box` (`0` inside), into `cast.distance`. */
function measure(cast: PointCast, box: Box): void {
    const t = cast.t;
    const x = cast.px + t * cast.vx;
    const y = cast.py + t * cast.vy;
    const z = cast.pz + t * cast.vz;
    const dx = x < box.minX ? box.minX - x : x > box.maxX ? x - box.maxX : 0;
    const dy = y < box.minY ? box.minY - y : y > box.maxY ? y - box.maxY : 0;
    const dz = z < box.minZ ? box.minZ - z : z > box.maxZ ? z - box.maxZ : 0;
    cast.distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * First `t` in `[0, cast.maxT]` where the point of `cast` comes within `cast.r` of `box`, written into `out.t`;
 * `false` when it never does. The distance to a convex box along a line is convex in `t`, so a ternary search finds
 * its minimum and a bisection finds the first crossing before it.
 */
function castPointBox(cast: PointCast, box: Box, out: RayResult): boolean {
    const r = cast.r;
    cast.t = 0;
    measure(cast, box);
    if (cast.distance <= r) {
        out.t = 0;
        return true;
    }
    let lo = 0;
    let hi = cast.maxT;
    for (let i = 0; i < SEARCH_STEPS; i++) {
        const m1 = lo + (hi - lo) / 3;
        const m2 = hi - (hi - lo) / 3;
        cast.t = m1;
        measure(cast, box);
        const f1 = cast.distance;
        cast.t = m2;
        measure(cast, box);
        const f2 = cast.distance;
        if (f1 <= r || f2 <= r) {
            hi = f1 <= r ? m1 : m2;
            break;
        }
        if (f1 < f2) hi = m2;
        else lo = m1;
    }
    const tm = hi;
    cast.t = tm;
    measure(cast, box);
    if (cast.distance > r) return false;
    lo = 0;
    hi = tm;
    for (let i = 0; i < SEARCH_STEPS; i++) {
        const mid = (lo + hi) / 2;
        cast.t = mid;
        measure(cast, box);
        if (cast.distance <= r) hi = mid;
        else lo = mid;
    }
    out.t = hi;
    return true;
}

/** Normalizes the normal `out.n*` in place; `false`, leaving it unchanged, when it has no length. */
function normalize(out: RayResult): boolean {
    const len = Math.sqrt(out.nx * out.nx + out.ny * out.ny + out.nz * out.nz);
    if (len === 0) return false;
    out.nx /= len;
    out.ny /= len;
    out.nz /= len;
    return true;
}

/**
 * Spatial queries over the colliders of the game and of the active scene (`game.physics`): raycasts, overlap tests,
 * shape casts, and `pick` for 3D meshes under a canvas point.
 *
 * - Queries read the colliders as `BrioCollision` does: 2D colliders at the object's world position, 3D colliders at
 *   `transform.position` of registered root objects. Disabled colliders are skipped; `groups`, `triggers` and
 *   `exclude` filter the rest (see `BrioQueryOptions`).
 * - Directions need not be unit length; distances are measured along the normalized direction.
 * - A query that starts inside a collider reports it at distance `0` with the normal `-direction`. Touching counts as
 *   overlapping.
 * - Results go into the caller's `out` record or list when given, or into records the physics object reuses: copy
 *   what you keep past the next query. After the first queries have grown the pools, queries do not allocate.
 *
 * @example
 * ```ts
 * const hit = game.physics.raycast2D(player.transform.position, { x: 1, y: 0 }, 300, { exclude: player });
 * if (hit && hit.object.tag === "enemy") hit.object.transform.visibility = false;
 *
 * const crates = game.physics.overlapSphere3D(explosion, 4, { groups: CRATES });
 * ```
 */
export class BrioPhysics {
    readonly #host: BrioPhysicsHost;

    readonly #list2D: BrioObject2D[] = [];
    readonly #list3D: BrioObject3D[] = [];
    #count2D = 0;
    #count3D = 0;
    readonly #push2D = (object: BrioObject2D): void => {
        this.#list2D[this.#count2D++] = object;
    };
    readonly #push3D = (object: BrioObject3D): void => {
        this.#list3D[this.#count3D++] = object;
    };
    readonly #pickCandidate = (object: BrioObject3D): void => {
        this.#list3D[this.#count3D++] = object;
        object.forEachDescendant(this.#push3D);
    };

    readonly #ray = new RayResult();
    readonly #box = new Box();
    readonly #world = new ScratchVec2();
    readonly #position = new ScratchVec3();
    readonly #point = new ScratchVec3();
    readonly #caster = new Caster();
    readonly #hit2D: BrioRaycastHit2D = newHit2D();
    readonly #hit3D: BrioRaycastHit3D = newHit3D();
    readonly #hits2D: BrioRaycastHit2D[] = [];
    readonly #hits3D: BrioRaycastHit3D[] = [];
    readonly #overlaps2D: BrioObject2D[] = [];
    readonly #overlaps3D: BrioObject3D[] = [];
    readonly #pickHit: BrioPickHit = newPickHit();
    readonly #pickRay: BrioRay3D = {
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: 1 },
    };
    readonly #inverse: Mat4 = Matrix4.create();
    readonly #meshBoxes = new WeakMap<BrioMesh, MeshBox>();

    /**
     * Creates the query object of a game; `BrioGame` creates one and exposes it as `game.physics`.
     *
     * @param host Source of objects, meshes and camera
     * @internal
     */
    constructor(host: BrioPhysicsHost) {
        this.#host = host;
    }

    // #region - RAYCASTS

    /**
     * Casts a ray through the 2D colliders and returns the closest hit.
     *
     * @param origin Start point in world pixels
     * @param direction Direction of the ray (any length but zero)
     * @param maxDistance Longest distance reported (defaults to `Infinity`)
     * @param options Group, trigger and exclusion filters
     * @param out Record to write the hit into (defaults to one reused by the next 2D raycast)
     * @returns The closest hit, or `null`
     * @example
     * ```ts
     * const ground = game.physics.raycast2D(feet, { x: 0, y: 1 }, 4, { exclude: player, triggers: false });
     * const onGround = ground !== null;
     * ```
     */
    public raycast2D(
        origin: Vec2,
        direction: Vec2,
        maxDistance: number = Infinity,
        options?: BrioQueryOptions<BrioObject2D>,
        out: BrioRaycastHit2D = this.#hit2D,
    ): BrioRaycastHit2D | null {
        const found = this.#raycast2D(origin, direction, maxDistance, options, out, undefined);
        return found > 0 ? out : null;
    }

    /**
     * Casts a ray through the 2D colliders and returns every hit, closest first.
     *
     * @param origin Start point in world pixels
     * @param direction Direction of the ray (any length but zero)
     * @param maxDistance Longest distance reported (defaults to `Infinity`)
     * @param options Group, trigger and exclusion filters
     * @param out List to fill (its records are reused; defaults to one reused by the next call)
     * @returns The hits sorted by distance (`out`)
     * @example
     * ```ts
     * for (const hit of game.physics.raycastAll2D(gun, aim, 500)) damage(hit.object);
     * ```
     */
    public raycastAll2D(
        origin: Vec2,
        direction: Vec2,
        maxDistance: number = Infinity,
        options?: BrioQueryOptions<BrioObject2D>,
        out: BrioRaycastHit2D[] = this.#hits2D,
    ): BrioRaycastHit2D[] {
        const count = this.#raycast2D(origin, direction, maxDistance, options, undefined, out);
        out.length = count;
        sortByDistance(out);
        return out;
    }

    /**
     * Casts a ray through the 3D colliders and returns the closest hit.
     *
     * @param origin Start point in world units
     * @param direction Direction of the ray (any length but zero)
     * @param maxDistance Longest distance reported (defaults to `Infinity`)
     * @param options Group, trigger and exclusion filters
     * @param out Record to write the hit into (defaults to one reused by the next 3D raycast)
     * @returns The closest hit, or `null`
     * @example
     * ```ts
     * const hit = game.physics.raycast3D(camera.position, forward, 100, { groups: WORLD });
     * ```
     */
    public raycast3D(
        origin: Vec3,
        direction: Vec3,
        maxDistance: number = Infinity,
        options?: BrioQueryOptions<BrioObject3D>,
        out: BrioRaycastHit3D = this.#hit3D,
    ): BrioRaycastHit3D | null {
        const found = this.#raycast3D(origin, direction, maxDistance, options, out, undefined);
        return found > 0 ? out : null;
    }

    /**
     * Casts a ray through the 3D colliders and returns every hit, closest first.
     *
     * @param origin Start point in world units
     * @param direction Direction of the ray (any length but zero)
     * @param maxDistance Longest distance reported (defaults to `Infinity`)
     * @param options Group, trigger and exclusion filters
     * @param out List to fill (its records are reused; defaults to one reused by the next call)
     * @returns The hits sorted by distance (`out`)
     * @example
     * ```ts
     * const hits = game.physics.raycastAll3D(origin, direction, 50);
     * ```
     */
    public raycastAll3D(
        origin: Vec3,
        direction: Vec3,
        maxDistance: number = Infinity,
        options?: BrioQueryOptions<BrioObject3D>,
        out: BrioRaycastHit3D[] = this.#hits3D,
    ): BrioRaycastHit3D[] {
        const count = this.#raycast3D(origin, direction, maxDistance, options, undefined, out);
        out.length = count;
        sortByDistance(out);
        return out;
    }

    // #endregion

    // #region - OVERLAPS

    /**
     * Lists the 2D colliders that overlap a rectangle.
     *
     * @param position Top-left corner in world pixels
     * @param size Width (`x`) and height (`y`)
     * @param options Group, trigger and exclusion filters
     * @param out List to fill (defaults to one reused by the next 2D overlap)
     * @returns The overlapping objects in registration order (`out`)
     * @example
     * ```ts
     * const inside = game.physics.overlapRect2D({ x: 0, y: 0 }, { x: 64, y: 64 });
     * ```
     */
    public overlapRect2D(
        position: Vec2,
        size: Vec2,
        options?: BrioQueryOptions<BrioObject2D>,
        out: BrioObject2D[] = this.#overlaps2D,
    ): BrioObject2D[] {
        const q = this.#queryBoxScratch;
        q.minX = Math.min(position.x, position.x + size.x);
        q.minY = Math.min(position.y, position.y + size.y);
        q.maxX = Math.max(position.x, position.x + size.x);
        q.maxY = Math.max(position.y, position.y + size.y);
        q.minZ = q.maxZ = 0;
        q.radius = 0;
        return this.#overlap2D(OverlapKind.Box, q, options, out);
    }

    /**
     * Lists the 2D colliders that overlap a circle.
     *
     * @param center Center in world pixels
     * @param radius Radius in pixels
     * @param options Group, trigger and exclusion filters
     * @param out List to fill (defaults to one reused by the next 2D overlap)
     * @returns The overlapping objects in registration order (`out`)
     * @example
     * ```ts
     * const near = game.physics.overlapCircle2D(player.transform.position, 48, { groups: PICKUPS });
     * ```
     */
    public overlapCircle2D(
        center: Vec2,
        radius: number,
        options?: BrioQueryOptions<BrioObject2D>,
        out: BrioObject2D[] = this.#overlaps2D,
    ): BrioObject2D[] {
        const q = this.#queryBoxScratch;
        q.minX = q.maxX = center.x;
        q.minY = q.maxY = center.y;
        q.minZ = q.maxZ = 0;
        q.radius = radius;
        return this.#overlap2D(OverlapKind.Sphere, q, options, out);
    }

    /**
     * Lists the 3D colliders that overlap an axis-aligned box.
     *
     * @param position Minimum corner in world units
     * @param size Extent on each axis
     * @param options Group, trigger and exclusion filters
     * @param out List to fill (defaults to one reused by the next 3D overlap)
     * @returns The overlapping objects in registration order (`out`)
     * @example
     * ```ts
     * const inRoom = game.physics.overlapBox3D(room.min, room.size);
     * ```
     */
    public overlapBox3D(
        position: Vec3,
        size: Vec3,
        options?: BrioQueryOptions<BrioObject3D>,
        out: BrioObject3D[] = this.#overlaps3D,
    ): BrioObject3D[] {
        const q = this.#queryBox(position, size);
        q.radius = 0;
        return this.#overlap3D(OverlapKind.Box, q, options, out);
    }

    /**
     * Lists the 3D colliders that overlap a sphere.
     *
     * @param center Center in world units
     * @param radius Radius
     * @param options Group, trigger and exclusion filters
     * @param out List to fill (defaults to one reused by the next 3D overlap)
     * @returns The overlapping objects in registration order (`out`)
     * @example
     * ```ts
     * for (const crate of game.physics.overlapSphere3D(blast, 3)) crate.body?.applyImpulse(push(crate));
     * ```
     */
    public overlapSphere3D(
        center: Vec3,
        radius: number,
        options?: BrioQueryOptions<BrioObject3D>,
        out: BrioObject3D[] = this.#overlaps3D,
    ): BrioObject3D[] {
        const q = this.#queryBoxScratch;
        q.minX = q.maxX = center.x;
        q.minY = q.maxY = center.y;
        q.minZ = q.maxZ = center.z;
        q.radius = radius;
        return this.#overlap3D(OverlapKind.Sphere, q, options, out);
    }

    /**
     * Lists the 3D colliders that overlap a capsule: the points within `radius` of the segment `a`-`b`.
     *
     * @param a First end of the capsule's segment
     * @param b Second end of the capsule's segment
     * @param radius Radius around the segment
     * @param options Group, trigger and exclusion filters
     * @param out List to fill (defaults to one reused by the next 3D overlap)
     * @returns The overlapping objects in registration order (`out`)
     * @example
     * ```ts
     * const blocked = game.physics.overlapCapsule3D(feet, head, 0.4, { exclude: player }).length > 0;
     * ```
     */
    public overlapCapsule3D(
        a: Vec3,
        b: Vec3,
        radius: number,
        options?: BrioQueryOptions<BrioObject3D>,
        out: BrioObject3D[] = this.#overlaps3D,
    ): BrioObject3D[] {
        // The segment's ends travel in the query box: `min` holds `a`, `max` holds `b`
        const q = this.#queryBoxScratch;
        q.minX = a.x;
        q.minY = a.y;
        q.minZ = a.z;
        q.maxX = b.x;
        q.maxY = b.y;
        q.maxZ = b.z;
        q.radius = radius;
        return this.#overlap3D(OverlapKind.Capsule, q, options, out);
    }

    // #endregion

    // #region - SHAPE CASTS

    /**
     * Sweeps a circle along a direction and returns the first 2D collider it touches.
     *
     * @param center Start center in world pixels
     * @param radius Circle radius
     * @param direction Direction of travel (any length but zero)
     * @param maxDistance Longest distance reported (defaults to `Infinity`)
     * @param options Group, trigger and exclusion filters
     * @param out Record to write the hit into (defaults to the record of `raycast2D`)
     * @returns The first hit, with `distance` the travel of the center, or `null`
     * @example
     * ```ts
     * const hit = game.physics.circleCast2D(ball, 8, velocity, speed * dt, { exclude: ballObject });
     * ```
     */
    public circleCast2D(
        center: Vec2,
        radius: number,
        direction: Vec2,
        maxDistance: number = Infinity,
        options?: BrioQueryOptions<BrioObject2D>,
        out: BrioRaycastHit2D = this.#hit2D,
    ): BrioRaycastHit2D | null {
        const caster = this.#caster;
        caster.cx = center.x;
        caster.cy = center.y;
        caster.cz = 0;
        caster.radius = radius;
        caster.hx = 0;
        caster.hy = 0;
        caster.hz = 0;
        caster.dx = direction.x;
        caster.dy = direction.y;
        caster.dz = 0;
        caster.maxT = maxDistance;
        return this.#cast2D(options, out);
    }

    /**
     * Sweeps an axis-aligned rectangle along a direction and returns the first 2D collider it touches.
     *
     * @param position Start top-left corner in world pixels
     * @param size Width (`x`) and height (`y`)
     * @param direction Direction of travel (any length but zero)
     * @param maxDistance Longest distance reported (defaults to `Infinity`)
     * @param options Group, trigger and exclusion filters
     * @param out Record to write the hit into (defaults to the record of `raycast2D`)
     * @returns The first hit, with `distance` the travel of the rectangle, or `null`
     * @example
     * ```ts
     * const hit = game.physics.rectCast2D(player.transform.position, { x: 16, y: 32 }, { x: 0, y: 1 }, 2);
     * ```
     */
    public rectCast2D(
        position: Vec2,
        size: Vec2,
        direction: Vec2,
        maxDistance: number = Infinity,
        options?: BrioQueryOptions<BrioObject2D>,
        out: BrioRaycastHit2D = this.#hit2D,
    ): BrioRaycastHit2D | null {
        const caster = this.#caster;
        caster.hx = Math.abs(size.x) / 2;
        caster.hy = Math.abs(size.y) / 2;
        caster.hz = 0;
        caster.cx = position.x + caster.hx;
        caster.cy = position.y + caster.hy;
        caster.cz = 0;
        caster.radius = 0;
        caster.dx = direction.x;
        caster.dy = direction.y;
        caster.dz = 0;
        caster.maxT = maxDistance;
        return this.#cast2D(options, out);
    }

    /**
     * Sweeps a sphere along a direction and returns the first 3D collider it touches.
     *
     * @param center Start center in world units
     * @param radius Sphere radius
     * @param direction Direction of travel (any length but zero)
     * @param maxDistance Longest distance reported (defaults to `Infinity`)
     * @param options Group, trigger and exclusion filters
     * @param out Record to write the hit into (defaults to the record of `raycast3D`)
     * @returns The first hit, with `distance` the travel of the center, or `null`
     * @example
     * ```ts
     * const hit = game.physics.sphereCast3D(head, 0.3, { x: 0, y: 1, z: 0 }, 0.5);
     * ```
     */
    public sphereCast3D(
        center: Vec3,
        radius: number,
        direction: Vec3,
        maxDistance: number = Infinity,
        options?: BrioQueryOptions<BrioObject3D>,
        out: BrioRaycastHit3D = this.#hit3D,
    ): BrioRaycastHit3D | null {
        const caster = this.#caster;
        caster.cx = center.x;
        caster.cy = center.y;
        caster.cz = center.z;
        caster.radius = radius;
        caster.hx = 0;
        caster.hy = 0;
        caster.hz = 0;
        caster.dx = direction.x;
        caster.dy = direction.y;
        caster.dz = direction.z;
        caster.maxT = maxDistance;
        return this.#cast3D(options, out);
    }

    /**
     * Sweeps an axis-aligned box along a direction and returns the first 3D collider it touches.
     *
     * @param position Start minimum corner in world units
     * @param size Extent on each axis
     * @param direction Direction of travel (any length but zero)
     * @param maxDistance Longest distance reported (defaults to `Infinity`)
     * @param options Group, trigger and exclusion filters
     * @param out Record to write the hit into (defaults to the record of `raycast3D`)
     * @returns The first hit, with `distance` the travel of the box, or `null`
     * @example
     * ```ts
     * const hit = game.physics.boxCast3D(crate.transform.position, { x: 1, y: 1, z: 1 }, push, 2);
     * ```
     */
    public boxCast3D(
        position: Vec3,
        size: Vec3,
        direction: Vec3,
        maxDistance: number = Infinity,
        options?: BrioQueryOptions<BrioObject3D>,
        out: BrioRaycastHit3D = this.#hit3D,
    ): BrioRaycastHit3D | null {
        const caster = this.#caster;
        caster.hx = Math.abs(size.x) / 2;
        caster.hy = Math.abs(size.y) / 2;
        caster.hz = Math.abs(size.z) / 2;
        caster.cx = position.x + caster.hx;
        caster.cy = position.y + caster.hy;
        caster.cz = position.z + caster.hz;
        caster.radius = 0;
        caster.dx = direction.x;
        caster.dy = direction.y;
        caster.dz = direction.z;
        caster.maxT = maxDistance;
        return this.#cast3D(options, out);
    }

    // #endregion

    // #region - INTERNAL ENTRIES

    /**
     * `circleCast2D` or `rectCast2D` for the shape in `query` (its direction need not be unit length; `query` is
     * left as given). For hot paths that would otherwise pass fractional numbers as arguments.
     *
     * @internal
     */
    public castShape2D(
        query: Caster,
        options: BrioQueryOptions<BrioObject2D> | undefined,
        out: BrioRaycastHit2D,
    ): BrioRaycastHit2D | null {
        this.#useQuery(query);
        return this.#cast2D(options, out);
    }

    /**
     * `sphereCast3D` or `boxCast3D` for the shape in `query`, as `castShape2D`.
     *
     * @internal
     */
    public castShape3D(
        query: Caster,
        options: BrioQueryOptions<BrioObject3D> | undefined,
        out: BrioRaycastHit3D,
    ): BrioRaycastHit3D | null {
        this.#useQuery(query);
        return this.#cast3D(options, out);
    }

    /**
     * `overlapCircle2D` or `overlapRect2D` for the shape in `query` (its direction and `maxT` are not read). Writes
     * the objects into `out[0]` onward and returns their count, leaving `out.length` as it is: a list that keeps its
     * length keeps its storage.
     *
     * @internal
     */
    public overlapShape2D(
        query: Caster,
        options: BrioQueryOptions<BrioObject2D> | undefined,
        out: BrioObject2D[],
    ): number {
        this.#useQuery(query);
        const kind = this.#queryFromCaster();
        return this.#collectOverlaps2D(kind, this.#queryBoxScratch, options, out);
    }

    /**
     * `overlapSphere3D` or `overlapBox3D` for the shape in `query`, as `overlapShape2D`.
     *
     * @internal
     */
    public overlapShape3D(
        query: Caster,
        options: BrioQueryOptions<BrioObject3D> | undefined,
        out: BrioObject3D[],
    ): number {
        this.#useQuery(query);
        const kind = this.#queryFromCaster();
        return this.#collectOverlaps3D(kind, this.#queryBoxScratch, options, out);
    }

    /** Copies a caller's shape into `#caster`, which the casts may change. */
    #useQuery(query: Caster): void {
        const caster = this.#caster;
        caster.cx = query.cx;
        caster.cy = query.cy;
        caster.cz = query.cz;
        caster.dx = query.dx;
        caster.dy = query.dy;
        caster.dz = query.dz;
        caster.radius = query.radius;
        caster.hx = query.hx;
        caster.hy = query.hy;
        caster.hz = query.hz;
        caster.maxT = query.maxT;
    }

    /** The overlap box of `#caster` into `#queryBoxScratch`: a sphere when it has a radius, else its box. */
    #queryFromCaster(): OverlapKind {
        const caster = this.#caster;
        const q = this.#queryBoxScratch;
        q.minX = caster.cx - caster.hx;
        q.minY = caster.cy - caster.hy;
        q.minZ = caster.cz - caster.hz;
        q.maxX = caster.cx + caster.hx;
        q.maxY = caster.cy + caster.hy;
        q.maxZ = caster.cz + caster.hz;
        q.radius = caster.radius;
        return caster.radius > 0 ? OverlapKind.Sphere : OverlapKind.Box;
    }

    // #endregion

    // #region - PICK

    /**
     * Finds the closest visible 3D object under a canvas point, testing the ray of the camera against each mesh's
     * bounding box (in the object's space, so rotation and scale count) and, with `triangles`, against its
     * triangles. Child parts are tested too; colliders are not needed.
     *
     * @param x Canvas X in CSS pixels (as `game.mouse.position.x`)
     * @param y Canvas Y in CSS pixels
     * @param options Camera, triangle test and filter
     * @param out Record to write the hit into (defaults to one reused by the next pick)
     * @returns The closest hit, or `null` when nothing is under the point or there is no 3D camera
     * @example
     * ```ts
     * game.mouse.onClick(() => {
     *     const hit = game.pick(game.mouse.position.x, game.mouse.position.y, { triangles: true });
     *     if (hit) select(hit.object);
     * });
     * ```
     */
    public pick(
        x: number,
        y: number,
        options?: BrioPickOptions,
        out: BrioPickHit = this.#pickHit,
    ): BrioPickHit | null {
        const host = this.#host;
        const camera = options?.camera ?? host.camera3D();
        if (!camera) return null;
        const ray = camera.screenToRay(x, y, host.width, host.height, this.#pickRay);
        this.#count3D = 0;
        host.forEachObject3D(this.#pickCandidate);
        const list = this.#list3D;
        const triangles = options?.triangles === true;
        const filter = options?.filter;
        const result = this.#ray;
        let best = Infinity;
        for (let i = 0; i < this.#count3D; i++) {
            const object = list[i];
            list[i] = undefined as never;
            if (!object.transform.visibility || !object.mesh) continue;
            const mesh = host.mesh(object.mesh);
            if (!mesh || (filter && !filter(object))) continue;
            const box = this.#meshBox(mesh);
            if (box.empty) continue;
            const inv = Matrix4.invert(this.#inverse, object.transform.worldMatrix);
            const o = ray.origin;
            const d = ray.direction;
            // The ray in the object's space: the same `t` reaches the same point, so distances stay in world units
            const local = RAY;
            local.ox = inv[0] * o.x + inv[4] * o.y + inv[8] * o.z + inv[12];
            local.oy = inv[1] * o.x + inv[5] * o.y + inv[9] * o.z + inv[13];
            local.oz = inv[2] * o.x + inv[6] * o.y + inv[10] * o.z + inv[14];
            local.dx = inv[0] * d.x + inv[4] * d.y + inv[8] * d.z;
            local.dy = inv[1] * d.x + inv[5] * d.y + inv[9] * d.z;
            local.dz = inv[2] * d.x + inv[6] * d.y + inv[10] * d.z;
            local.maxT = best;
            if (!rayBox(local, box, result)) continue;
            let triangle = -1;
            if (triangles) {
                triangle = rayMesh(local, mesh, result);
                if (triangle < 0) continue;
            } else if (result.t === 0) {
                continue; // The camera is inside the box: not a pick
            }
            if (result.t >= best) continue;
            best = result.t;
            out.object = object;
            out.triangle = triangle;
            out.distance = result.t;
            out.point.x = o.x + d.x * result.t;
            out.point.y = o.y + d.y * result.t;
            out.point.z = o.z + d.z * result.t;
            // Normals go to world space through the inverse transpose
            const nx = inv[0] * result.nx + inv[1] * result.ny + inv[2] * result.nz;
            const ny = inv[4] * result.nx + inv[5] * result.ny + inv[6] * result.nz;
            const nz = inv[8] * result.nx + inv[9] * result.ny + inv[10] * result.nz;
            const len = Math.hypot(nx, ny, nz) || 1;
            out.normal.x = nx / len;
            out.normal.y = ny / len;
            out.normal.z = nz / len;
        }
        this.#count3D = 0;
        return best < Infinity ? out : null;
    }

    // #endregion

    // #region - INTERNALS

    /** Collects the registered 2D objects into the reused list and returns their count. */
    #collect2D(): number {
        this.#count2D = 0;
        this.#host.forEachObject2D(this.#push2D);
        return this.#count2D;
    }

    /** Collects the registered 3D root objects into the reused list and returns their count. */
    #collect3D(): number {
        this.#count3D = 0;
        this.#host.forEachObject3D(this.#push3D);
        return this.#count3D;
    }

    /** Drops the references the last collection kept. */
    #release(): void {
        // A loop: in V8, `fill(undefined, ...)` made the stores of the next collection allocate
        const list2D = this.#list2D;
        for (let i = 0; i < this.#count2D; i++) list2D[i] = undefined as never;
        const list3D = this.#list3D;
        for (let i = 0; i < this.#count3D; i++) list3D[i] = undefined as never;
        this.#count2D = 0;
        this.#count3D = 0;
    }

    /** The world box of a 2D collider into `#box` (with the radius of a circle), read from the ECS slot. */
    #box2D(object: BrioObject2D, collision: CollisionType): Box {
        const world = object.transform.getWorldPosition(this.#world);
        const box = this.#box;
        box.minX = world.x + collision.pos.x;
        box.minY = world.y + collision.pos.y;
        // A circle's bounds are the square around it (its radius uses the smaller side, as in `BrioCollision`)
        if (collision.shape === "circle") {
            const radius = Math.min(collision.size.x, collision.size.y) / 2;
            box.radius = radius;
            box.maxX = box.minX + 2 * radius;
            box.maxY = box.minY + 2 * radius;
        } else {
            box.radius = -1;
            box.maxX = box.minX + collision.size.x;
            box.maxY = box.minY + collision.size.y;
        }
        box.minZ = 0;
        box.maxZ = 0;
        return box;
    }

    /** The world box of a 3D collider (its bounds and radius for a sphere) into `#box`, read from the ECS slot. */
    #box3D(object: BrioObject3D, collision: Collision3DType): Box {
        const p = object.transform.copyPosition(this.#position);
        const box = this.#box;
        box.minX = p.x + collision.pos.x;
        box.minY = p.y + collision.pos.y;
        box.minZ = p.z + collision.pos.z;
        const sphere = collision.shape === "sphere";
        box.radius = sphere ? collision.size.x / 2 : -1;
        box.maxX = box.minX + collision.size.x;
        box.maxY = box.minY + (sphere ? collision.size.x : collision.size.y);
        box.maxZ = box.minZ + (sphere ? collision.size.x : collision.size.z);
        return box;
    }

    readonly #queryBoxScratch = new Box();

    #queryBox(position: Vec3, size: Vec3): Box {
        const q = this.#queryBoxScratch;
        q.minX = Math.min(position.x, position.x + size.x);
        q.minY = Math.min(position.y, position.y + size.y);
        q.minZ = Math.min(position.z, position.z + size.z);
        q.maxX = Math.max(position.x, position.x + size.x);
        q.maxY = Math.max(position.y, position.y + size.y);
        q.maxZ = Math.max(position.z, position.z + size.z);
        return q;
    }

    #raycast2D(
        origin: Vec2,
        direction: Vec2,
        maxDistance: number,
        options: BrioQueryOptions<BrioObject2D> | undefined,
        first: BrioRaycastHit2D | undefined,
        all: BrioRaycastHit2D[] | undefined,
    ): number {
        const len = Math.hypot(direction.x, direction.y);
        if (len === 0 || !(maxDistance >= 0)) return 0;
        const ray = RAY;
        ray.ox = origin.x;
        ray.oy = origin.y;
        ray.oz = 0;
        ray.dx = direction.x / len;
        ray.dy = direction.y / len;
        ray.dz = 0;
        ray.cz = 0;
        const count = this.#collect2D();
        const list = this.#list2D;
        const r = this.#ray;
        const point = this.#point;
        let best = maxDistance;
        let found = 0;
        for (let i = 0; i < count; i++) {
            const object = list[i];
            const collision = object.collision;
            if (!accepts(collision, object, options)) continue;
            const box = this.#box2D(object, collision);
            ray.maxT = first ? best : maxDistance;
            let hit: boolean;
            if (box.radius >= 0) {
                ray.cx = box.minX + box.radius;
                ray.cy = box.minY + box.radius;
                ray.r = box.radius;
                hit = raySphere(ray, r);
            } else {
                hit = rayBox(ray, box, r);
            }
            if (!hit) continue;
            if (first && found > 0 && r.t >= best) continue;
            point.x = ray.ox + ray.dx * r.t;
            point.y = ray.oy + ray.dy * r.t;
            if (first) {
                best = r.t;
                found = 1;
                writeHit2D(first, object, point, r);
            } else if (all) {
                const record = all[found] ?? (all[found] = newHit2D());
                writeHit2D(record, object, point, r);
                found++;
            }
        }
        this.#release();
        return found;
    }

    #raycast3D(
        origin: Vec3,
        direction: Vec3,
        maxDistance: number,
        options: BrioQueryOptions<BrioObject3D> | undefined,
        first: BrioRaycastHit3D | undefined,
        all: BrioRaycastHit3D[] | undefined,
    ): number {
        const len = Math.hypot(direction.x, direction.y, direction.z);
        if (len === 0 || !(maxDistance >= 0)) return 0;
        const ray = RAY;
        ray.ox = origin.x;
        ray.oy = origin.y;
        ray.oz = origin.z;
        ray.dx = direction.x / len;
        ray.dy = direction.y / len;
        ray.dz = direction.z / len;
        const count = this.#collect3D();
        const list = this.#list3D;
        const r = this.#ray;
        const point = this.#point;
        let best = maxDistance;
        let found = 0;
        for (let i = 0; i < count; i++) {
            const object = list[i];
            const collision = object.collision;
            if (!accepts(collision, object, options)) continue;
            const box = this.#box3D(object, collision);
            ray.maxT = first ? best : maxDistance;
            let hit: boolean;
            if (box.radius >= 0) {
                ray.cx = box.minX + box.radius;
                ray.cy = box.minY + box.radius;
                ray.cz = box.minZ + box.radius;
                ray.r = box.radius;
                hit = raySphere(ray, r);
            } else {
                hit = rayBox(ray, box, r);
            }
            if (!hit) continue;
            if (first && found > 0 && r.t >= best) continue;
            point.x = ray.ox + ray.dx * r.t;
            point.y = ray.oy + ray.dy * r.t;
            point.z = ray.oz + ray.dz * r.t;
            if (first) {
                best = r.t;
                found = 1;
                writeHit3D(first, object, point, r);
            } else if (all) {
                const record = all[found] ?? (all[found] = newHit3D());
                writeHit3D(record, object, point, r);
                found++;
            }
        }
        this.#release();
        return found;
    }

    #overlap2D(
        kind: OverlapKind,
        q: Box,
        options: BrioQueryOptions<BrioObject2D> | undefined,
        out: BrioObject2D[],
    ): BrioObject2D[] {
        out.length = this.#collectOverlaps2D(kind, q, options, out);
        return out;
    }

    #overlap3D(
        kind: OverlapKind,
        q: Box,
        options: BrioQueryOptions<BrioObject3D> | undefined,
        out: BrioObject3D[],
    ): BrioObject3D[] {
        out.length = this.#collectOverlaps3D(kind, q, options, out);
        return out;
    }

    /** Writes the 2D colliders that overlap `q` into `out` from index `0` and returns their count. */
    #collectOverlaps2D(
        kind: OverlapKind,
        q: Box,
        options: BrioQueryOptions<BrioObject2D> | undefined,
        out: BrioObject2D[],
    ): number {
        const count = this.#collect2D();
        const list = this.#list2D;
        let n = 0;
        for (let i = 0; i < count; i++) {
            const object = list[i];
            const collision = object.collision;
            if (!accepts(collision, object, options)) continue;
            if (overlaps(kind, q, this.#box2D(object, collision))) out[n++] = object;
        }
        this.#release();
        return n;
    }

    /** Writes the 3D colliders that overlap `q` into `out` from index `0` and returns their count. */
    #collectOverlaps3D(
        kind: OverlapKind,
        q: Box,
        options: BrioQueryOptions<BrioObject3D> | undefined,
        out: BrioObject3D[],
    ): number {
        const count = this.#collect3D();
        const list = this.#list3D;
        let n = 0;
        for (let i = 0; i < count; i++) {
            const object = list[i];
            const collision = object.collision;
            if (!accepts(collision, object, options)) continue;
            if (overlaps(kind, q, this.#box3D(object, collision))) out[n++] = object;
        }
        this.#release();
        return n;
    }

    /**
     * Shared 2D shape cast: a circle of radius `radius` (`hx = hy = 0`) or a rectangle of half extents `hx`, `hy`,
     * centered at `(cx, cy)`.
     */
    #cast2D(
        options: BrioQueryOptions<BrioObject2D> | undefined,
        out: BrioRaycastHit2D,
    ): BrioRaycastHit2D | null {
        const caster = this.#caster;
        const len = Math.hypot(caster.dx, caster.dy);
        if (len === 0 || !(caster.maxT >= 0)) return null;
        caster.dx /= len;
        caster.dy /= len;
        caster.dz = 0;
        const count = this.#collect2D();
        const list = this.#list2D;
        const r = this.#ray;
        let found = false;
        for (let i = 0; i < count; i++) {
            const object = list[i];
            const collision = object.collision;
            if (!accepts(collision, object, options)) continue;
            this.#box2D(object, collision);
            if (!this.#sweep()) continue;
            if (found && r.t >= caster.maxT) continue;
            caster.maxT = r.t;
            found = true;
            writeHit2D(out, object, this.#point, r);
        }
        this.#release();
        return found ? out : null;
    }

    /** Shared 3D shape cast: a sphere (`hx = hy = hz = 0`) or a box of half extents `hx`, `hy`, `hz`. */
    #cast3D(
        options: BrioQueryOptions<BrioObject3D> | undefined,
        out: BrioRaycastHit3D,
    ): BrioRaycastHit3D | null {
        const caster = this.#caster;
        const len = Math.hypot(caster.dx, caster.dy, caster.dz);
        if (len === 0 || !(caster.maxT >= 0)) return null;
        caster.dx /= len;
        caster.dy /= len;
        caster.dz /= len;
        const count = this.#collect3D();
        const list = this.#list3D;
        const r = this.#ray;
        let found = false;
        for (let i = 0; i < count; i++) {
            const object = list[i];
            const collision = object.collision;
            if (!accepts(collision, object, options)) continue;
            this.#box3D(object, collision);
            if (!this.#sweep()) continue;
            if (found && r.t >= caster.maxT) continue;
            caster.maxT = r.t;
            found = true;
            writeHit3D(out, object, this.#point, r);
        }
        this.#release();
        return found ? out : null;
    }

    readonly #expanded = new Box();

    /**
     * Sweeps `#caster` against the target box in `#box`, or the sphere in it when `radius >= 0`, up to
     * `#caster.maxT`. Writes the travel and the normal into `#ray` and the contact point into `#point`. The box is
     * read from the field rather than received as an argument: in Chromium, the loads of its numeric fields through
     * a parameter of this method were generic and allocated a number per collider.
     */
    #sweep(): boolean {
        const box = this.#box;
        const c = this.#caster;
        const r = this.#ray;
        const contact = this.#point;
        const cx = c.cx;
        const cy = c.cy;
        const cz = c.cz;
        const dx = c.dx;
        const dy = c.dy;
        const dz = c.dz;
        const rA = c.radius;
        const rB = box.radius;
        const maxT = c.maxT;
        const boxCaster = rA === 0;
        if (rB >= 0) {
            const sx = (box.minX + box.maxX) / 2;
            const sy = (box.minY + box.maxY) / 2;
            const sz = (box.minZ + box.maxZ) / 2;
            if (!boxCaster) {
                // Sphere against sphere: a ray against the sum of the radii
                const ray = RAY;
                ray.ox = cx;
                ray.oy = cy;
                ray.oz = cz;
                ray.dx = dx;
                ray.dy = dy;
                ray.dz = dz;
                ray.cx = sx;
                ray.cy = sy;
                ray.cz = sz;
                ray.r = rA + rB;
                ray.maxT = maxT;
                if (!raySphere(ray, r)) return false;
                if (r.t === 0) {
                    r.nx = cx - sx;
                    r.ny = cy - sy;
                    r.nz = cz - sz;
                    if (!normalize(r)) {
                        r.nx = -dx;
                        r.ny = -dy;
                        r.nz = -dz;
                    }
                }
            } else {
                // Box against sphere: the sphere's center against the box moving the other way
                const caster = this.#expanded;
                caster.minX = cx - c.hx;
                caster.minY = cy - c.hy;
                caster.minZ = cz - c.hz;
                caster.maxX = cx + c.hx;
                caster.maxY = cy + c.hy;
                caster.maxZ = cz + c.hz;
                const cast = POINT_CAST;
                cast.px = sx;
                cast.py = sy;
                cast.pz = sz;
                cast.vx = -dx;
                cast.vy = -dy;
                cast.vz = -dz;
                cast.r = rB;
                // Past this travel the caster only moves away from the target
                const along = (sx - cx) * dx + (sy - cy) * dy + (sz - cz) * dz;
                cast.maxT = Math.max(0, Math.min(maxT, along + c.hx + c.hy + c.hz + rB));
                if (!castPointBox(cast, caster, r) || r.t > maxT) return false;
                const t = r.t;
                // The closest point of the moved box to the sphere's center lies on the sphere's surface
                r.nx = Math.max(caster.minX + t * dx, Math.min(sx, caster.maxX + t * dx)) - sx;
                r.ny = Math.max(caster.minY + t * dy, Math.min(sy, caster.maxY + t * dy)) - sy;
                r.nz = Math.max(caster.minZ + t * dz, Math.min(sz, caster.maxZ + t * dz)) - sz;
                if (!normalize(r)) {
                    r.nx = -dx;
                    r.ny = -dy;
                    r.nz = -dz;
                }
            }
            contact.x = sx + r.nx * rB;
            contact.y = sy + r.ny * rB;
            contact.z = sz + r.nz * rB;
            return true;
        }
        if (boxCaster) {
            // Box against box: the center as a ray against the target grown by the half extents
            const grown = this.#expanded;
            grown.minX = box.minX - c.hx;
            grown.minY = box.minY - c.hy;
            grown.minZ = box.minZ - c.hz;
            grown.maxX = box.maxX + c.hx;
            grown.maxY = box.maxY + c.hy;
            grown.maxZ = box.maxZ + c.hz;
            const ray = RAY;
            ray.ox = cx;
            ray.oy = cy;
            ray.oz = cz;
            ray.dx = dx;
            ray.dy = dy;
            ray.dz = dz;
            ray.maxT = maxT;
            if (!rayBox(ray, grown, r)) return false;
            if (r.t === 0) {
                r.nx = -dx;
                r.ny = -dy;
                r.nz = -dz;
            }
            contact.x = Math.max(box.minX, Math.min(cx + dx * r.t, box.maxX));
            contact.y = Math.max(box.minY, Math.min(cy + dy * r.t, box.maxY));
            contact.z = Math.max(box.minZ, Math.min(cz + dz * r.t, box.maxZ));
            return true;
        }
        // Sphere against box
        const cast = POINT_CAST;
        cast.px = cx;
        cast.py = cy;
        cast.pz = cz;
        cast.vx = dx;
        cast.vy = dy;
        cast.vz = dz;
        cast.r = rA;
        const along =
            ((box.minX + box.maxX) / 2 - cx) * dx +
            ((box.minY + box.maxY) / 2 - cy) * dy +
            ((box.minZ + box.maxZ) / 2 - cz) * dz;
        const reach = box.maxX - box.minX + box.maxY - box.minY + box.maxZ - box.minZ + rA;
        cast.maxT = Math.max(0, Math.min(maxT, along + reach));
        if (!castPointBox(cast, box, r) || r.t > maxT) return false;
        const t = r.t;
        const px = cx + dx * t;
        const py = cy + dy * t;
        const pz = cz + dz * t;
        contact.x = Math.max(box.minX, Math.min(px, box.maxX));
        contact.y = Math.max(box.minY, Math.min(py, box.maxY));
        contact.z = Math.max(box.minZ, Math.min(pz, box.maxZ));
        r.nx = px - contact.x;
        r.ny = py - contact.y;
        r.nz = pz - contact.z;
        if (!normalize(r)) {
            r.nx = -dx;
            r.ny = -dy;
            r.nz = -dz;
        }
        return true;
    }

    /** Local bounds of `mesh`, cached until its positions array is replaced. */
    #meshBox(mesh: BrioMesh): MeshBox {
        const positions = mesh.positions;
        let box = this.#meshBoxes.get(mesh);
        if (box && box.positions === positions) return box;
        box = new MeshBox(positions);
        box.empty = positions.length < 3;
        if (!box.empty) {
            box.minX = box.maxX = positions[0];
            box.minY = box.maxY = positions[1];
            box.minZ = box.maxZ = positions[2];
            for (let i = 3; i < positions.length; i += 3) {
                const x = positions[i];
                const y = positions[i + 1];
                const z = positions[i + 2];
                if (x < box.minX) box.minX = x;
                if (x > box.maxX) box.maxX = x;
                if (y < box.minY) box.minY = y;
                if (y > box.maxY) box.maxY = y;
                if (z < box.minZ) box.minZ = z;
                if (z > box.maxZ) box.maxZ = z;
            }
        }
        this.#meshBoxes.set(mesh, box);
        return box;
    }

    // #endregion
}

/**
 * Möller-Trumbore test of `ray` against every triangle of `mesh` (local space). Writes the closest `t` below
 * `ray.maxT` and the triangle's normal (facing the ray) into `out`, and returns the triangle index, or `-1`.
 */
function rayMesh(ray: Ray, mesh: BrioMesh, out: RayResult): number {
    const ox = ray.ox;
    const oy = ray.oy;
    const oz = ray.oz;
    const dx = ray.dx;
    const dy = ray.dy;
    const dz = ray.dz;
    const maxT = ray.maxT;
    const p = mesh.positions;
    const indices = mesh.indices;
    const triangles = indices.length > 0 ? indices.length / 3 : p.length / 9;
    let best = maxT;
    let hit = -1;
    for (let tri = 0; tri < triangles; tri++) {
        const i0 = (indices.length > 0 ? indices[tri * 3] : tri * 3) * 3;
        const i1 = (indices.length > 0 ? indices[tri * 3 + 1] : tri * 3 + 1) * 3;
        const i2 = (indices.length > 0 ? indices[tri * 3 + 2] : tri * 3 + 2) * 3;
        const e1x = p[i1] - p[i0];
        const e1y = p[i1 + 1] - p[i0 + 1];
        const e1z = p[i1 + 2] - p[i0 + 2];
        const e2x = p[i2] - p[i0];
        const e2y = p[i2 + 1] - p[i0 + 1];
        const e2z = p[i2 + 2] - p[i0 + 2];
        const hx = dy * e2z - dz * e2y;
        const hy = dz * e2x - dx * e2z;
        const hz = dx * e2y - dy * e2x;
        const det = e1x * hx + e1y * hy + e1z * hz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - p[i0];
        const sy = oy - p[i0 + 1];
        const sz = oz - p[i0 + 2];
        const u = (sx * hx + sy * hy + sz * hz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (t <= 0 || t >= best) continue;
        best = t;
        hit = tri;
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        if (nx * dx + ny * dy + nz * dz > 0) {
            nx = -nx;
            ny = -ny;
            nz = -nz;
        }
        out.nx = nx;
        out.ny = ny;
        out.nz = nz;
    }
    if (hit >= 0) out.t = best;
    return hit;
}

/** Shape of an overlap query. */
const enum OverlapKind {
    /** The query box `q`. */
    Box,
    /** A sphere (circle) at `q.min` of radius `radius`. */
    Sphere,
    /** A capsule from `q.min` to `q.max` of radius `radius`. */
    Capsule,
}

/**
 * Whether a query shape `q` (radius `q.radius`) overlaps a collider whose bounds are `box`: the sphere of radius
 * `box.radius` centered in `box` when it is `>= 0`, the box itself otherwise. Touching counts.
 */
function overlaps(kind: OverlapKind, q: Box, box: Box): boolean {
    const r = box.radius;
    const radius = q.radius;
    const sphere = r >= 0;
    const sx = (box.minX + box.maxX) / 2;
    const sy = (box.minY + box.maxY) / 2;
    const sz = (box.minZ + box.maxZ) / 2;
    if (kind === OverlapKind.Box) {
        if (sphere) return distanceToBox(sx, sy, sz, q) <= r;
        return (
            box.minX <= q.maxX &&
            box.maxX >= q.minX &&
            box.minY <= q.maxY &&
            box.maxY >= q.minY &&
            box.minZ <= q.maxZ &&
            box.maxZ >= q.minZ
        );
    }
    if (kind === OverlapKind.Sphere) {
        if (sphere) {
            const dx = sx - q.minX;
            const dy = sy - q.minY;
            const dz = sz - q.minZ;
            return dx * dx + dy * dy + dz * dz <= (r + radius) * (r + radius);
        }
        return distanceToBox(q.minX, q.minY, q.minZ, box) <= radius;
    }
    // Capsule: the segment runs from q.min to q.max
    if (sphere) {
        const reach = r + radius;
        return (
            segmentDistanceSq(sx, sy, sz, q.minX, q.minY, q.minZ, q.maxX, q.maxY, q.maxZ) <=
            reach * reach
        );
    }
    // The distance to the box along the segment is convex: overlap when it comes within `radius` in [0, 1]
    const cast = POINT_CAST;
    cast.px = q.minX;
    cast.py = q.minY;
    cast.pz = q.minZ;
    cast.vx = q.maxX - q.minX;
    cast.vy = q.maxY - q.minY;
    cast.vz = q.maxZ - q.minZ;
    cast.r = radius;
    cast.maxT = 1;
    return castPointBox(cast, box, CAPSULE_RESULT);
}

/** Unused travel of the capsule overlap test. */
const CAPSULE_RESULT = new RayResult();

/** Whether a query with `options` reports this collider. */
function accepts<T, C extends { enabled: boolean; colliderType: string; groups?: number }>(
    collision: C | undefined,
    object: T,
    options: BrioQueryOptions<T> | undefined,
): collision is C {
    if (!collision || !collision.enabled) return false;
    if (options === undefined) return true;
    if (options.exclude === object) return false;
    if (options.triggers === false && collision.colliderType === "trigger") return false;
    if (((collision.groups ?? 1) & (options.groups ?? ALL_GROUPS)) === 0) return false;
    return options.filter === undefined || options.filter(object);
}

/** A reused 2D hit record (its vectors keep unboxed number fields). */
class Hit2D implements BrioRaycastHit2D {
    public object: BrioObject2D = undefined as never;
    public readonly point = new ScratchVec2();
    public readonly normal = new ScratchVec2();
    public distance = 0;
}

/** A reused 3D hit record. */
class Hit3D implements BrioRaycastHit3D {
    public object: BrioObject3D = undefined as never;
    public readonly point = new ScratchVec3();
    public readonly normal = new ScratchVec3();
    public distance = 0;
}

/** A reused pick record. */
class PickHit extends Hit3D implements BrioPickHit {
    public triangle = -1;
}

function newHit2D(): BrioRaycastHit2D {
    return new Hit2D();
}

function newHit3D(): BrioRaycastHit3D {
    return new Hit3D();
}

function newPickHit(): BrioPickHit {
    return new PickHit();
}

/** Writes a 2D hit at `point` with the normal and distance of `r` (`+ 0` turns a `-0` normal into `0`). */
function writeHit2D(
    hit: BrioRaycastHit2D,
    object: BrioObject2D,
    point: { x: number; y: number },
    r: RayResult,
): void {
    hit.object = object;
    hit.point.x = point.x;
    hit.point.y = point.y;
    hit.normal.x = r.nx + 0;
    hit.normal.y = r.ny + 0;
    hit.distance = r.t;
}

/** Writes a 3D hit at `point` with the normal and distance of `r`. */
function writeHit3D(
    hit: BrioRaycastHit3D,
    object: BrioObject3D,
    point: { x: number; y: number; z: number },
    r: RayResult,
): void {
    hit.object = object;
    hit.point.x = point.x;
    hit.point.y = point.y;
    hit.point.z = point.z;
    hit.normal.x = r.nx + 0;
    hit.normal.y = r.ny + 0;
    hit.normal.z = r.nz + 0;
    hit.distance = r.t;
}

/** Insertion sort by distance: hit lists are short, and it does not allocate. */
function sortByDistance(hits: { distance: number }[]): void {
    for (let i = 1; i < hits.length; i++) {
        const hit = hits[i];
        let j = i - 1;
        while (j >= 0 && hits[j].distance > hit.distance) {
            hits[j + 1] = hits[j];
            j--;
        }
        hits[j + 1] = hit;
    }
}
