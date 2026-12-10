import { BrioMesh } from "../BrioMesh";
import { applyModelExtensions, applyModelExtensionsSync } from "./extensions";
import { BrioMaterial } from "../BrioMaterial";
import { BrioTexture } from "../BrioTexture";
import { ParsedModelData, PendingTexture } from "./OBJLoader";
import { CSSColor } from "../../tools/base_types";
import { Mat4, Matrix4 } from "../../math/index";
import { linearToSrgb } from "../../rendering/color";
import {
    assertByteLimit,
    fetchLimited,
    getModelLoaderLimits,
    ModelLimitError,
    readImageDimensions,
} from "./limits";

/** Byte size of each glTF `componentType`. */
const COMPONENT_SIZES: Record<number, number> = {
    5120: 1,
    5121: 1,
    5122: 2,
    5123: 2,
    5125: 4,
    5126: 4,
};
/** Number of components of each glTF accessor `type`. */
const TYPE_COMPONENTS: Record<string, number> = {
    SCALAR: 1,
    VEC2: 2,
    VEC3: 3,
    VEC4: 4,
    MAT2: 4,
    MAT3: 9,
    MAT4: 16,
};

/** glTF `buffers[i]`: an embedded `data:` URI, an external file, or (GLB) the BIN chunk when `uri` is absent. */
interface GLTFBuffer {
    uri?: string;
    byteLength?: number;
}

/** glTF `bufferViews[i]`: a byte range of one buffer. */
interface GLTFBufferView {
    buffer?: number;
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
}

/** glTF `accessors[i].sparse`: `count` substituted elements, their indices and their tightly packed values. */
interface GLTFSparse {
    count: number;
    indices: { bufferView: number; byteOffset?: number; componentType: number };
    values: { bufferView: number; byteOffset?: number };
}

/** glTF `accessors[i]`: typed elements read from a bufferView (all zeros when `bufferView` is absent). */
interface GLTFAccessor {
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    normalized?: boolean;
    count: number;
    type: string;
    sparse?: GLTFSparse;
}

/** glTF `nodes[i]`: either `matrix` or a TRS triple, plus the mesh it instances and its children. */
interface GLTFNode {
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
    mesh?: number;
    skin?: number;
    children?: number[];
}

/** glTF `materials[i]` (only the metallic-roughness base color and alpha settings are read). */
interface GLTFMaterial {
    name?: string;
    pbrMetallicRoughness?: {
        baseColorFactor?: number[];
        baseColorTexture?: { index: number };
    };
    alphaMode?: "OPAQUE" | "MASK" | "BLEND";
    alphaCutoff?: number;
    doubleSided?: boolean;
}

/** glTF `meshes[i].primitives[j]`: accessor indices of its attributes, indices and material. */
interface GLTFPrimitive {
    attributes: { POSITION?: number; NORMAL?: number; TEXCOORD_0?: number };
    indices?: number;
    material?: number;
    /** Topology: `4` triangles (default), `5` strip, `6` fan; `0` to `3` are points and lines. */
    mode?: number;
}

/** glTF `images[i]`: an embedded bufferView or a (`data:` or external) URI. */
interface GLTFImage {
    uri?: string;
    mimeType?: string;
    bufferView?: number;
}

/**
 * The subset of the glTF 2.0 JSON document the loaders read (after model extensions rewrote it into core glTF).
 * The document comes from an untrusted file, so this is the shape the specification promises, not a guarantee:
 * sizes and indices are validated where they are used (accessor decoding, `bufferForView`, node traversal limits).
 */
export interface GLTFDocument {
    buffers?: GLTFBuffer[];
    bufferViews?: GLTFBufferView[];
    accessors?: GLTFAccessor[];
    nodes?: GLTFNode[];
    scene?: number;
    scenes?: { nodes?: number[] }[];
    materials?: GLTFMaterial[];
    meshes?: { name?: string; primitives: GLTFPrimitive[] }[];
    textures?: { source?: number }[];
    images?: GLTFImage[];
}

/** The `buffers` array of a decoded glTF JSON value, or `[]` when it has none (or is not an object). */
function declaredBuffers(json: unknown): readonly GLTFBuffer[] {
    const buffers = (json as GLTFDocument | null | undefined)?.buffers;
    return Array.isArray(buffers) ? buffers : [];
}

/**
 * Binary buffers of a glTF document, indexed like its `buffers` array. A single `ArrayBuffer` is treated
 * as buffer 0 (the GLB BIN chunk or the only `.bin` file).
 */
export type GLTFBinaryBuffers = ArrayBuffer | readonly ArrayBuffer[];

/**
 * Decodes a base64-encoded string into bytes, with `atob` (browsers) or `Buffer` (Node.js).
 */
function decodeBase64(base64: string): Uint8Array {
    if (typeof atob === "function") {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }
    if (typeof Buffer !== "undefined") {
        return new Uint8Array(Buffer.from(base64, "base64"));
    }
    throw new Error("No base64 decoder available in the current runtime environment.");
}

/**
 * Decodes the payload of a base64 `data:` URI, rejecting payloads above `maxFileBytes`.
 *
 * @param uri Buffer or image URI
 * @param label Description used in limit errors
 * @returns Decoded bytes, or `undefined` when `uri` is not a base64 `data:` URI
 * @throws {ModelLimitError} When the payload exceeds `maxFileBytes`
 * @example
 * ```ts
 * const bytes = decodeGLTFDataUri("data:application/octet-stream;base64,AAAA");
 * ```
 */
export function decodeGLTFDataUri(
    uri: string,
    label: string = "glTF data: URI",
): Uint8Array | undefined {
    const marker = uri.indexOf(";base64,");
    if (!uri.startsWith("data:") || marker === -1) return undefined;
    const base64Data = uri.substring(marker + 8);
    assertByteLimit(
        label,
        Math.floor((base64Data.length * 3) / 4),
        getModelLoaderLimits().maxFileBytes,
    );
    return decodeBase64(base64Data);
}

