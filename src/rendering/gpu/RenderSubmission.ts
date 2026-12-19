import { BrioMaterial } from "../../assets/BrioMaterial";
import { BrioMesh } from "../../assets/BrioMesh";
import type { Mat4 } from "../../math/mat4";

/**
 * One draw handed to `RenderBackend.submit()`: what to draw and where, without any backend state. The backend derives
 * its program, sort key and depth from these fields.
 */
export interface SubmittedDraw {
    /** Geometry of the draw. */
    mesh: BrioMesh;
    /** Surface of the draw. */
    material: BrioMaterial;
    /**
     * Local-to-world matrix. Held by reference: it must not change until the pass ends (the compositor passes each
     * object's frame matrix, which only changes between frames).
     */
    world: Mat4;
    /** Object opacity (`transform.opacity` down the hierarchy), multiplied with `material.opacity`. */
    opacity: number;
    /** `SHADOW_CAST | SHADOW_RECEIVE` bits of the object. */
    shadowFlags: number;
    /**
     * Whether the draw only casts into the shadow map: frustum culling dropped the object, but its shadow can fall
     * into the view. Backends without shadows skip it.
     */
    shadowOnly: boolean;
}

/** Placeholder written into pooled draws until a pass fills them. */
const EMPTY_WORLD: Mat4 = new Float32Array(16);
let emptyMesh: BrioMesh | undefined;
let emptyMaterial: BrioMaterial | undefined;

/**
 * The draws of one 3D pass in submission order, built by the compositor and read by `RenderBackend.submit()` (render
 * contract v2, package R-01). Draws come from a pool that only grows when a pass submits more than any earlier one, so
 * a steady scene allocates nothing per frame. It makes no graphics API call, so every backend reads the same
 * submission.
 *
 * @example
 * ```ts
 * const submission = new RenderSubmission();
 * submission.reset();
 * submission.add(mesh, material, object.transform.frameWorldMatrix, 1, SHADOW_CAST | SHADOW_RECEIVE, false);
 * backend.beginPass(pass);
 * backend.submit(submission);
 * backend.endPass();
 * backend.present();
 * ```
 */
export class RenderSubmission {
    readonly #draws: SubmittedDraw[] = [];
    #count: number = 0;
    /** Pooled draws written since the last `releaseReferences()`. */
    #used: number = 0;

    /**
     * Pooled draws; read the first `count`. Entries past `count` may hold values (and references) of an earlier pass
     * until `releaseReferences()`.
     */
    public get draws(): readonly SubmittedDraw[] {
        return this.#draws;
    }

    /** Number of draws submitted in this pass. */
    public get count(): number {
        return this.#count;
    }

    /** Empties the submission for a new pass (pooled draws are kept for reuse). */
    public reset(): void {
        this.#count = 0;
    }

    /**
     * Empties the submission and replaces the mesh, material and matrix references of the pooled draws with
     * placeholders, so objects removed from the scene are not kept alive by the pool. The compositor calls it after
     * the last pass of each source; it touches only the draws written since the previous call.
     */
    public releaseReferences(): void {
        const mesh = (emptyMesh ??= new BrioMesh(
            "mesh_brio_submission_empty",
            new Float32Array(0),
            new Float32Array(0),
            new Float32Array(0),
            new Uint16Array(0),
        ));
        const material = (emptyMaterial ??= new BrioMaterial("mat_brio_submission_empty"));
        const draws = this.#draws;
        for (let i = 0; i < this.#used; i++) {
            const draw = draws[i];
            draw.mesh = mesh;
            draw.material = material;
            draw.world = EMPTY_WORLD;
        }
        this.#used = 0;
        this.#count = 0;
    }

    /**
     * Appends a draw.
     *
     * @param mesh Geometry
     * @param material Surface
     * @param world Local-to-world matrix, held by reference until the pass ends
     * @param opacity Object opacity, multiplied with `material.opacity`
     * @param shadowFlags `SHADOW_CAST | SHADOW_RECEIVE` bits
     * @param shadowOnly Whether the draw only casts into the shadow map
     */
    public add(
        mesh: BrioMesh,
        material: BrioMaterial,
        world: Mat4,
        opacity: number,
        shadowFlags: number,
        shadowOnly: boolean,
    ): void {
        let draw = this.#draws[this.#count];
        if (draw === undefined) {
            draw = {
                mesh,
                material,
                world: EMPTY_WORLD,
                opacity: 1,
                shadowFlags: 0,
                shadowOnly: false,
            };
            this.#draws.push(draw);
        }
        draw.mesh = mesh;
        draw.material = material;
        draw.world = world;
        draw.opacity = opacity;
        draw.shadowFlags = shadowFlags;
        draw.shadowOnly = shadowOnly;
        this.#count++;
        if (this.#count > this.#used) this.#used = this.#count;
    }
}
