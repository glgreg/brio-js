import { describe, expect, it } from "vitest";
import { ComponentMask } from "../../src/ecs/ComponentStorage";
import { ECSWorld } from "../../src/ecs/ECSWorld";
import { BrioSerializer } from "../../src/storage/BrioSerializer";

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
        const json = JSON.parse(BrioSerializer.toJSON(BrioSerializer.captureSnapshot(world)));
        expect(json.highWaterMark).toBe(1);
        expect(json.activeCount).toBe(1);
    });
});
