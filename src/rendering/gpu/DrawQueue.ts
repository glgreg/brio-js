import { BrioMaterial } from "../../assets/BrioMaterial";
import { BrioMesh } from "../../assets/BrioMesh";
import type { BrioShader } from "../../assets/BrioShader";
import type { Mat4 } from "../../math/index";
import { SHADOW_CAST, SHADOW_RECEIVE } from "../contracts/RenderBackend";
import { MAX_INSTANCES_PER_DRAW } from "./InstancePacking";
import { FEATURE_LIT, FEATURE_SHADOW, materialFeatures } from "./MaterialFeatures";
import { packStateKey, RenderList, type RenderItem } from "./RenderList";
import type { RenderSubmission, SubmittedInstances } from "./RenderSubmission";

/** One queued draw of a pass, sorted by the render list. @internal */
export interface DrawItem extends RenderItem {
    mesh: BrioMesh;
    material: BrioMaterial;
    world: Float32Array;
    /** `FEATURE_*` bits of the shader variant. */
    features: number;
    /** Object opacity (`transform.opacity`), multiplied with `material.opacity`. */
    opacity: number;
    /** Whether the item is drawn into the shadow map. */
    castsShadow: boolean;
    /** Whether the item only casts: the color passes skip it. */
    shadowOnly: boolean;
    /** Custom shader of the material, when the backend can use it. */
    shader: BrioShader | undefined;
    /** Instances of a `BrioInstancedMesh` draw (`SubmittedDraw.instances`); never merged with other items. */
    instances: SubmittedInstances | undefined;
}

/** What a queue asks its backend while it reads a submission. @internal */
export interface DrawQueueSource {
    /** `FEATURE_MAP` bits of the material's texture, `0` while it cannot be sampled in the current pass. */
    mapFeatures(material: BrioMaterial): number;
    /** The custom shader of the material that this backend can run, if any. */
    shaderOf(material: BrioMaterial): BrioShader | undefined;
}

/** What a pooled draw item holds before its first use: an empty mesh and a default material, never drawn. */
let unusedMesh: BrioMesh | undefined;
let unusedMaterial: BrioMaterial | undefined;

function createDrawItem(): DrawItem {
    unusedMesh ??= new BrioMesh(
        "mesh_unused",
        new Float32Array(0),
        new Float32Array(0),
        new Float32Array(0),
        new Uint16Array(0),
    );
    unusedMaterial ??= new BrioMaterial("mat_unused");
    return {
        stateKey: 0,
        meshKey: 0,
        depth: 0,
        mesh: unusedMesh,
        material: unusedMaterial,
        world: new Float32Array(16),
        features: 0,
        opacity: 1,
        castsShadow: false,
        shadowOnly: false,
        shader: undefined,
        instances: undefined,
    };
}

/**
 * The draws of one pass, read from a `RenderSubmission` and ordered for the GPU: which shader variant each one needs,
 * its sort key and depth, and where the runs that merge into one instanced draw end. It holds no graphics API state,
 * so every GPU backend orders and merges the same way.
 *
 * @internal
 */
export class DrawQueue {
    /** Sorted draws of the pass. */
    public readonly list = new RenderList<DrawItem>(createDrawItem);
    /** Whether runs of items sharing mesh, material and program merge (`RenderBackend.autoInstancing`). */
    public autoInstancing: boolean = true;
    readonly #source: DrawQueueSource;
    readonly #materialIds = new WeakMap<BrioMaterial, number>();
    #nextMaterialId: number = 1;
    /** Mesh ids for the render list's mesh grouping (`RenderItem.meshKey`). */
    readonly #meshIds = new WeakMap<BrioMesh, number>();
    #nextMeshId: number = 1;
    /** Whether the pass queued items with instance data (cleared from the pool after the pass). */
    #instanceItems: boolean = false;

    /** @param source The backend that draws the queue */
    public constructor(source: DrawQueueSource) {
        this.#source = source;
    }

    /**
     * Queues every draw of `submission`: color draws and, while a light casts shadows, the draws that only cast.
     *
     * @param submission Draws of the pass; read now, so it can be reset right after
     * @param viewProjection Array holding the view-projection of the pass, which gives the depths to sort by
     * @param at Offset of the matrix in that array
     * @param shadows Whether a directional light casts shadows
     */
    public submit(
        submission: Readonly<RenderSubmission>,
        viewProjection: Float32Array,
        at: number,
        shadows: boolean,
    ): void {
        const draws = submission.draws;
        for (let i = 0; i < submission.count; i++) {
            const draw = draws[i];
            if (draw.shadowOnly) {
                if (shadows) this.addCaster(draw.mesh, draw.material, draw.world, draw.instances);
            } else {
                this.add(
                    draw.mesh,
                    draw.material,
                    draw.world,
                    draw.opacity,
                    draw.shadowFlags,
                    viewProjection,
                    at,
                    shadows,
                    draw.instances,
                );
            }
        }
    }

