import { describe, it, expect } from "vitest";
import {
    BrioSaveFileError,
    crc32,
    decodeSaveFile,
    encodeSaveFile,
} from "../../src/storage/BrioSaveFile";

describe(".briosave container", () => {
    it("computes the standard CRC-32", () => {
        expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
        expect(crc32(new Uint8Array(0))).toBe(0);
    });

    it("round-trips JSON and binary sections of any length, 4-byte aligned", () => {
        const a = new Uint8Array([1, 2, 3]);
        const b = new Uint8Array([9, 8, 7, 6, 5]);
        const bytes = encodeSaveFile({ label: "Forest", n: 1 }, [a, b, new Uint8Array(0)]);
        expect(bytes.byteLength % 4).toBe(0);

        const { json, sections } = decodeSaveFile(bytes);
        expect(json).toEqual({ label: "Forest", n: 1 });
        expect(sections.map((s) => Array.from(s))).toEqual([[1, 2, 3], [9, 8, 7, 6, 5], []]);
        for (const s of sections) expect(s.byteOffset % 4).toBe(0);
        // The sections are a private copy: changing the input afterwards does not change them
        bytes.fill(0);
        expect(Array.from(sections[0])).toEqual([1, 2, 3]);
    });

    it("rejects a corrupted byte through the checksum", () => {
        const bytes = encodeSaveFile({ a: 1 }, [new Uint8Array([1, 2, 3, 4])]);
        bytes[bytes.byteLength - 8] ^= 0xff;
        expect(() => decodeSaveFile(bytes)).toThrow(BrioSaveFileError);
        expect(() => decodeSaveFile(bytes)).toThrow(/checksum/);
    });

    it("rejects foreign files, truncated files and unknown versions", () => {
        expect(() => decodeSaveFile(new TextEncoder().encode("PK\u0003\u0004 not a save"))).toThrow(
            BrioSaveFileError,
        );
        const bytes = encodeSaveFile({}, []);
        expect(() => decodeSaveFile(bytes.slice(0, 12))).toThrow(/size/);

        const future = bytes.slice();
        new DataView(future.buffer).setUint32(4, 99, true);
        expect(() => decodeSaveFile(future)).toThrow(/version 99/);
    });

    it("rejects header sizes that point past the file even with a valid checksum", () => {
        const bytes = encodeSaveFile({}, [new Uint8Array(4)]);
        const view = new DataView(bytes.buffer);
        view.setUint32(12, 3, true); // three sections declared, one present
        const end = bytes.byteLength - 4;
        view.setUint32(end, crc32(bytes.subarray(0, end)), true);
        expect(() => decodeSaveFile(bytes)).toThrow(/section 1/);
    });

    it("refuses more than 64 sections", () => {
        const many = Array.from({ length: 65 }, () => new Uint8Array(0));
        expect(() => encodeSaveFile({}, many)).toThrow(/64 sections/);
    });
});