/**
 * Resolves every entry of a glTF `buffers` array to an `ArrayBuffer`: a non-empty `provided[i]` wins, then a
 * base64 `data:` URI is decoded, and anything else (an external file that was not fetched) becomes an empty
 * buffer, so accessors reading it fail the range check with a clear error.
 *
 * @param json Decoded glTF JSON root
 * @param provided Buffers already available, indexed like `json.buffers` (GLB BIN chunk, fetched `.bin` files)
 * @returns One `ArrayBuffer` per `json.buffers` entry (and per `provided` entry beyond it)
 * @example
 * ```ts
 * const buffers = resolveGLTFBuffers(json, [binChunk]);
 * const data = GLBLoader.extractModelData(json, buffers, "mod_ship");
 * ```
 */
export function resolveGLTFBuffers(
    json: unknown,
    provided: readonly (ArrayBuffer | undefined)[] = [],
): ArrayBuffer[] {
    const declared = declaredBuffers(json);
    const count = Math.max(declared.length, provided.length);
    const result: ArrayBuffer[] = [];
    for (let i = 0; i < count; i++) {
        const given = provided[i];
        if (given && given.byteLength > 0) {
            result.push(given);
            continue;
        }
        const uri = declared[i]?.uri;
        const decoded =
            typeof uri === "string" ? decodeGLTFDataUri(uri, "glTF data: buffer") : undefined;
        result.push(decoded ? (decoded.buffer as ArrayBuffer) : (given ?? new ArrayBuffer(0)));
    }
    return result;
}

/**
 * Fetches every external (non-`data:`) buffer URI of a glTF document, honoring `maxFileBytes`.
 *
 * @param json Decoded glTF JSON root
 * @param baseUrl Directory of the model file, prefixed to relative buffer URIs
 * @returns Fetched buffers indexed like `json.buffers` (`undefined` for embedded or URI-less buffers)
 * @example
 * ```ts
 * const external = await fetchGLTFExternalBuffers(json, "./assets/models/");
 * ```
 */
export async function fetchGLTFExternalBuffers(
    json: unknown,
    baseUrl: string,
): Promise<(ArrayBuffer | undefined)[]> {
    const declared = declaredBuffers(json);
    return Promise.all(
        declared.map((buf) =>
            typeof buf?.uri === "string" && !buf.uri.startsWith("data:")
                ? fetchLimited(`${baseUrl}${buf.uri}`, "glTF buffer")
                : undefined,
        ),
    );
}

/**
 * Returns the buffer a glTF `bufferView` points at (`bufferView.buffer`, defaulting to 0).
 *
 * @throws {ModelLimitError} When the index is invalid or that buffer was not provided
 */
function bufferForView(
    buffers: GLTFBinaryBuffers,
    bufferView: GLTFBufferView,
    viewIndex: number,
): ArrayBuffer {
    const index = bufferView.buffer ?? 0;
    let buffer: ArrayBuffer | undefined;
    if (Array.isArray(buffers)) buffer = (buffers as readonly ArrayBuffer[])[index];
    else if (index === 0) buffer = buffers as ArrayBuffer;
    if (!Number.isInteger(index) || index < 0 || !buffer) {
        throw new ModelLimitError(
            `glTF bufferView ${viewIndex} references buffer ${index}, which is not available.`,
        );
    }
    return buffer;
}

/** Typed array an accessor decodes to. */
export type GLTFAccessorArray = Float32Array | Uint16Array | Uint32Array;

/** Validated byte layout of one element of an accessor (matrix columns are 4-byte aligned, as the spec requires). */
interface ElementLayout {
    readonly numComponents: number;
    readonly componentType: number;
    readonly componentSize: number;
    /** Bytes of one element, padding included. */
    readonly elementSize: number;
    /** Rows of a matrix type (`0` for vectors and scalars). */
    readonly rows: number;
    /** Bytes between matrix columns. */
    readonly columnStride: number;
}

function elementLayout(accessorIndex: number, type: unknown, componentType: number): ElementLayout {
    const numComponents = TYPE_COMPONENTS[type as string];
    const componentSize = COMPONENT_SIZES[componentType];
    if (numComponents === undefined || componentSize === undefined) {
        throw new ModelLimitError(
            `glTF accessor ${accessorIndex} has an unsupported type '${String(type)}' / componentType ${componentType}.`,
        );
    }
    const rows = type === "MAT2" ? 2 : type === "MAT3" ? 3 : type === "MAT4" ? 4 : 0;
    if (rows === 0) {
        return {
            numComponents,
            componentType,
            componentSize,
            elementSize: numComponents * componentSize,
            rows,
            columnStride: 0,
        };
    }
    const columnStride = Math.ceil((rows * componentSize) / 4) * 4;
    return {
        numComponents,
        componentType,
        componentSize,
        elementSize: rows * columnStride,
        rows,
        columnStride,
    };
}

/** Byte offset of component `c` inside one element. */
function componentOffset(layout: ElementLayout, c: number): number {
    if (layout.rows === 0) return c * layout.componentSize;
    return (
        Math.floor(c / layout.rows) * layout.columnStride + (c % layout.rows) * layout.componentSize
    );
}

/**
 * Reads one component. With `normalized`, integer values map to `[0, 1]` (unsigned) or `[-1, 1]` (signed) by the
 * glTF formulas: `c / 255`, `c / 65535`, `max(c / 127, -1)` and `max(c / 32767, -1)`.
 */
