import { BrioMaterial } from "../assets/BrioMaterial";
import { BrioMesh } from "../assets/BrioMesh";
import { ViewportRect } from "../core/BrioViewport";
import { Mat4, Matrix4 } from "../math/index";
import { BrioLight } from "../objects/BrioLight";
import { linearToSrgb, parseCanvasColor } from "./color";
import {
    RenderBackend,
    RenderBackendStats,
    RenderBackendType,
    RenderCapabilities,
    RenderPassDescriptor,
} from "./contracts/RenderBackend";
import { INSTANCE_FLOATS, type RenderSubmission } from "./gpu/RenderSubmission";
import { sortInPlace } from "../tools/sort";
import { BrioConsole } from "../debugging/BrioConsole";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    irradianceLuminance,
    LightingEnvironment,
} from "./lighting";

/** Number of quantized diffuse tones cached per material color (`shade` 0..1 maps to 0..SHADE_LEVELS). */
const SHADE_LEVELS = 64;

/**
 * Maximum triangles per wireframe `stroke()` path. Stroking cost grows superlinearly with path size
 * (105k triangles in one path took ~16 s per frame), while batched fills stay linear and are not capped.
 */
const MAX_WIRE_RUN = 64;

/** Distance (px) each opaque triangle vertex is pushed away from the centroid to hide antialiasing seams. */
const SEAM_DILATION_PX = 0.5;

/** Pushes the three screen-space vertices of `tri` `amount` pixels away from its centroid, in place. */
function dilateTriangle(tri: ProjectedTriangle, amount: number): void {
    const cx = (tri.x0 + tri.x1 + tri.x2) / 3;
    const cy = (tri.y0 + tri.y1 + tri.y2) / 3;
    let dx = tri.x0 - cx;
    let dy = tri.y0 - cy;
    let len = Math.hypot(dx, dy);
    if (len > 0) {
        tri.x0 += (dx / len) * amount;
        tri.y0 += (dy / len) * amount;
    }
    dx = tri.x1 - cx;
    dy = tri.y1 - cy;
    len = Math.hypot(dx, dy);
    if (len > 0) {
        tri.x1 += (dx / len) * amount;
        tri.y1 += (dy / len) * amount;
    }
    dx = tri.x2 - cx;
    dy = tri.y2 - cy;
    len = Math.hypot(dx, dy);
    if (len > 0) {
        tri.x2 += (dx / len) * amount;
        tri.y2 += (dy / len) * amount;
    }
}

/** Back-to-front comparator for the Painter's Algorithm (module-level to avoid per-frame closures). */
function compareTriangleDepth(a: ProjectedTriangle, b: ProjectedTriangle): number {
    return b.depth - a.depth;
}

