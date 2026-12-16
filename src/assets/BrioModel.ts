import { BrioMesh } from "./BrioMesh";
import { BrioMaterial } from "./BrioMaterial";
import { Vec3 } from "../math/vec3";
import { Matrix4, type Mat4 } from "../math/index";
import { BrioObject3D } from "../objects/BrioObject3D";
import type { ParsedModelData, ParsedModelNode } from "./loaders/OBJLoader";
import {
    registerModelExtension,
    supportedModelExtensions,
    type BrioModelExtensionHandler,
} from "./loaders/extensions";

/**
 * Supported 3D model container and geometry formats.
 */
export type ModelFormat = "glb" | "gltf" | "obj" | "auto";

/**
 * Configuration options for creating and loading a `BrioModel`.
 */
export interface BrioModelOptions {
    /** Explicit file format override (`"glb"`, `"gltf"`, `"obj"`, or `"auto"`). */
    format?: ModelFormat;
    /** Optional companion Wavefront `.mtl` material file path or raw text (for `.obj` models). */
    mtlSource?: string;
    /**
     * glTF only: bakes the node transforms into the mesh vertices and drops the scene tree, so `instantiate`
     * builds one flat object (defaults to `false`). See `GLTFLoadOptions.bake`.
     */
    bake?: boolean;
}

/**
 * Axis-aligned bounding box (AABB) enclosing all vertices in a 3D model.
 */
export interface ModelBoundingBox {
    /** Minimum spatial coordinates `(minX, minY, minZ)`. */
    min: Vec3;
    /** Maximum spatial coordinates `(maxX, maxY, maxZ)`. */
    max: Vec3;
    /** Spatial extents `(width, height, depth)`. */
    size: Vec3;
    /** Center spatial coordinate `((min + max) / 2)`. */
    center: Vec3;
}

/**
 * 3D model asset (`BrioModel`) representing decoded geometry (`BrioMesh`), materials (`BrioMaterial`),
 * and bounding dimensions. Follows the unified BrioJS asset lifecycle (`preload()` -> `load()` -> `update()`).
 *
 * @example
 * ```ts
 * game.preload(() => [
 *     new BrioModel("mod_ship", "./assets/models/ship.glb"),
 * ]);
 *
 * game.load((assets) => {
 *     const shipModel = assets.getModel("mod_ship");
 *     const ship = new BrioObject3D("obj_ship", shipModel.primaryMesh?.name);
 *     return [ship];
 * });
 * ```
 */
