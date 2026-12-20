import type { Mat4 } from "../math/mat4";
import { parseCanvasColor, srgbToLinear } from "../rendering/color";
import { INSTANCE_FLOATS, type SubmittedInstances } from "../rendering/gpu/RenderSubmission";
import { BrioObject3D } from "./BrioObject3D";

/** Instances per grid cell the grid aims at: sets smaller than twice this are one cell (not culled in parts). */
export const INSTANCES_PER_CELL = 16;
/** Most grid cells of one instanced mesh. */
export const MAX_INSTANCE_CELLS = 256;
/** `cellFlags` bit: the cell is in the camera view (drawn and cast). */
export const CELL_IN_VIEW = 1;
/** `cellFlags` bit: the cell is out of view but reaches the shadow light's box (cast only). */
export const CELL_SHADOW = 2;

/**
 * Local bounding sphere of the mesh an instanced mesh draws (`radius < 0` for a mesh without vertices). Passed as one
 * object: fractional numbers passed one by one to a call that V8 does not inline are boxed, one allocation per set
 * and frame.
 */
export interface InstanceMeshSphere {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly radius: number;
}

/** The instance data handed to the backends; one per instanced mesh, rewritten in place. */
interface InstanceSet extends SubmittedInstances {
    data: Float32Array;
    count: number;
    mirroredStart: number;
    colors: Float32Array | undefined;
    version: number;
}

/**
 * One mesh and material drawn many times by a single object (package R-08): trees of a forest, rocks, grass tufts,
 * crowds of identical props. Each instance has its own transform, relative to the object, and an optional color
 * tint; the object takes one ECS entity, however many instances it holds. On WebGL2 the instances are drawn with one
 * instanced call (two when some transforms mirror) and cast shadows like single objects; Canvas2D draws them one by
 * one, without the color tints.
 *
 * World-space transforms are computed on the CPU only when an instance or the object moves. They are then grouped by
 * position into a grid of cells (about 16 instances each, at most 256), and each frame the compositor culls the cells
 * against the view: only the instances of the cells in view are packed, uploaded and drawn, still in one draw call.
 * Cells out of view that reach the shadow light's box are only cast. Packing and uploading happen when the choice of
 * cells changes, so a still camera over a static field uploads nothing (two cameras seeing different parts of one
 * set pack it again for each, every frame). Instance data is not part of `captureState()` or saves.
 *
 * @example
 * ```ts
 * const forest = new BrioInstancedMesh("forest", "mesh_tree", "mat_tree", 1000);
 * const m = new Float32Array(16);
 * for (let i = 0; i < forest.capacity; i++) {
 *     m.fill(0);
 *     m[0] = m[5] = m[10] = m[15] = 1;
 *     m[12] = Math.random() * 100 - 50;
 *     m[14] = Math.random() * 100 - 50;
 *     forest.setMatrixAt(i, m);
 *     forest.setColorAt(i, i % 2 === 0 ? "#ffffff" : "#c8e0a0");
 * }
 * ```
 */
export class BrioInstancedMesh extends BrioObject3D {
    readonly #capacity: number;
    #count: number;
    /** Local transform of each instance (16 floats, column-major), by instance index. */
    readonly #local: Float32Array;
    /** Linear RGB tint of each instance, by instance index; allocated by the first `setColorAt()`. */
    #colors: Float32Array | undefined;
    /** Changes with the instances (transforms, colors, count). */
    #version: number = 0;
    /** What the world-space data was last built for: instance version, object world matrix and mesh bounds. */
    #builtVersion: number = -1;
    readonly #builtWorld = new Float32Array(16);
    /** Double precision: the bounds arrive as doubles, which a `Float32Array` would round and never match again. */
    readonly #builtBounds = new Float64Array(4);
    /** Instances drawn in view (or cast only, when no cell is in view): the selected cells, packed. */
    readonly #set: InstanceSet;
    /** Cells cast only while other cells are in view; created the first time it is needed. */
    #shadowSet: InstanceSet | undefined;
    /** World and normal matrices of every instance, sorted by cell (front-facing first in each cell), and tints. */
    readonly #all: Float32Array;
    #allColors: Float32Array | undefined;
    /** Changes with every rebuild of `#all`, so the selections know their packing is stale. */
    #allVersion: number = 0;
    /** Per instance index: world-space sphere (center, radius), cell, and whether its transform mirrors. */
    readonly #spheres: Float64Array;
    readonly #cellOf: Uint16Array;
    readonly #mirrored: Uint8Array;
    /** Cells holding at least one instance, at most `#maxCells`. */
    readonly #maxCells: number;
    #cellCount: number = 0;
    /** First instance of each cell in `#all` (`cellCount + 1` entries) and its front-facing instances. */
    readonly #cellStart: Int32Array;
    readonly #cellFront: Int32Array;
    /** World-space sphere of each cell (center, radius; radius `< 0`: never culled). */
    readonly #cellBounds: Float64Array;
    readonly #cellFlags: Uint8Array;
    /** Scratch of the grid build: raw cell to cell, write cursors, per-cell boxes. */
    readonly #cellIndex: Int16Array;
    readonly #cursor: Int32Array;
    readonly #cellBox: Float32Array;
    /** What each set holds: one byte per cell, and the `#allVersion` it was packed from. */
    readonly #setCells: Uint8Array;
    #setVersion: number = -1;
    #shadowCells: Uint8Array | undefined;
    #shadowVersion: number = -1;
    #boundsX: number = 0;
    #boundsY: number = 0;
    #boundsZ: number = 0;
    #boundsRadius: number = -1;

