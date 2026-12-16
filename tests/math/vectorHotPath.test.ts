import { describe, expect, it } from "vitest";
import { BrioQuat, BrioVec2, BrioVec3, Quaternion } from "../../src/math/index";
import { BrioTransform3D } from "../../src/objects/BrioTransform3D";
import { ComponentStorage } from "../../src/ecs/ComponentStorage";

// Hot-path helpers added to remove per-object allocations of the 3D path (e2e/heap.spec.ts, boxes3d)

describe("Quaternion.fromEulerVec3", () => {
    it("matches fromEuler for the same angles", () => {
        const angles = [
            [0, 0, 0],
            [0.3, -1.2, 2.5],
            [Math.PI / 2, 0.1, -Math.PI],
            [-2.9, 1.4, 0.7],
        ];
        for (const [x, y, z] of angles) {
            const a = Quaternion.fromEuler(Quaternion.create(), x, y, z);
            const b = Quaternion.fromEulerVec3(Quaternion.create(), { x, y, z });
            expect(b.x).toBeCloseTo(a.x, 12);
            expect(b.y).toBeCloseTo(a.y, 12);
            expect(b.z).toBeCloseTo(a.z, 12);
            expect(b.w).toBeCloseTo(a.w, 12);
        }
    });
});

describe("copyTo", () => {
    it("copies an unbound BrioVec3 and BrioQuat into plain records", () => {
        const v = new BrioVec3(1, 2, 3);
        const out = { x: 0, y: 0, z: 0 };
        expect(v.copyTo(out)).toBe(out);
        expect(out).toEqual({ x: 1, y: 2, z: 3 });

        const q = new BrioQuat(0.1, 0.2, 0.3, 0.9);
        const qo = q.copyTo({ x: 0, y: 0, z: 0, w: 0 });
        expect(qo.x).toBeCloseTo(0.1);
        expect(qo.w).toBeCloseTo(0.9);
    });

    it("reads the buffer slot of a bound vector, including direct writes to the slot", () => {
        const buffer = new Float32Array(8);
        const v = new BrioVec3(1, 2, 3).bindBuffer(buffer, 2);
        buffer[3] = 7; // a direct ECS write, not through the accessor
        expect(v.copyTo({ x: 0, y: 0, z: 0 })).toEqual({ x: 1, y: 7, z: 3 });

        const q = new BrioQuat(0, 0, 0, 1).bindBuffer(buffer, 4);
        buffer[7] = 0.5;
        expect(q.copyTo({ x: 9, y: 9, z: 9, w: 9 })).toEqual({ x: 0, y: 0, z: 0, w: 0.5 });
    });

    it("copy() writes the buffer and notifies once", () => {
        const buffer = new Float32Array(3);
        let calls = 0;
        const v = new BrioVec3(0, 0, 0, () => calls++).bindBuffer(buffer, 0);
        v.copy({ x: 4, y: 5, z: 6 });
        expect(Array.from(buffer)).toEqual([4, 5, 6]);
        expect(calls).toBe(1);
    });
});

describe("change listeners", () => {
    it("pass the components to a listener that declares parameters", () => {
        const seen: number[][] = [];
        const v3 = new BrioVec3(0, 0, 0, (x, y, z) => seen.push([x, y, z]));
        v3.y = 2;
        v3.set(1, 2, 3);
        const v2 = new BrioVec2(0, 0, (x, y) => seen.push([x, y]));
        v2.x = 5;
        const q = new BrioQuat(0, 0, 0, 1, (x, y, z, w) => seen.push([x, y, z, w]));
        q.w = 0.5;
        expect(seen).toEqual([
            [0, 2, 0],
            [1, 2, 3],
            [5, 0],
            [0, 0, 0, 0.5],
        ]);
    });

    it("call a listener without parameters with no arguments", () => {
        const counts: number[] = [];
        const listener = (...args: unknown[]) => counts.push(args.length);
        // A rest parameter has `length` 0, like a listener written as `() => ...`
        const v = new BrioVec3(0, 0, 0, listener as () => void);
        v.x = 1;
        v.set(1, 2, 3);
        v.copy({ x: 0, y: 0, z: 0 });
        expect(counts).toEqual([0, 0, 0]);
    });
});

describe("BrioTransform3D rotation sync", () => {
    it("keeps the Euler angles and the quaternion of a bound transform in step", () => {
        const storage = new ComponentStorage(4);
        const t = new BrioTransform3D().bindECS(storage, 1);
        t.rotation.y = 0.75;
        const expected = Quaternion.fromEuler(Quaternion.create(), 0, 0.75, 0);
        expect(t.quaternion.y).toBeCloseTo(expected.y, 6);
        expect(t.quaternion.w).toBeCloseTo(expected.w, 6);
        const base = storage.getTransform3DOffset(1);
        expect(storage.transform3D[base + 10]).toBeCloseTo(expected.y, 6);

        const q = Quaternion.fromEuler(Quaternion.create(), 0.2, 0, -0.4);
        t.quaternion = q;
        expect(t.rotation.x).toBeCloseTo(0.2, 5);
        expect(t.rotation.y).toBeCloseTo(0, 5);
        expect(t.rotation.z).toBeCloseTo(-0.4, 5);
    });
});