export class BrioModel {
    readonly #name: string;
    readonly #url: string;
    readonly #options: BrioModelOptions;
    #format: ModelFormat;
    #meshes = new Map<string, BrioMesh>();
    #materials = new Map<string, BrioMaterial>();
    /** Material name bound to each mesh by the source format (glTF `primitive.material`). */
    #meshMaterials = new Map<string, string>();
    #nodes: ParsedModelNode[] = [];
    #warnings: string[] = [];
    #boundingBox: ModelBoundingBox = {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 0, y: 0, z: 0 },
        size: { x: 0, y: 0, z: 0 },
        center: { x: 0, y: 0, z: 0 },
    };
    #isLoaded: boolean = false;

    static #emptyInstance?: BrioModel;

    /**
     * Creates a new `BrioModel` asset handle.
     *
     * @param name Unique model identifier
     * @param url URL path to the 3D file (`.glb`, `.gltf`, or `.obj`)
     * @param options Optional loading options
     */
    constructor(name: string, url: string, options: BrioModelOptions = {}) {
        this.#name = name;
        this.#url = url;
        this.#options = options;
        this.#format = options.format ?? "auto";
    }

    /** Unique identifier of the model asset. */
    public get name(): string {
        return this.#name;
    }

    /** Source URL path of the 3D model file. */
    public get url(): string {
        return this.#url;
    }

    /**
     * Configured file format. `"auto"` is replaced by the format detected from the URL extension when `load()` runs
     * (`.glb`, `.gltf` or `.obj`; any other extension is loaded as `"glb"`).
     */
    public get format(): ModelFormat {
        return this.#format;
    }

    /** Map of all decoded `BrioMesh` geometries keyed by mesh name. */
    public get meshes(): Map<string, BrioMesh> {
        return this.#meshes;
    }

    /** Map of all decoded `BrioMaterial` surfaces keyed by material name. */
    public get materials(): Map<string, BrioMaterial> {
        return this.#materials;
    }

    /** First or primary `BrioMesh` in this model, or `undefined` if none. */
    public get primaryMesh(): BrioMesh | undefined {
        for (const mesh of this.#meshes.values()) {
            return mesh;
        }
        return undefined;
    }

    /** First or primary `BrioMaterial` in this model, or `undefined` if none. */
    public get primaryMaterial(): BrioMaterial | undefined {
        for (const mat of this.#materials.values()) {
            return mat;
        }
        return undefined;
    }

    /** Combined axis-aligned bounding box enclosing all meshes in this model. */
    public get boundingBox(): ModelBoundingBox {
        return this.#boundingBox;
    }

    /**
     * Scene tree of a glTF model, parents before children (empty for OBJ models, models built with `fromData`, and
     * glTF models loaded with `bake: true`). Each node's `meshes` indexes the meshes in load order, which is the
     * iteration order of `meshes`.
     */
    public get nodes(): readonly ParsedModelNode[] {
        return this.#nodes;
    }

    /** Non-fatal problems reported by the last `load()` (e.g. textures that failed to decode). */
    public get warnings(): readonly string[] {
        return this.#warnings;
    }

    /** Indicates whether this model's geometry and materials have finished loading. */
    public get isLoaded(): boolean {
        return this.#isLoaded;
    }

    /**
     * Asynchronously loads and decodes the 3D model asset.
     * Called automatically during `game.preload()`.
     *
     * @returns This `BrioModel` instance once loading finishes
     */
    public async load(): Promise<this> {
        let detectedFormat = this.#format;
        if (detectedFormat === "auto") {
            const cleanUrl = this.#url.split("?")[0].toLowerCase();
            if (cleanUrl.endsWith(".glb")) {
                detectedFormat = "glb";
            } else if (cleanUrl.endsWith(".gltf")) {
                detectedFormat = "gltf";
            } else if (cleanUrl.endsWith(".obj")) {
                detectedFormat = "obj";
            } else {
                detectedFormat = "glb";
            }
            this.#format = detectedFormat;
        }

        let parsedData: ParsedModelData;

        // Loaders are imported on demand, so games that never load a model do not bundle them eagerly
        if (detectedFormat === "glb") {
            const { GLBLoader } = await import("./loaders/GLBLoader");
            parsedData = await GLBLoader.load(this.#url, this.#name, { bake: this.#options.bake });
        } else if (detectedFormat === "gltf") {
            const { GLTFLoader } = await import("./loaders/GLTFLoader");
            parsedData = await GLTFLoader.load(this.#url, this.#name, {
                bake: this.#options.bake,
            });
        } else if (detectedFormat === "obj") {
            const { OBJLoader } = await import("./loaders/OBJLoader");
            parsedData = await OBJLoader.load(this.#url, {
                mtlSource: this.#options.mtlSource,
                modelName: this.#name,
            });
        } else {
            throw new Error(
                `Unsupported 3D model format '${detectedFormat}' for asset '${this.#name}'.`,
            );
        }

        this.#meshes.clear();
        for (const mesh of parsedData.meshes) {
            this.#meshes.set(mesh.name, mesh);
        }

        this.#materials.clear();
        for (const mat of parsedData.materials) {
            this.#materials.set(mat.name, mat);
        }

        this.#meshMaterials.clear();
        parsedData.meshMaterials?.forEach((matName, i) => {
            const mesh = parsedData.meshes[i];
            if (mesh && matName) this.#meshMaterials.set(mesh.name, matName);
        });
        this.#nodes = parsedData.nodes ?? [];
        this.#warnings = parsedData.warnings ?? [];

        this.#recomputeBoundingBox();
        this.#isLoaded = true;
        return this;
    }

    #recomputeBoundingBox(): void {
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        let hasVertices = false;

        const include = (mesh: BrioMesh, world?: Mat4): void => {
            if (mesh.positions.length === 0) return;
            hasVertices = true;
            const bbox = mesh.computeBoundingBox();
            // A node's box is the model-space box of its mesh box's 8 transformed corners
            for (let c = 0; c < (world ? 8 : 2); c++) {
                const lx = c & 1 ? bbox.max.x : bbox.min.x;
                const ly = (world ? c & 2 : c & 1) ? bbox.max.y : bbox.min.y;
                const lz = (world ? c & 4 : c & 1) ? bbox.max.z : bbox.min.z;
                const m = world;
                const x = m ? m[0] * lx + m[4] * ly + m[8] * lz + m[12] : lx;
                const y = m ? m[1] * lx + m[5] * ly + m[9] * lz + m[13] : ly;
                const z = m ? m[2] * lx + m[6] * ly + m[10] * lz + m[14] : lz;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (z < minZ) minZ = z;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
                if (z > maxZ) maxZ = z;
            }
        };

        // With a scene tree, the box covers every mesh where its nodes place it; otherwise the raw meshes
        const meshList = Array.from(this.#meshes.values());
        const worlds = this.#nodeWorldMatrices();
        let placed = false;
        for (let i = 0; i < this.#nodes.length; i++) {
            for (const index of this.#nodes[i].meshes) {
                const mesh = meshList[index];
                if (!mesh) continue;
                include(mesh, worlds[i]);
                placed = true;
            }
        }
        if (!placed) for (const mesh of meshList) include(mesh);

        if (!hasVertices) {
            this.#boundingBox = {
                min: { x: 0, y: 0, z: 0 },
                max: { x: 0, y: 0, z: 0 },
                size: { x: 0, y: 0, z: 0 },
                center: { x: 0, y: 0, z: 0 },
            };
            return;
        }

        this.#boundingBox = {
            min: { x: minX, y: minY, z: minZ },
            max: { x: maxX, y: maxY, z: maxZ },
            size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
            center: {
                x: (minX + maxX) * 0.5,
                y: (minY + maxY) * 0.5,
                z: (minZ + maxZ) * 0.5,
            },
        };
    }

    /** Model-space matrix of every node (`parent world * T * R * S`), indexed like `nodes`. */
    #nodeWorldMatrices(): Mat4[] {
        const worlds: Mat4[] = [];
        for (const node of this.#nodes) {
            const local = Matrix4.fromRotationTranslationScale(
                Matrix4.create(),
                node.rotation,
                node.translation,
                node.scale,
            );
            const parent = worlds[node.parent];
            worlds.push(parent ? Matrix4.multiply(local, parent, local) : local);
        }
        return worlds;
    }

    /**
     * Instantiates this model as a scene graph `BrioObject3D` entity, with a `"solid"` box collider matching the
     * model bounding box on the root. A model without meshes yields an empty object without collider.
     *
     * A glTF model recreates its scene tree under the root: one object per node, named `<objectName>/<node name>`
     * (a repeated name gets a `_<n>` suffix) with the node's local transform. A node drawing one mesh holds it;
     * a node drawing several primitives gets one child per primitive (`<node object>_part_<index>`). Meshes drawn
     * by several nodes are shared, not copied. Joint nodes become objects only when they hold a mesh or have a
     * child that does or that is not a joint. A tree reduced to one root node with an identity transform is
     * flattened into the root.
     *
     * Models without a tree (OBJ, `fromData`, glTF with `bake: true`) give the root the mesh when there is one, or
     * one child per mesh (named `<objectName>_part_<index>`).
     *
     * @param objectName Unique entity name
     * @returns Instantiated `BrioObject3D` root entity
     * @example
     * ```ts
     * const ship = shipModel.instantiate("obj_ship");
     * ```
     */
    public instantiate(objectName: string): BrioObject3D {
        const meshesArr = Array.from(this.#meshes.values());
        if (meshesArr.length === 0) {
            return new BrioObject3D(objectName);
        }

        const nodes = this.#nodes;
        // Children follow their parents, so a reverse sweep marks the ancestors of every kept node
        const keep = new Array<boolean>(nodes.length).fill(false);
        let kept = 0;
        for (let i = nodes.length - 1; i >= 0; i--) {
            const node = nodes[i];
            if (!node.joint || node.meshes.length > 0) keep[i] = true;
            if (keep[i]) {
                kept++;
                if (node.parent >= 0) keep[node.parent] = true;
            }
        }
        const drawn = nodes.some((node, i) => keep[i] && node.meshes.length > 0);

        if (!drawn) return this.#instantiateFlat(objectName, meshesArr, meshesArr);
        if (kept === 1) {
            const only = nodes[keep.indexOf(true)];
            if (only.parent < 0 && isIdentityTransform(only)) {
                const parts = only.meshes.map((i) => meshesArr[i]).filter((m) => m !== undefined);
                return this.#instantiateFlat(objectName, parts, meshesArr);
            }
        }

        const root = new BrioObject3D(objectName);
        const objects: BrioObject3D[] = [];
        const used = new Set<string>([objectName]);
        const unique = (base: string): string => {
            let name = base;
            for (let k = 1; used.has(name); k++) name = `${base}_${k}`;
            used.add(name);
            return name;
        };
        for (let i = 0; i < nodes.length; i++) {
            if (!keep[i]) continue;
            const node = nodes[i];
            const name = unique(`${objectName}/${node.name}`);
            const parts = node.meshes.filter((index) => meshesArr[index] !== undefined);
            let object: BrioObject3D;
            if (parts.length === 1) {
                const mesh = meshesArr[parts[0]];
                object = new BrioObject3D(name, mesh.name, this.#materialFor(mesh, parts[0]));
            } else {
                object = new BrioObject3D(name);
                for (let k = 0; k < parts.length; k++) {
                    const mesh = meshesArr[parts[k]];
                    object.addChild(
                        new BrioObject3D(
                            unique(`${name}_part_${k}`),
                            mesh.name,
                            this.#materialFor(mesh, parts[k]),
                        ),
                    );
                }
            }
            object.transform.position = node.translation;
            object.transform.quaternion = node.rotation;
            object.transform.scale = node.scale;
            (objects[node.parent] ?? root).addChild(object);
            objects[i] = object;
        }

        root.addCollider3D("box", "solid", this.#boundingBox.center, this.#boundingBox.size);
        return root;
    }

    /** Material of `mesh`: the one its format bound (glTF), otherwise the material at `index` (or the first). */
    #materialFor(mesh: BrioMesh, index: number): string {
        const materials = Array.from(this.#materials.values());
        return this.#meshMaterials.get(mesh.name) ?? (materials[index] ?? materials[0])?.name ?? "";
    }

    /** `instantiate` without a scene tree: the root holds the only mesh, or one child per mesh. */
    #instantiateFlat(objectName: string, parts: BrioMesh[], all: BrioMesh[]): BrioObject3D {
        const indexOf = (mesh: BrioMesh): number => all.indexOf(mesh);
        let root: BrioObject3D;
        if (parts.length === 1) {
            root = new BrioObject3D(
                objectName,
                parts[0].name,
                this.#materialFor(parts[0], indexOf(parts[0])),
            );
        } else {
            root = new BrioObject3D(objectName);
            for (let i = 0; i < parts.length; i++) {
                root.addChild(
                    new BrioObject3D(
                        `${objectName}_part_${i}`,
                        parts[i].name,
                        this.#materialFor(parts[i], indexOf(parts[i])),
                    ),
                );
            }
        }
        root.addCollider3D("box", "solid", this.#boundingBox.center, this.#boundingBox.size);
        return root;
    }

    /**
     * Creates a `BrioModel` directly from pre-existing `BrioMesh` and `BrioMaterial` instances.
     *
     * @param name Unique model identifier
     * @param meshes Array of geometric meshes
     * @param materials Optional array of surface materials
     * @returns Instantiated and pre-populated `BrioModel`
     * @example
     * ```ts
     * const boxMesh = BrioMesh.createBox("mesh_box", 2, 2, 2);
     * const model = BrioModel.fromData("mod_box", [boxMesh]);
     * ```
     */
    public static fromData(
        name: string,
        meshes: BrioMesh[],
        materials: BrioMaterial[] = [],
    ): BrioModel {
        const model = new BrioModel(name, "");
        for (const mesh of meshes) {
            model.#meshes.set(mesh.name, mesh);
        }
        for (const mat of materials) {
            model.#materials.set(mat.name, mat);
        }
        model.#recomputeBoundingBox();
        model.#isLoaded = true;
        return model;
    }

    /**
     * Registers the handler of a glTF extension, or removes it with `undefined`. The handler rewrites a document
     * that uses the extension into core glTF before the loader reads it (for example by decoding compressed buffer
     * views into new buffers with `document.addBuffer()`); what it produces is then checked against
     * `ModelLoaderLimits` like any file, and `maxDecodedBytes` caps the bytes it may add. A model whose
     * `extensionsRequired` names an extension that is neither built in nor registered fails with an error naming it.
     * `KHR_mesh_quantization` is built in.
     *
     * @param name Extension name, as in `extensionsUsed`
     * @param handler Rewrites the document (may be asynchronous), or `undefined` to remove it
     * @throws {Error} When `name` is built in
     * @example
     * ```ts
     * // Extension data comes from the file as `unknown`: the handler checks it before use.
     * const isPacked = (value: unknown): value is { buffer: number } =>
     *     typeof value === "object" && value !== null && "buffer" in value && Number.isInteger(value.buffer);
     *
     * BrioModel.registerExtension("EXT_example_packed", (document) => {
     *     for (const view of document.json.bufferViews ?? []) {
     *         const packed = view.extensions?.EXT_example_packed;
     *         if (!isPacked(packed)) continue;
     *         const bytes = unpack(document.buffers[packed.buffer], packed);
     *         Object.assign(view, { buffer: document.addBuffer(bytes), byteOffset: 0, byteLength: bytes.byteLength });
     *     }
     * });
     * ```
     */
    public static registerExtension(
        name: string,
        handler: BrioModelExtensionHandler | undefined,
    ): void {
        registerModelExtension(name, handler);
    }

    /** glTF extensions models may use: the built-in ones, then the registered ones. */
    public static get extensions(): string[] {
        return supportedModelExtensions();
    }

    /**
     * Returns a cached empty fallback `BrioModel` instance.
     *
     * @returns The shared `"empty_model"` instance, marked as loaded and holding no meshes
     */
    public static getEmptyInstance(): BrioModel {
        if (!BrioModel.#emptyInstance) {
            BrioModel.#emptyInstance = new BrioModel("empty_model", "");
            BrioModel.#emptyInstance.#isLoaded = true;
        }
        return BrioModel.#emptyInstance;
    }
}

/** Whether a node's local transform is the identity (within float tolerance). */
function isIdentityTransform(node: ParsedModelNode): boolean {
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6;
    const { translation: t, rotation: r, scale: s } = node;
    return (
        near(t.x, 0) &&
        near(t.y, 0) &&
        near(t.z, 0) &&
        near(Math.abs(r.w), 1) &&
        near(s.x, 1) &&
        near(s.y, 1) &&
        near(s.z, 1)
    );
}