    /** Queues one color draw; its depth for sorting comes from the view-projection of the pass (see `submit()`). */
    public add(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        opacity: number,
        shadowFlags: number,
        viewProjection: Float32Array,
        at: number,
        shadows: boolean,
        instances?: SubmittedInstances,
    ): void {
        if (mesh.indices.length === 0 || opacity <= 0) return;
        if (instances && instances.count === 0) return;

        const item = this.list.next();
        item.mesh = mesh;
        item.material = material;
        item.world.set(worldMatrix);
        item.features = materialFeatures(material, this.#source.mapFeatures(material));
        // Without instancing the list keeps its former order (state, then front-to-back across meshes). A set of
        // instances (key 0) sorts ahead of the single items of its state, so it never splits their runs
        item.meshKey = this.autoInstancing && !instances ? this.#meshId(mesh) : 0;
        const vp = viewProjection;
        item.depth =
            vp[at + 3] * worldMatrix[12] +
            vp[at + 7] * worldMatrix[13] +
            vp[at + 11] * worldMatrix[14] +
            vp[at + 15];
        item.opacity = opacity;
        item.castsShadow = (shadowFlags & SHADOW_CAST) !== 0;
        item.shadowOnly = false;
        item.instances = instances;
        if (instances) this.#instanceItems = true;
        item.shader = this.#source.shaderOf(material);
        if (
            shadows &&
            (shadowFlags & SHADOW_RECEIVE) !== 0 &&
            (item.features & FEATURE_LIT) !== 0
        ) {
            item.features |= FEATURE_SHADOW;
        }
        // Grouped by program (features), then material: the order of the former two-field comparison
        item.stateKey = packStateKey(item.features, this.#materialId(material));

        this.list.push(item, material.opacity * opacity < 1);
    }

    /** Queues one draw for the shadow map only (call it only while a light casts shadows). */
    public addCaster(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        instances?: SubmittedInstances,
    ): void {
        if (mesh.indices.length === 0 || material.wireframe) return;
        if (instances && instances.count === 0) return;
        const item = this.list.next();
        item.mesh = mesh;
        item.material = material;
        item.world.set(worldMatrix);
        item.features = 0;
        item.meshKey = this.autoInstancing && !instances ? this.#meshId(mesh) : 0;
        item.depth = 0;
        item.opacity = 1;
        item.castsShadow = true;
        item.shadowOnly = true;
        item.shader = undefined;
        item.instances = instances;
        if (instances) this.#instanceItems = true;
        item.stateKey = 0;
        this.list.push(item, false);
    }

    /**
     * Index after the last opaque item that merges with the one at `start`: the list groups items by program, material,
     * then mesh, so a run of one mesh is consecutive. `start + 1` when nothing merges.
     */
    public opaqueRunEnd(start: number): number {
        const opaque = this.list.opaque;
        const item = opaque[start];
        let end = start + 1;
        if (!this.autoInstancing || item.instances || item.material.wireframe) return end;
        const limit = Math.min(this.list.opaqueCount, start + MAX_INSTANCES_PER_DRAW);
        while (end < limit) {
            const next = opaque[end];
            // The state key already implies program and material; the material and opacity are compared too, because
            // the first item's values are uploaded for the whole run
            if (
                next.shadowOnly ||
                next.instances ||
                next.stateKey !== item.stateKey ||
                next.mesh !== item.mesh ||
                next.material !== item.material ||
                next.opacity !== item.opacity ||
                next.shader !== item.shader
            ) {
                break;
            }
            end++;
        }
        return end;
    }

    /**
     * Index after the last shadow caster that merges with the one at `start`. Casters are grouped by mesh within a
     * material (the color order), and only the mesh and the culling matter to the map.
     */
    public casterRunEnd(start: number): number {
        const opaque = this.list.opaque;
        const item = opaque[start];
        let end = start + 1;
        if (!this.autoInstancing || item.instances) return end;
        const limit = Math.min(this.list.opaqueCount, start + MAX_INSTANCES_PER_DRAW);
        while (end < limit) {
            const next = opaque[end];
            if (
                !next.castsShadow ||
                next.instances ||
                next.mesh !== item.mesh ||
                next.material.wireframe ||
                next.material.doubleSided !== item.material.doubleSided
            ) {
                break;
            }
            end++;
        }
        return end;
    }

    /** Whether any opaque item of the pass casts a shadow. */
    public get hasCasters(): boolean {
        const opaque = this.list.opaque;
        for (let i = 0; i < this.list.opaqueCount; i++) if (opaque[i].castsShadow) return true;
        return false;
    }

    /**
     * Empties the queue after a pass. Pooled items must not keep instance data alive (its GPU copy is freed when the
     * object is collected).
     */
    public reset(): void {
        const list = this.list;
        if (this.#instanceItems) {
            this.#instanceItems = false;
            for (let i = 0; i < list.opaqueCount; i++) list.opaque[i].instances = undefined;
            const transparent = list.transparent;
            for (let i = 0; i < list.transparentCount; i++) transparent[i].instances = undefined;
        }
        list.reset();
    }

    #meshId(mesh: BrioMesh): number {
        let id = this.#meshIds.get(mesh);
        if (id === undefined) {
            id = this.#nextMeshId++;
            this.#meshIds.set(mesh, id);
        }
        return id;
    }

    #materialId(material: BrioMaterial): number {
        let id = this.#materialIds.get(material);
        if (id === undefined) {
            id = this.#nextMaterialId++;
            this.#materialIds.set(material, id);
        }
        return id;
    }
}
