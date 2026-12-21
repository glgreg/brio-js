import {
    Matrix4,
    Quaternion,
    type BrioCamera3D,
    type BrioCameraView,
    type BrioFrameDriver,
    type BrioGame,
    type Mat4,
    type Quat,
    type RenderBackend,
    type Vec3,
    type ViewportRect,
    type WebGL2PresentationTarget,
} from "@brio-js/core";
import {
    browserLayerConstructor,
    browserXRSystem,
    type XRFrameLike,
    type XRReferenceSpaceLike,
    type XRReferenceSpaceType,
    type XRSessionLike,
    type XRSystemLike,
    type XRWebGLLayerConstructor,
    type XRWebGLLayerLike,
} from "./webxr";
import { incompatibleCoreMessage } from "./version";

/** Options of `BrioXR`. */
export interface BrioXROptions {
    /**
     * Reference spaces to ask for, in order of preference (defaults to `["local-floor", "local"]`): with
     * `"local-floor"`, `y = 0` of the origin is the floor, so the player stands on the ground of the scene.
     */
    referenceSpaces?: XRReferenceSpaceType[];
    /** World units per meter (defaults to `1`: one unit of the scene is one meter in the headset). */
    worldScale?: number;
    /**
     * Resolution of the layer relative to the headset's recommended size (defaults to `1`). Lower values trade
     * sharpness for frame rate.
     */
    framebufferScaleFactor?: number;
    /** WebXR features to request if available (`"hand-tracking"`, for example). `"local-floor"` is always asked. */
    optionalFeatures?: string[];
    /** The XR system (defaults to `navigator.xr`). For tests and other runtimes. */
    system?: XRSystemLike;
    /** The `XRWebGLLayer` class (defaults to the browser's). For tests and other runtimes. */
    layer?: XRWebGLLayerConstructor;
}

/**
 * Where the player stands in the world while a session runs: the headset's reference space is placed at `position`,
 * turned by `yaw` around the vertical axis. Moving it moves the player (teleport, smooth locomotion, snap turns);
 * the head still moves freely around it.
 */
export interface BrioXROrigin {
    /** World position of the reference space origin (the floor under the play area with `"local-floor"`). */
    readonly position: Vec3;
    /** Rotation around +Y, in radians (`0` faces -Z, like a camera looking down -Z). */
    yaw: number;
}

/** The head of the player in world space, updated every frame of a session. */
export interface BrioXRHead {
    readonly position: Vec3;
    readonly orientation: Quat;
}

/** A WebGL2 backend that can draw into an XR layer: `WebGL2Backend` and compatible backends. */
type PresentingBackend = RenderBackend & {
    readonly context: WebGL2RenderingContext | null;
    setPresentationTarget(target: WebGL2PresentationTarget | undefined): void;
};

function isPresentingBackend(backend: RenderBackend | undefined): backend is PresentingBackend {
    return (
        backend !== undefined &&
        backend.backendType === "webgl2" &&
        "context" in backend &&
        "setPresentationTarget" in backend &&
        typeof backend.setPresentationTarget === "function"
    );
}

/**
 * The first core hook this package drives that the installed `@brio-js/core` lacks, or `undefined` when it has them
 * all. The check is structural, so it holds for any core build: `game.frameDriver` (an accessor of `BrioGame`),
 * `camera.views`, and `setPresentationTarget()` on a WebGL2 backend.
 */
function missingCoreHook(game: BrioGame, camera: BrioCamera3D): string | undefined {
    if (!("frameDriver" in game)) return "game.frameDriver";
    if (!Array.isArray(camera.views)) return "BrioCamera3D.views";
    const backend = game.renderBackend;
    if (backend?.backendType === "webgl2" && !("setPresentationTarget" in backend))
        return "WebGL2Backend.setPresentationTarget()";
    return undefined;
}

/** `makeXRCompatible()` of a WebGL context, where the browser has it. */
function makeXRCompatible(gl: WebGL2RenderingContext): Promise<void> | undefined {
    if (!("makeXRCompatible" in gl)) return undefined;
    const method: unknown = gl.makeXRCompatible;
    if (typeof method !== "function") return undefined;
    const result: unknown = method.call(gl);
    return result instanceof Promise ? result.then(() => undefined) : undefined;
}

/** One eye: the arrays a `BrioCameraView` exposes, updated in place every frame. */
interface EyeView extends BrioCameraView {
    readonly viewMatrix: Mat4;
    readonly projectionMatrix: Mat4;
    readonly viewport: ViewportRect;
}

function createEye(): EyeView {
    return {
        viewMatrix: Matrix4.create(),
        projectionMatrix: Matrix4.create(),
        viewport: { x: 0, y: 0, width: 1, height: 1 },
    };
}

