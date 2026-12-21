import type { GLTFDocument } from "../loaders/GLBLoader";
import { registerModelExtension, type BrioModelDocument } from "../loaders/extensions";
import { BrioModelLimitError, assertByteLimit, getModelLoaderLimits } from "../loaders/limits";
import { decodeMeshoptGltfBuffer, type MeshoptFilter, type MeshoptMode } from "./meshoptDecoder";

export {
    decodeMeshoptGltfBuffer,
    decodeMeshoptVertexBuffer,
    decodeMeshoptIndexBuffer,
    decodeMeshoptIndexSequence,
    applyMeshoptFilter,
    type MeshoptMode,
    type MeshoptFilter,
} from "./meshoptDecoder";

/** The two names of the extension: the original vendor one and the Khronos one (which adds the COLOR filter). */
const EXTENSIONS = ["EXT_meshopt_compression", "KHR_meshopt_compression"] as const;

/** The extension data of one buffer view, checked. */
interface MeshoptView {
    buffer: number;
    byteOffset: number;
    byteLength: number;
    byteStride: number;
    count: number;
    mode: MeshoptMode;
    filter: MeshoptFilter;
}

const MODES: readonly string[] = ["ATTRIBUTES", "TRIANGLES", "INDICES"];
const FILTERS: readonly string[] = ["NONE", "OCTAHEDRAL", "QUATERNION", "EXPONENTIAL", "COLOR"];

function isMode(value: unknown): value is MeshoptMode {
    return typeof value === "string" && MODES.includes(value);
}

function isFilter(value: unknown): value is MeshoptFilter {
    return typeof value === "string" && FILTERS.includes(value);
}

function isCount(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Reads the extension data of a buffer view, which comes from the file.
 *
 * @throws {Error} When a member is missing or not a valid value
 */
function readView(value: unknown, name: string, index: number): MeshoptView {
    const where = `glTF bufferView ${index} (${name})`;
    if (typeof value !== "object" || value === null) throw new Error(`${where} is not an object.`);
    const {
        buffer,
        byteOffset = 0,
        byteLength,
        byteStride,
        count,
        mode,
        filter = "NONE",
    } = value as Partial<Record<keyof MeshoptView, unknown>>;
    if (!isCount(buffer) || !isCount(byteOffset) || !isCount(byteLength)) {
        throw new Error(`${where} has an invalid buffer, byteOffset or byteLength.`);
    }
    if (!isCount(byteStride) || byteStride === 0 || !isCount(count)) {
        throw new Error(`${where} has an invalid byteStride or count.`);
    }
    if (!isMode(mode)) throw new Error(`${where} has an unknown mode '${String(mode)}'.`);
    if (!isFilter(filter)) throw new Error(`${where} has an unknown filter '${String(filter)}'.`);
    if (filter === "COLOR" && name !== "KHR_meshopt_compression") {
        throw new Error(
            `${where} uses the COLOR filter, which only KHR_meshopt_compression defines.`,
        );
    }
    return { buffer, byteOffset, byteLength, byteStride, count, mode, filter };
}

/** Decodes every buffer view of `document` compressed with the extension `name`, in place. */
function decodeDocument(document: BrioModelDocument, name: string): void {
    const json: GLTFDocument = document.json;
    const views = json.bufferViews ?? [];
    const limit = getModelLoaderLimits().maxDecodedBytes;
    for (let index = 0; index < views.length; index++) {
        const view = views[index];
        const data = view?.extensions?.[name];
        if (!view || data === undefined) continue;
        const ext = readView(data, name, index);
        // Checked before allocating, so a forged count cannot make the decoder reserve gigabytes
        assertByteLimit(
            `glTF bufferView ${index} (${name}) decoded`,
            ext.count * ext.byteStride,
            limit,
        );
        const buffer = document.buffers[ext.buffer];
        if (!buffer || ext.byteOffset + ext.byteLength > buffer.byteLength) {
            throw new BrioModelLimitError(
                `glTF bufferView ${index} (${name}) reads outside buffer ${ext.buffer}.`,
            );
        }
        const source = new Uint8Array(buffer, ext.byteOffset, ext.byteLength);
        const decoded = decodeMeshoptGltfBuffer(
            source,
            ext.count,
            ext.byteStride,
            ext.mode,
            ext.filter,
        );
        view.buffer = document.addBuffer(decoded.buffer);
        view.byteOffset = 0;
        view.byteLength = decoded.byteLength;
        const rest = { ...view.extensions };
        delete rest[name];
        view.extensions = rest;
    }
    // The file no longer needs the extension: core readers see plain buffer views.
    for (const key of ["extensionsUsed", "extensionsRequired"] as const) {
        const list = json[key];
        if (Array.isArray(list)) json[key] = list.filter((n) => n !== name);
    }
}

/**
 * Registers the decoder of `EXT_meshopt_compression` and `KHR_meshopt_compression`, so `BrioModel.load()` and
 * `BrioModel.parse()` read glTF files compressed by meshoptimizer (`gltfpack -c`, `gltf-transform meshopt`). The
 * decoder is plain TypeScript (no WebAssembly, no worker) and lives in this entry point, so a game that never
 * imports `@brio-js/core/meshopt` never downloads it.
 *
 * Call it once, before loading compressed models. The bytes it decodes count toward
 * `ModelLoaderLimits.maxDecodedBytes`.
 *
 * @example
 * ```ts
 * import { registerMeshoptDecoder } from "@brio-js/core/meshopt";
 *
 * registerMeshoptDecoder();
 * const tree = await BrioModel.load("models/tree.glb");
 * ```
 */
export function registerMeshoptDecoder(): void {
    for (const name of EXTENSIONS) registerModelExtension(name, decodeDocument);
}

/** Removes the handlers `registerMeshoptDecoder()` added (for tests and hot reload). */
export function unregisterMeshoptDecoder(): void {
    for (const name of EXTENSIONS) registerModelExtension(name, undefined);
}
