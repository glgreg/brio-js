/**
 * The `.briosave` container: one JSON section (save metadata and game state) and any number of binary sections
 * (ECS snapshots), closed by a CRC32 of everything before it.
 *
 * Layout, little-endian, every part 4-byte aligned:
 * `"BRSV"`, container version (`u32`), JSON byte length (`u32`), section count (`u32`), the UTF-8 JSON (padded with
 * spaces), then per section its byte length (`u32`) and bytes (padded with zeros), then the CRC32 (`u32`).
 *
 * The checksum detects corruption, not cheating: a save that lives in the browser can be edited by its player, and no
 * secret shipped to the browser can prevent that.
 */

/** Container version written by `encodeSaveFile`. */
export const BRIO_SAVE_FILE_VERSION = 1;

/** Most binary sections one save file may hold. */
const MAX_SECTIONS = 64;
/** `"BRSV"` as a little-endian `u32`. */
const MAGIC = 0x56535242;
const HEADER_BYTES = 16;

/** Error thrown when bytes are not a readable `.briosave` file (wrong magic, version, size or checksum). */
export class BrioSaveFileError extends Error {
    /**
     * Creates the error with `name` set to `"BrioSaveFileError"`.
     *
     * @param message What is wrong with the file
     */
    constructor(message: string) {
        super(message);
        this.name = "BrioSaveFileError";
    }
}

/** Contents of a `.briosave` file. */
export interface BrioSaveFileContents {
    /** The JSON section, parsed. */
    json: unknown;
    /** The binary sections, in order (views into a private copy of the file). */
    sections: Uint8Array[];
}

let crcTable: Uint32Array | undefined;

/**
 * CRC-32 (IEEE 802.3, the checksum of ZIP and PNG) of `bytes`.
 *
 * @param bytes Data to checksum
 * @returns Unsigned 32-bit checksum
 * @example
 * ```ts
 * crc32(new TextEncoder().encode("123456789")); // 0xcbf43926
 * ```
 */
export function crc32(bytes: Uint8Array): number {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            crcTable[n] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

const align4 = (n: number): number => (n + 3) & ~3;

/**
 * Packs a JSON value and binary sections into `.briosave` bytes.
 *
 * @param json JSON-serializable save data
 * @param sections Binary sections (ECS snapshots)
 * @returns The file bytes
 * @throws {BrioSaveFileError} With more than 64 sections
 * @example
 * ```ts
 * const bytes = encodeSaveFile({ label: "Forest" }, [snapshot]);
 * ```
 */
export function encodeSaveFile(json: unknown, sections: readonly Uint8Array[] = []): Uint8Array {
    if (sections.length > MAX_SECTIONS) {
        throw new BrioSaveFileError(
            `A save file holds at most ${MAX_SECTIONS} sections, got ${sections.length}.`,
        );
    }
    const text = new TextEncoder().encode(JSON.stringify(json));
    let size = HEADER_BYTES + align4(text.byteLength);
    for (const section of sections) size += 4 + align4(section.byteLength);
    size += 4;

    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    view.setUint32(0, MAGIC, true);
    view.setUint32(4, BRIO_SAVE_FILE_VERSION, true);
    view.setUint32(8, text.byteLength, true);
    view.setUint32(12, sections.length, true);
    out.set(text, HEADER_BYTES);
    // JSON padding is whitespace, so the padded text still parses
    out.fill(0x20, HEADER_BYTES + text.byteLength, HEADER_BYTES + align4(text.byteLength));
    let offset = HEADER_BYTES + align4(text.byteLength);
    for (const section of sections) {
        view.setUint32(offset, section.byteLength, true);
        out.set(section, offset + 4);
        offset += 4 + align4(section.byteLength);
    }
    view.setUint32(offset, crc32(out.subarray(0, offset)), true);
    return out;
}

/**
 * Reads `.briosave` bytes. Every check runs before anything is returned, so a caller that only applies a decoded
 * file never touches its world with a corrupt or foreign one.
 *
 * @param bytes File bytes
 * @returns The JSON section and the binary sections
 * @throws {BrioSaveFileError} When the bytes are not a `.briosave` file this version reads, or fail the checksum
 * @example
 * ```ts
 * const { json, sections } = decodeSaveFile(await file.bytes());
 * ```
 */
export function decodeSaveFile(bytes: Uint8Array | ArrayBuffer): BrioSaveFileContents {
    // A private copy: sections are views of it, and the caller's buffer may change later
    const data = new Uint8Array(bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes.slice());
    if (data.byteLength < HEADER_BYTES + 4 || data.byteLength % 4 !== 0) {
        throw new BrioSaveFileError(
            `Not a BrioJS save file: ${data.byteLength} bytes is not a valid size.`,
        );
    }
    const view = new DataView(data.buffer);
    if (view.getUint32(0, true) !== MAGIC) {
        throw new BrioSaveFileError("Not a BrioJS save file: the file does not start with BRSV.");
    }
    const version = view.getUint32(4, true);
    if (version < 1 || version > BRIO_SAVE_FILE_VERSION) {
        throw new BrioSaveFileError(
            `Save file version ${version} is not supported (this engine reads 1 to ${BRIO_SAVE_FILE_VERSION}).`,
        );
    }
    const end = data.byteLength - 4;
    if (view.getUint32(end, true) !== crc32(data.subarray(0, end))) {
        throw new BrioSaveFileError(
            "Save file is corrupt: its checksum does not match its contents.",
        );
    }

    const jsonLength = view.getUint32(8, true);
    const count = view.getUint32(12, true);
    if (count > MAX_SECTIONS || HEADER_BYTES + align4(jsonLength) > end) {
        throw new BrioSaveFileError("Save file is corrupt: its header sizes exceed the file.");
    }
    let json: unknown;
    try {
        json = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
                data.subarray(HEADER_BYTES, HEADER_BYTES + jsonLength),
            ),
        );
    } catch {
        throw new BrioSaveFileError("Save file is corrupt: its JSON section does not parse.");
    }
    const sections: Uint8Array[] = [];
    let offset = HEADER_BYTES + align4(jsonLength);
    for (let i = 0; i < count; i++) {
        if (offset + 4 > end) {
            throw new BrioSaveFileError(`Save file is corrupt: section ${i} is missing.`);
        }
        const length = view.getUint32(offset, true);
        if (offset + 4 + align4(length) > end) {
            throw new BrioSaveFileError(`Save file is corrupt: section ${i} exceeds the file.`);
        }
        sections.push(data.subarray(offset + 4, offset + 4 + length));
        offset += 4 + align4(length);
    }
    if (offset !== end) {
        throw new BrioSaveFileError("Save file is corrupt: unexpected bytes after its sections.");
    }
    return { json, sections };
}