/**
 * Immersive virtual reality for a 3D `BrioGame` through WebXR. While a session runs, the headset drives the frame
 * loop (`game.frameDriver`), the game's camera renders one pass per eye with the headset's matrices
 * (`camera.views`), and the WebGL2 backend draws straight into the session's layer. The game code does not change:
 * `update()`, physics, scenes and assets work as on the page. The camera's position and heading at session start
 * become the `origin` of the player, which the game moves for locomotion; the head moves freely around it.
 *
 * Needs the `"webgl2"` backend and a browser with WebXR (`isSupported()`). `enterVR()` must be called from a user
 * gesture, such as a button's click.
 *
 * @example
 * ```ts
 * import { BrioXR } from "@brio-js/xr";
 *
 * const xr = new BrioXR(game, camera);
 * if (await xr.isSupported()) {
 *     vrButton.hidden = false;
 *     vrButton.onclick = () => xr.enterVR();
 * }
 * game.update((updater, dt) => {
 *     if (xr.isPresenting) xr.origin.position.z -= dt; // walk forward
 * });
 * ```
 */
export class BrioXR {
    readonly #game: BrioGame;
    readonly #camera: BrioCamera3D;
    readonly #referenceSpaces: XRReferenceSpaceType[];
    readonly #worldScale: number;
    readonly #framebufferScaleFactor: number;
    readonly #optionalFeatures: string[];
    readonly #system: XRSystemLike | undefined;
    readonly #layerClass: XRWebGLLayerConstructor | undefined;

    #session: XRSessionLike | undefined;
    #space: XRReferenceSpaceLike | undefined;
    #spaceType: XRReferenceSpaceType | undefined;
    #layer: XRWebGLLayerLike | undefined;
    #backend: PresentingBackend | undefined;
    #pauseWhenHidden = true;
    #starting = false;

