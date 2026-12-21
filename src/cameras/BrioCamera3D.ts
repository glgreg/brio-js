import { BrioViewport, type ViewportRect } from "../core/BrioViewport";
import { BrioVec3, Mat4, Matrix4, Vec3, Vector3 } from "../math/index";
import { ScratchVec3 } from "../math/scratch";
import type { BrioObject3D } from "../objects/BrioObject3D";

/**
 * 3D projection mode supported by `BrioCamera3D`.
 */
export type CameraProjection3D = "perspective" | "orthographic";

/**
 * Half-line in 3D world space (`origin + t * direction`, `t >= 0`), returned by `BrioCamera3D.screenToRay()`.
 */
export interface BrioRay3D {
    /** Start point on the camera near plane. */
    origin: Vec3;
    /** Unit direction pointing away from the camera. */
    direction: Vec3;
}

/**
 * Tone mapping operator applied to the lit (linear, unbounded) color before display:
 * - `"none"`: values above 1 clip (the default, like BrioJS 0.2);
 * - `"reinhard"`: simple and soft;
 * - `"aces"`: filmic, contrasty (ACES fitted curve);
 * - `"agx"`: filmic with natural saturation of very bright colors;
 * - `"neutral"`: Khronos PBR Neutral, keeps base colors close to their sRGB values.
 */
export type ToneMappingMode = "none" | "reinhard" | "aces" | "agx" | "neutral";

/**
 * Distance fog of a `BrioCamera3D`: surfaces blend into `color` as they get farther from the camera.
 * - `"linear"`: from no fog at `near` to full fog at `far`;
 * - `"exponential"`: `1 - e^(-density * distance)`;
 * - `"exponential2"`: `1 - e^(-(density * distance)^2)`, clear near the camera and thick far away.
 */
export interface BrioFog {
    /** Falloff curve of the fog with distance (see the modes above). */
    mode: "linear" | "exponential" | "exponential2";
    /** Fog color (defaults to the camera `clearColor`, or `"#c8d2dc"`). */
    color?: string;
    /** Start distance of `"linear"` fog (defaults to `10`). */
    near?: number;
    /** End distance of `"linear"` fog (defaults to `50`). */
    far?: number;
    /** Density of exponential fog (defaults to `0.04`). */
    density?: number;
}

/**
 * A view of a `BrioCamera3D` whose matrices come from outside the camera: one eye of a headset (`@brio-js/xr`), a
 * custom projection rig, a mirror. The arrays are read when the view is rendered, so a provider updates them in place
 * every frame.
 */
export interface BrioCameraView {
    /** World-to-view matrix, column-major (16 numbers): the inverse of the eye's world transform. */
    readonly viewMatrix: ArrayLike<number>;
    /** Projection matrix, column-major, with OpenGL clip space (`z` in `[-w, w]`), as WebXR gives it. */
    readonly projectionMatrix: ArrayLike<number>;
    /** Region of the render target this view draws into, normalized `[0, 1]` with the origin at the top-left. */
    readonly viewport: ViewportRect;
}

/** Options of `BrioCamera3D.follow`. */
export interface BrioCameraFollow3DOptions {
    /** Camera position relative to the target's world position (defaults to `{ x: 0, y: 3, z: 8 }`). */
    offset?: Vec3;
    /**
     * Point looked at, relative to the target's world position (defaults to `{ x: 0, y: 0, z: 0 }`); `null` leaves
     * `camera.target` alone, so the camera keeps its own aim.
     */
    lookOffset?: Vec3 | null;
    /**
     * Fraction of the remaining distance covered per 60 Hz frame, the same at any frame rate (defaults to `1`:
     * no smoothing).
     */
    lerp?: number;
}

/**
 * Configuration options for creating a `BrioCamera3D`.
 */