    /**
     * Creates an instanced mesh whose `capacity` instances all start at the object's origin (identity transform).
     *
     * @param name Unique identifier of the object
     * @param mesh Identifier of the `BrioMesh` drawn by every instance
     * @param material Identifier of the `BrioMaterial` of every instance
     * @param capacity Most instances the object holds (a positive integer, fixed)
     * @param depth Non-negative drawing order (`transform.depth`, defaults to `1`)
     * @example
     * ```ts
     * const rocks = new BrioInstancedMesh("rocks", "mesh_rock", "mat_rock", 200);
     * ```
     */
    constructor(name: string, mesh: string, material: string, capacity: number, depth: number = 1) {
        super(name, mesh, material, depth);
        if (!Number.isInteger(capacity) || capacity < 1) {
            throw new RangeError(
                `BrioInstancedMesh capacity must be a positive integer, got ${capacity}`,
            );
        }
        this.#capacity = capacity;
        this.#count = capacity;
        this.#local = new Float32Array(capacity * 16);
        for (let i = 0; i < capacity; i++) {
            const o = i * 16;
            this.#local[o] = 1;
            this.#local[o + 5] = 1;
            this.#local[o + 10] = 1;
            this.#local[o + 15] = 1;
        }
        this.#set = BrioInstancedMesh.#createSet(capacity);
        this.#all = new Float32Array(capacity * INSTANCE_FLOATS);
        // Float64: the box of the centers is measured from the same numbers the cells are found from
        this.#spheres = new Float64Array(capacity * 4);
        this.#cellOf = new Uint16Array(capacity);
        this.#mirrored = new Uint8Array(capacity);
        const maxCells = Math.min(
            MAX_INSTANCE_CELLS,
            Math.max(1, Math.floor(capacity / INSTANCES_PER_CELL)),
        );
        this.#maxCells = maxCells;
        this.#cellStart = new Int32Array(maxCells + 1);
        this.#cellFront = new Int32Array(maxCells);
        this.#cellBounds = new Float64Array(maxCells * 4);
        this.#cellFlags = new Uint8Array(maxCells);
        this.#cellIndex = new Int16Array(maxCells);
        this.#cursor = new Int32Array(maxCells * 2);
        this.#cellBox = new Float32Array(maxCells * 6);
        this.#setCells = new Uint8Array(maxCells);
    }