function readComponent(
    view: DataView,
    at: number,
    componentType: number,
    normalized: boolean,
): number {
    switch (componentType) {
        case 5126:
            return view.getFloat32(at, true);
        case 5121: {
            const v = view.getUint8(at);
            return normalized ? v / 255 : v;
        }
        case 5123: {
            const v = view.getUint16(at, true);
            return normalized ? v / 65535 : v;
        }
        case 5120: {
            const v = view.getInt8(at);
            return normalized ? Math.max(v / 127, -1) : v;
        }
        case 5122: {
            const v = view.getInt16(at, true);
            return normalized ? Math.max(v / 32767, -1) : v;
        }
        default:
            return view.getUint32(at, true);
    }
}

/** Reads `count` elements starting at `byteOffset` into `out` (element `i` goes to `out[i * numComponents]`). */
function readElements(
    view: DataView,
    byteOffset: number,
    stride: number,
    count: number,
    layout: ElementLayout,
    normalized: boolean,
    out: GLTFAccessorArray,
): void {
    const n = layout.numComponents;
    let outIdx = 0;
    for (let i = 0; i < count; i++) {
        const base = byteOffset + i * stride;
        for (let c = 0; c < n; c++) {
            out[outIdx++] = readComponent(
                view,
                base + componentOffset(layout, c),
                layout.componentType,
                normalized,
            );
        }
    }
}

/** Resolves and bounds-checks a bufferView range of `byteLength` bytes starting `byteOffset` bytes into it. */
function viewRange(
    json: GLTFDocument,
    buffers: GLTFBinaryBuffers,
    viewIndex: unknown,
    accessorIndex: number,
): { buffer: ArrayBuffer; offset: number; length: number; byteStride: number | undefined } {
    const bufferView = json.bufferViews?.[viewIndex as number];
    if (!bufferView) {
        throw new ModelLimitError(
            `glTF accessor ${accessorIndex} references a missing bufferView.`,
        );
    }
    const buffer = bufferForView(buffers, bufferView, viewIndex as number);
    const offset = bufferView.byteOffset ?? 0;
    const length = bufferView.byteLength;
    if (
        !Number.isInteger(offset) ||
        !Number.isInteger(length) ||
        offset < 0 ||
        length < 0 ||
        offset + length > buffer.byteLength
    ) {
        throw new ModelLimitError(
            `glTF bufferView ${String(viewIndex)} lies outside its ${buffer.byteLength}-byte buffer.`,
        );
    }
    return { buffer, offset, length, byteStride: bufferView.byteStride };
}

/**
 * Decodes glTF accessor `accessorIndex`: dense data from its bufferView (or zeros without one), then the `sparse`
 * substitutions. Every size comes from the (untrusted) file and is validated before allocating or reading.
 */
function decodeAccessor(
    json: GLTFDocument,
    buffers: GLTFBinaryBuffers,
    accessorIndex: number,
    asFloat: boolean,
): GLTFAccessorArray {
    const accessor = json.accessors?.[accessorIndex];
    if (!accessor) return new Float32Array(0);

    const count = accessor.count;
    if (!Number.isInteger(count) || count < 0) {
        throw new ModelLimitError(
            `glTF accessor ${accessorIndex} has an invalid count (${count}).`,
        );
    }
    const componentType = accessor.componentType;
    const layout = elementLayout(accessorIndex, accessor.type, componentType);
    const totalElements = count * layout.numComponents;
    const maxComponents = getModelLoaderLimits().maxAccessorComponents;
    if (totalElements > maxComponents) {
        throw new ModelLimitError(
            `glTF accessor ${accessorIndex} declares ${totalElements} components, above the limit of ${maxComponents}.`,
        );
    }
    // Normalization only applies to integer components (the spec forbids it on floats and 32-bit integers)
    const normalized =
        accessor.normalized === true && componentType !== 5126 && componentType !== 5125;

    // Floats for every float, signed or normalized type; unsigned integers stay integers for indices and joints
    const floatOut =
        asFloat ||
        componentType === 5126 ||
        componentType === 5120 ||
        componentType === 5122 ||
        normalized;
    let out: GLTFAccessorArray;

    if (accessor.bufferView === undefined) {
        // No bufferView: the spec defines the data as zeros
        out = floatOut
            ? new Float32Array(totalElements)
            : componentType === 5125
              ? new Uint32Array(totalElements)
              : new Uint16Array(totalElements);
    } else {
        const range = viewRange(json, buffers, accessor.bufferView, accessorIndex);
        const stride = range.byteStride || layout.elementSize;
        const accessorOffset = accessor.byteOffset ?? 0;
        if (
            !Number.isInteger(stride) ||
            stride < layout.elementSize ||
            !Number.isInteger(accessorOffset) ||
            accessorOffset < 0
        ) {
            throw new ModelLimitError(
                `glTF accessor ${accessorIndex} has an invalid byteStride or byteOffset.`,
            );
        }
        if (
            count > 0 &&
            accessorOffset + (count - 1) * stride + layout.elementSize > range.length
        ) {
            throw new ModelLimitError(
                `glTF accessor ${accessorIndex} reads past the end of its bufferView.`,
            );
        }
        const byteOffset = range.offset + accessorOffset;
        const packed =
            stride === layout.elementSize &&
            layout.elementSize === layout.numComponents * layout.componentSize &&
            byteOffset % layout.componentSize === 0;
        const byteLength = totalElements * layout.componentSize;

        // Fast paths: tightly packed, aligned, and stored in the output type already
        if (packed && componentType === 5126) {
            out = new Float32Array(range.buffer.slice(byteOffset, byteOffset + byteLength));
        } else if (packed && !floatOut && componentType === 5123) {
            out = new Uint16Array(range.buffer.slice(byteOffset, byteOffset + byteLength));
        } else if (packed && !floatOut && componentType === 5125) {
            out = new Uint32Array(range.buffer.slice(byteOffset, byteOffset + byteLength));
        } else {
            out = floatOut
                ? new Float32Array(totalElements)
                : componentType === 5125
                  ? new Uint32Array(totalElements)
                  : new Uint16Array(totalElements);
            readElements(
                new DataView(range.buffer),
                byteOffset,
                stride,
                count,
                layout,
                normalized,
                out,
            );
        }
    }

    if (accessor.sparse !== undefined)
        applySparse(
            json,
            buffers,
            accessorIndex,
            accessor,
            accessor.sparse,
            layout,
            normalized,
            out,
        );
    return out;
}