    /** Callback of the game loop waiting for the next XR frame. */
    #pendingFrame: ((time: number) => void) | undefined;
    readonly #driver: BrioFrameDriver = {
        requestFrame: (callback) => {
            this.#pendingFrame = callback;
            const session = this.#session;
            return session ? session.requestAnimationFrame(this.#onXRFrame) : 0;
        },
        cancelFrame: (handle) => {
            this.#pendingFrame = undefined;
            this.#session?.cancelAnimationFrame(handle);
        },
    };
    readonly #onXRFrame = (time: number, frame: XRFrameLike): void => {
        const callback = this.#pendingFrame;
        this.#pendingFrame = undefined;
        this.#updateViews(frame);
        callback?.(time);
    };
    readonly #onSessionEnd = (): void => {
        this.#teardown();
    };

    readonly #target: { framebuffer: WebGLFramebuffer | null; width: number; height: number } = {
        framebuffer: null,
        width: 1,
        height: 1,
    };
    readonly #eyes: EyeView[] = [createEye(), createEye()];
    readonly #originMatrix: Mat4 = Matrix4.create();
    readonly #eyeWorld: Mat4 = Matrix4.create();
    readonly #yawQuat: Quat = { x: 0, y: 0, z: 0, w: 1 };
    readonly #scale: Vec3 = { x: 1, y: 1, z: 1 };
    readonly #headPosition: Vec3 = { x: 0, y: 0, z: 0 };
    readonly #headOrientation: Quat = { x: 0, y: 0, z: 0, w: 1 };
    readonly #poseOrientation: Quat = { x: 0, y: 0, z: 0, w: 1 };

    readonly #startListeners: (() => void)[] = [];
    readonly #endListeners: (() => void)[] = [];

    /** Where the player stands in the world (see `BrioXROrigin`). Set from the camera when a session starts. */
    public readonly origin: BrioXROrigin = { position: { x: 0, y: 0, z: 0 }, yaw: 0 };

    /** The player's head in world space, updated at the start of every frame of a session. */
    public readonly head: BrioXRHead = {
        position: this.#headPosition,
        orientation: this.#headOrientation,
    };

    /**
     * Creates the XR controller of a game. Nothing happens until `enterVR()`.
     *
     * @param game A 3D game (`dimension: "3d"`)
     * @param camera The camera whose objects the headset shows; its clear color, fog and tone mapping apply
     * @param options See `BrioXROptions`
     */
    constructor(game: BrioGame, camera: BrioCamera3D, options: BrioXROptions = {}) {
        this.#game = game;
        this.#camera = camera;
        this.#referenceSpaces = options.referenceSpaces ?? ["local-floor", "local"];
        this.#worldScale = options.worldScale && options.worldScale > 0 ? options.worldScale : 1;
        this.#framebufferScaleFactor = options.framebufferScaleFactor ?? 1;
        this.#optionalFeatures = options.optionalFeatures ?? [];
        this.#system = options.system ?? browserXRSystem();
        this.#layerClass = options.layer ?? browserLayerConstructor();
    }

    /**
     * Whether the browser can run an immersive VR session (WebXR present and `"immersive-vr"` supported).
     *
     * @returns `false` where WebXR is missing, without throwing
     */
    public async isSupported(): Promise<boolean> {
        const system = this.#system;
        if (!system || !this.#layerClass) return false;
        try {
            return await system.isSessionSupported("immersive-vr");
        } catch {
            return false;
        }
    }

    /** Whether a session is running and drawing to the headset. */
    public get isPresenting(): boolean {
        return this.#layer !== undefined;
    }

    /** The running session, for features this package does not wrap yet (input sources, for example). */
    public get session(): XRSessionLike | undefined {
        return this.#session;
    }

    /** The reference space the session got (`"local-floor"` or the first fallback that worked). */
    public get referenceSpace(): XRReferenceSpaceType | undefined {
        return this.#spaceType;
    }

    /** World units per meter (`BrioXROptions.worldScale`). */
    public get worldScale(): number {
        return this.#worldScale;
    }

    /**
     * Starts an immersive VR session and presents the game in the headset. Call it from a user gesture.
     *
     * @throws {Error} When WebXR or `"immersive-vr"` is not available, the installed `@brio-js/core` is outside
     * `BRIO_XR_CORE_RANGE`, the game has no WebGL2 backend, a session is already running, or the browser refuses the
     * session
     */
    public async enterVR(): Promise<void> {
        if (this.#session || this.#starting)
            throw new Error("BrioXR: a session is already running.");
        const system = this.#system;
        const Layer = this.#layerClass;
        if (!system || !Layer) {
            throw new Error(
                "BrioXR: this browser has no WebXR (navigator.xr and XRWebGLLayer are missing).",
            );
        }
        // A core older than this package's peer range lacks the hooks: say so instead of failing mid-session
        const missing = missingCoreHook(this.#game, this.#camera);
        if (missing) throw new Error(incompatibleCoreMessage(missing));
        const backend = this.#game.renderBackend;
        if (!isPresentingBackend(backend) || !backend.context) {
            throw new Error(
                `BrioXR: immersive sessions need the "webgl2" backend; this game uses ` +
                    `"${backend?.backendType ?? "none"}".`,
            );
        }
        this.#starting = true;
        let session: XRSessionLike | undefined;
        try {
            session = await system.requestSession("immersive-vr", {
                optionalFeatures: ["local-floor", ...this.#optionalFeatures],
            });
            const gl = backend.context;
            if (!gl) throw new Error("BrioXR: the WebGL2 context was lost.");
            await makeXRCompatible(gl);
            const layer = new Layer(session, gl, {
                antialias: true,
                depth: true,
                framebufferScaleFactor: this.#framebufferScaleFactor,
            });
            session.updateRenderState({
                baseLayer: layer,
                depthNear: this.#camera.near / this.#worldScale,
                depthFar: this.#camera.far / this.#worldScale,
            });
            const space = await this.#requestSpace(session);
            this.#session = session;
            this.#layer = layer;
            this.#backend = backend;
            this.#space = space;
        } catch (error) {
            this.#starting = false;
            await session?.end().catch(() => undefined);
            throw error;
        }
        this.#starting = false;
        session.addEventListener("end", this.#onSessionEnd);
        this.#resetOrigin();
        // The page may be hidden behind the headset view: the game keeps running
        this.#pauseWhenHidden = this.#game.pauseWhenHidden;
        this.#game.pauseWhenHidden = false;
        this.#game.frameDriver = this.#driver;
        for (const listener of this.#startListeners) listener();
    }

    /** Ends the running session; the game returns to the page. Resolves at once when no session runs. */
    public async exit(): Promise<void> {
        const session = this.#session;
        if (!session) return;
        try {
            await session.end();
        } finally {
            // Browsers fire "end" too; teardown runs once
            this.#teardown();
        }
    }

    /**
     * Registers a listener called when a session has started presenting.
     *
     * @param listener Callback
     * @returns Function that removes the listener
     */
    public onSessionStart(listener: () => void): () => void {
        return addListener(this.#startListeners, listener);
    }

    /**
     * Registers a listener called when the session has ended (by `exit()`, by the user or by the browser).
     *
     * @param listener Callback
     * @returns Function that removes the listener
     */
    public onSessionEnd(listener: () => void): () => void {
        return addListener(this.#endListeners, listener);
    }

    async #requestSpace(session: XRSessionLike): Promise<XRReferenceSpaceLike> {
        let lastError: unknown;
        for (const type of this.#referenceSpaces) {
            try {
                const space = await session.requestReferenceSpace(type);
                this.#spaceType = type;
                return space;
            } catch (error) {
                lastError = error;
            }
        }
        throw new Error(
            `BrioXR: none of the reference spaces ${this.#referenceSpaces.join(", ")} is available.`,
            { cause: lastError },
        );
    }

    /** Places the origin under the camera, facing where the camera faces. */
    #resetOrigin(): void {
        const camera = this.#camera;
        const position = camera.position;
        const target = camera.target;
        const origin = this.origin;
        origin.position.x = position.x;
        origin.position.y = this.#spaceType === "local-floor" ? 0 : position.y;
        origin.position.z = position.z;
        const dx = target.x - position.x;
        const dz = target.z - position.z;
        origin.yaw = dx === 0 && dz === 0 ? 0 : Math.atan2(-dx, -dz);
    }

    /** Reads the pose of the frame and writes the eyes into the camera and the layer into the backend. */
    #updateViews(frame: XRFrameLike): void {
        const space = this.#space;
        const layer = this.#layer;
        const backend = this.#backend;
        const views = this.#camera.views;
        if (!space || !layer || !backend) return;
        const pose = frame.getViewerPose(space);
        if (!pose) {
            // Tracking lost for this frame: nothing to present
            views.length = 0;
            backend.setPresentationTarget(undefined);
            return;
        }

        const origin = this.origin;
        const yaw = this.#yawQuat;
        yaw.x = 0;
        yaw.y = Math.sin(origin.yaw / 2);
        yaw.z = 0;
        yaw.w = Math.cos(origin.yaw / 2);
        const scale = this.#scale;
        scale.x = scale.y = scale.z = this.#worldScale;
        const originMatrix = Matrix4.fromRotationTranslationScale(
            this.#originMatrix,
            yaw,
            origin.position,
            scale,
        );

        const target = this.#target;
        target.framebuffer = layer.framebuffer;
        target.width = layer.framebufferWidth;
        target.height = layer.framebufferHeight;
        backend.setPresentationTarget(target);

        const xrViews = pose.views;
        while (this.#eyes.length < xrViews.length) this.#eyes.push(createEye());
        views.length = 0;
        for (let i = 0; i < xrViews.length; i++) {
            const xrView = xrViews[i];
            const viewport = layer.getViewport(xrView);
            if (!viewport) continue;
            const eye = this.#eyes[i];
            // World transform of the eye = origin (position, yaw, scale) x eye pose in meters
            Matrix4.multiply(
                this.#eyeWorld,
                originMatrix,
                Matrix4.copy(eye.viewMatrix, xrView.transform.matrix),
            );
            Matrix4.invert(eye.viewMatrix, this.#eyeWorld);
            eye.projectionMatrix.set(xrView.projectionMatrix);
            // WebXR viewports start at the bottom-left; camera views are normalized from the top-left
            const rect = eye.viewport;
            rect.x = viewport.x / target.width;
            rect.y = (target.height - viewport.y - viewport.height) / target.height;
            rect.width = viewport.width / target.width;
            rect.height = viewport.height / target.height;
            views.push(eye);
        }

        const head = pose.transform;
        const p = head.position;
        const m = originMatrix;
        this.#headPosition.x = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12];
        this.#headPosition.y = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13];
        this.#headPosition.z = m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14];
        const q = this.#poseOrientation;
        q.x = head.orientation.x;
        q.y = head.orientation.y;
        q.z = head.orientation.z;
        q.w = head.orientation.w;
        Quaternion.multiply(this.#headOrientation, yaw, q);
    }

    /** Returns the game to the page after the session ended. */
    #teardown(): void {
        const session = this.#session;
        if (!session) return;
        session.removeEventListener("end", this.#onSessionEnd);
        // While the session is still known, so the frame it holds for the game is cancelled on it
        if (this.#game.frameDriver === this.#driver) this.#game.frameDriver = undefined;
        this.#session = undefined;
        this.#layer = undefined;
        this.#space = undefined;
        this.#pendingFrame = undefined;
        this.#camera.views.length = 0;
        this.#backend?.setPresentationTarget(undefined);
        this.#backend = undefined;
        this.#game.pauseWhenHidden = this.#pauseWhenHidden;
        for (const listener of this.#endListeners) listener();
    }
}

function addListener(list: (() => void)[], listener: () => void): () => void {
    list.push(listener);
    return () => {
        const index = list.indexOf(listener);
        if (index >= 0) list.splice(index, 1);
    };
}
