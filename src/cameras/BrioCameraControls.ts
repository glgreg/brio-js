import type { BrioMouse, MouseButton } from "../input/BrioMouse";
import type { Vec3 } from "../math/vec3";
import { ScratchVec3 } from "../math/scratch";
import type { BrioObject3D } from "../objects/BrioObject3D";
import { Caster } from "../physics/BrioPhysics";
import type { BrioPhysics, BrioQueryOptions, BrioRaycastHit3D } from "../physics/BrioPhysics";
import type { BrioCamera3D } from "./BrioCamera3D";

// #region --> TYPES-INTERFACES

/** Options of `BrioOrbitControls`. */
export interface BrioOrbitControlsOptions {
    /** Radians turned per pixel of drag (defaults to `0.005`). */
    rotateSpeed?: number;
    /** Zoom per unit of `mouse.wheelDelta`: the distance is multiplied by `exp(wheelDelta * zoomSpeed)` (defaults to `0.001`). */
    zoomSpeed?: number;
    /** World units panned per pixel of drag, per unit of distance (defaults to `0.002`). */
    panSpeed?: number;
    /** Closest distance to the target (defaults to `0.5`). */
    minDistance?: number;
    /** Farthest distance from the target (defaults to `Infinity`). */
    maxDistance?: number;
    /** Lowest pitch in radians, below the target's horizon when negative (defaults to `-1.5`). */
    minPitch?: number;
    /** Highest pitch in radians (defaults to `1.5`). */
    maxPitch?: number;
    /**
     * Inertia: the fraction of the remaining rotation, zoom and pan applied per 60 Hz frame, the same at any frame
     * rate (defaults to `1`: everything applies at once). Lower values glide.
     */
    smoothing?: number;
    /** Button that rotates while dragged (defaults to `"left"`; `null` turns mouse rotation off). */
    rotateButton?: MouseButton | null;
    /** Button that pans while dragged (defaults to `"right"`; `null` turns panning off). */
    panButton?: MouseButton | null;
}

/** Options of `BrioFirstPersonControls`. */
export interface BrioFirstPersonControlsOptions {
    /** Radians turned per pixel of mouse movement (defaults to `0.002`). */
    sensitivity?: number;
    /** Lowest pitch in radians (defaults to `-1.55`, almost straight down). */
    minPitch?: number;
    /** Highest pitch in radians (defaults to `1.55`). */
    maxPitch?: number;
    /** Whether the mouse turns the view only while the pointer is locked (defaults to `true`). */
    requireLock?: boolean;
    /** Object the camera rides, such as the player (the camera keeps its own position when omitted). */
    object?: BrioObject3D;
    /** Eye position relative to `object`'s world position (defaults to `{ x: 0, y: 1.6, z: 0 }`). */
    eyeOffset?: Vec3;
}

/** Options of `BrioThirdPersonControls`. */
export interface BrioThirdPersonControlsOptions {
    /** Arm length: the camera's distance from the pivot when nothing is in the way (defaults to `5`). */
    distance?: number;
    /** Shortest arm the wheel sets (defaults to `1.5`). */
    minDistance?: number;
    /** Longest arm the wheel sets (defaults to `12`). */
    maxDistance?: number;
    /** Zoom per unit of `mouse.wheelDelta`, as in `BrioOrbitControls` (defaults to `0.001`; `0` turns it off). */
    zoomSpeed?: number;
    /** Pivot relative to the target's world position, such as its head (defaults to `{ x: 0, y: 1.5, z: 0 }`). */
    pivotOffset?: Vec3;
    /** Radians turned per pixel of mouse movement (defaults to `0.004`). */
    sensitivity?: number;
    /** Initial yaw in radians: `0` puts the camera on the pivot's `+z` side (defaults to `0`). */
    yaw?: number;
    /** Initial pitch in radians, above the pivot when positive (defaults to `0.3`). */
    pitch?: number;
    /** Lowest pitch in radians (defaults to `-0.8`). */
    minPitch?: number;
    /** Highest pitch in radians (defaults to `1.3`). */
    maxPitch?: number;
    /**
     * Button that turns the view while dragged (defaults to `"right"`; `null` for none). A locked pointer turns it
     * without a button.
     */
    dragButton?: MouseButton | null;
    /**
     * Queries that keep the camera in front of walls (`game.physics`): the arm is a sphere cast from the pivot, and
     * shortens at once to what it hits. Without them the arm never shortens.
     */
    physics?: BrioPhysics;
    /** Radius of the arm's sphere cast (defaults to `0.2`). */
    probeRadius?: number;
    /** Collision groups the arm collides with (defaults to every group). */
    groups?: number;
    /**
     * Fraction of the way back to the full arm covered per 60 Hz frame once the obstacle is gone (defaults to `0.1`),
     * so the camera does not jump back.
     */
    returnSmoothing?: number;
}