/** Replaces the elements listed by `sparse` (`accessor.sparse`: indices and tightly packed values) in `out`. */
function applySparse(
    json: GLTFDocument,
    buffers: GLTFBinaryBuffers,
    accessorIndex: number,
    accessor: GLTFAccessor,
    sparse: GLTFSparse,
    layout: ElementLayout,
    normalized: boolean,
    out: GLTFAccessorArray,
): void {
    const sparseCount = sparse?.count;
    if (!Number.isInteger(sparseCount) || sparseCount < 1 || sparseCount > accessor.count) {
        throw new ModelLimitError(
            `glTF accessor ${accessorIndex} has an invalid sparse count (${String(sparseCount)}).`,
        );
    }
    const indexType = sparse.indices?.componentType;
    const indexSize = indexType === 5121 ? 1 : indexType === 5123 ? 2 : indexType === 5125 ? 4 : 0;
    if (indexSize === 0) {
        throw new ModelLimitError(
            `glTF accessor ${accessorIndex} has sparse indices of unsupported componentType ${String(indexType)}.`,
        );
    }
    const indices = viewRange(json, buffers, sparse.indices.bufferView, accessorIndex);
    const values = viewRange(json, buffers, sparse.values?.bufferView, accessorIndex);
    const indexOffset = sparse.indices.byteOffset ?? 0;
    const valueOffset = sparse.values.byteOffset ?? 0;
    if (
        !Number.isInteger(indexOffset) ||
        !Number.isInteger(valueOffset) ||
        indexOffset < 0 ||
        valueOffset < 0 ||
        indexOffset + sparseCount * indexSize > indices.length ||
        valueOffset + sparseCount * layout.elementSize > values.length
    ) {
        throw new ModelLimitError(
            `glTF accessor ${accessorIndex} has sparse data outside its bufferViews.`,
        );
    }
    const indexView = new DataView(indices.buffer, indices.offset + indexOffset);
    const valueView = new DataView(values.buffer, values.offset + valueOffset);
    const n = layout.numComponents;
    for (let i = 0; i < sparseCount; i++) {
        const target =
            indexSize === 1
                ? indexView.getUint8(i)
                : indexSize === 2
                  ? indexView.getUint16(i * 2, true)
                  : indexView.getUint32(i * 4, true);
        if (target >= accessor.count) {
            throw new ModelLimitError(
                `glTF accessor ${accessorIndex} has a sparse index (${target}) past its ${accessor.count} elements.`,
            );
        }
        const base = i * layout.elementSize;
        for (let c = 0; c < n; c++) {
            out[target * n + c] = readComponent(
                valueView,
                base + componentOffset(layout, c),
                layout.componentType,
                normalized,
            );
        }
    }
}

/**
 * Reads glTF accessor `accessorIndex` into a typed array, following its bufferView (packed or interleaved, any
 * byte alignment, from the buffer selected by `bufferView.buffer`) and its `sparse` substitutions.
 *
 * Float, signed and `normalized` accessors decode to `Float32Array` (normalized values by the glTF formulas);
 * unsigned bytes and shorts decode to `Uint16Array` and unsigned ints to `Uint32Array`, as indices and joints need.
 *
 * @param json Decoded glTF JSON root
 * @param buffers Binary buffers indexed like `json.buffers` (a single `ArrayBuffer` is buffer 0)
 * @param accessorIndex Index of the glTF accessor
 * @returns Decoded `Float32Array`, `Uint16Array`, or `Uint32Array`
 */
export function extractGLTFAccessor(
    json: unknown,
    buffers: GLTFBinaryBuffers,
    accessorIndex: number,
): GLTFAccessorArray {
    return decodeAccessor(json as GLTFDocument, buffers, accessorIndex, false);
}

/**
 * Reads glTF accessor `accessorIndex` as floats, whatever its component type: positions, normals, texture
 * coordinates and animation values stored quantized (`KHR_mesh_quantization`, normalized or not) come out as the
 * values the spec defines.
 *
 * @param json Decoded glTF JSON root
 * @param buffers Binary buffers indexed like `json.buffers` (a single `ArrayBuffer` is buffer 0)
 * @param accessorIndex Index of the glTF accessor
 * @returns Decoded `Float32Array`
 */
export function extractGLTFAccessorAsFloat(
    json: unknown,
    buffers: GLTFBinaryBuffers,
    accessorIndex: number,
): Float32Array {
    return decodeAccessor(json as GLTFDocument, buffers, accessorIndex, true) as Float32Array;
}

/**
 * Computes flat normals per triangle for geometries without precomputed normals.
 */
function computeFlatNormals(
    positions: Float32Array,
    indices: Uint16Array | Uint32Array,
): Float32Array {
    const normals = new Float32Array(positions.length);

    for (let i = 0; i < indices.length; i += 3) {
        const i0 = indices[i] * 3;
        const i1 = indices[i + 1] * 3;
        const i2 = indices[i + 2] * 3;

        const ax = positions[i1] - positions[i0];
        const ay = positions[i1 + 1] - positions[i0 + 1];
        const az = positions[i1 + 2] - positions[i0 + 2];

        const bx = positions[i2] - positions[i0];
        const by = positions[i2 + 1] - positions[i0 + 1];
        const bz = positions[i2 + 2] - positions[i0 + 2];

        let nx = ay * bz - az * by;
        let ny = az * bx - ax * bz;
        let nz = ax * by - ay * bx;

        const len = Math.hypot(nx, ny, nz);
        if (len > 0.000001) {
            nx /= len;
            ny /= len;
            nz /= len;
        }

        normals[i0] = nx;
        normals[i0 + 1] = ny;
        normals[i0 + 2] = nz;

        normals[i1] = nx;
        normals[i1 + 1] = ny;
        normals[i1 + 2] = nz;

        normals[i2] = nx;
        normals[i2 + 1] = ny;
        normals[i2 + 2] = nz;
    }

    return normals;
}

