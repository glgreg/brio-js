import { multiply, type Mat4 } from "../math/mat4";
import type { Quat } from "../math/quat";
import type { Vec3 } from "../math/vec3";
import { BrioInstancedMesh } from "./BrioInstancedMesh";
import { BrioObject3D } from "./BrioObject3D";
import { BrioTransform3D } from "./BrioTransform3D";

/**
 * Where one copy of a static batch's template goes: a column-major 4x4 matrix (a `Float32Array`, a `Float64Array` or
 * an array of 16 numbers), or a position, a rotation (Euler
 * angles in radians, or a quaternion, which wins when both are given) and a scale (a number scales every axis).
 * Missing fields keep the identity (origin, no rotation, scale 1).
 */
export type StaticPlacement =
    | Mat4
    | Float64Array
    | readonly number[]
    | {
          position?: Vec3;
          rotation?: Vec3;
          quaternion?: Quat;
          scale?: Vec3 | number;
      };

/** A template made of one mesh and material, for a `BrioStaticBatch` without a `BrioObject3D` template. */
export interface StaticBatchSource {
    /** Identifier of the `BrioMesh` */
    mesh: string;
    /** Identifier of the `BrioMaterial` */
    material: string;
    /** Whether the copies cast shadows (defaults to `true`, as on `BrioObject3D`) */
    castShadow?: boolean;
    /** Whether the copies receive shadows (defaults to `true`, as on `BrioObject3D`) */
    receiveShadow?: boolean;
}

/** One drawn node of the template, relative to its root. */
interface TemplatePart {
    mesh: string;
    material: string;
    castShadow: boolean;
    receiveShadow: boolean;
    opacity: number;
    depth: number;
    matrices: Float32Array[];
}

/**
 * Many copies of a prop that never move on their own (trees, rocks, fences, the buildings of a city), drawn from a
 * template without one object per copy (package R-08, decision DL-09). The template's drawn nodes are grouped by mesh,
 * material, shadow flags, opacity and depth, and each group becomes one `BrioInstancedMesh` child of the batch
 * (`parts`). The batch takes one ECS entity plus one per part, however many copies it holds: 5,000 trees of a trunk and
 * a crown take 3 entities, not 10,000. On WebGL2 each part is one instanced draw call, uploaded once.
 *
 * Each placement replaces the template root's own transform; the transforms of the nodes under the root are kept.
 * `BrioModel.instantiate()` returns a root without a transform (the file's node transforms sit on its children), so
 * nothing is lost there; for a template whose root you scaled or rotated, put that scale or rotation in each
 * placement. The template is read once, when the batch is built: later changes to it are not seen. Only mesh,
 * material, transform, shadow flags, opacity and depth are copied from each node. Hidden nodes and nodes with opacity
 * 0 (with their subtrees) are left out; the root's own visibility and opacity are not copied, since the batch has its
 * own. Opacities multiply down the tree, as when drawing the template, but the copies of a translucent node are not
 * sorted among themselves, so overlapping translucent copies may blend in the wrong order: keep batched props opaque.
 *
 * The copies are not objects: they cannot move one by one, be found by name, carry bodies or colliders, or report
 * collisions. Moving, hiding or fading the batch moves, hides or fades every copy, and setting `castShadow` or
 * `receiveShadow` on the batch sets it on every part. Culling tests the sphere around each part's copies, so a batch
 * spread over a large world is drawn or skipped part by part: split a large world into several batches (one per
 * area) for culling to pay off.
 *
 * @example
 * ```ts
 * const placements = [];
 * for (let i = 0; i < 5000; i++) {
 *     placements.push({
 *         position: { x: Math.random() * 400 - 200, y: 0, z: Math.random() * 400 - 200 },
 *         rotation: { x: 0, y: Math.random() * Math.PI * 2, z: 0 },
 *         scale: 0.8 + Math.random() * 0.4,
 *     });
 * }
 * const forest = new BrioStaticBatch("forest", treeModel.instantiate("tree"), placements);
 * game.addObject(forest);
 * ```
 */