export interface BrioCamera3DOptions {
    /** Projection mode (`"perspective"` or `"orthographic"`, defaults to `"perspective"`). */
    projection?: CameraProjection3D;
    /** Initial camera position in 3D world space (defaults to `{ x: 0, y: 0, z: 10 }`). */
    position?: Vec3;
    /** Initial target point the camera looks at (defaults to `{ x: 0, y: 0, z: 0 }`). */
    target?: Vec3;
    /** Up direction vector (defaults to `{ x: 0, y: 1, z: 0 }`). */
    up?: Vec3;
    /** Vertical field of view in radians for `"perspective"` mode (defaults to `Math.PI / 3`, i.e. 60 degrees). */
    fov?: number;
    /** Viewport aspect ratio `width / height` (defaults to `640 / 480`). */
    aspect?: number;
    /** Near clipping plane distance (defaults to `0.1`; raised to at least `1e-4`). */
    near?: number;
    /** Far clipping plane distance (defaults to `1000`; raised to at least `near + 1`). */
    far?: number;
    /** Half-height in world units for `"orthographic"` projection (defaults to `10`; raised to at least `0.01`). */
    orthoSize?: number;
    /** Normalized screen `BrioViewport` (defaults to full-screen). */
    viewport?: BrioViewport;
    /** Optional CSS color used to clear the viewport before the 3D pass (transparent clear when omitted). */
    clearColor?: string;
    /** Tone mapping operator of this camera's passes (defaults to `"none"`). */
    toneMapping?: ToneMappingMode;
    /** Exposure multiplier applied before tone mapping (defaults to `1`; negative values become `0`). */
    exposure?: number;
    /** Distance fog of this camera's passes (none by default). */
    fog?: BrioFog;
}

/**
 * Perspective and orthographic 3D observer (`BrioCamera3D`) that computes `viewMatrix`, `projectionMatrix`,
 * and `viewProjectionMatrix` (`Mat4`) for a target `BrioViewport`, provides 3D sphere frustum culling, and
 * converts screen pixels into world rays (`screenToRay`) for picking.
 *
 * @example
 * ```ts
 * const cam3D = new BrioCamera3D("cam_3d", {
 *     position: { x: 0, y: 5, z: 15 },
 *     target: { x: 0, y: 0, z: 0 },
 *     fov: Math.PI / 3,
 *     aspect: 16 / 9,
 * });
 * const vpMatrix = cam3D.viewProjectionMatrix;
 * ```
 */
export class BrioCamera3D {
    readonly #name: string;
    #projection: CameraProjection3D;
    readonly #position: BrioVec3;
    readonly #target: BrioVec3;
    readonly #up: BrioVec3;

    #fov: number = 0;
    #aspect: number = 0;
    #near: number = 0;
    #far: number = 0;
    #orthoSize: number = 0;
    #viewport: BrioViewport;

    /** Optional CSS color used by `BrioGame` to clear this camera's viewport before rendering (transparent when `undefined`). */
    public clearColor?: string;
    /**
     * Tone mapping operator of this camera's passes. Lighting runs in linear light and can exceed 1 (bright lights,
     * emissive surfaces); a filmic operator compresses those values instead of clipping them to white.
     *
     * @default "none"
     * @example
     * ```ts
     * camera.toneMapping = "aces";
     * camera.exposure = 1.2;
     * ```
     */
    public toneMapping: ToneMappingMode;
    /**
     * Exposure multiplier applied before tone mapping.
     *
     * @default 1
     */
    public exposure: number;
    /**
     * Distance fog of this camera's passes (`undefined` for none). Match `color` with `clearColor` so distant
     * objects melt into the background.
     *
     * @example
     * ```ts
     * camera.clearColor = "#1b2330";
     * camera.fog = { mode: "exponential2", color: "#1b2330", density: 0.05 };
     * ```
     */
    public fog?: BrioFog;

    readonly #viewMatrix: Mat4 = Matrix4.create();
    readonly #projectionMatrix: Mat4 = Matrix4.create();
    readonly #viewProjectionMatrix: Mat4 = Matrix4.create();
    readonly #inverseViewProjection: Mat4 = Matrix4.create();
    /** Scratch points of `ndcToRay`, so a ray written into `out` does not allocate. */
    readonly #ndcScratch: Vec3 = { x: 0, y: 0, z: 0 };
    readonly #farScratch: Vec3 = { x: 0, y: 0, z: 0 };
    #viewDirty: boolean = true;
    #projDirty: boolean = true;
    /** Whether the view or the projection changed since `viewProjectionMatrix` was last multiplied. */
    #viewProjDirty: boolean = true;
    /** Six normalized frustum planes `(a, b, c, d)` in world space: left, right, bottom, top, near, far. */
    readonly #frustumPlanes: Float64Array = new Float64Array(24);
    #planesDirty: boolean = true;
    /** Whether the matrices hold a view from `views` (set by `useView()`), not the ones built from the fields. */
    #viewActive: boolean = false;
    /** Eye position of the active view, from the inverse of its view matrix. */
    readonly #viewEye: Vec3 = { x: 0, y: 0, z: 0 };
    readonly #viewInverse: Mat4 = Matrix4.create();