/**
 * Expands glTF triangle strip (mode 5) or fan (mode 6) indices into a triangle list, with the vertex order
 * the glTF 2.0 specification gives each triangle (odd strip triangles swap two vertices to keep the winding).
 */
function triangleListFrom(
    indices: Uint16Array | Uint32Array,
    mode: 5 | 6,
): Uint16Array | Uint32Array {
    const triangles = Math.max(0, indices.length - 2);
    const out =
        indices instanceof Uint32Array
            ? new Uint32Array(triangles * 3)
            : new Uint16Array(triangles * 3);
    for (let i = 0; i < triangles; i++) {
        const o = i * 3;
        if (mode === 6) {
            out[o] = indices[i + 1];
            out[o + 1] = indices[i + 2];
            out[o + 2] = indices[0];
        } else {
            const odd = i & 1;
            out[o] = indices[i];
            out[o + 1] = indices[i + 1 + odd];
            out[o + 2] = indices[i + 2 - odd];
        }
    }
    return out;
}

/**
 * Converts a linear glTF `baseColorFactor` channel to an sRGB `0..255` byte for CSS colors.
 */
function linearFactorToByte(value: number | undefined): number {
    const linear = Math.min(1, Math.max(0, value ?? 1));
    return Math.round(linearToSrgb(linear) * 255);
}

/**
 * Local matrix of a glTF node: its `matrix`, or the composition of `translation`, `rotation`, `scale`.
 */
function nodeLocalMatrix(node: GLTFNode): Mat4 {
    const out = Matrix4.create();
    if (Array.isArray(node.matrix) && node.matrix.length === 16) {
        out.set(node.matrix);
        return out;
    }
    const t = node.translation ?? [0, 0, 0];
    const r = node.rotation ?? [0, 0, 0, 1];
    const sc = node.scale ?? [1, 1, 1];
    return Matrix4.fromRotationTranslationScale(
        out,
        { x: r[0], y: r[1], z: r[2], w: r[3] },
        { x: t[0], y: t[1], z: t[2] },
        { x: sc[0], y: sc[1], z: sc[2] },
    );
}

/**
 * World matrix of the first scene node instancing each glTF mesh, keyed by mesh index.
 * Skinned nodes are skipped: per the glTF spec their node transform is ignored, so their raw
 * positions already are the bind pose.
 */
function collectMeshWorldMatrices(json: GLTFDocument): Map<number, Mat4> {
    const result = new Map<number, Mat4>();
    const nodes: GLTFNode[] = json.nodes ?? [];
    const scene = json.scenes?.[json.scene ?? 0];
    const roots: number[] = scene?.nodes ?? nodes.map((_n, i) => i);

    // A valid glTF node graph is a forest: each node is visited once, which also defeats cyclic files
    const visited = new Set<number>();
    const maxDepth = getModelLoaderLimits().maxNodeDepth;
    const visit = (index: number, parent: Mat4, depth: number): void => {
        const node = nodes[index];
        if (!node || visited.has(index)) return;
        if (depth > maxDepth) {
            throw new ModelLimitError(
                `glTF node hierarchy is deeper than the limit of ${maxDepth}.`,
            );
        }
        visited.add(index);
        const world = Matrix4.multiply(Matrix4.create(), parent, nodeLocalMatrix(node));
        if (node.mesh !== undefined && node.skin === undefined && !result.has(node.mesh)) {
            result.set(node.mesh, world);
        }
        for (const child of node.children ?? []) visit(child, world, depth + 1);
    };
    const identity = Matrix4.create();
    for (const root of roots) visit(root, identity, 0);
    return result;
}

/** Whether `m` is the identity matrix (within float tolerance). */
function isIdentity(m: Mat4): boolean {
    for (let i = 0; i < 16; i++) {
        if (Math.abs(m[i] - (i % 5 === 0 ? 1 : 0)) > 1e-7) return false;
    }
    return true;
}

/**
 * Bakes `world` into `positions` and `normals` in place (normals use the inverse-transpose 3x3 and are renormalized).
 */
