// Adapted from meshoptimizer src/vertexcodec.cpp, src/indexcodec.cpp and src/vertexfilter.cpp @ v1.3 (MIT), as
// bundled in Godot thirdparty/meshoptimizer @ 3977c58. See THIRD_PARTY_NOTICES.md.

/**
 * Decoders of the meshoptimizer bitstreams used by `EXT_meshopt_compression` and `KHR_meshopt_compression`: the
 * vertex codec (versions 0 and 1), the index codec (triangles) and the index sequence codec, and the four decode
 * filters. Pure TypeScript, synchronous, with no WebAssembly: a port of the reference scalar decoder that checks every
 * read against the end of the source, so malformed data throws instead of reading out of bounds.
 */

/** How a compressed buffer view is encoded (`mode` of the extension). */
export type MeshoptMode = "ATTRIBUTES" | "TRIANGLES" | "INDICES";

/** The filter applied after decoding (`filter` of the extension; `COLOR` is `KHR_meshopt_compression` only). */
export type MeshoptFilter = "NONE" | "OCTAHEDRAL" | "QUATERNION" | "EXPONENTIAL" | "COLOR";

const VERTEX_HEADER = 0xa0;
const INDEX_HEADER = 0xe0;
const SEQUENCE_HEADER = 0xd0;
const MAX_VERTEX_VERSION = 1;
const MAX_INDEX_VERSION = 1;
const BLOCK_SIZE_BYTES = 8192;
const BLOCK_MAX_ELEMENTS = 256;
const GROUP_SIZE = 16;
/** Bytes a byte group may read at most; the encoder pads the stream so that every group has them. */
const GROUP_DECODE_LIMIT = 24;
const TAIL_MIN_V0 = 32;
const TAIL_MIN_V1 = 24;
const BITS_V0 = [0, 2, 4, 8] as const;
const BITS_V1 = [0, 1, 2, 4, 8] as const;

function fail(what: string): never {
    throw new Error(`meshopt: ${what}`);
}

/** Elements per vertex block: the format fixes it from the element size. */
function blockElements(byteStride: number): number {
    const result = Math.floor(BLOCK_SIZE_BYTES / byteStride) & ~(GROUP_SIZE - 1);
    return result < BLOCK_MAX_ELEMENTS ? result : BLOCK_MAX_ELEMENTS;
}

/**
 * Decodes one group of 16 byte deltas written with `bits` bits each (a value of all ones is a sentinel followed by
 * a literal byte), and returns the offset after the group.
 */
function decodeBytesGroup(
    source: Uint8Array,
    offset: number,
    target: Uint8Array,
    at: number,
    bits: number,
): number {
    if (bits === 0) {
        target.fill(0, at, at + GROUP_SIZE);
        return offset;
    }
    if (bits === 8) {
        target.set(source.subarray(offset, offset + GROUP_SIZE), at);
        return offset + GROUP_SIZE;
    }
    const sentinel = (1 << bits) - 1;
    const perByte = 8 / bits;
    let literal = offset + (GROUP_SIZE * bits) / 8;
    for (let i = 0; i < GROUP_SIZE; i++) {
        const byte = source[offset + Math.floor(i / perByte)] ?? 0;
        // 1-bit values are stored from the least significant bit, the others from the most significant one
        const shift = bits === 1 ? i % 8 : 8 - bits * ((i % perByte) + 1);
        const value = (byte >> shift) & sentinel;
        if (value === sentinel) {
            target[at + i] = source[literal] ?? 0;
            literal++;
        } else {
            target[at + i] = value;
        }
    }
    return literal;
}

