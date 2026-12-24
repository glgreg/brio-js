import { INSTANCE_FLOATS } from "./RenderSubmission";

/**
 * Most instances one instanced draw holds (R-08); a longer run of one mesh and material is split into several draws,
 * so the instance buffer of a draw stays at 200 KB.
 *
 * @internal
 */
export const MAX_INSTANCES_PER_DRAW = 2048;

/**
 * Shortest run of opaque items sharing mesh, material and program that `autoInstancing` draws with one instanced
 * call; shorter runs keep one draw per item. Decided by benchmark (R-08, rendering stone): pairs gained nothing,
 * runs of three and more did.
 *
 * @internal
 */
export const MIN_AUTO_INSTANCES = 3;

/**
 * Writes the inverse-transpose of the upper 3x3 of `m` to `out` (column-major) and returns whether `m` mirrors
 * (negative determinant, so the front faces wind clockwise). A boolean, not the determinant: a floating-point return
 * value of a call that is not inlined is boxed, once per draw.
 *
 * @internal
 */
export function computeNormalMatrix(out: Float32Array, m: Float32Array): boolean {
    const a00 = m[0],
        a01 = m[1],
        a02 = m[2];
    const a10 = m[4],
        a11 = m[5],
        a12 = m[6];
    const a20 = m[8],
        a21 = m[9],
        a22 = m[10];
    const c00 = a11 * a22 - a12 * a21;
    const c01 = a12 * a20 - a10 * a22;
    const c02 = a10 * a21 - a11 * a20;
    const det = a00 * c00 + a01 * c01 + a02 * c02;
    const inv = det !== 0 ? 1 / det : 0;
    // Cofactor matrix / det = (M^-1)^T, laid out column-major like `m`
    out[0] = c00 * inv;
    out[1] = c01 * inv;
    out[2] = c02 * inv;
    out[3] = (a02 * a21 - a01 * a22) * inv;
    out[4] = (a00 * a22 - a02 * a20) * inv;
    out[5] = (a01 * a20 - a00 * a21) * inv;
    out[6] = (a01 * a12 - a02 * a11) * inv;
    out[7] = (a02 * a10 - a00 * a12) * inv;
    out[8] = (a00 * a11 - a01 * a10) * inv;
    return det < 0;
}

const normalMatrix = new Float32Array(9);

/**
 * Packs the matrices of `items[start..end)` as instances (`INSTANCE_FLOATS` floats each) into `capacity` slots of
 * `data`. Instances whose transform mirrors wind the other way and need their own draw: they fill the slots from the
 * end, so a run costs at most two draws whatever the order of its mirrored items.
 *
 * @internal
 * @param data Instance data
 * @param first First slot (in instances) of the range to fill
 * @param capacity Slots in the range, at least `end - start`
 * @param items Items to pack
 * @param start First item
 * @param end Item after the last one
 * @returns Number of front-facing instances: they fill the slots from `first`, the others the last slots of the range
 */
export function packInstances(
    data: Float32Array,
    first: number,
    capacity: number,
    items: readonly { readonly world: Float32Array }[],
    start: number,
    end: number,
): number {
    let front = 0;
    let back = 0;
    for (let i = start; i < end; i++) {
        const world = items[i].world;
        const slot = computeNormalMatrix(normalMatrix, world) ? capacity - ++back : front++;
        const o = (first + slot) * INSTANCE_FLOATS;
        data.set(world, o);
        for (let k = 0; k < 9; k++) data[o + 16 + k] = normalMatrix[k];
    }
    return front;
}

/**
 * Line-list indices of the edges of a triangle list.
 *
 * @internal
 * @param triangles Triangle indices
 * @returns Two indices per edge, three edges per triangle, in the index type of the mesh
 */
export function wireframeIndices(triangles: Uint16Array | Uint32Array): Uint16Array | Uint32Array {
    const lines =
        triangles instanceof Uint32Array
            ? new Uint32Array(triangles.length * 2)
            : new Uint16Array(triangles.length * 2);
    for (let i = 0, o = 0; i + 2 < triangles.length; i += 3) {
        lines[o++] = triangles[i];
        lines[o++] = triangles[i + 1];
        lines[o++] = triangles[i + 1];
        lines[o++] = triangles[i + 2];
        lines[o++] = triangles[i + 2];
        lines[o++] = triangles[i];
    }
    return lines;
}
