import type { BrioObject2D } from "../objects/BrioObject2D";
import type { BrioObject3D } from "../objects/BrioObject3D";
import { sortInPlace } from "../tools/sort";
import {
    RIGIDBODY_ACCELERATION_OFFSET,
    RIGIDBODY_FRICTION_OFFSET,
    RIGIDBODY_MASS_OFFSET,
    RIGIDBODY_RESTITUTION_OFFSET,
    RIGIDBODY_VELOCITY_OFFSET,
} from "../ecs/ComponentStorage";
import type { BrioRigidBody } from "./BrioRigidBody";
import { ScratchVec2 } from "../math/scratch";

/** Whether `body` moves: attached and not static. */
function isDynamic(body: BrioRigidBody | undefined): body is BrioRigidBody {
    return body !== undefined && !body.isStatic;
}

/**
 * A solid collider of one step, pooled between steps: its bounds (kept up to date as the pass moves it), its shape,
 * and the ECS slots the pass reads and writes directly, so a contact touches typed arrays and numbers only (no
 * accessor call per contact, which would box floating-point values).
 */
interface SweepEntry<T> {
    object: T | undefined;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
    /** Radius of a circle or sphere collider (`-1` for a box). */
    radius: number;
    /** Transform slot buffer and index of the position. */
    position: Float32Array | undefined;
    positionBase: number;
    /** Rigid-body slot buffer and index of the velocity, for a dynamic body (`undefined` otherwise). */
    velocity: Float32Array | undefined;
    velocityBase: number;
    inverseMass: number;
    restitution: number;
    /** Whether the position moved during the pass (the transform is told once, after the pass). */
    moved: boolean;
}

function newEntry<T>(): SweepEntry<T> {
    return {
        object: undefined,
        minX: 0,
        maxX: 0,
        minY: 0,
        maxY: 0,
        minZ: 0,
        maxZ: 0,
        radius: -1,
        position: undefined,
        positionBase: 0,
        velocity: undefined,
        velocityBase: 0,
        inverseMass: 0,
        restitution: 0,
        moved: false,
    };
}

/**
 * Sweep order: left edge, then insertion order (the sort is stable). Returns -1 / 0 / 1, never a fractional
 * difference, so the result is not boxed when the shared `sortInPlace` calls it without inlining.
 */
const compareSweep = (a: SweepEntry<unknown>, b: SweepEntry<unknown>): number =>
    a.minX < b.minX ? -1 : a.minX > b.minX ? 1 : 0;

/**
 * Minimum translation vector `[x, y, z]` that pushes `a` out of `b`, written into `out`, from their bounds, with the rules of
 * `BrioCollision.computeMTV` (2D, `dims = 2`) and `computeMTV3D` (`dims = 3`). Returns `false` when they do not
 * overlap or only touch.
 */
