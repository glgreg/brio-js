import type { Mat4 } from "../math/mat4";
import { parseCanvasColor, srgbToLinear } from "../rendering/color";
import { INSTANCE_FLOATS, type SubmittedInstances } from "../rendering/gpu/RenderSubmission";
import { BrioObject3D } from "./BrioObject3D";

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
 * World-space transforms are computed on the CPU only when an instance or the object moves; a static field is
 * uploaded once and costs one draw call per frame. Frustum culling tests the sphere around all instances: the whole
 * set is drawn or skipped. Instance data is not part of `captureState()` or saves.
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
    readonly #set: InstanceSet;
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
        this.#set = {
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
     * The instance data handed to the backends (rewritten in place by `prepareInstances()`): its identity stays the
     * same for the life of the object, so a backend can key its GPU copy by it. `BrioGame.destroy()` passes it to
     * `RenderBackend.release()`.
     *
     * @internal
     */
    public get instanceData(): SubmittedInstances {
        return this.#set;
    }

    /**
     * World-space center and radius of the sphere around every instance, as of the last `prepareInstances()`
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
     * Returns the world-space instance data for the object placed at `world`, rebuilding it only when the instances,
     * the matrix or the mesh bounds changed since the last call; also updates the bounding sphere (`boundsX`...).
     * Called by the compositor once per drawn view.
     *
     * @internal
     * @param world World matrix of the object this frame
     * @param bx Center x of the mesh's local bounding sphere
     * @param by Center y of the mesh's local bounding sphere
     * @param bz Center z of the mesh's local bounding sphere
     * @param br Radius of the mesh's local bounding sphere (`< 0` for a mesh without vertices)
     * @returns The instance data, rewritten in place
     */
    public prepareInstances(
        world: Mat4,
        bx: number,
        by: number,
        bz: number,
        br: number,
    ): SubmittedInstances {
        const built = this.#builtWorld;
        const bounds = this.#builtBounds;
        let same =
            this.#builtVersion === this.#version &&
            bounds[0] === bx &&
            bounds[1] === by &&
            bounds[2] === bz &&
            bounds[3] === br;
        for (let k = 0; same && k < 16; k++) same = built[k] === world[k];
        if (same) return this.#set;
        built.set(world);
        bounds[0] = bx;
        bounds[1] = by;
        bounds[2] = bz;
        bounds[3] = br;
        this.#builtVersion = this.#version;
        this.#build(world);
        this.#measure(bx, by, bz, br);
        return this.#set;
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
     * Writes world matrix and normal matrix of each instance: front-facing instances from the start, mirrored ones
     * from the end, so a backend draws each group with one winding.
     */
    #build(w: Mat4): void {
        const set = this.#set;
        const data = set.data;
        const local = this.#local;
        const colors = this.#colors;
        const count = this.#count;
        let worldColors = set.colors;
        if (colors && (!worldColors || worldColors.length !== colors.length)) {
            worldColors = new Float32Array(colors.length);
        }
        set.colors = colors ? worldColors : undefined;
        let front = 0;
        let back = count;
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
            const slot = det < 0 ? --back : front++;
            const o = slot * INSTANCE_FLOATS;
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
            if (colors && worldColors) {
                worldColors[slot * 3] = colors[i * 3];
                worldColors[slot * 3 + 1] = colors[i * 3 + 1];
                worldColors[slot * 3 + 2] = colors[i * 3 + 2];
            }
        }
        set.count = count;
        set.mirroredStart = front;
        set.version++;
    }

    /** Sphere around the instances' spheres: center of their box, radius reaching the farthest one. */
    #measure(bx: number, by: number, bz: number, br: number): void {
        const set = this.#set;
        const data = set.data;
        const count = set.count;
        if (br < 0 || count === 0) {
            this.#boundsX = 0;
            this.#boundsY = 0;
            this.#boundsZ = 0;
            this.#boundsRadius = -1;
            return;
        }
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        for (let pass = 0; pass < 2; pass++) {
            let reach = 0;
            const cx = (minX + maxX) * 0.5;
            const cy = (minY + maxY) * 0.5;
            const cz = (minZ + maxZ) * 0.5;
            for (let i = 0; i < count; i++) {
                const o = i * INSTANCE_FLOATS;
                const x = data[o] * bx + data[o + 4] * by + data[o + 8] * bz + data[o + 12];
                const y = data[o + 1] * bx + data[o + 5] * by + data[o + 9] * bz + data[o + 13];
                const z = data[o + 2] * bx + data[o + 6] * by + data[o + 10] * bz + data[o + 14];
                // Stretch of the sphere: the largest column length when the columns are orthogonal (rotation and
                // scale), else the Frobenius norm, an upper bound under shear (a scaled parent over rotated instances)
                const sx =
                    data[o] * data[o] + data[o + 1] * data[o + 1] + data[o + 2] * data[o + 2];
                const sy =
                    data[o + 4] * data[o + 4] +
                    data[o + 5] * data[o + 5] +
                    data[o + 6] * data[o + 6];
                const sz =
                    data[o + 8] * data[o + 8] +
                    data[o + 9] * data[o + 9] +
                    data[o + 10] * data[o + 10];
                const dxy =
                    data[o] * data[o + 4] + data[o + 1] * data[o + 5] + data[o + 2] * data[o + 6];
                const dxz =
                    data[o] * data[o + 8] + data[o + 1] * data[o + 9] + data[o + 2] * data[o + 10];
                const dyz =
                    data[o + 4] * data[o + 8] +
                    data[o + 5] * data[o + 9] +
                    data[o + 6] * data[o + 10];
                const tolerance = 1e-6 * (sx + sy + sz) * (sx + sy + sz);
                const orthogonal =
                    dxy * dxy <= tolerance && dxz * dxz <= tolerance && dyz * dyz <= tolerance;
                const r = br * Math.sqrt(orthogonal ? Math.max(sx, sy, sz) : sx + sy + sz);
                if (pass === 0) {
                    if (x - r < minX) minX = x - r;
                    if (y - r < minY) minY = y - r;
                    if (z - r < minZ) minZ = z - r;
                    if (x + r > maxX) maxX = x + r;
                    if (y + r > maxY) maxY = y + r;
                    if (z + r > maxZ) maxZ = z + r;
                } else {
                    const dx = x - cx;
                    const dy = y - cy;
                    const dz = z - cz;
                    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + r;
                    if (d > reach) reach = d;
                }
            }
            if (pass === 1) {
                this.#boundsX = cx;
                this.#boundsY = cy;
                this.#boundsZ = cz;
                this.#boundsRadius = reach;
            }
        }
    }
}