/** Decodes `size` byte deltas (a multiple of 16) preceded by their 2-bit group headers. */
function decodeBytes(
    source: Uint8Array,
    offset: number,
    end: number,
    target: Uint8Array,
    at: number,
    size: number,
    bits: readonly number[],
): number {
    const headerSize = Math.floor((size / GROUP_SIZE + 3) / 4);
    if (end - offset < headerSize) fail("vertex data is truncated");
    const header = offset;
    let data = offset + headerSize;
    for (let i = 0; i < size; i += GROUP_SIZE) {
        if (end - data < GROUP_DECODE_LIMIT) fail("vertex data is truncated");
        const group = i / GROUP_SIZE;
        const mode = ((source[header + (group >> 2)] ?? 0) >> ((group & 3) * 2)) & 3;
        data = decodeBytesGroup(source, data, target, at + i, bits[mode] ?? 0);
    }
    return data;
}

/** Undoes the zigzag encoding of a delta stored in `width` bits. */
function unzigzag(value: number, width: number): number {
    const mask = width === 32 ? 0xffffffff : (1 << width) - 1;
    return ((value >>> 1) ^ (value & 1 ? mask : 0)) >>> 0;
}

/**
 * Applies the decoded deltas of one 4-byte channel to the previous element, writing each element into `vertices`.
 * Channel 0 adds byte deltas, channel 1 adds 16-bit deltas, channel 2 XORs 32-bit values rotated by `rotate` bits.
 */
function applyDeltas(
    deltas: Uint8Array,
    count: number,
    vertices: Uint8Array,
    first: number,
    byteStride: number,
    k: number,
    last: Uint8Array,
    channel: number,
): void {
    const kind = channel & 3;
    const width = kind === 0 ? 1 : kind === 1 ? 2 : 4;
    const rotate = (32 - (channel >> 4)) & 31;
    for (let lane = 0; lane < 4; lane += width) {
        let previous = 0;
        for (let j = 0; j < width; j++) previous |= (last[k + lane + j] ?? 0) << (8 * j);
        previous >>>= 0;
        const base = lane * count;
        for (let i = 0; i < count; i++) {
            let value = 0;
            for (let j = 0; j < width; j++) value |= (deltas[base + i + count * j] ?? 0) << (8 * j);
            value >>>= 0;
            if (width === 4) {
                const rotated =
                    rotate === 0 ? value : (value << rotate) | (value >>> (32 - rotate));
                value = (rotated ^ previous) >>> 0;
            } else {
                value = (unzigzag(value, width * 8) + previous) & (width === 1 ? 0xff : 0xffff);
            }
            const out = (first + i) * byteStride + k + lane;
            for (let j = 0; j < width; j++) vertices[out + j] = (value >>> (8 * j)) & 0xff;
            previous = value;
        }
    }
    const lastElement = (first + count - 1) * byteStride + k;
    for (let j = 0; j < 4; j++) last[k + j] = vertices[lastElement + j] ?? 0;
}

/**
 * Decodes a meshoptimizer vertex buffer.
 *
 * @param target Receives `count * byteStride` bytes
 * @param count Number of elements
 * @param byteStride Element size in bytes: a multiple of 4, at most 256
 * @param source Encoded bytes
 * @throws {Error} When the data is malformed, truncated or of an unknown version
 */