// #endregion --> TYPES-INTERFACES

/** Frame-rate independent fraction: `fraction` per 60 Hz frame raised to the frames in `dt`. */
function perFrame(fraction: number, dt: number): number {
    return fraction >= 1 ? 1 : 1 - Math.pow(1 - fraction, Math.max(0, dt) * 60);
}

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

/** Writes the unit direction of `(yaw, pitch)` into `out`: yaw `0` points to `+z`, positive pitch points up. */
function direction(out: ScratchVec3, yaw: number, pitch: number): ScratchVec3 {
    const c = Math.cos(pitch);
    out.x = Math.sin(yaw) * c;
    out.y = Math.sin(pitch);
    out.z = Math.cos(yaw) * c;
    return out;
}

/**
 * Orbits a `BrioCamera3D` around its `target` with the mouse: drag to turn, wheel to zoom, right-drag to pan, with
 * optional inertia (`smoothing`). Call `update(dt)` once per frame, in `game.update`; the controls read the mouse of
 * that frame and write `camera.position` and `camera.target`. Games can turn, zoom and pan from code too (`rotate`,
 * `zoom`, `pan`), for keys or touch. The world up is `+y`.
 *
 * @example
 * ```ts
 * const orbit = new BrioOrbitControls(camera, game.mouse, { minDistance: 4, maxDistance: 30 });
 * game.update((updater, dt) => {
 *     if (game.keyboard.isDown("ArrowLeft")) orbit.rotate(-1.5 * dt, 0);
 *     orbit.update(dt);
 * });
 * ```
 */
export class BrioOrbitControls {
    /** Whether `update` reads the mouse (code calls to `rotate`, `zoom` and `pan` apply either way). */
    public enabled: boolean = true;
    public readonly camera: BrioCamera3D;
    readonly #mouse: BrioMouse | undefined;
    readonly #rotateSpeed: number;
    readonly #zoomSpeed: number;
    readonly #panSpeed: number;
    readonly #minDistance: number;
    readonly #maxDistance: number;
    readonly #minPitch: number;
    readonly #maxPitch: number;
    readonly #smoothing: number;
    readonly #rotateButton: MouseButton | null;
    readonly #panButton: MouseButton | null;

    #yaw: number = 0;
    #pitch: number = 0;
    #distance: number = 1;
    /** Input not applied yet (all of it without smoothing). */
    #pendingYaw: number = 0;
    #pendingPitch: number = 0;
    #pendingZoom: number = 0;
    #pendingPanX: number = 0;
    #pendingPanY: number = 0;
    readonly #offset = new ScratchVec3();