    /**
     * Views whose matrices come from outside the camera (see `BrioCameraView`). Empty by default: the camera renders
     * one pass in `viewport` with the matrices built from `position`, `target`, `up` and the projection fields. With
     * views, it renders one pass per view instead, each into the view's viewport with the view's matrices, and frustum
     * culling and lighting use the view. `@brio-js/xr` fills it with the eyes of the headset during a session.
     */
    public readonly views: BrioCameraView[] = [];

    /**
     * Random source of `shake` (`Math.random` when unset). `BrioGame.addCamera()` and the active scene assign
     * `game.random`, so shakes are reproducible with a fixed seed.
     */
    public random?: { next(): number };
    #followTarget: BrioObject3D | undefined;
    readonly #followOffset = new ScratchVec3();
    readonly #followLook = new ScratchVec3();
    #followLooks: boolean = true;
    #followLerp: number = 1;
    #shakeIntensity: number = 0;
    #shakeDuration: number = 0;
    #shakeElapsed: number = 0;
    /** Current shake displacement, added to the eye and the target when the view matrix is built. */
    readonly #shakeOffset = new ScratchVec3();
    readonly #shakenEye = new ScratchVec3();
    readonly #shakenTarget = new ScratchVec3();

    /**
     * Creates a new `BrioCamera3D` instance.
     *
     * @param name Unique camera identifier
     * @param options Optional 3D camera settings
     */
    constructor(name: string, options: BrioCamera3DOptions = {}) {
        this.#name = name;
        this.#projection = options.projection ?? "perspective";

        const p = options.position ?? { x: 0, y: 0, z: 10 };
        const t = options.target ?? { x: 0, y: 0, z: 0 };
        const u = options.up ?? { x: 0, y: 1, z: 0 };

        this.#position = new BrioVec3(p.x, p.y, p.z, () => {
            this.#viewDirty = true;
            this.#planesDirty = true;
            this.#viewProjDirty = true;
        });
        this.#target = new BrioVec3(t.x, t.y, t.z, () => {
            this.#viewDirty = true;
            this.#planesDirty = true;
            this.#viewProjDirty = true;
        });
        this.#up = new BrioVec3(u.x, u.y, u.z, () => {
            this.#viewDirty = true;
            this.#planesDirty = true;
            this.#viewProjDirty = true;
        });

        this.#fov = options.fov ?? Math.PI / 3;
        this.#aspect = options.aspect ?? 640 / 480;
        this.#near = Math.max(1e-4, options.near ?? 0.1);
        this.#far = Math.max(this.#near + 1, options.far ?? 1000);
        this.#orthoSize = Math.max(0.01, options.orthoSize ?? 10);
        this.#viewport = options.viewport ?? new BrioViewport(0, 0, 1, 1);
        this.clearColor = options.clearColor;
        this.toneMapping = options.toneMapping ?? "none";
        this.exposure = Math.max(0, options.exposure ?? 1);
        this.fog = options.fog;
    }

    /** Unique camera identifier. */
    public get name(): string {
        return this.#name;
    }

    /** Projection mode (`"perspective"` or `"orthographic"`). */
    public get projection(): CameraProjection3D {
        return this.#projection;
    }
    public set projection(value: CameraProjection3D) {
        this.#projection = value;
        this.#projDirty = true;
        this.#planesDirty = true;
        this.#viewProjDirty = true;
    }

    /**
     * Camera world position `{ x, y, z }`. The returned vector is live: writing its components (or assigning a new
     * value) marks the view matrix for recomputation.
     */
    public get position(): Vec3 {
        return this.#position;
    }
    public set position(value: Vec3) {
        this.#position.set(value.x, value.y, value.z);
    }

    /** World target point `{ x, y, z }` the camera looks toward (live vector, like `position`). */
    public get target(): Vec3 {
        return this.#target;
    }
    public set target(value: Vec3) {
        this.#target.set(value.x, value.y, value.z);
    }

    /** Camera up vector `{ x, y, z }` (live vector, like `position`). */
    public get up(): Vec3 {
        return this.#up;
    }
    public set up(value: Vec3) {
        this.#up.set(value.x, value.y, value.z);
    }

    /** Vertical field of view in radians (used in `"perspective"` mode). */
    public get fov(): number {
        return this.#fov;
    }
    public set fov(value: number) {
        this.#fov = value;
        this.#projDirty = true;
        this.#planesDirty = true;
        this.#viewProjDirty = true;
    }

    /** Viewport aspect ratio (`width / height`); assigned values are raised to at least `1e-4`. */
    public get aspect(): number {
        return this.#aspect;
    }
    public set aspect(value: number) {
        this.#aspect = Math.max(1e-4, value);
        this.#projDirty = true;
        this.#planesDirty = true;
        this.#viewProjDirty = true;
    }

    /** Near clipping plane distance; assigned values are raised to at least `1e-4`. */
    public get near(): number {
        return this.#near;
    }
    public set near(value: number) {
        this.#near = Math.max(1e-4, value);
        this.#projDirty = true;
        this.#planesDirty = true;
        this.#viewProjDirty = true;
    }

    /** Far clipping plane distance; assigned values are raised to at least `near + 1e-3`. */
    public get far(): number {
        return this.#far;
    }
    public set far(value: number) {
        this.#far = Math.max(this.#near + 1e-3, value);
        this.#projDirty = true;
        this.#planesDirty = true;
        this.#viewProjDirty = true;
    }

    /**
     * Half-height in world units for `"orthographic"` projection; assigned values are raised to at least `1e-3`.
     */
    public get orthoSize(): number {
        return this.#orthoSize;
    }
    public set orthoSize(value: number) {
        this.#orthoSize = Math.max(1e-3, value);
        this.#projDirty = true;
        this.#planesDirty = true;
        this.#viewProjDirty = true;
    }

    /** Normalized screen `BrioViewport` assigned to this camera. */
    public get viewport(): BrioViewport {
        return this.#viewport;
    }
    public set viewport(value: BrioViewport) {
        this.#viewport = value;
    }

    /**
     * Points the camera toward `targetPos` in 3D world space.
     *
     * @param targetPos Target 3D coordinates `{ x, y, z }`
     * @example
     * ```ts
     * camera3D.lookAt(player3D.transform.position);
     * ```
     */
    public lookAt(targetPos: Vec3): void {
        this.#target.set(targetPos.x, targetPos.y, targetPos.z);
    }

    /** Object followed by the camera (see `follow`), if any. */
    public get followTarget(): BrioObject3D | undefined {
        return this.#followTarget;
    }

    /**
     * Makes the camera follow `target` from `offset`, looking at it (or at `lookOffset` from it), on each `update`.
     * The game updates its cameras and the active scene's after the update callbacks, so the camera ends each frame
     * where the target was drawn. Following overrides `position` (and `target`, unless `lookOffset` is `null`);
     * do not combine it with orbit or first-person controls on the same camera.
     *
     * @param target Object to follow, or `undefined` to stop following
     * @param options Offset, look offset and smoothing
     * @example
     * ```ts
     * camera.follow(player, { offset: { x: 0, y: 4, z: 10 }, lookOffset: { x: 0, y: 1, z: 0 }, lerp: 0.1 });
     * ```
     */
    public follow(target: BrioObject3D | undefined, options: BrioCameraFollow3DOptions = {}): void {
        this.#followTarget = target;
        const offset = options.offset ?? { x: 0, y: 3, z: 8 };
        this.#followOffset.x = offset.x;
        this.#followOffset.y = offset.y;
        this.#followOffset.z = offset.z;
        const look = options.lookOffset === undefined ? { x: 0, y: 0, z: 0 } : options.lookOffset;
        this.#followLooks = look !== null;
        this.#followLook.x = look?.x ?? 0;
        this.#followLook.y = look?.y ?? 0;
        this.#followLook.z = look?.z ?? 0;
        this.#followLerp = Math.min(Math.max(options.lerp ?? 1, 0.001), 1);
    }

    /**
     * Starts a decaying shake of `intensity` world units for `durationSeconds`: the view moves by a random offset
     * (from `random`) on each `update`, shrinking to nothing. `position` and `target` are not changed.
     *
     * @param intensity Largest displacement on each axis, in world units
     * @param durationSeconds How long the shake lasts
     * @example
     * ```ts
     * camera.shake(0.3, 0.4);
     * ```
     */
    public shake(intensity: number, durationSeconds: number): void {
        this.#shakeIntensity = Math.max(0, intensity);
        this.#shakeDuration = Math.max(0, durationSeconds);
        this.#shakeElapsed = 0;
    }

    /**
     * Advances following and shake by `dt` seconds. The game calls it for its cameras and the active scene's each
     * frame; call it yourself for a camera you drive outside them.
     *
     * @param dt Elapsed time in seconds
     */
    public update(dt: number): void {
        const target = this.#followTarget;
        if (target) {
            const world = target.transform.worldMatrix;
            const t =
                this.#followLerp >= 1
                    ? 1
                    : 1 - Math.pow(1 - this.#followLerp, Math.max(0, dt) * 60);
            const position = this.#position;
            const offset = this.#followOffset;
            position.set(
                position.x + (world[12] + offset.x - position.x) * t,
                position.y + (world[13] + offset.y - position.y) * t,
                position.z + (world[14] + offset.z - position.z) * t,
            );
            if (this.#followLooks) {
                const aim = this.#target;
                const look = this.#followLook;
                aim.set(
                    aim.x + (world[12] + look.x - aim.x) * t,
                    aim.y + (world[13] + look.y - aim.y) * t,
                    aim.z + (world[14] + look.z - aim.z) * t,
                );
            }
        }

        const shake = this.#shakeOffset;
        if (this.#shakeDuration > 0) {
            this.#shakeElapsed += dt;
            if (this.#shakeElapsed >= this.#shakeDuration) {
                this.#shakeDuration = 0;
                shake.x = 0;
                shake.y = 0;
                shake.z = 0;
            } else {
                const magnitude =
                    this.#shakeIntensity * (1 - this.#shakeElapsed / this.#shakeDuration);
                const random = this.random;
                shake.x = ((random ? random.next() : Math.random()) * 2 - 1) * magnitude;
                shake.y = ((random ? random.next() : Math.random()) * 2 - 1) * magnitude;
                shake.z = ((random ? random.next() : Math.random()) * 2 - 1) * magnitude;
            }
            this.#viewDirty = true;
            this.#planesDirty = true;
            this.#viewProjDirty = true;
        }
    }

    /**
     * Makes the matrices of this camera those of `view` (the compositor calls it before rendering each entry of
     * `views`), or, with `undefined`, returns to the matrices built from the camera fields.
     *
     * @internal
     * @param view View to render, or `undefined`
     */
    public useView(view: BrioCameraView | undefined): void {
        if (!view) {
            if (!this.#viewActive) return;
            this.#viewActive = false;
            this.#viewDirty = true;
            this.#projDirty = true;
            this.#viewProjDirty = true;
            this.#planesDirty = true;
            return;
        }
        this.#viewMatrix.set(view.viewMatrix);
        this.#projectionMatrix.set(view.projectionMatrix);
        Matrix4.multiply(this.#viewProjectionMatrix, this.#projectionMatrix, this.#viewMatrix);
        const inverse = Matrix4.invert(this.#viewInverse, this.#viewMatrix);
        this.#viewEye.x = inverse[12];
        this.#viewEye.y = inverse[13];
        this.#viewEye.z = inverse[14];
        this.#viewDirty = false;
        this.#projDirty = false;
        this.#viewProjDirty = false;
        this.#planesDirty = true;
        this.#viewActive = true;
    }

    /**
     * Position the current pass is seen from: the eye of the view being rendered (see `views`), otherwise `position`.
     * Specular highlights and fog distances are computed from it.
     */
    public get eyePosition(): Vec3 {
        return this.#viewActive ? this.#viewEye : this.#position;
    }

    /**
     * Lazily computed 4x4 View Matrix (`Mat4`).
     */
    public get viewMatrix(): Mat4 {
        if (this.#viewDirty) {
            const shake = this.#shakeOffset;
            if (shake.x === 0 && shake.y === 0 && shake.z === 0) {
                Matrix4.lookAt(this.#viewMatrix, this.#position, this.#target, this.#up);
            } else {
                // The shake moves the eye and the target together, so the view translates without turning
                const eye = this.#shakenEye;
                const target = this.#shakenTarget;
                eye.x = this.#position.x + shake.x;
                eye.y = this.#position.y + shake.y;
                eye.z = this.#position.z + shake.z;
                target.x = this.#target.x + shake.x;
                target.y = this.#target.y + shake.y;
                target.z = this.#target.z + shake.z;
                Matrix4.lookAt(this.#viewMatrix, eye, target, this.#up);
            }
            this.#viewDirty = false;
        }
        return this.#viewMatrix;
    }

    /**
     * Lazily computed 4x4 Projection Matrix (`Mat4`).
     */
    public get projectionMatrix(): Mat4 {
        if (this.#projDirty) {
            if (this.#projection === "perspective") {
                Matrix4.perspective(
                    this.#projectionMatrix,
                    this.#fov,
                    this.#aspect,
                    this.#near,
                    this.#far,
                );
            } else {
                const halfH = this.#orthoSize;
                const halfW = halfH * this.#aspect;
                Matrix4.orthographic(
                    this.#projectionMatrix,
                    -halfW,
                    halfW,
                    -halfH,
                    halfH,
                    this.#near,
                    this.#far,
                );
            }
            this.#projDirty = false;
        }
        return this.#projectionMatrix;
    }

    /**
     * Computes and returns the combined 4x4 `projectionMatrix * viewMatrix` (`Mat4`).
     */
    public get viewProjectionMatrix(): Mat4 {
        // Read every frame (and by every frustum test): multiply only after the view or projection changed
        if (this.#viewProjDirty || this.#viewDirty || this.#projDirty) {
            const v = this.viewMatrix;
            const p = this.projectionMatrix;
            Matrix4.multiply(this.#viewProjectionMatrix, p, v);
            this.#viewProjDirty = false;
        }
        return this.#viewProjectionMatrix;
    }

    /**
     * Projects a 3D world point into Normalized Device Coordinates (NDC `[-1, 1]`).
     *
     * @param worldPoint 3D point `{ x, y, z }`
     * @returns Projected NDC point `{ x, y, z }`
     * @example
     * ```ts
     * const ndc = camera3D.projectToNDC({ x: 0, y: 0, z: 0 });
     * ```
     */
    public projectToNDC(worldPoint: Vec3): Vec3 {
        const out = Vector3.create();
        return Matrix4.transformPoint(out, worldPoint, this.viewProjectionMatrix);
    }

    /**
     * Builds the world-space ray through a point given in Normalized Device Coordinates of this camera
     * (`x`, `y` in `[-1, 1]`, `+y` up), from the near plane toward the far plane.
     *
     * @param ndcX Horizontal NDC coordinate
     * @param ndcY Vertical NDC coordinate
     * @param out Optional ray to write into instead of allocating one
     * @returns Ray with origin on the near plane and unit direction (`out` when given)
     * @example
     * ```ts
     * const ray = camera3D.ndcToRay(0, 0); // through the viewport center
     * ```
     */
    public ndcToRay(ndcX: number, ndcY: number, out?: BrioRay3D): BrioRay3D {
        const inverse = Matrix4.invert(this.#inverseViewProjection, this.viewProjectionMatrix);
        const ndc = this.#ndcScratch;
        ndc.x = ndcX;
        ndc.y = ndcY;
        ndc.z = -1;
        const near = Matrix4.transformPoint(out ? out.origin : Vector3.create(), ndc, inverse);
        ndc.z = 1;
        const far = Matrix4.transformPoint(this.#farScratch, ndc, inverse);
        const direction = out ? out.direction : Vector3.create();
        direction.x = far.x - near.x;
        direction.y = far.y - near.y;
        direction.z = far.z - near.z;
        Vector3.normalizeSelf(direction);
        return out ?? { origin: near, direction };
    }

    /**
     * Builds the world-space ray under a canvas pixel (e.g. the mouse position), honoring this camera's
     * `viewport` (split-screen, minimaps). Use it for picking, aiming, and placing objects with the mouse.
     *
     * @param screenX Canvas X in pixels (left = `0`)
     * @param screenY Canvas Y in pixels (top = `0`)
     * @param canvasWidth Canvas width in pixels (`game.width`)
     * @param canvasHeight Canvas height in pixels (`game.height`)
     * @param out Optional ray to write into instead of allocating one
     * @returns Ray with origin on the near plane and unit direction (`out` when given)
     * @example
     * ```ts
     * const ray = camera3D.screenToRay(game.mouse.position.x, game.mouse.position.y, game.width, game.height);
     * ```
     */
    public screenToRay(
        screenX: number,
        screenY: number,
        canvasWidth: number,
        canvasHeight: number,
        out?: BrioRay3D,
    ): BrioRay3D {
        const vp = this.#viewport;
        const left = vp.x * canvasWidth;
        const top = vp.y * canvasHeight;
        const width = Math.max(1e-6, vp.width * canvasWidth);
        const height = Math.max(1e-6, vp.height * canvasHeight);
        const ndcX = ((screenX - left) / width) * 2 - 1;
        const ndcY = 1 - ((screenY - top) / height) * 2;
        return this.ndcToRay(ndcX, ndcY, out);
    }

    /**
     * Tests a world-space bounding sphere against the six planes of the view frustum (left, right, bottom, top,
     * near, far), for both projection modes. The test is conservative: a sphere near a frustum corner may be
     * reported as visible although it lies just outside, but a sphere reported as outside is never visible.
     * The planes are cached and rebuilt only after the camera or its projection changes, so the call does
     * not allocate and is cheap enough for per-object culling.
     *
     * @param center World-space sphere center `{ x, y, z }`
     * @param radius Sphere radius in world units (negative values are treated as `0`)
     * @returns `true` if the sphere intersects or lies inside the view frustum
     * @example
     * ```ts
     * if (camera3D.isSphereInFrustum(meshObj.transform.position, 2.0)) { ... }
     * ```
     */
    public isSphereInFrustum(center: Vec3, radius: number): boolean {
        const planes = this.frustumPlanes;
        const r = radius > 0 ? radius : 0;
        for (let i = 0; i < 24; i += 4) {
            const distance =
                planes[i] * center.x +
                planes[i + 1] * center.y +
                planes[i + 2] * center.z +
                planes[i + 3];
            if (distance < -r) return false;
        }
        return true;
    }

    /**
     * The six frustum planes `(a, b, c, d)`, normalized so `a * x + b * y + c * z + d` is the signed distance in world
     * units (inside is positive), updated after the camera moved. Read by the compositor's cell culling, which tests
     * many spheres without passing their radii as arguments.
     *
     * @internal
     */
    public get frustumPlanes(): Float64Array {
        if (this.#planesDirty) this.#updateFrustumPlanes();
        return this.#frustumPlanes;
    }

    /**
     * Extracts the frustum planes from the view-projection matrix (Gribb/Hartmann, OpenGL clip space with
     * `z` in `[-w, w]`) and normalizes them so plane distances are in world units.
     */
    #updateFrustumPlanes(): void {
        const m = this.viewProjectionMatrix;
        const planes = this.#frustumPlanes;
        // Column-major: row i of the matrix is (m[i], m[4 + i], m[8 + i], m[12 + i])
        for (let p = 0; p < 6; p++) {
            const row = p >> 1;
            const sign = (p & 1) === 0 ? 1 : -1;
            const a = m[3] + sign * m[row];
            const b = m[7] + sign * m[4 + row];
            const c = m[11] + sign * m[8 + row];
            const d = m[15] + sign * m[12 + row];
            // Not Math.hypot: its arguments are boxed, three allocations per plane whenever the camera moves
            const length = Math.sqrt(a * a + b * b + c * c) || 1;
            const o = p * 4;
            planes[o] = a / length;
            planes[o + 1] = b / length;
            planes[o + 2] = c / length;
            planes[o + 3] = d / length;
        }
        this.#planesDirty = false;
    }
}