function contactOf(
    a: SweepEntry<unknown>,
    b: SweepEntry<unknown>,
    dims: number,
    out: Float64Array,
): boolean {
    const roundA = a.radius >= 0;
    const roundB = b.radius >= 0;
    if (roundA && roundB) {
        const dx = (a.minX + a.maxX) / 2 - (b.minX + b.maxX) / 2;
        const dy = (a.minY + a.maxY) / 2 - (b.minY + b.maxY) / 2;
        const dz = (a.minZ + a.maxZ) / 2 - (b.minZ + b.maxZ) / 2;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const overlap = a.radius + b.radius - dist;
        if (overlap <= 0) return false;
        if (dist === 0) {
            out[0] = overlap;
            out[1] = 0;
            out[2] = 0;
            return true;
        }
        const k = overlap / dist;
        out[0] = dx * k;
        out[1] = dy * k;
        out[2] = dz * k;
        return true;
    }
    if (roundA || roundB) {
        const round = roundA ? a : b;
        const box = roundA ? b : a;
        const r = round.radius;
        const cx = (round.minX + round.maxX) / 2;
        const cy = (round.minY + round.maxY) / 2;
        const cz = (round.minZ + round.maxZ) / 2;
        const dx = cx - Math.max(box.minX, Math.min(cx, box.maxX));
        const dy = cy - Math.max(box.minY, Math.min(cy, box.maxY));
        const dz = cz - Math.max(box.minZ, Math.min(cz, box.maxZ));
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        let nx = 0;
        let ny = 0;
        let nz = 0;
        let depth: number;
        if (dist > 0) {
            if (dist >= r) return false;
            nx = dx / dist;
            ny = dy / dist;
            nz = dz / dist;
            depth = r - dist;
        } else {
            // Center inside the box: leave through the nearest face
            const left = cx - box.minX;
            const right = box.maxX - cx;
            const top = cy - box.minY;
            const bottom = box.maxY - cy;
            let nearest = Math.min(left, right, top, bottom);
            if (dims === 3) nearest = Math.min(nearest, cz - box.minZ, box.maxZ - cz);
            if (nearest === left) nx = -1;
            else if (nearest === right) nx = 1;
            else if (nearest === top) ny = -1;
            else if (nearest === bottom) ny = 1;
            else if (nearest === cz - box.minZ) nz = -1;
            else nz = 1;
            depth = nearest + r;
        }
        const push = roundA ? depth : -depth;
        out[0] = nx * push;
        out[1] = ny * push;
        out[2] = nz * push;
        return true;
    }
    const left = a.maxX - b.minX;
    const right = b.maxX - a.minX;
    const down = a.maxY - b.minY;
    const up = b.maxY - a.minY;
    if (left <= 0 || right <= 0 || down <= 0 || up <= 0) return false;
    const mx = left < right ? -left : right;
    const my = down < up ? -down : up;
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    if (dims === 2) {
        if (Math.abs(mx) < Math.abs(my)) out[0] = mx;
        else out[1] = my;
        return true;
    }
    const back = a.maxZ - b.minZ;
    const front = b.maxZ - a.minZ;
    if (back <= 0 || front <= 0) return false;
    const mz = back < front ? -back : front;
    const ax = Math.abs(mx);
    const ay = Math.abs(my);
    const az = Math.abs(mz);
    if (ax <= ay && ax <= az) out[0] = mx;
    else if (ay <= az) out[1] = my;
    else out[2] = mz;
    return true;
}

/**
 * Moves an entry and its slot position by `sign * share * mtv`, where `share` is the entry's part of the push
 * (`inverseMass / mtv[3]`, the pair's total inverse mass). Only objects and small integers are passed: a
 * floating-point argument would be boxed when V8 does not inline the call.
 */
function move(entry: SweepEntry<unknown>, dims: number, mtv: Float64Array, sign: number): void {
    const k = (sign * entry.inverseMass) / mtv[3];
    const dx = mtv[0] * k;
    const dy = mtv[1] * k;
    const p = entry.position;
    if (!p) return;
    const i = entry.positionBase;
    p[i] += dx;
    p[i + 1] += dy;
    entry.minX += dx;
    entry.maxX += dx;
    entry.minY += dy;
    entry.maxY += dy;
    if (dims === 3) {
        const dz = mtv[2] * k;
        p[i + 2] += dz;
        entry.minZ += dz;
        entry.maxZ += dz;
    }
    entry.moved = true;
}

/**
 * Separates one overlapping pair with at least one dynamic body: a static obstacle takes no push and the body's
 * velocity is reflected along the normal with its restitution; two dynamic bodies share the push by inverse mass
 * and exchange an impulse with the larger restitution.
 */
