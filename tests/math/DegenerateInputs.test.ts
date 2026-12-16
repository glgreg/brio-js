import { describe, expect, it } from "vitest";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioCollision } from "../../src/math/BrioCollision";
import { BrioMath, Matrix4, Quaternion, Vector2, Vector3 } from "../../src/math/index";
import { must } from "../helpers/fake";

/** Fails when any component of a vector, quaternion or matrix is `NaN` or infinite. */
function expectFinite(values: Iterable<number> | object): void {
    const list: unknown[] =
        Symbol.iterator in values ? Array.from(values as Iterable<number>) : Object.values(values);
    expect(list.every(Number.isFinite)).toBe(true);
}

function circle(x: number, y: number, diameter: number): BrioObject2D {
    const obj = new BrioObject2D("c", "spr", 1);
    obj.transform.position = { x, y };
    BrioCollision.addCircle({
        object: obj,
        colliderType: "solid",
        pos: { x: 0, y: 0 },
        size: diameter,
    });
    return obj;
}

function rect(x: number, y: number, w: number, h: number): BrioObject2D {
    const obj = new BrioObject2D("r", "spr", 1);
    obj.transform.position = { x, y };
    BrioCollision.addRectangle({
        object: obj,
        colliderType: "solid",
        pos: { x: 0, y: 0 },
        size: { x: w, y: h },
    });
    return obj;
}

describe("vectors with zero length", () => {
    it("normalize a zero vector to zero instead of NaN", () => {
        expect(Vector2.normalize(Vector2.create(5, 5), Vector2.create(0, 0))).toEqual({
            x: 0,
            y: 0,
        });
        expect(Vector3.normalize(Vector3.create(5, 5, 5), Vector3.create())).toEqual({
            x: 0,
            y: 0,
            z: 0,
        });
        const v = Vector3.create();
        expectFinite(Vector3.normalizeSelf(v));
    });

    it("normalize tiny and huge vectors without underflow or overflow", () => {
        const tiny = Vector3.normalize(Vector3.create(), Vector3.create(1e-200, 0, 0));
        expect(tiny.x).toBeCloseTo(1, 12);
        const huge = Vector2.normalize(Vector2.create(), Vector2.create(1e200, 1e200));
        expect(huge.x).toBeCloseTo(Math.SQRT1_2, 12);
        expect(huge.y).toBeCloseTo(Math.SQRT1_2, 12);
    });

    it("cross product of parallel vectors is zero, and aliasing the output is safe", () => {
        const parallel = Vector3.cross(
            Vector3.create(),
            { x: 2, y: 0, z: 0 },
            { x: -4, y: 0, z: 0 },
        );
        expect(Vector3.length(parallel)).toBe(0);
        const a = Vector3.create(1, 0, 0);
        Vector3.cross(a, a, { x: 0, y: 1, z: 0 });
        expect(a).toEqual({ x: 0, y: 0, z: 1 });
    });

    it("lerp returns the endpoints at t = 0 and t = 1 and extrapolates outside", () => {
        const a = Vector3.create(1, 2, 3);
        const b = Vector3.create(3, 2, 1);
        expect(Vector3.lerp(Vector3.create(), a, b, 0)).toEqual(a);
        expect(Vector3.lerp(Vector3.create(), a, b, 1)).toEqual(b);
        expect(Vector3.lerp(Vector3.create(), a, b, 2)).toEqual({ x: 5, y: 2, z: -1 });
    });
});