export function decodeMeshoptVertexBuffer(
    target: Uint8Array,
    count: number,
    byteStride: number,
    source: Uint8Array,
): void {
    if (byteStride <= 0 || byteStride > 256 || byteStride % 4 !== 0) {
        fail(`vertex size ${byteStride} is not a multiple of 4 between 4 and 256`);
    }
    if (target.byteLength < count * byteStride) fail("the target is smaller than the decoded data");
    const header = source[0];
    if (header === undefined || (header & 0xf0) !== VERTEX_HEADER) fail("not a vertex buffer");
    const version = header & 0x0f;
    if (version > MAX_VERTEX_VERSION) fail(`unknown vertex codec version ${version}`);

    const end = source.byteLength;
    const tailSize = byteStride + (version === 0 ? 0 : byteStride / 4);
    const tailPadded = Math.max(tailSize, version === 0 ? TAIL_MIN_V0 : TAIL_MIN_V1);
    if (end - 1 < tailPadded) fail("vertex data is truncated");
    const last = source.slice(end - tailSize, end - tailSize + byteStride);
    const channels = version === 0 ? undefined : source.subarray(end - tailSize + byteStride, end);

    const blockSize = blockElements(byteStride);
    const deltas = new Uint8Array(BLOCK_MAX_ELEMENTS * 4);
    let offset = 1;
    for (let first = 0; first < count; first += blockSize) {
        const elements = Math.min(blockSize, count - first);
        const aligned = (elements + GROUP_SIZE - 1) & ~(GROUP_SIZE - 1);
        const controlSize = version === 0 ? 0 : byteStride / 4;
        if (end - offset < controlSize) fail("vertex data is truncated");
        const control = offset;
        offset += controlSize;
        for (let k = 0; k < byteStride; k += 4) {
            const controlByte = version === 0 ? 0 : (source[control + k / 4] ?? 0);
            for (let j = 0; j < 4; j++) {
                const mode = (controlByte >> (j * 2)) & 3;
                const at = j * elements;
                if (mode === 3) {
                    if (end - offset < elements) fail("vertex data is truncated");
                    deltas.set(source.subarray(offset, offset + elements), at);
                    offset += elements;
                } else if (mode === 2) {
                    deltas.fill(0, at, at + elements);
                } else {
                    const bits = version === 0 ? BITS_V0 : BITS_V1.slice(mode);
                    offset = decodeBytes(source, offset, end, deltas, at, aligned, bits);
                }
            }
            const channel = channels ? (channels[k / 4] ?? 0) : 0;
            if ((channel & 3) === 3) fail("invalid vertex channel");
            applyDeltas(deltas, elements, target, first, byteStride, k, last, channel);
        }
    }
    if (end - offset !== tailPadded) fail("vertex data has an unexpected size");
}

/** Reads a LEB128 value of at most 5 bytes, as the reference decoder does, returning it with the next offset. */
function readVByte(source: Uint8Array, offset: number): [number, number] {
    const lead = source[offset++] ?? 0;
    if (lead < 128) return [lead, offset];
    let result = lead & 127;
    let shift = 7;
    for (let i = 0; i < 4; i++) {
        const group = source[offset++] ?? 0;
        result = (result | ((group & 127) << shift)) >>> 0;
        shift += 7;
        if (group < 128) break;
    }
    return [result >>> 0, offset];
}

function writeIndex(target: Uint16Array | Uint32Array, at: number, value: number): void {
    target[at] = value;
}

/**
 * Decodes a meshoptimizer index buffer (a triangle list).
 *
 * @param target Receives `count` indices
 * @param count Number of indices, a multiple of 3
 * @param source Encoded bytes
 * @throws {Error} When the data is malformed, truncated or of an unknown version
 */