    /**
     * Creates orbit controls that start from the camera's current position and target.
     *
     * @param camera The orbiting camera
     * @param mouse The mouse to read (`game.mouse`), or `undefined` to drive the controls from code only
     * @param options Speeds, limits, inertia and buttons
     */
    constructor(
        camera: BrioCamera3D,
        mouse: BrioMouse | undefined,
        options: BrioOrbitControlsOptions = {},
    ) {
        this.camera = camera;
        this.#mouse = mouse;
        this.#rotateSpeed = options.rotateSpeed ?? 0.005;
        this.#zoomSpeed = options.zoomSpeed ?? 0.001;
        this.#panSpeed = options.panSpeed ?? 0.002;
        this.#minDistance = Math.max(1e-4, options.minDistance ?? 0.5);
        this.#maxDistance = Math.max(this.#minDistance, options.maxDistance ?? Infinity);
        this.#minPitch = options.minPitch ?? -1.5;
        this.#maxPitch = Math.max(this.#minPitch, options.maxPitch ?? 1.5);
        this.#smoothing = clamp(options.smoothing ?? 1, 0.001, 1);
        this.#rotateButton = options.rotateButton === undefined ? "left" : options.rotateButton;
        this.#panButton = options.panButton === undefined ? "right" : options.panButton;
        this.sync();
    }

    /** Horizontal angle in radians around the target; `0` puts the camera on the target's `+z` side. */
    public get yaw(): number {
        return this.#yaw;
    }

    /** Vertical angle in radians; positive above the target. */
    public get pitch(): number {
        return this.#pitch;
    }

    /** Distance from the target. */
    public get distance(): number {
        return this.#distance;
    }