function resolve(
    a: SweepEntry<unknown>,
    b: SweepEntry<unknown>,
    dims: number,
    mtv: Float64Array,
): void {
    if (!contactOf(a, b, dims, mtv)) return;
    const length = Math.sqrt(mtv[0] * mtv[0] + mtv[1] * mtv[1] + mtv[2] * mtv[2]);
    if (length === 0) return;
    // Unit normal from b to a
    const nx = mtv[0] / length;
    const ny = mtv[1] / length;
    const nz = mtv[2] / length;
    const va = a.velocity;
    const vb = b.velocity;
    const ia = va ? a.inverseMass : 0;
    const ib = vb ? b.inverseMass : 0;
    const total = ia + ib;
    if (total === 0) return;
    mtv[3] = total;
    if (ia > 0) move(a, dims, mtv, 1);
    if (ib > 0) move(b, dims, mtv, -1);

    // Relative velocity along the normal; only an approach is answered
    const ai = a.velocityBase;
    const bi = b.velocityBase;
    let approach = 0;
    if (va) approach += va[ai] * nx + va[ai + 1] * ny + (dims === 3 ? va[ai + 2] * nz : 0);
    if (vb) approach -= vb[bi] * nx + vb[bi + 1] * ny + (dims === 3 ? vb[bi + 2] * nz : 0);
    if (approach >= 0) return;
    const restitution =
        va && vb ? Math.max(a.restitution, b.restitution) : va ? a.restitution : b.restitution;
    // Against an immovable obstacle this is `v -= (1 + e) (v . n) n`, the rule of `applyCollisionResponse`
    const j = (-(1 + restitution) * approach) / total;
    if (va) {
        va[ai] += j * ia * nx;
        va[ai + 1] += j * ia * ny;
        if (dims === 3) va[ai + 2] += j * ia * nz;
    }
    if (vb) {
        vb[bi] -= j * ib * nx;
        vb[bi + 1] -= j * ib * ny;
        if (dims === 3) vb[bi + 2] -= j * ib * nz;
    }
}

/**
 * Semi-implicit Euler step of a bound body on the ECS slots (the rule of `BrioRigidBody.integrate2D` /
 * `integrate3D`): velocity from acceleration, gravity and friction, then the slot position from the velocity, and
 * the acceleration cleared. Returns `false`, touching nothing, when the body or the transform is not bound.
 */
function integrateSlot(
    body: BrioRigidBody,
    position: Float32Array | undefined,
    base: number,
    dims: number,
    dt: number,
): boolean {
    const slot = body.slotBuffer;
    if (!slot || !position) return false;
    const v = body.slotBase + RIGIDBODY_VELOCITY_OFFSET;
    const a = body.slotBase + RIGIDBODY_ACCELERATION_OFFSET;
    const friction = slot[body.slotBase + RIGIDBODY_FRICTION_OFFSET];
    const damping = friction > 0 ? Math.max(0, 1 - friction * dt) : 1;
    const gravity = body.gravity;
    const vx = (slot[v] + (slot[a] + gravity.x) * dt) * damping;
    const vy = (slot[v + 1] + (slot[a + 1] + gravity.y) * dt) * damping;
    slot[v] = vx;
    slot[v + 1] = vy;
    slot[a] = 0;
    slot[a + 1] = 0;
    // The rounded velocity, as the facade path reads it back from the slot
    position[base] += slot[v] * dt;
    position[base + 1] += slot[v + 1] * dt;
    if (dims === 3) {
        const vz = (slot[v + 2] + (slot[a + 2] + gravity.z) * dt) * damping;
        slot[v + 2] = vz;
        position[base + 2] += slot[v + 2] * dt;
    }
    slot[a + 2] = 0;
    return true;
}

/**
 * The game's physics step in the fixed phase. Each step, the game hands it the objects of the game and of the active
 * scene; it integrates every dynamic body, then sweeps the solid colliders along X (sorted by their left edge, as
 * the collision events do) and separates every overlapping pair with a dynamic body in it:
 *
 * - against a static obstacle (no body, or `isStatic`), the body takes the whole push and its velocity is reflected
 *   along the normal with its restitution (the rule of `applyCollisionResponse`);
 * - between two dynamic bodies, the push is shared by inverse mass and an impulse along the contact normal changes
 *   both velocities.
 *
 * One pass per step in sweep order (stable for equal edges), so a replay of the same inputs gives the same result.
 * The pass works on the ECS slots (positions in the transform buffers, velocities in `rigidBody`) and on bounds kept
 * up to date as it moves objects; each moved transform is told once at the end. Trigger colliders are left to the
 * collision events. Entries, lists and vectors are pooled, so a step does not allocate once they have grown.
 *
 * @internal
 */
export class PhysicsStep {
    readonly #bodies2D: BrioObject2D[] = [];
    readonly #solids2D: SweepEntry<BrioObject2D>[] = [];
    readonly #scratch2D: (SweepEntry<BrioObject2D> | undefined)[] = [];
    readonly #world2D = new ScratchVec2();
    #count2D = 0;
    #solidCount2D = 0;
    #dynamicSolids2D = 0;