export function decodeMeshoptIndexBuffer(
    target: Uint16Array | Uint32Array,
    count: number,
    source: Uint8Array,
): void {
    if (count % 3 !== 0) fail("the index count of a triangle list is not a multiple of 3");
    if (target.length < count) fail("the target is smaller than the decoded data");
    const size = source.byteLength;
    if (size < 1 + count / 3 + 16) fail("index data is truncated");
    const header = source[0] ?? 0;
    if ((header & 0xf0) !== INDEX_HEADER) fail("not an index buffer");
    const version = header & 0x0f;
    if (version > MAX_INDEX_VERSION) fail(`unknown index codec version ${version}`);

    const edges = new Uint32Array(32).fill(0xffffffff);
    const vertices = new Uint32Array(16).fill(0xffffffff);
    let edgeOffset = 0;
    let vertexOffset = 0;
    let next = 0;
    let last = 0;
    const fecmax = version >= 1 ? 13 : 15;

    let code = 1;
    const codeEnd = 1 + count / 3;
    let data = codeEnd;
    const safeEnd = size - 16;
    const codeAux = safeEnd;
    let out = 0;

    const pushVertex = (v: number, condition = true): void => {
        vertices[vertexOffset] = v;
        if (condition) vertexOffset = (vertexOffset + 1) & 15;
    };
    const pushEdge = (a: number, b: number): void => {
        edges[edgeOffset * 2] = a;
        edges[edgeOffset * 2 + 1] = b;
        edgeOffset = (edgeOffset + 1) & 15;
    };
    const vertexAt = (back: number): number => vertices[(vertexOffset - back) & 15] ?? 0;
    const decodeIndex = (): number => {
        const [v, after] = readVByte(source, data);
        data = after;
        last = (last + (((v >>> 1) ^ -(v & 1)) >>> 0)) >>> 0;
        return last;
    };

    while (code < codeEnd) {
        const codeTri = source[code++] ?? 0;
        if (codeTri < 0xf0) {
            const fe = codeTri >> 4;
            const edge = (edgeOffset - 1 - fe) & 15;
            const a = edges[edge * 2] ?? 0;
            const b = edges[edge * 2 + 1] ?? 0;
            const fec = codeTri & 15;
            let c: number;
            if (fec < fecmax) {
                c = fec === 0 ? next : vertexAt(1 + fec);
                if (fec === 0) next++;
                pushVertex(c, fec === 0);
            } else {
                if (data > safeEnd) fail("index data is truncated");
                c = fec !== 15 ? (last + (fec * 2 - 27)) >>> 0 : decodeIndex();
                last = c;
                pushVertex(c);
            }
            pushEdge(c, b);
            pushEdge(a, c);
            writeIndex(target, out++, a);
            writeIndex(target, out++, b);
            writeIndex(target, out++, c);
        } else if (codeTri < 0xfe) {
            const aux = source[codeAux + (codeTri & 15)] ?? 0;
            const feb = aux >> 4;
            const fec = aux & 15;
            const a = next++;
            const b = feb === 0 ? next : vertexAt(feb);
            if (feb === 0) next++;
            const c = fec === 0 ? next : vertexAt(fec);
            if (fec === 0) next++;
            writeIndex(target, out++, a);
            writeIndex(target, out++, b);
            writeIndex(target, out++, c);
            pushVertex(a);
            pushVertex(b, feb === 0);
            pushVertex(c, fec === 0);
            pushEdge(b, a);
            pushEdge(c, b);
            pushEdge(a, c);
        } else {
            if (data > safeEnd) fail("index data is truncated");
            const aux = source[data++] ?? 0;
            const fea = codeTri === 0xfe ? 0 : 15;
            const feb = aux >> 4;
            const fec = aux & 15;
            if (aux === 0) next = 0;
            let a = fea === 0 ? next++ : 0;
            let b = feb === 0 ? next++ : vertexAt(feb);
            let c = fec === 0 ? next++ : vertexAt(fec);
            if (fea === 15) a = decodeIndex();
            if (feb === 15) b = decodeIndex();
            if (fec === 15) c = decodeIndex();
            writeIndex(target, out++, a);
            writeIndex(target, out++, b);
            writeIndex(target, out++, c);
            pushVertex(a);
            pushVertex(b, feb === 0 || feb === 15);
            pushVertex(c, fec === 0 || fec === 15);
            pushEdge(b, a);
            pushEdge(c, b);
            pushEdge(a, c);
        }
    }
    if (data !== safeEnd) fail("index data has an unexpected size");
}

/**
 * Decodes a meshoptimizer index sequence (indices of any topology).
 *
 * @param target Receives `count` indices
 * @param count Number of indices
 * @param source Encoded bytes
 * @throws {Error} When the data is malformed, truncated or of an unknown version
 */
