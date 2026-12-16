import { describe, expect, it } from "vitest";
import { ComponentMask, VISUAL_STRIDE } from "../../src/ecs/ComponentStorage";
import { ECSWorld } from "../../src/ecs/ECSWorld";
import { BrioSerializer } from "../../src/storage/BrioSerializer";
import { jsonObject } from "../helpers/json";

/** Number of `Uint32` words in the current (v3) header. */
const HEADER_WORDS = 11;

/**
 * A 16-slot world with three slots used: entity 0 alive, 1 and 2 destroyed (both on the free list),
 * and a recognizable value in the visual section of entity 0.
 */
function worldWithTwoFreeSlots(): ECSWorld {
    const world = new ECSWorld(16);
    world.createEntity(ComponentMask.TRANSFORM_2D);
    const b = world.createEntity(ComponentMask.TRANSFORM_2D);
    const c = world.createEntity(ComponentMask.TRANSFORM_3D);
    world.destroyEntity(b);
    world.destroyEntity(c);
    world.storage.visual[0] = 1234;
    return world;
}

/** Copy of `bytes` whose header word `index` is replaced by `value`. */
function withHeaderWord(bytes: Uint8Array, index: number, value: number): Uint8Array {
    const copy = bytes.slice();
    new Uint32Array(copy.buffer, 0, HEADER_WORDS)[index] = value;
    return copy;
}

/** Facts about `world` that a rejected restore must leave unchanged. */
function stateOf(world: ECSWorld): unknown {
    return {
        highWaterMark: world.highWaterMark,
        activeCount: world.activeCount,
        freeList: world.getFreeListSnapshot(),
        generation0: world.generationOf(0),
        visual0: world.storage.visual[0],
    };
}

describe("BrioSerializer.inspect on malformed input", () => {
    it("throws on a buffer shorter than the smallest header", () => {
        expect(() => BrioSerializer.inspect(new Uint8Array(19))).toThrow(/too small/);
        expect(() => BrioSerializer.inspect(new Uint8Array(0))).toThrow(/too small/);
    });

    it("throws on a buffer that does not start with the BrioJS magic", () => {
        const bytes = withHeaderWord(
            BrioSerializer.captureSnapshot(new ECSWorld(4)),
            0,
            0x46546c67,
        );
        expect(() => BrioSerializer.inspect(bytes)).toThrow(/magic/);
    });

    it("reads the header of a snapshot stored at an unaligned offset", () => {
        const bytes = BrioSerializer.captureSnapshot(worldWithTwoFreeSlots());
        const shifted = new Uint8Array(bytes.byteLength + 3);
        shifted.set(bytes, 3);
        const info = BrioSerializer.inspect(shifted.subarray(3));
        expect(info.highWaterMark).toBe(3);
        expect(info.activeCount).toBe(1);
        expect(info.strides.visual).toBe(VISUAL_STRIDE);
    });
});

describe("BrioSerializer.restoreSnapshot rejects malformed input before clearing the world", () => {
    const valid = BrioSerializer.captureSnapshot(worldWithTwoFreeSlots());

    /** Restores `bytes` into a fresh populated world, expects `pattern`, and checks nothing changed. */
    function expectRejected(bytes: Uint8Array, pattern: RegExp): void {
        const target = worldWithTwoFreeSlots();
        target.storage.visual[0] = 99;
        const before = stateOf(target);
        expect(() => BrioSerializer.restoreSnapshot(target, bytes)).toThrow(pattern);
        expect(stateOf(target)).toEqual(before);
    }

    it("rejects buffers shorter than the header or whose length is not a multiple of 4", () => {
        expectRejected(new Uint8Array(16), /too small/);
        expectRejected(valid.slice(0, valid.byteLength - 1), /too small/);
    });

    it("rejects a version 3 header cut after the version 1 words", () => {
        // 24 bytes hold a full v2 header but not the 11-word v3 header the version word announces
        expectRejected(valid.slice(0, 24), /too small/);
    });

    it("rejects an unknown magic number", () => {
        expectRejected(withHeaderWord(valid, 0, 0), /magic/);
    });

    it("rejects version 0 as unsupported", () => {
        expectRejected(withHeaderWord(valid, 1, 0), /Unsupported BrioSnapshot version: 0/);
    });

    it("rejects a high-water mark above the world capacity", () => {
        const small = new ECSWorld(2);
        const id = small.createEntity(ComponentMask.TRANSFORM_2D);
        const gen = small.generationOf(id);
        expect(() => BrioSerializer.restoreSnapshot(small, valid)).toThrow(
            /exceeds ECSWorld capacity/,
        );
        expect(small.isAlive(id, gen)).toBe(true);
        expect(small.highWaterMark).toBe(1);
    });

    it("rejects a component stride of zero", () => {
        for (let word = 6; word < HEADER_WORDS; word++) {
            expectRejected(withHeaderWord(valid, word, 0), /stride is zero/);
        }
    });

    it("rejects an activeCount or free-list length above the high-water mark", () => {
        expectRejected(withHeaderWord(valid, 3, 4), /exceeds the high-water mark/);
        expectRejected(withHeaderWord(valid, 4, 4), /exceeds the high-water mark/);
    });

    it("rejects an activeCount that does not match the alive flags", () => {
        expectRejected(withHeaderWord(valid, 3, 2), /activeCount \(2\) does not match the 1 alive/);
        expectRejected(withHeaderWord(valid, 3, 0), /activeCount \(0\) does not match the 1 alive/);
    });

    it("rejects a stride so large that the body would be past the end of the buffer", () => {
        expectRejected(withHeaderWord(valid, 7, 0xffffffff), /truncated/);
    });

    it("rejects a free list that names the same id twice", () => {
        const words = new Uint32Array(valid.buffer, valid.byteOffset, HEADER_WORDS + 2);
        expect(words[4]).toBe(2);
        const duplicated = valid.slice();
        const dupWords = new Uint32Array(duplicated.buffer, 0, HEADER_WORDS + 2);
        dupWords[HEADER_WORDS + 1] = dupWords[HEADER_WORDS];
        expectRejected(duplicated, /free-list/);
    });
});