export class BrioStaticBatch extends BrioObject3D {
    #placementCount: number = 0;

    /**
     * Builds the batch: one `BrioInstancedMesh` child per group of the template's drawn nodes, holding one instance
     * per placement and node.
     *
     * @param name Unique identifier of the batch; parts are named `<name>_part_<index>`
     * @param source Template to copy: a `BrioObject3D` tree (such as `BrioModel.instantiate()` returns), or a mesh and
     * material
     * @param placements Where each copy goes, relative to the batch
     * @param depth Non-negative drawing order of the batch (`transform.depth`, defaults to `1`); parts keep the depth
     * of their template node, or take this one with a mesh-and-material source
     * @throws {TypeError} When a matrix placement has fewer than 16 numbers, a `rotation` has a `w` (a quaternion goes
     * in `quaternion`), or the template holds a `BrioInstancedMesh` (such as another batch's part), whose instances a
     * batch cannot copy
     * @example
     * ```ts
     * const rocks = new BrioStaticBatch("rocks", { mesh: "mesh_rock", material: "mat_rock" }, [
     *     { position: { x: 2, y: 0, z: -3 } },
     *     { position: { x: -4, y: 0, z: 1 }, scale: 1.5 },
     * ]);
     * ```
     */
    constructor(
        name: string,
        source: BrioObject3D | StaticBatchSource,
        placements: readonly StaticPlacement[],
        depth: number = 1,
    ) {
        super(name, "", "", depth);
        // Both inputs are checked before anything is built, so an empty one does not hide an error in the other
        const parts = collectParts(source, depth);
        const placementMatrices = placements.map(placementMatrix);
        this.#placementCount = placements.length;
        if (parts.length === 0 || placementMatrices.length === 0) return;
        const instance = new Float32Array(16);
        for (let k = 0; k < parts.length; k++) {
            const part = parts[k];
            const perCopy = part.matrices.length;
            const mesh = new BrioInstancedMesh(
                `${name}_part_${k}`,
                part.mesh,
                part.material,
                placementMatrices.length * perCopy,
                part.depth,
            );
            mesh.castShadow = part.castShadow;
            mesh.receiveShadow = part.receiveShadow;
            mesh.transform.opacity = part.opacity;
            for (let i = 0; i < placementMatrices.length; i++) {
                for (let j = 0; j < perCopy; j++) {
                    multiply(instance, placementMatrices[i], part.matrices[j]);
                    mesh.setMatrixAt(i * perCopy + j, instance);
                }
            }
            this.addChild(mesh);
        }
    }

    /** Number of copies of the template (the length of the placements the batch was built with). */
    public get placementCount(): number {
        return this.#placementCount;
    }

    /**
     * The instanced meshes that draw the copies, one per group of the template's nodes, in the order the template's
     * nodes are first met (depth first, parents before children; a new array on every call). In a part holding `n`
     * nodes of each copy, instance `i * n + j` is node `j` (in the same order) of placement `i`. Its instances can
     * still be changed (`setMatrixAt`, `setColorAt`), at the cost of rebuilding that part.
     */
    public get parts(): BrioInstancedMesh[] {
        const parts: BrioInstancedMesh[] = [];
        for (const child of this.children) {
            if (child instanceof BrioInstancedMesh) parts.push(child);
        }
        return parts;
    }

    /** Whether the batch casts shadows; setting it sets every part (the parts first take their template node's flag). */
    public override get castShadow(): boolean {
        return super.castShadow;
    }
    public override set castShadow(value: boolean) {
        super.castShadow = value;
        for (const part of this.parts) part.castShadow = value;
    }

    /** Whether shadows are drawn on the batch; setting it sets every part (they first take their node's flag). */
    public override get receiveShadow(): boolean {
        return super.receiveShadow;
    }
    public override set receiveShadow(value: boolean) {
        super.receiveShadow = value;
        for (const part of this.parts) part.receiveShadow = value;
    }