describe("quaternions with degenerate input", () => {
    it("normalize a zero quaternion to the identity", () => {
        expect(Quaternion.normalize(Quaternion.create(), { x: 0, y: 0, z: 0, w: 0 })).toEqual({
            x: 0,
            y: 0,
            z: 0,
            w: 1,
        });
    });

    it("invert a zero quaternion to zero instead of NaN", () => {
        expect(Quaternion.invert(Quaternion.create(), { x: 0, y: 0, z: 0, w: 0 })).toEqual({
            x: 0,
            y: 0,
            z: 0,
            w: 0,
        });
    });

    it("fromAxisAngle with a zero axis is the identity, and the axis need not be unit length", () => {
        expect(Quaternion.fromAxisAngle(Quaternion.create(), { x: 0, y: 0, z: 0 }, 1)).toEqual({
            x: 0,
            y: 0,
            z: 0,
            w: 1,
        });
        const scaled = Quaternion.fromAxisAngle(Quaternion.create(), { x: 0, y: 5, z: 0 }, Math.PI);
        const unit = Quaternion.fromAxisAngle(Quaternion.create(), { x: 0, y: 1, z: 0 }, Math.PI);
        expect(Quaternion.equals(scaled, unit)).toBe(true);
    });

    it("slerp between identical rotations stays put, and returns the endpoints at t = 0 and 1", () => {
        const q = Quaternion.fromEuler(Quaternion.create(), 0.3, -0.2, 0.9);
        const same = Quaternion.slerp(Quaternion.create(), q, q, 0.5);
        expectFinite(same);
        expect(Quaternion.equals(same, q)).toBe(true);

        const r = Quaternion.fromEuler(Quaternion.create(), 1.2, 0.4, -0.5);
        expect(Quaternion.equals(Quaternion.slerp(Quaternion.create(), q, r, 0), q)).toBe(true);
        expect(Quaternion.equals(Quaternion.slerp(Quaternion.create(), q, r, 1), r)).toBe(true);
    });

    it("slerp takes the short arc when the quaternions are on opposite hemispheres", () => {
        const q = Quaternion.fromAxisAngle(Quaternion.create(), { x: 0, y: 1, z: 0 }, 0.4);
        const negated = { x: -q.x, y: -q.y, z: -q.z, w: -q.w };
        // q and -q are the same rotation: the halfway point is that rotation, not a 180 degree detour
        const mid = Quaternion.slerp(Quaternion.create(), q, negated, 0.5);
        expectFinite(mid);
        expect(Quaternion.equals(mid, q)).toBe(true);
    });

    it("toEuler clamps the pitch at the poles instead of returning NaN", () => {
        for (const sign of [1, -1]) {
            const pole = Quaternion.fromEuler(Quaternion.create(), 0, (sign * Math.PI) / 2, 0);
            // Push sinp slightly above 1 the way accumulated float error does
            pole.y *= 1 + 1e-9;
            const euler = Quaternion.toEuler(Vector3.create(), pole);
            expectFinite(euler);
            expect(euler.y).toBeCloseTo((sign * Math.PI) / 2, 6);
        }
    });

    it("rotateVec3 can write into its input", () => {
        const q = Quaternion.fromAxisAngle(Quaternion.create(), { x: 0, y: 0, z: 1 }, Math.PI / 2);
        const v = Vector3.create(1, 0, 0);
        Quaternion.rotateVec3(v, v, q);
        expect(v.x).toBeCloseTo(0, 6);
        expect(v.y).toBeCloseTo(1, 6);
    });
});

describe("matrices with degenerate input", () => {
    it("invert a singular matrix to all zeros", () => {
        const singular = Matrix4.scale(Matrix4.create(), Matrix4.create(), { x: 1, y: 0, z: 1 });
        const out = Matrix4.create();
        Matrix4.invert(out, singular);
        expect(Array.from(out)).toEqual(new Array(16).fill(0));
    });

    it("invert and multiply can write into one of their inputs", () => {
        const m = Matrix4.fromRotationTranslationScale(
            Matrix4.create(),
            Quaternion.fromEuler(Quaternion.create(), 0.1, 0.2, 0.3),
            { x: 1, y: 2, z: 3 },
            { x: 2, y: 2, z: 2 },
        );
        const expectedInverse = Matrix4.invert(Matrix4.create(), m);
        const inPlace = Matrix4.clone(m);
        Matrix4.invert(inPlace, inPlace);
        for (let i = 0; i < 16; i++) expect(inPlace[i]).toBeCloseTo(expectedInverse[i], 6);

        const product = Matrix4.clone(m);
        Matrix4.multiply(product, product, expectedInverse);
        const identity = Matrix4.create();
        for (let i = 0; i < 16; i++) expect(product[i]).toBeCloseTo(identity[i], 5);

        const right = Matrix4.clone(expectedInverse);
        Matrix4.multiply(right, m, right);
        for (let i = 0; i < 16; i++) expect(right[i]).toBeCloseTo(identity[i], 5);
    });

    it("transpose in place matches transpose into a new matrix", () => {
        const m = Matrix4.create();
        for (let i = 0; i < 16; i++) m[i] = i + 1;
        const expected = Matrix4.transpose(Matrix4.create(), m);
        Matrix4.transpose(m, m);
        expect(Array.from(m)).toEqual(Array.from(expected));
    });

    it("translate and scale in place match their out-of-place versions", () => {
        const base = Matrix4.fromRotationTranslationScale(
            Matrix4.create(),
            Quaternion.fromEuler(Quaternion.create(), 0.5, 0, 0),
            { x: 1, y: 0, z: 0 },
            { x: 1, y: 1, z: 1 },
        );
        const v = { x: 3, y: -2, z: 4 };
        for (const op of [Matrix4.translate, Matrix4.scale]) {
            const expected = op(Matrix4.create(), base, v);
            const inPlace = Matrix4.clone(base);
            op(inPlace, inPlace, v);
            expect(Array.from(inPlace)).toEqual(Array.from(expected));
        }
    });

    it("lookAt with the eye on the target returns the identity", () => {
        const eye = { x: 1, y: 2, z: 3 };
        expect(
            Array.from(Matrix4.lookAt(Matrix4.create(), eye, eye, { x: 0, y: 1, z: 0 })),
        ).toEqual(Array.from(Matrix4.create()));
    });

    it("lookAt with up parallel to the view direction stays finite", () => {
        const view = Matrix4.lookAt(
            Matrix4.create(),
            { x: 0, y: 10, z: 0 },
            { x: 0, y: 0, z: 0 },
            { x: 0, y: 1, z: 0 },
        );
        expectFinite(view);
    });

    it("transformPoint skips the perspective divide when w is zero", () => {
        const m = Matrix4.create();
        m[15] = 0;
        const p = Matrix4.transformPoint(Vector3.create(), { x: 2, y: 3, z: 4 }, m);
        expect(p).toEqual({ x: 2, y: 3, z: 4 });
    });
});