function bakeTransform(positions: Float32Array, normals: Float32Array, world: Mat4): void {
    const m = world;
    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i];
        const y = positions[i + 1];
        const z = positions[i + 2];
        positions[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
        positions[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        positions[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    const normalMatrix = Matrix4.transpose(
        Matrix4.create(),
        Matrix4.invert(Matrix4.create(), world),
    );
    const n = normalMatrix;
    for (let i = 0; i < normals.length; i += 3) {
        const x = normals[i];
        const y = normals[i + 1];
        const z = normals[i + 2];
        const nx = n[0] * x + n[4] * y + n[8] * z;
        const ny = n[1] * x + n[5] * y + n[9] * z;
        const nz = n[2] * x + n[6] * y + n[10] * z;
        const len = Math.hypot(nx, ny, nz) || 1;
        normals[i] = nx / len;
        normals[i + 1] = ny / len;
        normals[i + 2] = nz / len;
    }
}

/**
 * Zero-dependency Binary glTF 2.0 (`.glb`) container parser and loader.
 * Decodes the 12-byte header, JSON chunk (0) and BIN chunk (1), producing typed `BrioMesh` and `BrioMaterial` instances.
 * The BIN chunk is buffer 0; further buffers may be base64 `data:` URIs (decoded by `parse`) or external files
 * (fetched by `load`, or passed to `parse` as `externalBuffers`).
 *
 * @example
 * ```ts
 * const { meshes, materials } = GLBLoader.parse(glbArrayBuffer, "mod_player");
 * const loaded = await GLBLoader.load("./assets/models/player.glb");
 * ```
 */
export class GLBLoader {
    /**
     * Parses a raw GLB binary `ArrayBuffer` into `BrioMesh` geometries and `BrioMaterial` surfaces.
     *
     * @param buffer Raw binary GLB `ArrayBuffer`
     * @param modelName Optional model identifier prefix
     * @param externalBuffers Pre-fetched external buffers indexed like the glTF `buffers` array (see `load`)
     * @returns Decoded `ParsedModelData`
     * @throws {Error} When the binary header magic or version is invalid
     */
    public static parse(
        buffer: ArrayBuffer,
        modelName: string = "model",
        externalBuffers: readonly (ArrayBuffer | undefined)[] = [],
    ): ParsedModelData {
        const { json, bin } = GLBLoader.#readContainer(buffer);
        const buffers = GLBLoader.#buffersFor(json, bin, externalBuffers);
        return GLBLoader.extractModelData(json, buffers, modelName);
    }

    /**
     * Validates the GLB header and chunks and returns the JSON document and the BIN chunk.
     */
    static #readContainer(buffer: ArrayBuffer): { json: GLTFDocument; bin: ArrayBuffer } {
        const limits = getModelLoaderLimits();
        assertByteLimit("GLB file", buffer.byteLength, limits.maxFileBytes);
        if (buffer.byteLength < 12) {
            throw new ModelLimitError(
                `GLB file is only ${buffer.byteLength} bytes; the header needs 12.`,
            );
        }
        const view = new DataView(buffer);

        // Header verification (12 bytes)
        const magic = view.getUint32(0, true);
        const version = view.getUint32(4, true);
        const totalLength = view.getUint32(8, true);

        // Magic 0x46546C67 is ASCII "glTF"
        if (magic !== 0x46546c67) {
            throw new Error(
                `Invalid GLB binary magic: 0x${magic.toString(16)}. Expected 0x46546C67 ('glTF').`,
            );
        }

        if (version !== 2) {
            throw new Error(`Unsupported glTF version: ${version}. BrioJS requires glTF 2.0.`);
        }

        if (totalLength > buffer.byteLength) {
            throw new Error(
                `Truncated GLB container: declared length is ${totalLength} bytes, but buffer has ${buffer.byteLength} bytes.`,
            );
        }

        let byteOffset = 12;
        let json: GLTFDocument | null = null;
        let binBuffer: ArrayBuffer = new ArrayBuffer(0);

        // Read chunks
        while (byteOffset + 8 <= totalLength) {
            const chunkLength = view.getUint32(byteOffset, true);
            const chunkType = view.getUint32(byteOffset + 4, true);
            const chunkDataStart = byteOffset + 8;
            if (chunkDataStart + chunkLength > totalLength) {
                throw new ModelLimitError(
                    `GLB chunk at byte ${byteOffset} declares ${chunkLength} bytes, past the end of the container.`,
                );
            }

            if (chunkType === 0x4e4f534a) {
                // Chunk 0: JSON
                assertByteLimit("GLB JSON chunk", chunkLength, limits.maxJsonBytes);
                const jsonBytes = new Uint8Array(buffer, chunkDataStart, chunkLength);
                const decoder = new TextDecoder("utf-8");
                json = JSON.parse(decoder.decode(jsonBytes));
            } else if (chunkType === 0x004e4942) {
                // Chunk 1: BIN\0
                binBuffer = buffer.slice(chunkDataStart, chunkDataStart + chunkLength);
            }

            byteOffset += 8 + chunkLength;
        }

        if (!json) {
            throw new Error("GLB container does not contain a JSON metadata chunk.");
        }

        return { json, bin: binBuffer };
    }

    /**
     * Builds the buffer list of a GLB document: the BIN chunk is buffer 0 when that buffer has no `uri`
     * (the glTF 2.0 GLB rule) or when the document declares no buffers; the others come from `external`
     * or from `data:` URIs.
     */
    static #buffersFor(
        json: GLTFDocument,
        bin: ArrayBuffer,
        external: readonly (ArrayBuffer | undefined)[],
    ): ArrayBuffer[] {
        const provided = external.slice();
        const first = Array.isArray(json.buffers) ? json.buffers[0] : undefined;
        if (!first || first.uri === undefined) provided[0] = bin;
        return resolveGLTFBuffers(json, provided);
    }

    /**
     * Extracts `BrioMesh` and `BrioMaterial` instances from a glTF JSON object and its binary buffers.
     * Each `bufferView` reads from the buffer named by its `buffer` index.
     *
     * @param json Decoded glTF JSON root
     * @param binBuffer Binary buffers indexed like `json.buffers` (a single `ArrayBuffer` is buffer 0)
     * @param modelName Model identifier, prefixed to every mesh and material name (`"<model>/<name>"`)
     * @returns Decoded `ParsedModelData`
     */
    public static extractModelData(
        json: unknown,
        binBuffer: GLTFBinaryBuffers,
        modelName: string,
    ): ParsedModelData {
        // Untrusted input: GLTFDocument is the shape the spec promises, checked where sizes are read
        const doc = json as GLTFDocument;
        // Extensions rewrite the document into core glTF first (already done by the asynchronous load path)
        if (!Array.isArray(binBuffer)) binBuffer = [binBuffer as ArrayBuffer];
        applyModelExtensionsSync(doc, binBuffer as ArrayBuffer[]);
        const materials: BrioMaterial[] = [];
        const meshes: BrioMesh[] = [];
        const meshMaterials: string[] = [];
        const pendingTextures: PendingTexture[] = [];
        const warnings: string[] = [];

        // Parse Materials
        if (Array.isArray(doc.materials)) {
            for (let i = 0; i < doc.materials.length; i++) {
                const matDef = doc.materials[i];
                const pbr = matDef.pbrMetallicRoughness;
                let color: CSSColor = "#ffffff";
                let opacity = 1;

                // baseColorFactor is linear light; CSS colors are sRGB
                if (pbr?.baseColorFactor && Array.isArray(pbr.baseColorFactor)) {
                    const factor = pbr.baseColorFactor;
                    const r = linearFactorToByte(factor[0]);
                    const g = linearFactorToByte(factor[1]);
                    const b = linearFactorToByte(factor[2]);
                    opacity = factor[3] ?? 1;
                    color = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
                }

                // MASK maps to an alpha test; BLEND keeps the factor opacity, and when that is opaque the
                // texture alpha is approximated with a 0.5 alpha test (no per-texel blending yet)
                let alphaCutoff = 0;
                if (matDef.alphaMode === "MASK") {
                    alphaCutoff = matDef.alphaCutoff ?? 0.5;
                } else if (matDef.alphaMode === "BLEND" && opacity >= 1) {
                    alphaCutoff = 0.5;
                }

                // Names are namespaced by model: two models may both have a "Face" material
                const material = new BrioMaterial(`${modelName}/${matDef.name || `mat_${i}`}`, {
                    color,
                    opacity,
                    shading: "lambert",
                    doubleSided: matDef.doubleSided === true,
                    alphaCutoff,
                });
                materials.push(material);

                const pending = GLBLoader.#resolveTextureSource(
                    doc,
                    binBuffer,
                    pbr?.baseColorTexture?.index,
                );
                if (pending) pendingTextures.push({ ...pending, material });
            }
        }

        const worldMatrices = collectMeshWorldMatrices(doc);

        // Parse Meshes
        if (Array.isArray(doc.meshes)) {
            for (let mIdx = 0; mIdx < doc.meshes.length; mIdx++) {
                const meshDef = doc.meshes[mIdx];
                const primitives = meshDef.primitives || [];
                const world = worldMatrices.get(mIdx);
                const bake = world !== undefined && !isIdentity(world);

                for (let pIdx = 0; pIdx < primitives.length; pIdx++) {
                    const prim = primitives[pIdx];
                    const attrs = prim.attributes || {};

                    if (attrs.POSITION === undefined) {
                        continue;
                    }

                    // Points and lines have no triangle equivalent; strips and fans are converted below
                    const mode = prim.mode ?? 4;
                    if (mode !== 4 && mode !== 5 && mode !== 6) {
                        warnings.push(
                            `Primitive ${pIdx} of mesh ${mIdx} skipped: mode ${mode} is not a triangle mode.`,
                        );
                        continue;
                    }

                    // Meshes store positions as xyz: any other accessor type would leave a partial vertex
                    if (doc.accessors?.[attrs.POSITION]?.type !== "VEC3") {
                        warnings.push(
                            `Primitive ${pIdx} of mesh ${mIdx} skipped: its POSITION accessor is not a VEC3.`,
                        );
                        continue;
                    }

                    const positions = extractGLTFAccessorAsFloat(doc, binBuffer, attrs.POSITION);
                    const numVertices = positions.length / 3;

                    // Extract or generate indices
                    let indices: Uint16Array | Uint32Array;
                    if (prim.indices !== undefined) {
                        const raw = extractGLTFAccessor(doc, binBuffer, prim.indices);
                        if (raw instanceof Float32Array) {
                            warnings.push(
                                `Primitive ${pIdx} of mesh ${mIdx} skipped: its indices are not unsigned integers.`,
                            );
                            continue;
                        }
                        indices = raw;
                    } else {
                        // Generate sequential indices
                        indices =
                            numVertices > 65535
                                ? new Uint32Array(numVertices)
                                : new Uint16Array(numVertices);
                        for (let k = 0; k < numVertices; k++) indices[k] = k;
                    }
                    if (mode !== 4) indices = triangleListFrom(indices, mode);

                    // Out-of-range indices would read garbage on the CPU rasterizer and fail GPU draw validation
                    let maxIndex = -1;
                    for (let k = 0; k < indices.length; k++)
                        if (indices[k] > maxIndex) maxIndex = indices[k];
                    if (maxIndex >= numVertices || indices.length % 3 !== 0) {
                        warnings.push(
                            `Primitive ${pIdx} of mesh ${mIdx} skipped: its indices do not form triangles within its ${numVertices} vertices.`,
                        );
                        continue;
                    }

                    // Extract or generate normals (also when the attribute does not match the vertex count)
                    let normals: Float32Array | undefined;
                    if (attrs.NORMAL !== undefined) {
                        normals = extractGLTFAccessorAsFloat(doc, binBuffer, attrs.NORMAL);
                        if (normals.length !== positions.length) normals = undefined;
                    }
                    normals ??= computeFlatNormals(positions, indices);

                    // Extract or generate UVs
                    let uvs: Float32Array | undefined;
                    if (attrs.TEXCOORD_0 !== undefined) {
                        uvs = extractGLTFAccessorAsFloat(doc, binBuffer, attrs.TEXCOORD_0);
                        if (uvs.length !== numVertices * 2) uvs = undefined;
                    }
                    uvs ??= new Float32Array(numVertices * 2);

                    // Accessors are decoded into fresh copies, so baking never touches the source buffer
                    if (bake) bakeTransform(positions, normals, world);

                    const meshName =
                        meshDef.name && primitives.length === 1
                            ? `${modelName}/${meshDef.name}`
                            : `${modelName}/mesh_${mIdx}_${pIdx}`;

                    meshes.push(new BrioMesh(meshName, positions, normals, uvs, indices));
                    meshMaterials.push(
                        prim.material !== undefined ? (materials[prim.material]?.name ?? "") : "",
                    );
                }
            }
        }

        return { meshes, materials, meshMaterials, pendingTextures, warnings };
    }

    /**
     * Locates the encoded image behind glTF texture `textureIndex` (embedded `bufferView`, `data:` URI,
     * or external URI).
     */
    static #resolveTextureSource(
        json: GLTFDocument,
        buffers: GLTFBinaryBuffers,
        textureIndex: number | undefined,
    ): Omit<PendingTexture, "material"> | undefined {
        if (textureIndex === undefined) return undefined;
        const sourceIndex = json.textures?.[textureIndex]?.source;
        if (sourceIndex === undefined) return undefined;
        const image = json.images?.[sourceIndex];
        if (!image) return undefined;
        const key = `image${sourceIndex}`;

        if (image.bufferView !== undefined) {
            const view = json.bufferViews?.[image.bufferView];
            if (!view) return undefined;
            let binBuffer: ArrayBuffer;
            try {
                binBuffer = bufferForView(buffers, view, image.bufferView);
            } catch {
                return undefined;
            }
            const start = view.byteOffset ?? 0;
            if (
                start < 0 ||
                !(view.byteLength >= 0) ||
                start + view.byteLength > binBuffer.byteLength
            ) {
                return undefined;
            }
            const bytes = new Uint8Array(binBuffer, start, view.byteLength);
            return { key, bytes, mimeType: image.mimeType ?? "image/png" };
        }
        if (typeof image.uri === "string") {
            let bytes: Uint8Array | undefined;
            try {
                bytes = decodeGLTFDataUri(image.uri, "glTF data: image");
            } catch {
                // An oversized embedded image is skipped like any other unusable texture source
                return undefined;
            }
            if (bytes) {
                const mimeType = image.uri.substring(5, image.uri.indexOf(";")) || "image/png";
                return { key, bytes, mimeType };
            }
            return { key, uri: image.uri, mimeType: image.mimeType ?? "" };
        }
        return undefined;
    }

    /**
     * Decodes every `pendingTextures` image once (off the main thread via `createImageBitmap`) and assigns
     * it to `material.texture`. Runtimes without `createImageBitmap` (Node.js) keep materials untextured.
     *
     * @param data Parsed model data (its `pendingTextures` list is emptied as images are resolved)
     * @param baseUrl Base URL for external image URIs (directory of the model file)
     * @returns Messages describing images that failed to load or decode
     * @example
     * ```ts
     * const data = GLBLoader.parse(buffer, "mod_ship");
     * const failures = await GLBLoader.decodeTextures(data, "./assets/models/");
     * ```
     */
    public static async decodeTextures(
        data: ParsedModelData,
        baseUrl: string = "",
    ): Promise<string[]> {
        const pending = data.pendingTextures ?? [];
        if (
            pending.length === 0 ||
            typeof createImageBitmap !== "function" ||
            typeof Blob === "undefined"
        ) {
            return [];
        }

        const failures: string[] = [];
        const decoded = new Map<string, Promise<BrioTexture | undefined>>();
        const decode = async (item: PendingTexture): Promise<BrioTexture | undefined> => {
            try {
                const bytes =
                    item.bytes ??
                    new Uint8Array(await fetchLimited(`${baseUrl}${item.uri}`, "texture"));
                // A tiny compressed image can declare a huge size: check the header before decoding
                const size = readImageDimensions(bytes);
                const maxSize = getModelLoaderLimits().maxImageDimension;
                if (size && (size.width > maxSize || size.height > maxSize)) {
                    throw new ModelLimitError(
                        `image is ${size.width}x${size.height}, above the ${maxSize}px limit`,
                    );
                }
                const blob = new Blob([bytes as BlobPart], { type: item.mimeType });
                return await BrioTexture.fromBlob(`${item.material.name}#${item.key}`, blob);
            } catch (err) {
                failures.push(
                    `Texture '${item.key}' of material '${item.material.name}' could not be decoded: ${(err as Error)?.message ?? err}`,
                );
                return undefined;
            }
        };

        await Promise.all(
            pending.map(async (item) => {
                let promise = decoded.get(item.key);
                if (!promise) {
                    promise = decode(item);
                    decoded.set(item.key, promise);
                }
                const texture = await promise;
                if (texture) item.material.texture = texture;
            }),
        );
        data.pendingTextures = [];
        return failures;
    }

    /**
     * Asynchronously loads and decodes a `.glb` binary asset from a URL, including its material textures
     * (decode failures are reported in `warnings` instead of rejecting).
     *
     * @param url URL path to the `.glb` file
     * @param modelName Optional model identifier prefix
     * @returns Decoded `ParsedModelData`
     */
    public static async load(url: string, modelName?: string): Promise<ParsedModelData> {
        const buffer = await fetchLimited(url, "GLB asset");
        const resolvedName =
            modelName ??
            url
                .split("/")
                .pop()
                ?.replace(/\.[^/.]+$/, "") ??
            "model";
        const baseUrl = url.substring(0, url.lastIndexOf("/") + 1);
        const { json, bin } = GLBLoader.#readContainer(buffer);
        const external = await fetchGLTFExternalBuffers(json, baseUrl);
        const buffers = GLBLoader.#buffersFor(json, bin, external);
        await applyModelExtensions(json, buffers);
        const data = GLBLoader.extractModelData(json, buffers, resolvedName);
        const failures = await GLBLoader.decodeTextures(data, baseUrl);
        data.warnings = [...(data.warnings ?? []), ...failures];
        return data;
    }
}