export function decodeMeshoptIndexSequence(
    target: Uint16Array | Uint32Array,
    count: number,
    source: Uint8Array,
): void {
    if (target.length < count) fail("the target is smaller than the decoded data");
    const size = source.byteLength;
    if (size < 1 + count + 4) fail("index sequence is truncated");
    const header = source[0] ?? 0;
    if ((header & 0xf0) !== SEQUENCE_HEADER) fail("not an index sequence");
    const version = header & 0x0f;
    if (version > MAX_INDEX_VERSION) fail(`unknown index codec version ${version}`);

    const safeEnd = size - 4;
    const last = [0, 0];
    let data = 1;
    for (let i = 0; i < count; i++) {
        if (data >= safeEnd) fail("index sequence is truncated");
        const [read, after] = readVByte(source, data);
        data = after;
        const current = read & 1;
        const v = read >>> 1;
        const index = ((last[current] ?? 0) + (((v >>> 1) ^ -(v & 1)) >>> 0)) >>> 0;
        last[current] = index;
        writeIndex(target, i, index);
    }
    if (data !== safeEnd) fail("index sequence has an unexpected size");
}

const f = Math.fround;

/** Rounds a float to the nearest integer away from zero at .5, as the reference `int(x + 0.5f)` does. */
function round(x: number): number {
    return Math.trunc(f(x + (x >= 0 ? 0.5 : -0.5)));
}

function decodeOctahedral(data: Int8Array | Int16Array, count: number): void {
    const max = f(data instanceof Int8Array ? 127 : 32767);
    for (let i = 0; i < count * 4; i += 4) {
        let x = f(data[i] ?? 0);
        let y = f(data[i + 1] ?? 0);
        const z = f(f(f(data[i + 2] ?? 0) - Math.abs(x)) - Math.abs(y));
        const t = z >= 0 ? 0 : z;
        x = f(x + (x >= 0 ? t : -t));
        y = f(y + (y >= 0 ? t : -t));
        const l = f(Math.sqrt(f(f(f(x * x) + f(y * y)) + f(z * z))));
        const s = f(max / l);
        data[i] = round(f(x * s));
        data[i + 1] = round(f(y * s));
        data[i + 2] = round(f(z * s));
    }
}

function decodeQuaternion(data: Int16Array, count: number): void {
    const scale = f(32767 / f(Math.sqrt(2)));
    for (let i = 0; i < count * 4; i += 4) {
        const packed = data[i + 3] ?? 0;
        const s = f(packed | 3);
        const x = f(data[i] ?? 0);
        const y = f(data[i + 1] ?? 0);
        const z = f(data[i + 2] ?? 0);
        const ws = f(s * s);
        const ww = f(f(f(f(ws * 2) - f(x * x)) - f(y * y)) - f(z * z));
        const w = f(Math.sqrt(ww >= 0 ? ww : 0));
        const ss = f(scale / s);
        const qc = packed & 3;
        data[i + ((qc + 1) & 3)] = round(f(x * ss));
        data[i + ((qc + 2) & 3)] = round(f(y * ss));
        data[i + ((qc + 3) & 3)] = round(f(z * ss));
        data[i + (qc & 3)] = Math.trunc(f(f(w * ss) + 0.5));
    }
}

function decodeExponential(data: Uint32Array, count: number): void {
    const bits = new Uint32Array(1);
    const float = new Float32Array(bits.buffer);
    for (let i = 0; i < count; i++) {
        const v = data[i] ?? 0;
        const m = (v << 8) >> 8;
        const e = v >> 24;
        // 2^e built in the exponent field, then multiplied by the mantissa in float precision
        bits[0] = ((e + 127) << 23) >>> 0;
        float[0] = f((float[0] ?? 0) * m);
        data[i] = bits[0] ?? 0;
    }
}

function decodeColor(
    data: Uint8Array | Uint16Array,
    signed: Int8Array | Int16Array,
    count: number,
): void {
    const max = f(data instanceof Uint8Array ? 255 : 65535);
    for (let i = 0; i < count * 4; i += 4) {
        const alpha = data[i + 3] ?? 0;
        let as = alpha;
        as |= as >> 1;
        as |= as >> 2;
        as |= as >> 4;
        as |= as >> 8;
        const y = data[i] ?? 0;
        const co = signed[i + 1] ?? 0;
        const cg = signed[i + 2] ?? 0;
        const r = y + co - cg;
        const g = y + cg;
        const b = y - co - cg;
        const a = ((alpha << 1) & as) | (alpha & 1);
        const ss = f(max / f(as));
        data[i] = Math.trunc(f(f(f(r) * ss) + 0.5));
        data[i + 1] = Math.trunc(f(f(f(g) * ss) + 0.5));
        data[i + 2] = Math.trunc(f(f(f(b) * ss) + 0.5));
        data[i + 3] = Math.trunc(f(f(f(a) * ss) + 0.5));
    }
}