    readonly #bodies3D: BrioObject3D[] = [];
    readonly #solids3D: SweepEntry<BrioObject3D>[] = [];
    readonly #scratch3D: (SweepEntry<BrioObject3D> | undefined)[] = [];
    #count3D = 0;
    #solidCount3D = 0;
    #dynamicSolids3D = 0;

    /**
     * Contact of one pair: `[x, y, z]` written by `contactOf`, then the pair's total inverse mass read by `move`. A
     * typed array: the fields of a plain `{ x, y, z }` literal can be tagged in V8, which boxes fractional stores.
     */
    readonly #mtv = new Float64Array(4);

    /** Visitors bound once, so the game can pass them to `Map.forEach` without allocating. */
    public readonly add2D = (object: BrioObject2D): void => {
        const body = object.body;
        const dynamic = isDynamic(body);
        if (dynamic) this.#bodies2D[this.#count2D++] = object;
        const collision = object.collision;
        if (!collision || !collision.enabled || collision.colliderType !== "solid") return;
        const position = object.transform.ecsBuffer;
        if (!position) return;
        const entry = (this.#solids2D[this.#solidCount2D] ??= newEntry());
        this.#solidCount2D++;
        entry.object = object;
        entry.position = position;
        entry.positionBase = object.transform.ecsOffset;
        setBody(entry, dynamic ? body : undefined);
        if (entry.velocity) this.#dynamicSolids2D++;
    };
    public readonly add3D = (object: BrioObject3D): void => {
        const body = object.body;
        const dynamic = isDynamic(body);
        if (dynamic) this.#bodies3D[this.#count3D++] = object;
        const collision = object.collision;
        if (!collision || !collision.enabled || collision.colliderType !== "solid") return;
        const position = object.transform.ecsBuffer;
        if (!position) return;
        const entry = (this.#solids3D[this.#solidCount3D] ??= newEntry());
        this.#solidCount3D++;
        entry.object = object;
        entry.position = position;
        entry.positionBase = object.transform.ecsOffset;
        setBody(entry, dynamic ? body : undefined);
        if (entry.velocity) this.#dynamicSolids3D++;
    };

    /** Starts collecting the objects of one step. */
    public begin(): void {
        this.#count2D = 0;
        this.#solidCount2D = 0;
        this.#dynamicSolids2D = 0;
        this.#count3D = 0;
        this.#solidCount3D = 0;
        this.#dynamicSolids3D = 0;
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
        clear(this.#bodies2D, this.#count2D);
        clear(this.#bodies3D, this.#count3D);
        release(this.#solids2D, this.#solidCount2D);
        release(this.#solids3D, this.#solidCount3D);
    }

    #step2D(dt: number): void {
        const bodies = this.#bodies2D;
        for (let i = 0; i < this.#count2D; i++) {
            const transform = bodies[i].transform;
            const body = bodies[i].body;
            if (!body) continue;
            if (integrateSlot(body, transform.ecsBuffer, transform.ecsOffset, 2, dt)) {
                transform.markDirty();
            } else {
                body.integrate2D(transform, dt);
            }
        }
        const count = this.#solidCount2D;
        if (this.#dynamicSolids2D === 0 || count < 2) return;

        const entries = this.#solids2D;
        for (let i = 0; i < count; i++) {
            const entry = entries[i];
            const object = entry.object;
            const collision = object?.collision;
            const position = entry.position;
            if (!object || !collision || !position) continue;
            // World position, as the narrow phase reads it: the slot for a root, the ancestors for a child
            let wx: number;
            let wy: number;
            if (object.transform.parent) {
                const world = object.transform.getWorldPosition(this.#world2D);
                wx = world.x;
                wy = world.y;
            } else {
                wx = position[entry.positionBase];
                wy = position[entry.positionBase + 1];
            }
            entry.minX = wx + collision.pos.x;
            entry.minY = wy + collision.pos.y;
            entry.minZ = 0;
            entry.maxZ = 0;
            if (collision.shape === "circle") {
                const r = Math.min(collision.size.x, collision.size.y) / 2;
                entry.radius = r;
                entry.maxX = entry.minX + 2 * r;
                entry.maxY = entry.minY + 2 * r;
            } else {
                entry.radius = -1;
                entry.maxX = entry.minX + collision.size.x;
                entry.maxY = entry.minY + collision.size.y;
            }
        }
        sortInPlace(entries, count, compareSweep, this.#scratch2D);

        const mtv = this.#mtv;
        for (let i = 0; i < count; i++) {
            const ea = entries[i];
            for (let j = i + 1; j < count; j++) {
                const eb = entries[j];
                if (eb.minX > ea.maxX) break;
                if (!ea.velocity && !eb.velocity) continue;
                if (eb.minY > ea.maxY || eb.maxY < ea.minY) continue;
                resolve(ea, eb, 2, mtv);
            }
        }
        for (let i = 0; i < count; i++) {
            const entry = entries[i];
            if (entry.moved) entry.object?.transform.markDirty();
        }
    }

    #step3D(dt: number): void {
        const bodies = this.#bodies3D;
        for (let i = 0; i < this.#count3D; i++) {
            const transform = bodies[i].transform;
            const body = bodies[i].body;
            if (!body) continue;
            if (integrateSlot(body, transform.ecsBuffer, transform.ecsOffset, 3, dt)) {
                transform.positionWritten();
            } else {
                body.integrate3D(transform, dt);
            }
        }
        const count = this.#solidCount3D;
        if (this.#dynamicSolids3D === 0 || count < 2) return;

        const entries = this.#solids3D;
        for (let i = 0; i < count; i++) {
            const entry = entries[i];
            const collision = entry.object?.collision;
            const p = entry.position;
            if (!collision || !p) continue;
            const base = entry.positionBase;
            entry.minX = p[base] + collision.pos.x;
            entry.minY = p[base + 1] + collision.pos.y;
            entry.minZ = p[base + 2] + collision.pos.z;
            if (collision.shape === "sphere") {
                entry.radius = collision.size.x / 2;
                entry.maxX = entry.minX + collision.size.x;
                entry.maxY = entry.minY + collision.size.x;
                entry.maxZ = entry.minZ + collision.size.x;
            } else {
                entry.radius = -1;
                entry.maxX = entry.minX + collision.size.x;
                entry.maxY = entry.minY + collision.size.y;
                entry.maxZ = entry.minZ + collision.size.z;
            }
        }
        sortInPlace(entries, count, compareSweep, this.#scratch3D);

        const mtv = this.#mtv;
        for (let i = 0; i < count; i++) {
            const ea = entries[i];
            for (let j = i + 1; j < count; j++) {
                const eb = entries[j];
                if (eb.minX > ea.maxX) break;
                if (!ea.velocity && !eb.velocity) continue;
                if (eb.minY > ea.maxY || eb.maxY < ea.minY) continue;
                if (eb.minZ > ea.maxZ || eb.maxZ < ea.minZ) continue;
                resolve(ea, eb, 3, mtv);
            }
        }
        for (let i = 0; i < count; i++) {
            const entry = entries[i];
            if (entry.moved) entry.object?.transform.positionWritten();
        }
    }
}

/** Copies what the pass needs from a dynamic body (or clears it for an obstacle). */
function setBody(entry: SweepEntry<unknown>, body: BrioRigidBody | undefined): void {
    entry.moved = false;
    const buffer = body?.slotBuffer;
    if (!body || !buffer) {
        entry.velocity = undefined;
        entry.inverseMass = 0;
        entry.restitution = 0;
        return;
    }
    entry.velocity = buffer;
    entry.velocityBase = body.slotBase + RIGIDBODY_VELOCITY_OFFSET;
    // Read from the slot rather than the getters, which return a fresh boxed number for a fractional value
    entry.inverseMass = 1 / buffer[body.slotBase + RIGIDBODY_MASS_OFFSET];
    entry.restitution = buffer[body.slotBase + RIGIDBODY_RESTITUTION_OFFSET];
}

/**
 * Drops the first `count` references of a pooled list. A plain loop: in V8, `Array.prototype.fill(undefined, ...)`
 * made the stores of the next step allocate.
 */
function clear(list: unknown[], count: number): void {
    for (let i = 0; i < count; i++) list[i] = undefined;
}

/** Drops the object and buffer references of the first `count` entries. */
function release(entries: SweepEntry<unknown>[], count: number): void {
    for (let i = 0; i < count; i++) {
        const entry = entries[i];
        entry.object = undefined;
        entry.position = undefined;
        entry.velocity = undefined;
    }
}
