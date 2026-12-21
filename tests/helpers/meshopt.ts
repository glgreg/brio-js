import { MeshoptEncoder } from "meshoptimizer/encoder";
import type { GLTFDocument } from "../../src/assets/loaders/GLBLoader";
import type { GLTFItem } from "./glb";

/** How `compressGltf` encodes a document. */
export interface CompressOptions {
    /** Extension name written to the file (defaults to `EXT_meshopt_compression`). */
    extension?: "EXT_meshopt_compression" | "KHR_meshopt_compression";
    /** Vertex codec version (defaults to 1). */
    version?: 0 | 1;
    /** Stores NORMAL as octahedral-filtered 8-bit vectors (needs `KHR_mesh_quantization`). */
    octahedralNormals?: boolean;
}

const COMPONENT_BYTES: Readonly<Record<number, number>> = {
    5120: 1,
    5121: 1,
    5122: 2,
    5123: 2,
    5125: 4,
    5126: 4,
};
const COMPONENTS: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** The triangles of an index list, each as its smallest rotation, so encoders may rotate. */
export function canonicalTriangles(indices: ArrayLike<number>): string[] {
    const out: string[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
        const t = [indices[i] ?? 0, indices[i + 1] ?? 0, indices[i + 2] ?? 0];
        const rotations = [0, 1, 2].map((start) =>
            [0, 1, 2].map((k) => String(t[(start + k) % 3]).padStart(10, "0")).join(","),
        );
        out.push(rotations.sort()[0] ?? "");
    }
    return out;
}

function align4(n: number): number {
    return Math.ceil(n / 4) * 4;
}

/**
 * Compresses every accessor of a simple glTF document with meshoptimizer, as `gltfpack -c` does: buffer 0 becomes the
 * compressed data and buffer 1 an uncompressed fallback with no `uri`, which a reader without the extension cannot
 * load. Test-only: it uses the meshoptimizer encoder (a devDependency), assumes tightly packed views and one view per
 * accessor, and keeps images that are referenced by URI.
 *
 * @param source glTF JSON (not modified)
 * @param bin Its only buffer
 * @param options Encoding choices
 * @returns The compressed document and its buffer 0
 */
export async function compressGltf(
    source: GLTFDocument,
    bin: Uint8Array,
    options: CompressOptions = {},
): Promise<{ json: GLTFDocument; bin: Uint8Array }> {
    await MeshoptEncoder.ready;
    const extension = options.extension ?? "EXT_meshopt_compression";
    const json: GLTFDocument = structuredClone(source);
    if ((json.images ?? []).some((image) => image.bufferView !== undefined)) {
        throw new Error("compressGltf keeps images by URI only");
    }
    const accessors = json.accessors ?? [];
    const indexAccessors = new Map<number, "TRIANGLES" | "INDICES">();
    const normalAccessors = new Set<number>();
    for (const mesh of json.meshes ?? []) {
        for (const primitive of mesh.primitives) {
            if (primitive.indices !== undefined) {
                const triangles = primitive.mode === undefined || primitive.mode === 4;
                indexAccessors.set(primitive.indices, triangles ? "TRIANGLES" : "INDICES");
            }
            const normal = primitive.attributes.NORMAL;
            if (options.octahedralNormals && normal !== undefined) normalAccessors.add(normal);
        }
    }

    const chunks: Uint8Array[] = [];
    let compressedLength = 0;
    let fallbackLength = 0;
    const views: GLTFItem<"bufferViews">[] = [];
    accessors.forEach((accessor, index) => {
        const sourceView = json.bufferViews?.[accessor.bufferView ?? -1];
        if (!sourceView) throw new Error(`accessor ${index} has no buffer view`);
        const elementBytes =
            (COMPONENT_BYTES[accessor.componentType] ?? 0) * (COMPONENTS[accessor.type] ?? 0);
        const start = (sourceView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
        const raw = bin.subarray(start, start + accessor.count * elementBytes);
        const mode = indexAccessors.get(index) ?? "ATTRIBUTES";

        let stride: number;
        let encoded: Uint8Array;
        let filter: "OCTAHEDRAL" | undefined;
        if (mode !== "ATTRIBUTES") {
            stride = elementBytes;
            encoded = MeshoptEncoder.encodeGltfBuffer(raw, accessor.count, stride, mode);
        } else if (normalAccessors.has(index)) {
            const floats = new Float32Array(raw.slice().buffer);
            const vectors = new Float32Array(accessor.count * 4);
            for (let i = 0; i < accessor.count; i++) {
                vectors.set(floats.subarray(i * 3, i * 3 + 3), i * 4);
            }
            stride = 4;
            const filtered = MeshoptEncoder.encodeFilterOct(vectors, accessor.count, 4, 8);
            encoded = MeshoptEncoder.encodeGltfBuffer(
                filtered,
                accessor.count,
                4,
                mode,
                options.version ?? 1,
            );
            filter = "OCTAHEDRAL";
            accessor.componentType = 5120;
            accessor.normalized = true;
        } else {
            stride = align4(elementBytes);
            const padded = new Uint8Array(accessor.count * stride);
            for (let i = 0; i < accessor.count; i++) {
                padded.set(raw.subarray(i * elementBytes, (i + 1) * elementBytes), i * stride);
            }
            encoded = MeshoptEncoder.encodeGltfBuffer(
                padded,
                accessor.count,
                stride,
                mode,
                options.version ?? 1,
            );
        }

        const view: GLTFItem<"bufferViews"> = {
            buffer: 1,
            byteOffset: fallbackLength,
            byteLength: accessor.count * stride,
            extensions: {
                [extension]: {
                    buffer: 0,
                    byteOffset: compressedLength,
                    byteLength: encoded.byteLength,
                    byteStride: stride,
                    count: accessor.count,
                    mode,
                    ...(filter ? { filter } : {}),
                },
            },
        };
        if (mode === "ATTRIBUTES") view.byteStride = stride;
        views.push(view);
        accessor.bufferView = views.length - 1;
        accessor.byteOffset = 0;
        chunks.push(encoded);
        compressedLength = align4(compressedLength + encoded.byteLength);
        fallbackLength = align4(fallbackLength + accessor.count * stride);
    });

    const compressed = new Uint8Array(compressedLength);
    let offset = 0;
    for (const chunk of chunks) {
        compressed.set(chunk, offset);
        offset = align4(offset + chunk.byteLength);
    }
    json.bufferViews = views;
    json.buffers = [
        { byteLength: compressedLength },
        { byteLength: fallbackLength, extensions: { [extension]: { fallback: true } } },
    ];
    const used = new Set([...(json.extensionsUsed ?? []), extension]);
    const required = new Set([...(json.extensionsRequired ?? []), extension]);
    if (options.octahedralNormals) {
        used.add("KHR_mesh_quantization");
        required.add("KHR_mesh_quantization");
    }
    json.extensionsUsed = [...used];
    json.extensionsRequired = [...required];
    return { json, bin: compressed };
}