    /** An empty batch with the same placement count: `BrioObject3D.clone()` then copies the parts as children. */
    protected override createCopy(name: string): BrioObject3D {
        const copy = new BrioStaticBatch(
            name,
            { mesh: "", material: "" },
            [],
            this.transform.depth,
        );
        copy.#placementCount = this.#placementCount;
        return copy;
    }
}

/** Reusable transform that turns a placement into a matrix exactly as an object's transform would. */
let scratchTransform: BrioTransform3D | undefined;

function isMatrix(
    placement: StaticPlacement,
): placement is Mat4 | Float64Array | readonly number[] {
    return (
        placement instanceof Float32Array ||
        placement instanceof Float64Array ||
        Array.isArray(placement)
    );
}

function placementMatrix(placement: StaticPlacement): Mat4 {
    if (isMatrix(placement)) {
        if (placement.length < 16) {
            throw new TypeError(
                `BrioStaticBatch: a matrix placement needs 16 numbers, got ${placement.length}`,
            );
        }
        return Float32Array.from(placement.slice(0, 16));
    }
    const t = (scratchTransform ??= new BrioTransform3D());
    const p = placement.position;
    t.position = { x: p?.x ?? 0, y: p?.y ?? 0, z: p?.z ?? 0 };
    const s = placement.scale;
    t.scale =
        typeof s === "number" ? { x: s, y: s, z: s } : { x: s?.x ?? 1, y: s?.y ?? 1, z: s?.z ?? 1 };
    const q = placement.quaternion;
    if (q) {
        t.quaternion = { x: q.x, y: q.y, z: q.z, w: q.w };
    } else {
        const r = placement.rotation;
        if (r && typeof (r as Partial<Quat>).w === "number") {
            throw new TypeError(
                "BrioStaticBatch: a placement rotation is in Euler angles; pass a quaternion as `quaternion`",
            );
        }
        t.rotation = { x: r?.x ?? 0, y: r?.y ?? 0, z: r?.z ?? 0 };
    }
    return Float32Array.from(t.localMatrix);
}

/** Groups the template's drawn nodes, each with its matrix relative to the root, in the order they are met. */
function collectParts(source: BrioObject3D | StaticBatchSource, depth: number): TemplatePart[] {
    const parts: TemplatePart[] = [];
    const byKey = new Map<string, TemplatePart>();
    const add = (
        mesh: string,
        material: string,
        castShadow: boolean,
        receiveShadow: boolean,
        opacity: number,
        order: number,
        matrix: Float32Array,
    ): void => {
        if (mesh === "") return;
        const key = `${mesh}\u0000${material}\u0000${castShadow}\u0000${receiveShadow}\u0000${opacity}\u0000${order}`;
        let part = byKey.get(key);
        if (!part) {
            part = {
                mesh,
                material,
                castShadow,
                receiveShadow,
                opacity,
                depth: order,
                matrices: [],
            };
            byKey.set(key, part);
            parts.push(part);
        }
        part.matrices.push(matrix);
    };

    const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    if (!(source instanceof BrioObject3D)) {
        add(
            source.mesh,
            source.material,
            source.castShadow ?? true,
            source.receiveShadow ?? true,
            1,
            depth,
            identity,
        );
        return parts;
    }

    const visit = (node: BrioObject3D, matrix: Float32Array, opacity: number): void => {
        if (node instanceof BrioInstancedMesh) {
            throw new TypeError(
                `BrioStaticBatch: the template node "${node.name}" is a BrioInstancedMesh, which a batch cannot copy`,
            );
        }
        add(
            node.mesh,
            node.material,
            node.castShadow,
            node.receiveShadow,
            opacity,
            node.transform.depth,
            matrix,
        );
        for (const child of node.children) {
            const childOpacity = opacity * child.transform.opacity;
            if (!child.transform.visibility || childOpacity <= 0) continue;
            visit(
                child,
                multiply(new Float32Array(16), matrix, child.transform.localMatrix),
                childOpacity,
            );
        }
    };
    visit(source, identity, 1);
    return parts;
}