    /**
     * Reads the yaw, pitch and distance back from the camera, after code moved it, and drops pending input.
     */
    public sync(): void {
        const position = this.camera.position;
        const target = this.camera.target;
        const dx = position.x - target.x;
        const dy = position.y - target.y;
        const dz = position.z - target.z;
        const distance = Math.hypot(dx, dy, dz);
        this.#distance = clamp(distance > 0 ? distance : 1, this.#minDistance, this.#maxDistance);
        this.#yaw = Math.atan2(dx, dz);
        this.#pitch = clamp(
            distance > 0 ? Math.asin(clamp(dy / distance, -1, 1)) : 0,
            this.#minPitch,
            this.#maxPitch,
        );
        this.#pendingYaw = 0;
        this.#pendingPitch = 0;
        this.#pendingZoom = 0;
        this.#pendingPanX = 0;
        this.#pendingPanY = 0;
    }

    /**
     * Turns the camera around the target.
     *
     * @param yaw Radians around the vertical axis (positive turns the camera toward `+x` from `+z`)
     * @param pitch Radians up (positive) or down
     */
    public rotate(yaw: number, pitch: number): void {
        this.#pendingYaw += yaw;
        this.#pendingPitch += pitch;
    }

    /**
     * Moves the camera toward the target (`scale < 1`) or away from it (`scale > 1`).
     *
     * @param scale Factor applied to the distance
     */
    public zoom(scale: number): void {
        if (scale > 0) this.#pendingZoom += Math.log(scale);
    }

    /**
     * Moves the target and the camera together in the view plane.
     *
     * @param right World units to the camera's right
     * @param up World units along the camera's up
     */
    public pan(right: number, up: number): void {
        this.#pendingPanX += right;
        this.#pendingPanY += up;
    }

    /**
     * Applies the mouse input of this frame (when `enabled`) and the pending turns, zoom and pan, then places the
     * camera. Call it once per frame.
     *
     * @param dt Elapsed time in seconds
     */
    public update(dt: number): void {
        const mouse = this.#mouse;
        if (this.enabled && mouse) {
            const delta = mouse.delta;
            if (this.#rotateButton !== null && mouse.isDown(this.#rotateButton)) {
                this.rotate(-delta.x * this.#rotateSpeed, delta.y * this.#rotateSpeed);
            } else if (this.#panButton !== null && mouse.isDown(this.#panButton)) {
                const scale = this.#panSpeed * this.#distance;
                this.pan(-delta.x * scale, delta.y * scale);
            }
            if (mouse.wheelDelta !== 0) this.#pendingZoom += mouse.wheelDelta * this.#zoomSpeed;
        }

        const t = perFrame(this.#smoothing, dt);
        const yaw = this.#pendingYaw * t;
        const pitch = this.#pendingPitch * t;
        const zoom = this.#pendingZoom * t;
        const panX = this.#pendingPanX * t;
        const panY = this.#pendingPanY * t;
        this.#pendingYaw -= yaw;
        this.#pendingPitch -= pitch;
        this.#pendingZoom -= zoom;
        this.#pendingPanX -= panX;
        this.#pendingPanY -= panY;
        this.#yaw += yaw;
        this.#pitch = clamp(this.#pitch + pitch, this.#minPitch, this.#maxPitch);
        this.#distance = clamp(
            this.#distance * Math.exp(zoom),
            this.#minDistance,
            this.#maxDistance,
        );

        const target = this.camera.target;
        if (panX !== 0 || panY !== 0) {
            // Camera right is horizontal; camera up is perpendicular to the view direction and to right
            const sinYaw = Math.sin(this.#yaw);
            const cosYaw = Math.cos(this.#yaw);
            const sinPitch = Math.sin(this.#pitch);
            const cosPitch = Math.cos(this.#pitch);
            target.x += cosYaw * panX - sinYaw * sinPitch * panY;
            target.y += cosPitch * panY;
            target.z += -sinYaw * panX - cosYaw * sinPitch * panY;
        }
        const offset = direction(this.#offset, this.#yaw, this.#pitch);
        this.camera.position.x = target.x + offset.x * this.#distance;
        this.camera.position.y = target.y + offset.y * this.#distance;
        this.camera.position.z = target.z + offset.z * this.#distance;
    }
}

/**
 * Mouse-look for a `BrioCamera3D`: moving the mouse turns the view (while the pointer is locked, by default), and the
 * camera can ride an object at eye height. Movement is the game's: read `forward` and `right`, which lie in the
 * horizontal plane, and move the player (or a `BrioCharacterBody3D`). Call `update(dt)` once per frame, in
 * `game.update`, after moving the player.
 *
 * @example
 * ```ts
 * const look = new BrioFirstPersonControls(camera, game.mouse, { object: player });
 * game.mouse.onClick(() => look.lock());
 * game.update((updater, dt) => {
 *     const speed = 4 * dt;
 *     if (game.keyboard.isDown("w")) {
 *         player.transform.position.x += look.forward.x * speed;
 *         player.transform.position.z += look.forward.z * speed;
 *     }
 *     look.update(dt);
 * });
 * ```
 */
export class BrioFirstPersonControls {
    /** Whether `update` reads the mouse. */
    public enabled: boolean = true;
    public readonly camera: BrioCamera3D;
    /** Object the camera rides, if any. */
    public object: BrioObject3D | undefined;
    readonly #mouse: BrioMouse | undefined;
    readonly #sensitivity: number;
    readonly #minPitch: number;
    readonly #maxPitch: number;
    readonly #requireLock: boolean;
    readonly #eyeOffset = new ScratchVec3();
    #yaw: number = 0;
    #pitch: number = 0;
    readonly #forward = new ScratchVec3();
    readonly #right = new ScratchVec3();
    readonly #look = new ScratchVec3();

    /**
     * Creates mouse-look controls that start facing where the camera faces.
     *
     * @param camera The camera to turn
     * @param mouse The mouse to read (`game.mouse`), or `undefined` to turn it from code only
     * @param options Sensitivity, pitch limits, pointer lock and the object to ride
     */
    constructor(
        camera: BrioCamera3D,
        mouse: BrioMouse | undefined,
        options: BrioFirstPersonControlsOptions = {},
    ) {
        this.camera = camera;
        this.#mouse = mouse;
        this.#sensitivity = options.sensitivity ?? 0.002;
        this.#minPitch = options.minPitch ?? -1.55;
        this.#maxPitch = Math.max(this.#minPitch, options.maxPitch ?? 1.55);
        this.#requireLock = options.requireLock ?? true;
        this.object = options.object;
        const eye = options.eyeOffset ?? { x: 0, y: 1.6, z: 0 };
        this.#eyeOffset.x = eye.x;
        this.#eyeOffset.y = eye.y;
        this.#eyeOffset.z = eye.z;
        const position = camera.position;
        const target = camera.target;
        const dx = target.x - position.x;
        const dy = target.y - position.y;
        const dz = target.z - position.z;
        const length = Math.hypot(dx, dy, dz);
        this.#yaw = length > 0 ? Math.atan2(dx, dz) : Math.PI;
        this.#pitch =
            length > 0
                ? clamp(Math.asin(clamp(dy / length, -1, 1)), this.#minPitch, this.#maxPitch)
                : 0;
        this.#updateAxes();
    }

    /** Horizontal angle in radians of the view; `0` looks toward `+z`. */
    public get yaw(): number {
        return this.#yaw;
    }

    /** Vertical angle in radians of the view; positive looks up. */
    public get pitch(): number {
        return this.#pitch;
    }

    /** Unit horizontal direction the view faces, for movement (reused vector). */
    public get forward(): Readonly<Vec3> {
        return this.#forward;
    }

    /** Unit horizontal direction to the view's right, for strafing (reused vector). */
    public get right(): Readonly<Vec3> {
        return this.#right;
    }

    /**
     * Turns the view.
     *
     * @param yaw Radians to the left (positive) or right
     * @param pitch Radians up (positive) or down
     */
    public look(yaw: number, pitch: number): void {
        this.#yaw += yaw;
        this.#pitch = clamp(this.#pitch + pitch, this.#minPitch, this.#maxPitch);
        this.#updateAxes();
    }

    /**
     * Locks the pointer to the mouse's target for mouse-look. Browsers grant the lock only during a user gesture,
     * such as a click handler.
     *
     * @returns The promise of `BrioMouse.requestPointerLock`
     */
    public lock(): Promise<void> {
        if (!this.#mouse) return Promise.reject(new Error("These controls have no mouse to lock."));
        return this.#mouse.requestPointerLock();
    }

    /**
     * Turns the view by this frame's mouse movement (when `enabled`, and locked if `requireLock`), moves the camera
     * to the ridden object's eye, and aims it. Call it once per frame.
     *
     * @param dt Elapsed time in seconds (unused: mouse movement is already per frame)
     */
    public update(dt: number): void {
        void dt;
        const mouse = this.#mouse;
        if (this.enabled && mouse && (!this.#requireLock || mouse.isPointerLocked)) {
            const delta = mouse.delta;
            if (delta.x !== 0 || delta.y !== 0) {
                this.look(-delta.x * this.#sensitivity, -delta.y * this.#sensitivity);
            }
        }
        const position = this.camera.position;
        const object = this.object;
        if (object) {
            const world = object.transform.worldMatrix;
            position.x = world[12] + this.#eyeOffset.x;
            position.y = world[13] + this.#eyeOffset.y;
            position.z = world[14] + this.#eyeOffset.z;
        }
        const look = direction(this.#look, this.#yaw, this.#pitch);
        const target = this.camera.target;
        target.x = position.x + look.x;
        target.y = position.y + look.y;
        target.z = position.z + look.z;
    }

    #updateAxes(): void {
        const forward = this.#forward;
        forward.x = Math.sin(this.#yaw);
        forward.y = 0;
        forward.z = Math.cos(this.#yaw);
        const right = this.#right;
        right.x = -forward.z;
        right.y = 0;
        right.z = forward.x;
    }
}

/**
 * A third-person camera on an arm behind a target: the mouse turns the arm around the target's pivot (while a
 * button is held or the pointer is locked), the wheel changes its length, and with `physics` the arm is a sphere
 * cast that shortens at once when a wall comes between the camera and the target, then grows back smoothly. Call
 * `update(dt)` once per frame, in `game.update`, after moving the target; `forward` and `right` give camera-relative
 * movement directions.
 *
 * @example
 * ```ts
 * const arm = new BrioThirdPersonControls(camera, player, game.mouse, { physics: game.physics, distance: 6 });
 * game.update((updater, dt) => {
 *     body.velocity.x = arm.forward.x * input.y * 5 + arm.right.x * input.x * 5;
 *     body.velocity.z = arm.forward.z * input.y * 5 + arm.right.z * input.x * 5;
 *     arm.update(dt);
 * });
 * ```
 */
export class BrioThirdPersonControls {
    /** Whether `update` reads the mouse. */
    public enabled: boolean = true;
    public readonly camera: BrioCamera3D;
    /** The followed object. */
    public target: BrioObject3D;
    readonly #mouse: BrioMouse | undefined;
    readonly #physics: BrioPhysics | undefined;
    readonly #sensitivity: number;
    readonly #minPitch: number;
    readonly #maxPitch: number;
    readonly #minDistance: number;
    readonly #maxDistance: number;
    readonly #zoomSpeed: number;
    readonly #dragButton: MouseButton | null;
    readonly #returnSmoothing: number;
    readonly #pivotOffset = new ScratchVec3();
    #yaw: number;
    #pitch: number;
    #distance: number;
    /** Current arm length: `#distance`, or less while something is in the way. */
    #arm: number;
    readonly #direction = new ScratchVec3();
    readonly #forward = new ScratchVec3();
    readonly #right = new ScratchVec3();
    readonly #query = new Caster();
    readonly #options: BrioQueryOptions<BrioObject3D>;
    readonly #hit: BrioRaycastHit3D;

    /**
     * Creates a third-person arm behind `target`.
     *
     * @param camera The camera on the arm
     * @param target The followed object
     * @param mouse The mouse to read (`game.mouse`), or `undefined` to turn it from code only
     * @param options Arm length, pivot, angles, sensitivity and the queries that keep the camera out of walls
     */
    constructor(
        camera: BrioCamera3D,
        target: BrioObject3D,
        mouse: BrioMouse | undefined,
        options: BrioThirdPersonControlsOptions = {},
    ) {
        this.camera = camera;
        this.target = target;
        this.#mouse = mouse;
        this.#physics = options.physics;
        this.#sensitivity = options.sensitivity ?? 0.004;
        this.#minPitch = options.minPitch ?? -0.8;
        this.#maxPitch = Math.max(this.#minPitch, options.maxPitch ?? 1.3);
        this.#minDistance = Math.max(1e-3, options.minDistance ?? 1.5);
        this.#maxDistance = Math.max(this.#minDistance, options.maxDistance ?? 12);
        this.#zoomSpeed = options.zoomSpeed ?? 0.001;
        this.#dragButton = options.dragButton === undefined ? "right" : options.dragButton;
        this.#returnSmoothing = clamp(options.returnSmoothing ?? 0.1, 0.001, 1);
        const pivot = options.pivotOffset ?? { x: 0, y: 1.5, z: 0 };
        this.#pivotOffset.x = pivot.x;
        this.#pivotOffset.y = pivot.y;
        this.#pivotOffset.z = pivot.z;
        this.#yaw = options.yaw ?? 0;
        this.#pitch = clamp(options.pitch ?? 0.3, this.#minPitch, this.#maxPitch);
        this.#distance = clamp(options.distance ?? 5, this.#minDistance, this.#maxDistance);
        this.#arm = this.#distance;
        this.#query.radius = Math.max(1e-4, options.probeRadius ?? 0.2);
        this.#options = { groups: options.groups, triggers: false, exclude: target };
        this.#hit = {
            object: target,
            point: new ScratchVec3(),
            normal: new ScratchVec3(),
            distance: 0,
        };
        this.#updateAxes();
    }

    /** Horizontal angle in radians of the arm; `0` puts the camera on the pivot's `+z` side. */
    public get yaw(): number {
        return this.#yaw;
    }

    /** Vertical angle in radians of the arm; positive puts the camera above the pivot. */
    public get pitch(): number {
        return this.#pitch;
    }

    /** Arm length when nothing is in the way. */
    public get distance(): number {
        return this.#distance;
    }

    /** Arm length of the last update, shorter than `distance` while an obstacle is in the way. */
    public get armLength(): number {
        return this.#arm;
    }

    /** Unit horizontal direction away from the camera, for movement (reused vector). */
    public get forward(): Readonly<Vec3> {
        return this.#forward;
    }

    /** Unit horizontal direction to the camera's right, for movement (reused vector). */
    public get right(): Readonly<Vec3> {
        return this.#right;
    }

    /**
     * Turns the arm around the pivot.
     *
     * @param yaw Radians around the vertical axis
     * @param pitch Radians up (positive) or down
     */
    public rotate(yaw: number, pitch: number): void {
        this.#yaw += yaw;
        this.#pitch = clamp(this.#pitch + pitch, this.#minPitch, this.#maxPitch);
        this.#updateAxes();
    }

    /**
     * Sets the arm length (clamped to `minDistance` and `maxDistance`).
     *
     * @param distance New arm length
     */
    public setDistance(distance: number): void {
        this.#distance = clamp(distance, this.#minDistance, this.#maxDistance);
    }

    /**
     * Turns the arm by this frame's mouse input (when `enabled`), then places the camera on it, in front of anything
     * between it and the pivot. Call it once per frame.
     *
     * @param dt Elapsed time in seconds
     */
    public update(dt: number): void {
        const mouse = this.#mouse;
        if (this.enabled && mouse) {
            const turning =
                mouse.isPointerLocked ||
                (this.#dragButton !== null && mouse.isDown(this.#dragButton));
            const delta = mouse.delta;
            if (turning && (delta.x !== 0 || delta.y !== 0)) {
                this.rotate(-delta.x * this.#sensitivity, delta.y * this.#sensitivity);
            }
            if (mouse.wheelDelta !== 0 && this.#zoomSpeed !== 0) {
                this.setDistance(this.#distance * Math.exp(mouse.wheelDelta * this.#zoomSpeed));
            }
        }

        const world = this.target.transform.worldMatrix;
        const px = world[12] + this.#pivotOffset.x;
        const py = world[13] + this.#pivotOffset.y;
        const pz = world[14] + this.#pivotOffset.z;
        const dir = direction(this.#direction, this.#yaw, this.#pitch);

        // The arm shortens at once to what blocks it and grows back smoothly
        let reach = this.#distance;
        const physics = this.#physics;
        if (physics) {
            const query = this.#query;
            query.cx = px;
            query.cy = py;
            query.cz = pz;
            query.dx = dir.x;
            query.dy = dir.y;
            query.dz = dir.z;
            query.maxT = this.#distance;
            const hit = physics.castShape3D(query, this.#options, this.#hit);
            if (hit !== null) reach = hit.distance;
        }
        this.#arm =
            reach < this.#arm
                ? reach
                : this.#arm + (reach - this.#arm) * perFrame(this.#returnSmoothing, dt);

        const position = this.camera.position;
        position.x = px + dir.x * this.#arm;
        position.y = py + dir.y * this.#arm;
        position.z = pz + dir.z * this.#arm;
        const aim = this.camera.target;
        aim.x = px;
        aim.y = py;
        aim.z = pz;
    }

    #updateAxes(): void {
        const forward = this.#forward;
        forward.x = -Math.sin(this.#yaw);
        forward.y = 0;
        forward.z = -Math.cos(this.#yaw);
        const right = this.#right;
        right.x = -forward.z;
        right.y = 0;
        right.z = forward.x;
    }
}