describe("BrioSerializer.restoreSnapshot on valid edge cases", () => {
    it("does not modify the snapshot bytes it reads", () => {
        const bytes = BrioSerializer.captureSnapshot(worldWithTwoFreeSlots());
        const copy = bytes.slice();
        BrioSerializer.restoreSnapshot(new ECSWorld(16), bytes);
        expect(bytes).toEqual(copy);
    });

    it("restores a snapshot whose byteOffset is not a multiple of 4", () => {
        const bytes = BrioSerializer.captureSnapshot(worldWithTwoFreeSlots());
        const shifted = new Uint8Array(bytes.byteLength + 1);
        shifted.set(bytes, 1);
        const target = new ECSWorld(16);
        BrioSerializer.restoreSnapshot(target, shifted.subarray(1));
        expect(target.highWaterMark).toBe(3);
        expect(target.activeCount).toBe(1);
        expect(target.getFreeListSnapshot()).toEqual([1, 2]);
        expect(target.storage.visual[0]).toBe(1234);
    });

    it("restores a snapshot of an empty world, clearing the target and staling its handles", () => {
        const empty = BrioSerializer.captureSnapshot(new ECSWorld(4));
        expect(empty.byteLength).toBe(HEADER_WORDS * 4);
        const target = worldWithTwoFreeSlots();
        const gen = target.generationOf(0);
        BrioSerializer.restoreSnapshot(target, empty);
        expect(target.highWaterMark).toBe(0);
        expect(target.activeCount).toBe(0);
        expect(target.getFreeListSnapshot()).toEqual([]);
        expect(target.isAlive(0, gen)).toBe(false);
        // The restored world allocates from slot 0 again
        expect(target.createEntity(ComponentMask.TRANSFORM_2D)).toBe(0);
    });

    it("round-trips an empty world through toJSON and fromJSON", () => {
        const empty = BrioSerializer.captureSnapshot(new ECSWorld(4));
        expect(jsonObject(BrioSerializer.toJSON(empty))).toMatchObject({
            highWaterMark: 0,
            aliveFlags: [],
        });
        expect(BrioSerializer.fromJSON(BrioSerializer.toJSON(empty))).toEqual(empty);
    });

    it("drops trailing fields of a section written with a longer stride", () => {
        const world = new ECSWorld(4);
        world.createEntity(ComponentMask.TRANSFORM_2D);
        world.createEntity(ComponentMask.TRANSFORM_2D);
        for (let i = 0; i < 2 * VISUAL_STRIDE; i++) world.storage.visual[i] = 10 + i;
        const current = BrioSerializer.captureSnapshot(world);

        // Simulates a save made by a newer engine whose visual section has one more word per entity
        const count = 2;
        const newStride = VISUAL_STRIDE + 1;
        const visOffset = current.byteLength - count * VISUAL_STRIDE * 4;
        const future = new Uint8Array(visOffset + count * newStride * 4);
        future.set(current.subarray(0, visOffset), 0);
        const futureVisual = new Uint32Array(future.buffer, visOffset, count * newStride);
        for (let e = 0; e < count; e++) {
            for (let f = 0; f < VISUAL_STRIDE; f++) {
                futureVisual[e * newStride + f] = 10 + e * VISUAL_STRIDE + f;
            }
            futureVisual[e * newStride + VISUAL_STRIDE] = 0xdead;
        }
        new Uint32Array(future.buffer, 0, HEADER_WORDS)[10] = newStride;

        const target = new ECSWorld(4);
        BrioSerializer.restoreSnapshot(target, future);
        expect(Array.from(target.storage.visual.subarray(0, count * VISUAL_STRIDE))).toEqual(
            Array.from(world.storage.visual.subarray(0, count * VISUAL_STRIDE)),
        );
    });
});

describe("BrioSerializer.toJSON on malformed input", () => {
    it("rejects a truncated snapshot instead of exporting partial data", () => {
        const bytes = BrioSerializer.captureSnapshot(worldWithTwoFreeSlots());
        expect(() => BrioSerializer.toJSON(bytes.slice(0, bytes.byteLength - 4))).toThrow(
            /truncated/,
        );
        expect(() => BrioSerializer.toJSON(new Uint8Array(8))).toThrow(/too small/);
    });
});

describe("BrioSerializer.fromJSON on malformed input", () => {
    it("rejects an activeCount that does not match the alive flags", () => {
        const json = {
            ...jsonObject(
                BrioSerializer.toJSON(BrioSerializer.captureSnapshot(worldWithTwoFreeSlots())),
            ),
            activeCount: 3,
        };
        expect(() => BrioSerializer.fromJSON(JSON.stringify(json))).toThrow(
            /activeCount \(3\) does not match the 1 alive/,
        );
    });
});
