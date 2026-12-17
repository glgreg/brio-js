import type { BrioMesh } from "../assets/BrioMesh";

/**
 * Local bounds of a mesh in mesh space: a sphere around the box center (`radius < 0` for a mesh without vertices,
 * which is never culled) and the box itself.
 *
 * @internal
 */
export interface MeshBounds {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly radius: number;
    readonly minX: number;
    readonly minY: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly maxZ: number;
}

/** Bounds per mesh, computed on first use (positions are treated as immutable after the first draw). */
const CACHE = new WeakMap<BrioMesh, MeshBounds>();

/**
 * The local bounds of `mesh`, computed once and shared by every consumer (camera culling in the compositor,
 * shadow-caster culling in the GPU backends).
 *
 * @internal
 * @param mesh Mesh whose positions are bounded
 * @returns The cached bounds
 */
export function meshBounds(mesh: BrioMesh): MeshBounds {
    let bounds = CACHE.get(mesh);
    if (!bounds) {
        bounds = computeMeshBounds(mesh.positions);
        CACHE.set(mesh, bounds);
    }
    return bounds;
}

function computeMeshBounds(p: Float32Array): MeshBounds {
    if (p.length < 3) {
        return {
            x: 0,
            y: 0,
            z: 0,
            radius: -1,
            minX: 0,
            minY: 0,
            minZ: 0,
            maxX: 0,
            maxY: 0,
            maxZ: 0,
        };
    }
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i + 2 < p.length; i += 3) {
        if (p[i] < minX) minX = p[i];
        if (p[i] > maxX) maxX = p[i];
        if (p[i + 1] < minY) minY = p[i + 1];
        if (p[i + 1] > maxY) maxY = p[i + 1];
        if (p[i + 2] < minZ) minZ = p[i + 2];
        if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
    const x = (minX + maxX) * 0.5;
    const y = (minY + maxY) * 0.5;
    const z = (minZ + maxZ) * 0.5;
    let r2 = 0;
    for (let i = 0; i + 2 < p.length; i += 3) {
        const dx = p[i] - x;
        const dy = p[i + 1] - y;
        const dz = p[i + 2] - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2) r2 = d2;
    }
    return { x, y, z, radius: Math.sqrt(r2), minX, minY, minZ, maxX, maxY, maxZ };
}