describe("BrioMath with empty or reversed ranges", () => {
    it("inverseLerp and remap return the start of the output range for an empty input range", () => {
        expect(BrioMath.inverseLerp(5, 3, 3)).toBe(0);
        expect(BrioMath.remap(5, 3, 3, 10, 20)).toBe(10);
    });

    it("remap and inverseLerp work with reversed ranges", () => {
        expect(BrioMath.inverseLerp(15, 20, 10)).toBe(0.5);
        expect(BrioMath.remap(0.25, 0, 1, 100, 0)).toBe(75);
    });

    it("wrap returns min for an empty or inverted range and handles negative values", () => {
        expect(BrioMath.wrap(7, 2, 2)).toBe(2);
        expect(BrioMath.wrap(7, 5, 2)).toBe(5);
        expect(BrioMath.wrap(-10, 0, 360)).toBe(350);
        expect(BrioMath.wrap(360, 0, 360)).toBe(0);
        expect(BrioMath.wrap(-720, 0, 360)).toBe(0);
    });

    it("smoothstep clamps outside the edges and runs backwards for reversed edges", () => {
        expect(BrioMath.smoothstep(-5, 0, 10)).toBe(0);
        expect(BrioMath.smoothstep(15, 0, 10)).toBe(1);
        expect(BrioMath.smoothstep(0, 10, 0)).toBe(1);
        expect(BrioMath.smoothstep(10, 10, 0)).toBe(0);
    });

    it("smoothstep with equal edges is a step at the edge", () => {
        expect(BrioMath.smoothstep(4.9, 5, 5)).toBe(0);
        expect(BrioMath.smoothstep(5, 5, 5)).toBe(1);
        expect(BrioMath.smoothstep(7, 5, 5)).toBe(1);
    });

    it("randomInt with equal bounds always returns that bound", () => {
        for (const r of [0, 0.5, 0.999999]) expect(BrioMath.randomInt(4, 4, () => r)).toBe(4);
        // Fractional bounds shrink to the integers inside them
        expect(BrioMath.randomInt(1.2, 2.8, () => 0)).toBe(2);
        expect(BrioMath.randomInt(1.2, 2.8, () => 0.999999)).toBe(2);
    });
});

describe("BrioCollision with degenerate shapes", () => {
    it("pushes concentric circles apart along x by the full overlap", () => {
        const a = circle(0, 0, 20);
        const b = circle(0, 0, 20);
        expect(BrioCollision.computeMTV(a, b)).toEqual({ x: 20, y: 0 });
    });

    it("treats rectangles that only touch as not colliding", () => {
        expect(BrioCollision.isColliding(rect(0, 0, 10, 10), rect(10, 0, 10, 10))).toBe(false);
        expect(BrioCollision.computeMTV(rect(0, 0, 10, 10), rect(0, 10, 10, 10))).toBeNull();
    });

    it("never reports a collision for a disabled or missing collider", () => {
        const a = rect(0, 0, 10, 10);
        const b = rect(5, 5, 10, 10);
        must(a.collision).enabled = false;
        expect(BrioCollision.isColliding(a, b)).toBe(false);
        expect(BrioCollision.computeMTV(a, b)).toBeNull();
        expect(BrioCollision.resolveCollision(a, b)).toBeNull();
        const bare = new BrioObject2D("bare", "spr", 1);
        expect(BrioCollision.isColliding(bare, b)).toBe(false);
    });

    it("does not move a mover whose obstacle is a trigger", () => {
        const mover = rect(0, 0, 10, 10);
        const zone = rect(5, 0, 10, 10);
        must(zone.collision).colliderType = "trigger";
        expect(BrioCollision.resolveCollision(mover, zone)).toBeNull();
        expect(mover.transform.position.x).toBe(0);
    });

    it("keeps the MTV finite for a zero-size rectangle inside another", () => {
        const point = rect(5, 5, 0, 0);
        const box = rect(0, 0, 10, 10);
        expect(BrioCollision.isColliding(point, box)).toBe(true);
        expectFinite(must(BrioCollision.computeMTV(point, box)));
    });
});