/** Writes the clip-space position `m * (x, y, z, 1)` into `out[offset .. offset + 3]`. */
function toClip(out: Float64Array, offset: number, m: Mat4, x: number, y: number, z: number): void {
    out[offset] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[offset + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[offset + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    out[offset + 3] = m[3] * x + m[7] * y + m[11] * z + m[15];
}

/**
 * Sutherland-Hodgman clipping of a clip-space triangle against the near plane (`z >= -w`).
 * `d0..d2` are the signed vertex distances `z + w`; the clipped convex polygon (3 or 4 vertices) is written to `out`.
 *
 * @returns Number of vertices written (`0` when the whole triangle is behind the plane)
 */
function clipAgainstNearPlane(
    tri: Float64Array,
    d0: number,
    d1: number,
    d2: number,
    out: Float64Array,
): number {
    let count = 0;
    for (let a = 0; a < 3; a++) {
        const b = a === 2 ? 0 : a + 1;
        const da = a === 0 ? d0 : a === 1 ? d1 : d2;
        const db = b === 0 ? d0 : b === 1 ? d1 : d2;
        const oa = a * 4;
        const ob = b * 4;
        if (da >= 0) {
            const o = count * 4;
            out[o] = tri[oa];
            out[o + 1] = tri[oa + 1];
            out[o + 2] = tri[oa + 2];
            out[o + 3] = tri[oa + 3];
            count++;
        }
        if (da >= 0 !== db >= 0) {
            const t = da / (da - db);
            const o = count * 4;
            out[o] = tri[oa] + (tri[ob] - tri[oa]) * t;
            out[o + 1] = tri[oa + 1] + (tri[ob + 1] - tri[oa + 1]) * t;
            out[o + 2] = tri[oa + 2] + (tri[ob + 2] - tri[oa + 2]) * t;
            out[o + 3] = tri[oa + 3] + (tri[ob + 3] - tri[oa + 3]) * t;
            count++;
        }
    }
    return count;
}

interface ProjectedTriangle {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    depth: number;
    /** Pre-shaded fill tone, base fill color (overlay fallback), or wireframe stroke color. */
    style: string;
    /** Material opacity applied through `globalAlpha`. */
    alpha: number;
    /** Darkening overlay alpha for colors without a tone ramp (`0` = none). */
    overlay: number;
    /** Whether the triangle is stroked as wireframe instead of filled. */
    wire: boolean;
}

/** What the software projector implements: no textures, depth buffer, shadows, shader hooks or GPU timer. */
const CANVAS2D_CAPABILITIES: RenderCapabilities = Object.freeze({
    gpu: false,
    textures: false,
    depthBuffer: false,
    shadows: false,
    shadowMapReuse: false,
    customShaders: false,
    gpuTimer: false,
    maxColorAttachments: 0,
    floatRenderTargets: false,
    sprites2D: false,
});

/**
 * Universal fallback `Canvas2D` + **Software 3D Projector/Rasterizer** implementing `RenderBackend`.
 * Projects 3D mesh triangles through the pass view-projection times each world matrix, performs backface culling,
 * and queues shaded triangles; `endPass()` sorts every triangle of the pass back-to-front (*Painter's
 * Algorithm*, across all meshes) and rasterizes them straight onto any `CanvasRenderingContext2D` or
 * `OffscreenCanvasRenderingContext2D`, so `present()` has nothing to do.
 *
 * @example
 * ```ts
 * const backend = new Canvas2DBackend();
 * await backend.init(canvas);
 * const submission = new RenderSubmission();
 * submission.add(cubeMesh, material, obj.transform.worldMatrix, 1, 0, false);
 * backend.beginPass({
 *     viewport: { x: 0, y: 0, width: 1, height: 1 },
 *     clearColor: undefined,
 *     viewProjection: cam.viewProjectionMatrix,
 *     parameters: passParameters, // RenderPassParameters (unused by the software projector)
 * });
 * backend.submit(submission);
 * backend.endPass();
 * backend.present();
 * ```
 */
export class Canvas2DBackend implements RenderBackend {
    /** `transform.opacity` of the mesh being queued (multiplied with `material.opacity`). */
    #objectOpacity: number = 1;
    public readonly backendType: RenderBackendType = "canvas2d";
    #surface?: HTMLCanvasElement | OffscreenCanvas;
    #ctx?: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    #activeViewport: ViewportRect = { x: 0, y: 0, width: 1, height: 1 };
    readonly #mvpScratch: Mat4 = Matrix4.create();
    /** World matrix of the instance being drawn (`SubmittedDraw.instances`). */
    readonly #instanceWorld: Mat4 = Matrix4.create();
    /** Reusable triangle records so rasterizing a mesh does not allocate per frame. */
    readonly #trianglePool: ProjectedTriangle[] = [];
    /**
     * Triangles queued since `beginFrame()`: the first `#triangleCount` entries. The array keeps its length between
     * passes (`length = 0` would drop the backing store, so every pass would grow it again).
     */
    readonly #triangles: ProjectedTriangle[] = [];
    #triangleCount = 0;
    /** Work buffer of the depth sort (`Array.prototype.sort` allocates one on every call). */
    readonly #sortScratch: (ProjectedTriangle | undefined)[] = [];
    #trianglesRendered = 0;
    /** Whether the current pass draws nothing (it targets a render target, which this backend cannot draw into). */
    #skipPass = false;
    /** Whether the render target warning was logged. */
    #warnedTarget = false;
    /** View-projection of the current pass (`beginPass()`). */
    #viewProjection: Mat4 = Matrix4.create();
    /** Counters of the last ended pass, returned by `stats` (one object, updated in place). */
    readonly #stats = { drawCalls: 0, triangles: 0, programs: 0 };
    /** Clip-space `x, y, z, w` of the current triangle's 3 vertices. */
    readonly #clipScratch = new Float64Array(12);
    /** Triangle after near-plane clipping: up to 4 clip-space vertices. */
    readonly #polyScratch = new Float64Array(16);
    readonly #screenX = new Float64Array(4);
    readonly #screenY = new Float64Array(4);
    /**
     * Diffuse tone ramps keyed by `material.color`: `SHADE_LEVELS + 1` precomputed CSS colors, or `null`
     * when the color could not be resolved (rasterized with the darkening overlay fallback).
     */
    readonly #shadeRamps = new Map<string, { tones: string[]; opaque: boolean } | null>();
    /** Lights of the current pass (the default rig until `setLights()` is called). */
    readonly #lights: LightingEnvironment = buildLightingEnvironment(
        BrioLight.createDefaultRig(),
        createLightingEnvironment(),
    );

    /**
     * Sets the lights of the following draws. The software rasterizer darkens each triangle's base color by
     * the sRGB-encoded luminance of the light reaching it (colored light is approximated by its luminance).
     *
     * @param environment Lights reduced by `buildLightingEnvironment()`
     */
    public setLights(environment: LightingEnvironment): void {
        const own = this.#lights;
        if (environment.version === own.version) return;
        own.ambient.set(environment.ambient);
        own.sky.set(environment.sky);
        own.ground.set(environment.ground);
        own.directions.set(environment.directions);
        own.colors.set(environment.colors);
        own.directionalCount = environment.directionalCount;
        own.punctualPositions.set(environment.punctualPositions);
        own.punctualColors.set(environment.punctualColors);
        own.punctualDirections.set(environment.punctualDirections);
        own.punctualCones.set(environment.punctualCones);
        own.punctualCount = environment.punctualCount;
        own.version = environment.version;
    }

    /**
     * Initializes the 2D context on `surface`.
     *
     * @param surface `HTMLCanvasElement` or `OffscreenCanvas`
     * @returns `true` if a 2D context was acquired
     */
    public async init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean> {
        this.#surface = surface;
        this.#ctx = surface.getContext("2d") as
            | CanvasRenderingContext2D
            | OffscreenCanvasRenderingContext2D
            | null;
        return Boolean(this.#ctx);
    }

    /** What this backend supports: geometry, lighting and opacity only. */
    public get capabilities(): RenderCapabilities {
        return CANVAS2D_CAPABILITIES;
    }

    /**
     * Counters of the last ended pass: `triangles` rasterized after back-face culling; `drawCalls` and `programs`
     * stay `0` (triangles are filled in batches, not per draw). The same object is returned each time.
     */
    public get stats(): Readonly<RenderBackendStats> {
        return this.#stats;
    }

    /**
     * Begins a pass: clips drawing to its viewport and fills it with the clear color, or clears it to transparent
     * when the pass has none.
     *
     * @param pass Viewport, clear color and view-projection of the pass
     */
    public beginPass(pass: Readonly<RenderPassDescriptor>): void {
        this.#skipPass = pass.target !== undefined;
        if (this.#skipPass) {
            this.#triangleCount = 0;
            if (!this.#warnedTarget) {
                this.#warnedTarget = true;
                BrioConsole.report(
                    "warn",
                    "BrioJS Canvas2DBackend: render targets are not supported; passes into one draw nothing.",
                );
            }
            return;
        }
        this.beginFrame(pass.viewport, pass.clearColor);
        this.#viewProjection = pass.viewProjection;
    }

    /**
     * Projects and queues the draws of `submission` with the view-projection of the pass. Shadow-only draws are
     * skipped (no shadows here).
     *
     * @param submission Draws recorded for this pass
     */
    public submit(submission: Readonly<RenderSubmission>): void {
        if (this.#skipPass) return;
        const draws = submission.draws;
        const viewProjection = this.#viewProjection;
        for (let i = 0; i < submission.count; i++) {
            const draw = draws[i];
            if (draw.shadowOnly) continue;
            const instances = draw.instances;
            if (!instances) {
                this.renderMesh3D(
                    draw.mesh,
                    draw.material,
                    draw.world,
                    viewProjection,
                    draw.opacity,
                );
                continue;
            }
            // One projected mesh per instance (color tints are not drawn here); renderMesh3D() reads the matrix
            // at once, so one scratch matrix serves every instance
            const world = this.#instanceWorld;
            const data = instances.data;
            for (let k = 0; k < instances.count; k++) {
                const o = k * INSTANCE_FLOATS;
                for (let c = 0; c < 16; c++) world[c] = data[o + c];
                this.renderMesh3D(draw.mesh, draw.material, world, viewProjection, draw.opacity);
            }
        }
    }

    /** Rasterizes the queued triangles of the pass back-to-front, then restores the viewport clip. */
    public endPass(): void {
        if (this.#skipPass) {
            this.#skipPass = false;
            this.#stats.triangles = 0;
            return;
        }
        this.endFrame();
    }

    /** Does nothing: passes are rasterized onto the canvas directly. */
    public present(): void {}

    /** Does nothing: there is no GPU work to wait for. */
    public finish(): void {}

    /** Does nothing: the software projector keeps no GPU copies. */
    public release(): void {}

    /**
     * Begins a frame pass for `viewport`: clips drawing to it and fills it with `clearColor`, or clears it to
     * transparent when no color is given.
     *
     * @param viewport Normalized viewport `[0..1]`
     * @param clearColor Optional CSS color string
     * @deprecated Since 0.3: use `beginPass()`.
     */
    public beginFrame(viewport: ViewportRect, clearColor?: string): void {
        this.#triangleCount = 0;
        if (!this.#ctx || !this.#surface) return;
        this.#activeViewport = viewport;

        const w = this.#surface.width;
        const h = this.#surface.height;
        const vx = Math.round(viewport.x * w);
        const vy = Math.round(viewport.y * h);
        const vw = Math.round(viewport.width * w);
        const vh = Math.round(viewport.height * h);

        this.#ctx.save();
        // Works in canvas pixels: the compositor's logical-pixel (pixel ratio) transform would scale twice
        this.#ctx.setTransform(1, 0, 0, 1, 0, 0);
        this.#ctx.beginPath();
        this.#ctx.rect(vx, vy, vw, vh);
        this.#ctx.clip();

        if (clearColor) {
            this.#ctx.fillStyle = clearColor;
            this.#ctx.fillRect(vx, vy, vw, vh);
        } else {
            this.#ctx.clearRect(vx, vy, vw, vh);
        }
    }

    /**
     * Projects a 3D `BrioMesh` with the Software 3D Projector, culls back faces, shades each triangle,
     * and queues it for `endFrame()`, which depth-sorts the whole pass before rasterizing.
     *
     * @param mesh 3D `BrioMesh` geometry
     * @param material `BrioMaterial` appearance
     * @param worldMatrix Object 4x4 world matrix
     * @param viewProjMatrix Camera 4x4 view-projection matrix
     * @param opacity Object opacity (`transform.opacity`, defaults to `1`), multiplied with `material.opacity`
     * @deprecated Since 0.3: record the draw in a `RenderSubmission` and call `submit()`.
     */
    public renderMesh3D(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        viewProjMatrix: Mat4,
        opacity: number = 1,
    ): void {
        if (!this.#ctx || !this.#surface) return;
        this.#objectOpacity = opacity;

        const w = this.#surface.width;
        const h = this.#surface.height;
        const vx = this.#activeViewport.x * w;
        const vy = this.#activeViewport.y * h;
        const vw = this.#activeViewport.width * w;
        const vh = this.#activeViewport.height * h;

        Matrix4.multiply(this.#mvpScratch, viewProjMatrix, worldMatrix);

        const pos = mesh.positions;
        const norm = mesh.normals;
        const idx = mesh.indices;
        const ramp = material.wireframe ? null : this.#shadeRampFor(material.color);
        // Opaque triangles are dilated by half a pixel so antialiased shared edges do not let the
        // background bleed through; translucent ones are not, because the overlap would double the alpha
        const dilation =
            ramp !== null && ramp.opaque && material.opacity * opacity >= 1 ? SEAM_DILATION_PX : 0;

        const m = this.#mvpScratch;
        const clip = this.#clipScratch;
        const poly = this.#polyScratch;
        const sx = this.#screenX;
        const sy = this.#screenY;
        // Material flags read once per mesh instead of once per triangle
        const cullBackFaces = !material.wireframe && !material.doubleSided;
        const lit = material.shading !== "unlit";
        // A mirroring world matrix (negative determinant, e.g. a glTF node scaled by -1) reverses the winding
        const wm = worldMatrix;
        const mirrored =
            wm[0] * (wm[5] * wm[10] - wm[6] * wm[9]) -
                wm[4] * (wm[1] * wm[10] - wm[2] * wm[9]) +
                wm[8] * (wm[1] * wm[6] - wm[2] * wm[5]) <
            0;

        for (let i = 0; i < idx.length; i += 3) {
            const i0 = idx[i] * 3;
            const i1 = idx[i + 1] * 3;
            const i2 = idx[i + 2] * 3;

            // Clip-space positions (x, y, z, w) of the 3 vertices
            toClip(clip, 0, m, pos[i0], pos[i0 + 1], pos[i0 + 2]);
            toClip(clip, 4, m, pos[i1], pos[i1 + 1], pos[i1 + 2]);
            toClip(clip, 8, m, pos[i2], pos[i2 + 1], pos[i2 + 2]);

            // Signed distances to the near plane (z = -w); negative means behind it
            const d0 = clip[2] + clip[3];
            const d1 = clip[6] + clip[7];
            const d2 = clip[10] + clip[11];
            if (d0 < 0 && d1 < 0 && d2 < 0) continue;

            let count = 3;
            if (d0 >= 0 && d1 >= 0 && d2 >= 0) {
                for (let k = 0; k < 12; k++) poly[k] = clip[k];
            } else {
                // Without clipping, vertices behind the camera project mirrored (w < 0) across the screen
                count = clipAgainstNearPlane(clip, d0, d1, d2, poly);
                if (count < 3) continue;
            }

            // Perspective divide and NDC [-1, 1] -> viewport pixels
            let depthSum = 0;
            for (let k = 0; k < count; k++) {
                const o = k * 4;
                const w = poly[o + 3] || 1e-6;
                sx[k] = vx + ((poly[o] / w) * 0.5 + 0.5) * vw;
                sy[k] = vy + ((-poly[o + 1] / w) * 0.5 + 0.5) * vh;
                depthSum += poly[o + 2] / w;
            }

            // Backface culling: screen Y points down, so counter-clockwise (front-facing) triangles in
            // world space have a negative screen-space cross product (positive when mirrored); clipping
            // preserves the winding
            const cross = (sx[1] - sx[0]) * (sy[2] - sy[0]) - (sy[1] - sy[0]) * (sx[2] - sx[0]);
            const backFacing = mirrored ? cross <= 0 : cross >= 0;
            if (backFacing && cullBackFaces) {
                continue;
            }

            let shade = 1;
            if (lit && norm.length >= i2 + 3) {
                // Average of the 3 vertex normals approximates the smooth surface normal at the centroid;
                // the back side of a double-sided triangle is lit with the flipped normal
                const facing = backFacing ? -1 : 1;
                const ox = norm[i0] + norm[i1] + norm[i2];
                const oy = norm[i0 + 1] + norm[i1 + 1] + norm[i2 + 1];
                const oz = norm[i0 + 2] + norm[i1 + 2] + norm[i2 + 2];
                // World-space normal (upper 3x3 of the world matrix; exact for uniform scale) and centroid, so
                // rotating objects are lit correctly and point / spot lights know where the triangle is
                const wm = worldMatrix;
                const nx = wm[0] * ox + wm[4] * oy + wm[8] * oz;
                const ny = wm[1] * ox + wm[5] * oy + wm[9] * oz;
                const nz = wm[2] * ox + wm[6] * oy + wm[10] * oz;
                const k = facing / (Math.hypot(nx, ny, nz) || 1);
                const cx = (pos[i0] + pos[i1] + pos[i2]) / 3;
                const cy = (pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3;
                const cz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3;
                const luminance = irradianceLuminance(
                    this.#lights,
                    nx * k,
                    ny * k,
                    nz * k,
                    wm[0] * cx + wm[4] * cy + wm[8] * cz + wm[12],
                    wm[1] * cx + wm[5] * cy + wm[9] * cz + wm[13],
                    wm[2] * cx + wm[6] * cy + wm[10] * cz + wm[14],
                );
                shade = linearToSrgb(Math.min(1, luminance));
            }

            const depth = depthSum / count;
            // A clipped triangle becomes a convex polygon of up to 4 vertices: emit it as a fan
            for (let k = 1; k + 1 < count; k++) {
                this.#queueTriangle(
                    sx[0],
                    sy[0],
                    sx[k],
                    sy[k],
                    sx[k + 1],
                    sy[k + 1],
                    depth,
                    material,
                    ramp,
                    dilation,
                    shade,
                );
            }
        }
    }

    /** Stores one screen-space triangle in the pass queue (reusing pooled records). */
    #queueTriangle(
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        x2: number,
        y2: number,
        depth: number,
        material: BrioMaterial,
        ramp: { tones: string[]; opaque: boolean } | null,
        dilation: number,
        shade: number,
    ): void {
        const index = this.#triangleCount;
        let tri = this.#trianglePool[index];
        if (!tri) {
            tri = {
                x0: 0,
                y0: 0,
                x1: 0,
                y1: 0,
                x2: 0,
                y2: 0,
                depth: 0,
                style: "",
                alpha: 1,
                overlay: 0,
                wire: false,
            };
            this.#trianglePool.push(tri);
        }
        tri.x0 = x0;
        tri.y0 = y0;
        tri.x1 = x1;
        tri.y1 = y1;
        tri.x2 = x2;
        tri.y2 = y2;
        tri.depth = depth;
        tri.alpha = material.opacity * this.#objectOpacity;
        tri.wire = material.wireframe;
        if (ramp !== null) {
            // Pre-shaded tone: no per-triangle string allocation
            tri.style = ramp.tones[Math.round(shade * SHADE_LEVELS)];
            tri.overlay = 0;
            if (dilation > 0) dilateTriangle(tri, dilation);
        } else {
            tri.style = material.color;
            tri.overlay = material.wireframe ? 0 : 1 - shade;
        }
        this.#triangles[index] = tri;
        this.#triangleCount = index + 1;
    }

    /**
     * Returns the cached diffuse tone ramp for `color`, resolving any CSS color through the context
     * (`fillStyle` normalizes named, `hsl()`, and hex colors to `"#rrggbb"` / `"rgba(...)"`).
     */
    #shadeRampFor(color: string): { tones: string[]; opaque: boolean } | null {
        const cached = this.#shadeRamps.get(color);
        if (cached !== undefined) return cached;

        const ctx = this.#ctx;
        if (!ctx) return null;
        const previous = ctx.fillStyle;
        ctx.fillStyle = "#000000";
        ctx.fillStyle = color;
        const rgba =
            typeof ctx.fillStyle === "string" ? parseCanvasColor(ctx.fillStyle) : undefined;
        ctx.fillStyle = previous;

        let ramp: { tones: string[]; opaque: boolean } | null = null;
        if (rgba) {
            const [r, g, b, a] = rgba;
            const tones: string[] = new Array(SHADE_LEVELS + 1);
            for (let level = 0; level <= SHADE_LEVELS; level++) {
                const k = level / SHADE_LEVELS;
                const rgb = `${Math.round(r * k)}, ${Math.round(g * k)}, ${Math.round(b * k)}`;
                tones[level] = a < 1 ? `rgba(${rgb}, ${a})` : `rgb(${rgb})`;
            }
            ramp = { tones, opaque: a >= 1 };
        }
        this.#shadeRamps.set(color, ramp);
        return ramp;
    }

    /**
     * Rasterizes every triangle queued since `beginFrame()` back-to-front, then restores the viewport clip.
     *
     * @deprecated Since 0.3: use `endPass()`.
     */
    public endFrame(): void {
        if (!this.#ctx) return;
        this.#flushTriangles(this.#ctx);
        this.#ctx.restore();
        this.#stats.triangles = this.#trianglesRendered;
    }

    /**
     * Number of triangles rasterized by the last ended pass (after back-face culling).
     *
     * @deprecated Since 0.3: read `stats.triangles`.
     */
    public get trianglesRendered(): number {
        return this.#trianglesRendered;
    }

    /**
     * Depth-sorts the queued triangles of the pass and rasterizes them. Consecutive triangles sharing a style,
     * opacity, and mode go into one path with a single `fill()` / `stroke()`, so draw order is unchanged.
     */
    #flushTriangles(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D): void {
        const triangles = this.#triangles;
        const count = this.#triangleCount;
        this.#trianglesRendered = count;
        if (count === 0) return;

        // Painter's Algorithm over the whole pass: sort back-to-front (largest depth first). Stable, like
        // Array.prototype.sort, so equal depths keep their submission order
        sortInPlace(triangles, count, compareTriangleDepth, this.#sortScratch);

        let open = false;
        let style = "";
        let alpha = -1;
        let wire = false;
        let runLength = 0;
        for (let i = 0; i < count; i++) {
            const tri = triangles[i];

            if (tri.overlay > 0) {
                // Fallback lighting: darken the base color by `overlay` without parsing CSS colors
                if (open) {
                    if (wire) ctx.stroke();
                    else ctx.fill();
                    open = false;
                }
                ctx.globalAlpha = tri.alpha;
                ctx.beginPath();
                ctx.moveTo(tri.x0, tri.y0);
                ctx.lineTo(tri.x1, tri.y1);
                ctx.lineTo(tri.x2, tri.y2);
                ctx.closePath();
                ctx.fillStyle = tri.style;
                ctx.fill();
                ctx.fillStyle = `rgba(0, 0, 0, ${tri.overlay.toFixed(3)})`;
                ctx.fill();
                continue;
            }

            if (
                !open ||
                tri.style !== style ||
                tri.alpha !== alpha ||
                tri.wire !== wire ||
                (wire && runLength >= MAX_WIRE_RUN)
            ) {
                if (open) {
                    if (wire) ctx.stroke();
                    else ctx.fill();
                }
                style = tri.style;
                alpha = tri.alpha;
                wire = tri.wire;
                ctx.globalAlpha = alpha;
                if (wire) ctx.strokeStyle = style;
                else ctx.fillStyle = style;
                ctx.beginPath();
                open = true;
                runLength = 0;
            }
            runLength++;
            ctx.moveTo(tri.x0, tri.y0);
            ctx.lineTo(tri.x1, tri.y1);
            ctx.lineTo(tri.x2, tri.y2);
            ctx.closePath();
        }
        if (open) {
            if (wire) ctx.stroke();
            else ctx.fill();
        }
        this.#triangleCount = 0;
    }

    /**
     * Releases references to the canvas surface and 2D context.
     */
    public dispose(): void {
        this.#ctx = null;
        this.#surface = undefined;
    }
}