/**
 * Applies a decode filter to decoded attribute data in place.
 *
 * @param data Decoded bytes (`count * byteStride`), 4-byte aligned
 * @param count Number of elements
 * @param byteStride Element size in bytes
 * @param filter The filter of the buffer view
 * @throws {Error} When the element size does not suit the filter
 */
export function applyMeshoptFilter(
    data: Uint8Array,
    count: number,
    byteStride: number,
    filter: MeshoptFilter,
): void {
    const { buffer, byteOffset } = data;
    switch (filter) {
        case "NONE":
            return;
        case "OCTAHEDRAL":
            if (byteStride === 4)
                decodeOctahedral(new Int8Array(buffer, byteOffset, count * 4), count);
            else if (byteStride === 8)
                decodeOctahedral(new Int16Array(buffer, byteOffset, count * 4), count);
            else fail("the OCTAHEDRAL filter needs a byte stride of 4 or 8");
            return;
        case "QUATERNION":
            if (byteStride !== 8) fail("the QUATERNION filter needs a byte stride of 8");
            decodeQuaternion(new Int16Array(buffer, byteOffset, count * 4), count);
            return;
        case "EXPONENTIAL":
            if (byteStride % 4 !== 0)
                fail("the EXPONENTIAL filter needs a byte stride that is a multiple of 4");
            decodeExponential(
                new Uint32Array(buffer, byteOffset, (count * byteStride) / 4),
                (count * byteStride) / 4,
            );
            return;
        case "COLOR":
            if (byteStride === 4) {
                decodeColor(
                    new Uint8Array(buffer, byteOffset, count * 4),
                    new Int8Array(buffer, byteOffset, count * 4),
                    count,
                );
            } else if (byteStride === 8) {
                decodeColor(
                    new Uint16Array(buffer, byteOffset, count * 4),
                    new Int16Array(buffer, byteOffset, count * 4),
                    count,
                );
            } else {
                fail("the COLOR filter needs a byte stride of 4 or 8");
            }
            return;
    }
}

/**
 * Decodes a compressed glTF buffer view into a new buffer of `count * byteStride` bytes.
 *
 * @param source Encoded bytes
 * @param count Number of elements (`count` of the extension)
 * @param byteStride Element size (`byteStride` of the extension)
 * @param mode How the data is encoded
 * @param filter The filter to apply after decoding (attributes only)
 * @returns The decoded bytes
 * @throws {Error} When the data is malformed or the parameters do not suit the mode
 */
export function decodeMeshoptGltfBuffer(
    source: Uint8Array,
    count: number,
    byteStride: number,
    mode: MeshoptMode,
    filter: MeshoptFilter = "NONE",
): Uint8Array<ArrayBuffer> {
    const target = new Uint8Array(count * byteStride);
    if (mode === "ATTRIBUTES") {
        decodeMeshoptVertexBuffer(target, count, byteStride, source);
        applyMeshoptFilter(target, count, byteStride, filter);
        return target;
    }
    if (filter !== "NONE") fail(`filter ${filter} applies to attributes only`);
    if (byteStride !== 2 && byteStride !== 4) fail(`index size ${byteStride} is not 2 or 4`);
    const indices =
        byteStride === 2 ? new Uint16Array(target.buffer) : new Uint32Array(target.buffer);
    if (mode === "TRIANGLES") decodeMeshoptIndexBuffer(indices, count, source);
    else decodeMeshoptIndexSequence(indices, count, source);
    return target;
}