    static #createSet(capacity: number): InstanceSet {
        return {
            data: new Float32Array(capacity * INSTANCE_FLOATS),
            count: 0,
            mirroredStart: 0,
            colors: undefined,
            version: 0,
        };
    }

    /** Most instances the object holds. */
    public get capacity(): number {
        return this.#capacity;
    }

    /**
     * Number of instances drawn: the first `count` (rounded down and clamped to `[0, capacity]`, defaults to
     * `capacity`). `NaN` throws a `RangeError`.
     */
    public get count(): number {
        return this.#count;
    }
    public set count(value: number) {
        if (Number.isNaN(value))
            throw new RangeError("BrioInstancedMesh count must be a number, got NaN");
        const count = Math.max(0, Math.min(this.#capacity, Math.floor(value)));
        if (count === this.#count) return;
        this.#count = count;
        this.#version++;
    }

    /**
     * Sets the transform of instance `index`, relative to the object (the object's world matrix applies on top).
     *
     * @param index Instance index in `[0, capacity)`
     * @param matrix Local transform (column-major 4x4); copied
     * @example
     * ```ts
     * const m = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 0, -2, 1]);
     * rocks.setMatrixAt(0, m);
     * ```
     */
    public setMatrixAt(index: number, matrix: Mat4): void {
        this.#check(index);
        this.#local.set(matrix.length === 16 ? matrix : matrix.subarray(0, 16), index * 16);
        this.#version++;
    }

    /**
     * Copies the local transform of instance `index` into `out`.
     *
     * @param index Instance index in `[0, capacity)`
     * @param out Matrix that receives the transform
     * @returns `out`
     */
    public getMatrixAt(index: number, out: Mat4): Mat4 {
        this.#check(index);
        const o = index * 16;
        for (let k = 0; k < 16; k++) out[k] = this.#local[o + k];
        return out;
    }

    /**
     * Sets the color tint of instance `index`, multiplied with the material color (white leaves it unchanged).
     * Instances without a tint stay white. Canvas2D ignores tints. Pass a color string, or three sRGB channels in
     * `[0, 1]`, which parse nothing and allocate nothing (for tints that change every frame).
     *
     * @param index Instance index in `[0, capacity)`
     * @param color `"#rgb"`, `"#rrggbb"`, `"rgb(r, g, b)"` or `"rgba(r, g, b, a)"` (alpha is ignored), or the red
     * channel in `[0, 1]`
     * @param green Green channel in `[0, 1]`, with a numeric red
     * @param blue Blue channel in `[0, 1]`, with a numeric red
     * @example
     * ```ts
     * rocks.setColorAt(3, "#a08070");
     * rocks.setColorAt(4, 0.63, 0.5, 0.44);
     * ```
     */
    public setColorAt(index: number, color: string): void;
    public setColorAt(index: number, red: number, green: number, blue: number): void;
    public setColorAt(index: number, color: string | number, green?: number, blue?: number): void {
        this.#check(index);
        let r: number;
        let g: number;
        let b: number;
        if (typeof color === "number") {
            r = color;
            g = green ?? 0;
            b = blue ?? 0;
        } else {
            const rgba = parseCanvasColor(color.trim());
            if (!rgba) {
                throw new TypeError(`BrioInstancedMesh.setColorAt: unsupported color "${color}"`);
            }
            r = rgba[0] / 255;
            g = rgba[1] / 255;
            b = rgba[2] / 255;
        }
        const colors = (this.#colors ??= new Float32Array(this.#capacity * 3).fill(1));
        colors[index * 3] = srgbToLinear(Math.min(1, Math.max(0, r)));
        colors[index * 3 + 1] = srgbToLinear(Math.min(1, Math.max(0, g)));
        colors[index * 3 + 2] = srgbToLinear(Math.min(1, Math.max(0, b)));
        this.#version++;
    }

    /** Removes every color tint (instances are drawn with the material color alone). */
    public clearColors(): void {
        if (!this.#colors) return;
        this.#colors = undefined;
        this.#version++;
    }

    /**
     * The instance data handed to the backends (rewritten in place by `prepareInstances()` and `selectInstances()`):
     * its identity stays the same for the life of the object, so a backend can key its GPU copy by it.
     * `BrioGame.destroy()` passes it to `RenderBackend.release()`.
     *
     * @internal
     */
    public get instanceData(): SubmittedInstances {
        return this.#set;
    }

    /**
     * The second instance data, holding the cells that only cast a shadow while others are in view
     * (`selectShadowInstances()`); `undefined` until first needed. Released with `instanceData`.
     *
     * @internal
     */
    public get shadowInstanceData(): SubmittedInstances | undefined {
        return this.#shadowSet;
    }

    /**
     * World-space center and radius of the sphere around every instance, as of the last `updateInstances()`
     * (`radius < 0` when the mesh has no vertices). Written by the call; read by the compositor right after it.
     *
     * @internal
     */
    public get boundsX(): number {
        return this.#boundsX;
    }
    /** @internal */
    public get boundsY(): number {
        return this.#boundsY;
    }
    /** @internal */
    public get boundsZ(): number {
        return this.#boundsZ;
    }
    /** @internal */
    public get boundsRadius(): number {
        return this.#boundsRadius;
    }

    /**
     * Number of grid cells, as of the last `updateInstances()`: instances are grouped by position into at most
     * `MAX_INSTANCE_CELLS` cells of about `INSTANCES_PER_CELL`, so the compositor culls a large set cell by cell.
     * Sets of fewer than `2 * INSTANCES_PER_CELL` instances are one cell.
     *
     * @internal
     */
    public get cellCount(): number {
        return this.#cellCount;
    }

    /**
     * World-space sphere of each cell, 4 floats per cell (center x, y, z, radius; radius `< 0`: never culled).
     *
     * @internal
     */
    public get cellBounds(): Float64Array {
        return this.#cellBounds;
    }

    /**
     * Visibility of each cell, written by the compositor before `selectInstances()`: `CELL_IN_VIEW`, `CELL_SHADOW`
     * or `0`.
     *
     * @internal
     */
    public get cellFlags(): Uint8Array {
        return this.#cellFlags;
    }

    /**
     * Rebuilds the world-space data, the grid and the bounding spheres for the object placed at `world`, only when
     * the instances, the matrix or the mesh bounds changed since the last call. Called by the compositor once per
     * drawn view, before it culls the cells.
     *
     * @internal
     * @param world World matrix of the object this frame
     * @param sphere The mesh's local bounding sphere
     */
    public updateInstances(world: Mat4, sphere: InstanceMeshSphere): void {
        const bx = sphere.x;
        const by = sphere.y;
        const bz = sphere.z;
        const br = sphere.radius;
        const built = this.#builtWorld;
        const bounds = this.#builtBounds;
        let same =
            this.#builtVersion === this.#version &&
            bounds[0] === bx &&
            bounds[1] === by &&
            bounds[2] === bz &&
            bounds[3] === br;
        for (let k = 0; same && k < 16; k++) same = built[k] === world[k];
        if (same) return;
        built.set(world);
        bounds[0] = bx;
        bounds[1] = by;
        bounds[2] = bz;
        bounds[3] = br;
        this.#builtVersion = this.#version;
        this.#rebuild(world, sphere);
    }

    /**
     * `updateInstances()`, then every cell packed into `instanceData`: the whole set, for callers that do not cull.
     *
     * @internal
     * @returns The instance data, rewritten in place
     */
    public prepareInstances(world: Mat4, sphere: InstanceMeshSphere): SubmittedInstances {
        this.updateInstances(world, sphere);
        this.#cellFlags.fill(CELL_IN_VIEW);
        return this.selectInstances(CELL_IN_VIEW);
    }

    /**
     * Packs the instances of the cells whose `cellFlags` hold `bit` into `instanceData` (front-facing first, then
     * mirrored), only when that choice of cells or the data changed since it was last packed: a still camera over a
     * still set uploads nothing.
     *
     * @internal
     * @param bit `CELL_IN_VIEW` or `CELL_SHADOW`
     * @returns The instance data
     */
    public selectInstances(bit: number): SubmittedInstances {
        if (this.#select(this.#setCells, this.#setVersion, bit)) {
            this.#setVersion = this.#allVersion;
            this.#pack(this.#set, this.#setCells);
        }
        return this.#set;
    }

    /**
     * Same as `selectInstances()`, into `shadowInstanceData`: the cells that only cast while other cells are drawn.
     *
     * @internal
     * @param bit Usually `CELL_SHADOW`
     * @returns The second instance data
     */
    public selectShadowInstances(bit: number): SubmittedInstances {
        const set = (this.#shadowSet ??= BrioInstancedMesh.#createSet(this.#capacity));
        const cells = (this.#shadowCells ??= new Uint8Array(this.#maxCells));
        if (this.#select(cells, this.#shadowVersion, bit)) {
            this.#shadowVersion = this.#allVersion;
            this.#pack(set, cells);
        }
        return set;
    }

    /** Copies the instances (transforms, colors, count) into a copy made by `BrioObject3D.clone()`. */
    protected override createCopy(name: string): BrioObject3D {
        const copy = new BrioInstancedMesh(
            name,
            this.mesh,
            this.material,
            this.#capacity,
            this.transform.depth,
        );
        copy.#local.set(this.#local);
        if (this.#colors) copy.#colors = this.#colors.slice();
        copy.#count = this.#count;
        return copy;
    }

    #check(index: number): void {
        if (!Number.isInteger(index) || index < 0 || index >= this.#capacity) {
            throw new RangeError(
                `BrioInstancedMesh index ${index} is outside [0, ${this.#capacity})`,
            );
        }
    }

    /**
     * Records in `cells` which cells hold `bit` now; returns whether that differs from what the set holds (or the data
     * was rebuilt since it was packed).
     */
    #select(cells: Uint8Array, packedVersion: number, bit: number): boolean {
        const flags = this.#cellFlags;
        let changed = packedVersion !== this.#allVersion;
        for (let c = 0; c < this.#cellCount; c++) {
            const chosen = (flags[c] & bit) !== 0 ? 1 : 0;
            if (cells[c] !== chosen) {
                cells[c] = chosen;
                changed = true;
            }
        }
        return changed;
    }

    /** Copies the chosen cells of `#all` into `set`: their front-facing runs, then their mirrored runs. */
    #pack(set: InstanceSet, cells: Uint8Array): void {
        const all = this.#all;
        const data = set.data;
        const allColors = this.#allColors;
        let colors = set.colors;
        if (allColors && (!colors || colors.length !== allColors.length)) {
            colors = new Float32Array(allColors.length);
        }
        set.colors = allColors ? colors : undefined;
        const start = this.#cellStart;
        const front = this.#cellFront;
        let out = 0;
        for (let pass = 0; pass < 2; pass++) {
            if (pass === 1) set.mirroredStart = out;
            for (let c = 0; c < this.#cellCount; c++) {
                if (cells[c] === 0) continue;
                const from = pass === 0 ? start[c] : start[c] + front[c];
                const to = pass === 0 ? start[c] + front[c] : start[c + 1];
                const n = to - from;
                if (n === 0) continue;
                const src = from * INSTANCE_FLOATS;
                const dst = out * INSTANCE_FLOATS;
                for (let k = 0; k < n * INSTANCE_FLOATS; k++) data[dst + k] = all[src + k];
                if (allColors && colors) {
                    for (let k = 0; k < n * 3; k++) colors[out * 3 + k] = allColors[from * 3 + k];
                }
                out += n;
            }
        }
        set.count = out;
        set.version++;
    }

    /** Slab `0 .. n - 1` along one axis of the grid for an offset `d` from the box start over the extent `e`. */
    static #slab(d: number, e: number, n: number): number {
        const k = Math.floor((d / e) * n);
        // Written so NaN (an instance matrix holding NaN) falls in slab 0 rather than outside every cell
        return k >= 0 ? (k < n ? k : n - 1) : 0;
    }

    /**
     * Builds `#all`, the grid and the bounding spheres. Pass 1 measures each instance (world-space sphere, winding);
     * the grid then splits the box of the centers into at most `#maxCells` cells of about `INSTANCES_PER_CELL`
     * instances, empty cells dropped; pass 2 writes each instance's matrices at its place in its cell, front-facing
     * instances first, so every cell is two runs.
     */
    #rebuild(w: Mat4, sphere: InstanceMeshSphere): void {
        const bx = sphere.x;
        const by = sphere.y;
        const bz = sphere.z;
        const br = sphere.radius;
        const count = this.#count;
        const local = this.#local;
        const spheres = this.#spheres;
        const mirrored = this.#mirrored;
        this.#allVersion++;
        if (count === 0) {
            this.#cellCount = 0;
            this.#cellStart[0] = 0;
            this.#boundsX = this.#boundsY = this.#boundsZ = 0;
            this.#boundsRadius = -1;
            return;
        }

        // Pass 1: sphere and winding of each instance, and the box of the centers
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        for (let i = 0; i < count; i++) {
            const l = i * 16;
            const b0 = local[l],
                b1 = local[l + 1],
                b2 = local[l + 2],
                b3 = local[l + 3];
            const b4 = local[l + 4],
                b5 = local[l + 5],
                b6 = local[l + 6],
                b7 = local[l + 7];
            const b8 = local[l + 8],
                b9 = local[l + 9],
                b10 = local[l + 10],
                b11 = local[l + 11];
            const b12 = local[l + 12],
                b13 = local[l + 13],
                b14 = local[l + 14],
                b15 = local[l + 15];
            // The upper three rows of world * local
            const m0 = w[0] * b0 + w[4] * b1 + w[8] * b2 + w[12] * b3;
            const m1 = w[1] * b0 + w[5] * b1 + w[9] * b2 + w[13] * b3;
            const m2 = w[2] * b0 + w[6] * b1 + w[10] * b2 + w[14] * b3;
            const m4 = w[0] * b4 + w[4] * b5 + w[8] * b6 + w[12] * b7;
            const m5 = w[1] * b4 + w[5] * b5 + w[9] * b6 + w[13] * b7;
            const m6 = w[2] * b4 + w[6] * b5 + w[10] * b6 + w[14] * b7;
            const m8 = w[0] * b8 + w[4] * b9 + w[8] * b10 + w[12] * b11;
            const m9 = w[1] * b8 + w[5] * b9 + w[9] * b10 + w[13] * b11;
            const m10 = w[2] * b8 + w[6] * b9 + w[10] * b10 + w[14] * b11;
            const m12 = w[0] * b12 + w[4] * b13 + w[8] * b14 + w[12] * b15;
            const m13 = w[1] * b12 + w[5] * b13 + w[9] * b14 + w[13] * b15;
            const m14 = w[2] * b12 + w[6] * b13 + w[10] * b14 + w[14] * b15;
            const det =
                m0 * (m5 * m10 - m6 * m9) + m1 * (m6 * m8 - m4 * m10) + m2 * (m4 * m9 - m5 * m8);
            mirrored[i] = det < 0 ? 1 : 0;
            const x = m0 * bx + m4 * by + m8 * bz + m12;
            const y = m1 * bx + m5 * by + m9 * bz + m13;
            const z = m2 * bx + m6 * by + m10 * bz + m14;
            // Stretch of the sphere: the largest column length when the columns are orthogonal (rotation and
            // scale), else the Frobenius norm, an upper bound under shear (a scaled parent over rotated instances)
            const sx = m0 * m0 + m1 * m1 + m2 * m2;
            const sy = m4 * m4 + m5 * m5 + m6 * m6;
            const sz = m8 * m8 + m9 * m9 + m10 * m10;
            const dxy = m0 * m4 + m1 * m5 + m2 * m6;
            const dxz = m0 * m8 + m1 * m9 + m2 * m10;
            const dyz = m4 * m8 + m5 * m9 + m6 * m10;
            const tolerance = 1e-6 * (sx + sy + sz) * (sx + sy + sz);
            const orthogonal =
                dxy * dxy <= tolerance && dxz * dxz <= tolerance && dyz * dyz <= tolerance;
            const o = i * 4;
            spheres[o] = x;
            spheres[o + 1] = y;
            spheres[o + 2] = z;
            spheres[o + 3] =
                br < 0 ? 0 : br * Math.sqrt(orthogonal ? Math.max(sx, sy, sz) : sx + sy + sz);
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (z < minZ) minZ = z;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (z > maxZ) maxZ = z;
        }

        // Grid: cells of about INSTANCES_PER_CELL instances over the axes the centers spread along
        const cellOf = this.#cellOf;
        const target =
            br < 0 ? 1 : Math.min(this.#maxCells, Math.floor(count / INSTANCES_PER_CELL));
        const ex = maxX - minX;
        const ey = maxY - minY;
        const ez = maxZ - minZ;
        let nx = 1;
        let ny = 1;
        let nz = 1;
        const largest = Math.max(ex, ey, ez);
        if (target > 1 && largest > 0) {
            const flat = largest * 1e-3;
            let volume = 1;
            let axes = 0;
            if (ex > flat) (volume *= ex), axes++;
            if (ey > flat) (volume *= ey), axes++;
            if (ez > flat) (volume *= ez), axes++;
            let edge = Math.pow(volume / target, 1 / axes);
            for (;;) {
                nx = ex > flat ? Math.max(1, Math.round(ex / edge)) : 1;
                ny = ey > flat ? Math.max(1, Math.round(ey / edge)) : 1;
                nz = ez > flat ? Math.max(1, Math.round(ez / edge)) : 1;
                if (nx * ny * nz <= this.#maxCells) break;
                edge *= 1.25;
            }
        }
        const raw = nx * ny * nz;
        const cursor = this.#cursor;
        cursor.fill(0, 0, raw * 2);
        for (let i = 0; i < count; i++) {
            const o = i * 4;
            const ix = nx > 1 ? BrioInstancedMesh.#slab(spheres[o] - minX, ex, nx) : 0;
            const iy = ny > 1 ? BrioInstancedMesh.#slab(spheres[o + 1] - minY, ey, ny) : 0;
            const iz = nz > 1 ? BrioInstancedMesh.#slab(spheres[o + 2] - minZ, ez, nz) : 0;
            const cell = ix + nx * (iy + ny * iz);
            cellOf[i] = cell;
            cursor[cell * 2 + mirrored[i]]++;
        }
        // Drop the empty cells: cell numbers become dense, each cell's start and front-facing count are set
        const index = this.#cellIndex;
        const start = this.#cellStart;
        const front = this.#cellFront;
        let cells = 0;
        let offset = 0;
        for (let r = 0; r < raw; r++) {
            const f = cursor[r * 2];
            const total = f + cursor[r * 2 + 1];
            if (total === 0) {
                index[r] = -1;
                continue;
            }
            index[r] = cells;
            start[cells] = offset;
            front[cells] = f;
            offset += total;
            cells++;
        }
        start[cells] = offset;
        this.#cellCount = cells;
        // Write cursors: front-facing from the cell start, mirrored after them
        for (let c = 0; c < cells; c++) {
            cursor[c * 2] = start[c];
            cursor[c * 2 + 1] = start[c] + front[c];
        }

        // Pass 2: matrices of each instance at its place, and the box of each cell's spheres
        const box = this.#cellBox;
        for (let c = 0; c < cells; c++) {
            const o = c * 6;
            box[o] = box[o + 1] = box[o + 2] = Infinity;
            box[o + 3] = box[o + 4] = box[o + 5] = -Infinity;
        }
        const colors = this.#colors;
        let allColors = this.#allColors;
        if (colors && !allColors) allColors = this.#allColors = new Float32Array(colors.length);
        if (!colors) this.#allColors = undefined;
        for (let i = 0; i < count; i++) {
            const cell = index[cellOf[i]];
            cellOf[i] = cell;
            const slot = cursor[cell * 2 + mirrored[i]]++;
            this.#writeInstance(w, i, slot * INSTANCE_FLOATS);
            if (colors && allColors) {
                allColors[slot * 3] = colors[i * 3];
                allColors[slot * 3 + 1] = colors[i * 3 + 1];
                allColors[slot * 3 + 2] = colors[i * 3 + 2];
            }
            const s = i * 4;
            const r = spheres[s + 3];
            const o = cell * 6;
            if (spheres[s] - r < box[o]) box[o] = spheres[s] - r;
            if (spheres[s + 1] - r < box[o + 1]) box[o + 1] = spheres[s + 1] - r;
            if (spheres[s + 2] - r < box[o + 2]) box[o + 2] = spheres[s + 2] - r;
            if (spheres[s] + r > box[o + 3]) box[o + 3] = spheres[s] + r;
            if (spheres[s + 1] + r > box[o + 4]) box[o + 4] = spheres[s + 1] + r;
            if (spheres[s + 2] + r > box[o + 5]) box[o + 5] = spheres[s + 2] + r;
        }

        // Spheres: each cell's around its instances (box center, farthest reach), and the whole set's
        const bounds = this.#cellBounds;
        for (let c = 0; c < cells; c++) {
            const o = c * 6;
            bounds[c * 4] = (box[o] + box[o + 3]) * 0.5;
            bounds[c * 4 + 1] = (box[o + 1] + box[o + 4]) * 0.5;
            bounds[c * 4 + 2] = (box[o + 2] + box[o + 5]) * 0.5;
            bounds[c * 4 + 3] = br < 0 ? -1 : 0;
        }
        let allMinX = Infinity;
        let allMinY = Infinity;
        let allMinZ = Infinity;
        let allMaxX = -Infinity;
        let allMaxY = -Infinity;
        let allMaxZ = -Infinity;
        for (let c = 0; c < cells; c++) {
            const o = c * 6;
            if (box[o] < allMinX) allMinX = box[o];
            if (box[o + 1] < allMinY) allMinY = box[o + 1];
            if (box[o + 2] < allMinZ) allMinZ = box[o + 2];
            if (box[o + 3] > allMaxX) allMaxX = box[o + 3];
            if (box[o + 4] > allMaxY) allMaxY = box[o + 4];
            if (box[o + 5] > allMaxZ) allMaxZ = box[o + 5];
        }
        const cx = (allMinX + allMaxX) * 0.5;
        const cy = (allMinY + allMaxY) * 0.5;
        const cz = (allMinZ + allMaxZ) * 0.5;
        let reach = 0;
        if (br >= 0) {
            for (let i = 0; i < count; i++) {
                const s = i * 4;
                const r = spheres[s + 3];
                const c = cellOf[i] * 4;
                let dx = spheres[s] - bounds[c];
                let dy = spheres[s + 1] - bounds[c + 1];
                let dz = spheres[s + 2] - bounds[c + 2];
                const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + r;
                if (d > bounds[c + 3]) bounds[c + 3] = d;
                dx = spheres[s] - cx;
                dy = spheres[s + 1] - cy;
                dz = spheres[s + 2] - cz;
                const e = Math.sqrt(dx * dx + dy * dy + dz * dz) + r;
                if (e > reach) reach = e;
            }
        }
        this.#boundsX = cx;
        this.#boundsY = cy;
        this.#boundsZ = cz;
        this.#boundsRadius = br < 0 ? -1 : reach;
    }

    /** Writes the world matrix and normal matrix of instance `i` (placed by `w`) into `#all` at `o`. */
    #writeInstance(w: Mat4, i: number, o: number): void {
        const local = this.#local;
        const data = this.#all;
        const l = i * 16;
        const b0 = local[l],
            b1 = local[l + 1],
            b2 = local[l + 2],
            b3 = local[l + 3];
        const b4 = local[l + 4],
            b5 = local[l + 5],
            b6 = local[l + 6],
            b7 = local[l + 7];
        const b8 = local[l + 8],
            b9 = local[l + 9],
            b10 = local[l + 10],
            b11 = local[l + 11];
        const b12 = local[l + 12],
            b13 = local[l + 13],
            b14 = local[l + 14],
            b15 = local[l + 15];
        // world * local, column-major
        const m0 = w[0] * b0 + w[4] * b1 + w[8] * b2 + w[12] * b3;
        const m1 = w[1] * b0 + w[5] * b1 + w[9] * b2 + w[13] * b3;
        const m2 = w[2] * b0 + w[6] * b1 + w[10] * b2 + w[14] * b3;
        const m3 = w[3] * b0 + w[7] * b1 + w[11] * b2 + w[15] * b3;
        const m4 = w[0] * b4 + w[4] * b5 + w[8] * b6 + w[12] * b7;
        const m5 = w[1] * b4 + w[5] * b5 + w[9] * b6 + w[13] * b7;
        const m6 = w[2] * b4 + w[6] * b5 + w[10] * b6 + w[14] * b7;
        const m7 = w[3] * b4 + w[7] * b5 + w[11] * b6 + w[15] * b7;
        const m8 = w[0] * b8 + w[4] * b9 + w[8] * b10 + w[12] * b11;
        const m9 = w[1] * b8 + w[5] * b9 + w[9] * b10 + w[13] * b11;
        const m10 = w[2] * b8 + w[6] * b9 + w[10] * b10 + w[14] * b11;
        const m11 = w[3] * b8 + w[7] * b9 + w[11] * b10 + w[15] * b11;
        const m12 = w[0] * b12 + w[4] * b13 + w[8] * b14 + w[12] * b15;
        const m13 = w[1] * b12 + w[5] * b13 + w[9] * b14 + w[13] * b15;
        const m14 = w[2] * b12 + w[6] * b13 + w[10] * b14 + w[14] * b15;
        const m15 = w[3] * b12 + w[7] * b13 + w[11] * b14 + w[15] * b15;
        // Inverse-transpose of the upper 3x3 (cofactors / determinant), as WebGL2Backend computes it
        const c00 = m5 * m10 - m6 * m9;
        const c01 = m6 * m8 - m4 * m10;
        const c02 = m4 * m9 - m5 * m8;
        const det = m0 * c00 + m1 * c01 + m2 * c02;
        const inv = det !== 0 ? 1 / det : 0;
        data[o] = m0;
        data[o + 1] = m1;
        data[o + 2] = m2;
        data[o + 3] = m3;
        data[o + 4] = m4;
        data[o + 5] = m5;
        data[o + 6] = m6;
        data[o + 7] = m7;
        data[o + 8] = m8;
        data[o + 9] = m9;
        data[o + 10] = m10;
        data[o + 11] = m11;
        data[o + 12] = m12;
        data[o + 13] = m13;
        data[o + 14] = m14;
        data[o + 15] = m15;
        data[o + 16] = c00 * inv;
        data[o + 17] = c01 * inv;
        data[o + 18] = c02 * inv;
        data[o + 19] = (m2 * m9 - m1 * m10) * inv;
        data[o + 20] = (m0 * m10 - m2 * m8) * inv;
        data[o + 21] = (m1 * m8 - m0 * m9) * inv;
        data[o + 22] = (m1 * m6 - m2 * m5) * inv;
        data[o + 23] = (m2 * m4 - m0 * m6) * inv;
        data[o + 24] = (m0 * m5 - m1 * m4) * inv;
    }
}
