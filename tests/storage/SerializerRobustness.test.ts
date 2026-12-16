import { describe, expect, it } from "vitest";
import { ComponentMask } from "../../src/ecs/ComponentStorage";
import { ECSWorld } from "../../src/ecs/ECSWorld";
import { BrioSerializer } from "../../src/storage/BrioSerializer";
import { jsonObject } from "../helpers/json";

/** A bare version 3 header (no body) declaring `highWaterMark` entities. */
function headerOnly(highWaterMark: number, version = 3): Uint8Array {
    const header = new Uint32Array([0x4f495242, version, highWaterMark, 0, 0, 1, 7, 16, 8, 8, 4]);
    return new Uint8Array(header.buffer);
}

describe("BrioSerializer.toJSON on untrusted bytes", () => {
    it("rejects a header whose entity count the body cannot hold before allocating a world for it", () => {
        // 0xffffffff entities would need a multi-gigabyte temporary world; the 44-byte body holds none
        expect(() => BrioSerializer.toJSON(headerOnly(0xffffffff))).toThrow(/truncated/);
        expect(() => BrioSerializer.toJSON(headerOnly(1 << 24))).toThrow(/truncated/);
    });

    it("rejects unsupported versions with the restore error", () => {
        expect(() => BrioSerializer.toJSON(headerOnly(0xffffffff, 99))).toThrow(
            /Unsupported BrioSnapshot version/,
        );
    });

    it("still exports a valid snapshot", () => {
        const world = new ECSWorld(8);
        world.createEntity(ComponentMask.TRANSFORM_2D);
        const json = jsonObject(BrioSerializer.toJSON(BrioSerializer.captureSnapshot(world)));
        expect(json).toMatchObject({ highWaterMark: 1, activeCount: 1 });
    });
});

describe("BrioSerializer.fromJSON on untrusted text", () => {
    const empty = {
        version: 3,
        layout: 1,
        activeCount: 0,
        freeList: [],
        aliveFlags: [],
        componentMasks: [],
        transform2D: [],
        transform3D: [],
        collider: [],
        rigidBody: [],
        visual: [],
    };

    it("rejects a high-water mark its arrays do not back before allocating a world for it", () => {
        const huge = JSON.stringify({ ...empty, highWaterMark: 0xffffffff });
        expect(() => BrioSerializer.fromJSON(huge)).toThrow(/highWaterMark/);
        const negative = JSON.stringify({ ...empty, highWaterMark: -4 });
        expect(() => BrioSerializer.fromJSON(negative)).toThrow(/highWaterMark/);
    });

    it("rejects missing or oversized component arrays with a message naming the field", () => {
        const world = new ECSWorld(8);
        world.createEntity(ComponentMask.TRANSFORM_2D);
        const valid = jsonObject(BrioSerializer.toJSON(BrioSerializer.captureSnapshot(world)));

        const missing = { ...valid };
        delete missing.collider;
        expect(() => BrioSerializer.fromJSON(JSON.stringify(missing))).toThrow(/collider/);

        const visual = valid.visual;
        expect(Array.isArray(visual)).toBe(true);
        const oversized = {
            ...valid,
            visual: [...(Array.isArray(visual) ? visual : []), 1, 2, 3, 4, 5],
        };
        expect(() => BrioSerializer.fromJSON(JSON.stringify(oversized))).toThrow(/visual/);

        // The export itself still round-trips
        const back = BrioSerializer.fromJSON(JSON.stringify(valid));
        expect(BrioSerializer.inspect(back).highWaterMark).toBe(1);
    });
});
