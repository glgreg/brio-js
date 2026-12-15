import type { GLTFDocument } from "./GLBLoader";
import { assertByteLimit, getModelLoaderLimits } from "./limits";

/**
 * A glTF document handed to a model extension handler before its meshes and materials are read. Handlers rewrite
 * it into core glTF: a decoder for a compressed buffer view, for example, decodes the bytes, adds them with
 * `addBuffer()` and points the buffer view at the new buffer. Everything the loader then reads from the document is
 * checked against `ModelLoaderLimits` as usual, so a handler cannot hand it out-of-bounds data.
 */
export interface BrioModelDocument {
    /**
     * The glTF JSON, which the handler may change. It comes from the file: `extensions` and `extras` are `unknown`, so
     * the handler checks the extension data it reads before using it.
     */
    readonly json: GLTFDocument;
    /** Binary buffers, indexed like `json.buffers` (read-only: add buffers with `addBuffer()`). */
    readonly buffers: readonly ArrayBuffer[];
    /**
     * Adds decoded bytes as a new buffer, with its `json.buffers` entry.
     *
     * @param bytes Decoded data
     * @returns The index of the new buffer, for `bufferView.buffer`
     * @throws {BrioModelLimitError} When the bytes decoded for this model exceed `maxDecodedBytes`
     */
    addBuffer(bytes: ArrayBuffer | Uint8Array): number;
}

/**
 * Rewrites a document that uses the extension `name` into core glTF. It may be asynchronous (a decoder loaded with
 * `import()` or WebAssembly); asynchronous handlers run when the model is loaded with `BrioModel.load()` (or
 * `GLBLoader.load()` / `GLTFLoader.load()`), and the synchronous `parse()` functions reject documents that need one.
 */
export type BrioModelExtensionHandler = (
    document: BrioModelDocument,
    name: string,
) => void | Promise<void>;

/** Extensions the core loader reads without a handler. */
const BUILT_IN: ReadonlySet<string> = new Set(["KHR_mesh_quantization"]);

const handlers = new Map<string, BrioModelExtensionHandler>();

/** Documents whose extensions already ran (asynchronous load path), so the synchronous pass skips them. */
const prepared = new WeakSet<object>();

/**
 * Registers the handler of a glTF extension (replacing an earlier one), or removes it when `handler` is
 * `undefined`. Plugins for `EXT_meshopt_compression`, `KHR_draco_mesh_compression` and `KHR_texture_basisu` register
 * themselves this way, so a game that never imports one never downloads its decoder.
 *
 * @param name Extension name, as in `extensionsUsed`
 * @param handler Rewrites documents that use the extension, or `undefined` to remove it
 * @throws {Error} When `name` is an extension the core loader reads by itself
 */
export function registerModelExtension(
    name: string,
    handler: BrioModelExtensionHandler | undefined,
): void {
    if (BUILT_IN.has(name)) {
        throw new Error(
            `glTF extension '${name}' is read by the core loader and takes no handler.`,
        );
    }
    if (handler) handlers.set(name, handler);
    else handlers.delete(name);
}

/**
 * Extensions a model may use: the ones the core loader reads, then the registered ones.
 *
 * @returns Extension names
 */
export function supportedModelExtensions(): string[] {
    return [...BUILT_IN, ...handlers.keys()];
}

/** Names of `json[key]` (`extensionsUsed` or `extensionsRequired`), ignoring malformed entries. */
function names(json: unknown, key: "extensionsUsed" | "extensionsRequired"): string[] {
    const list = (json as Partial<Record<typeof key, unknown>> | null | undefined)?.[key];
    return Array.isArray(list)
        ? list.filter((n: unknown): n is string => typeof n === "string")
        : [];
}

/** Throws when a required extension is neither built in nor registered. */
function assertRequired(json: unknown): void {
    for (const name of names(json, "extensionsRequired")) {
        if (!BUILT_IN.has(name) && !handlers.has(name)) {
            throw new Error(
                `glTF model requires extension '${name}', which is not available. Supported: ` +
                    `${supportedModelExtensions().join(", ")}. Register a decoder with ` +
                    `BrioModel.registerExtension('${name}', handler).`,
            );
        }
    }
}

/** Builds the document handed to handlers; buffers added by them are appended to `buffers`. */
function createDocument(json: GLTFDocument, buffers: ArrayBuffer[]): BrioModelDocument {
    let decoded = 0;
    return {
        json,
        buffers,
        addBuffer(bytes: ArrayBuffer | Uint8Array): number {
            decoded += bytes.byteLength;
            assertByteLimit(
                "Data decoded by glTF extensions",
                decoded,
                getModelLoaderLimits().maxDecodedBytes,
            );
            const buffer =
                bytes instanceof Uint8Array
                    ? (bytes.slice().buffer as ArrayBuffer)
                    : (bytes as ArrayBuffer);
            const declared = Array.isArray(json.buffers) ? json.buffers : [];
            json.buffers = declared;
            // Keeps `json.buffers` and the array aligned even when the document declared fewer buffers
            while (declared.length < buffers.length) declared.push({ byteLength: 0 });
            buffers.length = declared.length;
            declared.push({ byteLength: buffer.byteLength });
            buffers.push(buffer);
            return buffers.length - 1;
        },
    };
}

/**
 * Whether decoded JSON is an object, the only shape that can be a glTF document. Its members are the file's, so
 * the loader still validates what it reads (see `GLTFDocument`).
 */
function isDocument(json: unknown): json is GLTFDocument {
    return typeof json === "object" && json !== null && !Array.isArray(json);
}

/** Handlers to run for `json`, in `extensionsUsed` order. */
function pending(json: unknown): [string, BrioModelExtensionHandler][] {
    const result: [string, BrioModelExtensionHandler][] = [];
    for (const name of names(json, "extensionsUsed")) {
        const handler = handlers.get(name);
        if (handler) result.push([name, handler]);
    }
    return result;
}

/**
 * Checks the required extensions of `json` and runs the registered handlers of the extensions it uses, waiting for
 * asynchronous ones. Used by the `load()` functions before the document is read.
 *
 * @internal
 * @param json glTF JSON (rewritten by the handlers)
 * @param buffers Buffers indexed like `json.buffers` (decoded buffers are appended)
 */
export async function applyModelExtensions(json: unknown, buffers: ArrayBuffer[]): Promise<void> {
    if (!isDocument(json) || prepared.has(json)) return;
    assertRequired(json);
    const document = createDocument(json, buffers);
    for (const [name, handler] of pending(json)) await handler(document, name);
    prepared.add(json);
}

/**
 * The synchronous form of `applyModelExtensions`, used by the `parse()` functions.
 *
 * @internal
 * @throws {Error} When a handler is asynchronous
 */
export function applyModelExtensionsSync(json: unknown, buffers: ArrayBuffer[]): void {
    if (!isDocument(json) || prepared.has(json)) return;
    assertRequired(json);
    const document = createDocument(json, buffers);
    for (const [name, handler] of pending(json)) {
        const result = handler(document, name);
        if (result && typeof (result as Promise<void>).then === "function") {
            // Keeps an unobserved rejection from surfacing as an unhandled error
            (result as Promise<void>).catch(() => undefined);
            throw new Error(
                `glTF extension '${name}' decodes asynchronously; load the model with BrioModel.load(), ` +
                    `GLBLoader.load() or GLTFLoader.load() instead of parse().`,
            );
        }
    }
    prepared.add(json);
}
