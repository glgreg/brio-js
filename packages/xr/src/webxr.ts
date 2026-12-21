/**
 * The part of the WebXR Device API that `@brio-js/xr` uses, typed here because the TypeScript DOM library does not
 * include WebXR. The interfaces are structural: the browser's objects satisfy them, and so do test doubles.
 */

/** Session modes of `navigator.xr.requestSession()`. */
export type XRSessionMode = "inline" | "immersive-vr" | "immersive-ar";

/** Reference spaces a session can be asked for. */
export type XRReferenceSpaceType =
    | "viewer"
    | "local"
    | "local-floor"
    | "bounded-floor"
    | "unbounded";

/** A point or a quaternion of a WebXR pose (`DOMPointReadOnly`). */
export interface XRPointLike {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly w: number;
}

/** A rigid transform (`XRRigidTransform`): position, orientation and the matrix of both, in meters. */
export interface XRRigidTransformLike {
    readonly position: XRPointLike;
    readonly orientation: XRPointLike;
    /** Column-major 4x4 matrix of the transform. */
    readonly matrix: Float32Array;
}

/** One view of a viewer pose (`XRView`): an eye of a headset. */
export interface XRViewLike {
    readonly eye: "left" | "right" | "none";
    /** Column-major projection matrix, OpenGL clip space. */
    readonly projectionMatrix: Float32Array;
    /** Pose of the eye in the reference space. */
    readonly transform: XRRigidTransformLike;
}

/** The pose of the viewer in a frame (`XRViewerPose`). */
export interface XRViewerPoseLike {
    readonly transform: XRRigidTransformLike;
    readonly views: readonly XRViewLike[];
}

/** A reference space (`XRReferenceSpace`); only passed back to the frame. */
export type XRReferenceSpaceLike = EventTarget;

/** The frame a session hands to its animation frame callback (`XRFrame`). */
export interface XRFrameLike {
    getViewerPose(space: XRReferenceSpaceLike): XRViewerPoseLike | null | undefined;
}

/** A pixel rectangle of a layer, with the origin at the bottom-left (`XRViewport`). */
export interface XRViewportLike {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** The WebGL layer a session presents (`XRWebGLLayer`). */
export interface XRWebGLLayerLike {
    /** Framebuffer to draw into; `null` stands for the default framebuffer of the context's canvas. */
    readonly framebuffer: WebGLFramebuffer | null;
    readonly framebufferWidth: number;
    readonly framebufferHeight: number;
    getViewport(view: XRViewLike): XRViewportLike | null | undefined;
}

/** Options of the `XRWebGLLayer` constructor. */
export interface XRWebGLLayerInit {
    antialias?: boolean;
    depth?: boolean;
    alpha?: boolean;
    framebufferScaleFactor?: number;
}

/** The `XRWebGLLayer` class. */
export type XRWebGLLayerConstructor = new (
    session: XRSessionLike,
    context: WebGL2RenderingContext,
    init?: XRWebGLLayerInit,
) => XRWebGLLayerLike;

/** Values of `XRSession.updateRenderState()`. */
export interface XRRenderStateInit {
    baseLayer?: XRWebGLLayerLike;
    depthNear?: number;
    depthFar?: number;
}

/** A running XR session (`XRSession`). */
export interface XRSessionLike extends EventTarget {
    updateRenderState(state: XRRenderStateInit): void;
    requestReferenceSpace(type: XRReferenceSpaceType): Promise<XRReferenceSpaceLike>;
    requestAnimationFrame(callback: (time: number, frame: XRFrameLike) => void): number;
    cancelAnimationFrame(handle: number): void;
    end(): Promise<void>;
}

/** Options of `requestSession()`. */
export interface XRSessionInit {
    requiredFeatures?: string[];
    optionalFeatures?: string[];
}

/** `navigator.xr` (`XRSystem`). */
export interface XRSystemLike {
    isSessionSupported(mode: XRSessionMode): Promise<boolean>;
    requestSession(mode: XRSessionMode, init?: XRSessionInit): Promise<XRSessionLike>;
}

function isObject(value: unknown): value is object {
    return typeof value === "object" && value !== null;
}

/**
 * Whether `value` looks like `navigator.xr`.
 *
 * @param value Value to check
 * @returns `true` when it has the two methods the package calls
 */
export function isXRSystem(value: unknown): value is XRSystemLike {
    return (
        isObject(value) &&
        "isSessionSupported" in value &&
        typeof value.isSessionSupported === "function" &&
        "requestSession" in value &&
        typeof value.requestSession === "function"
    );
}

/**
 * Whether `value` can be the `XRWebGLLayer` class.
 *
 * @param value Value to check
 * @returns `true` for a function (classes are functions)
 */
export function isLayerConstructor(value: unknown): value is XRWebGLLayerConstructor {
    return typeof value === "function";
}

/** The browser's `navigator.xr`, or `undefined` where WebXR is not available. */
export function browserXRSystem(): XRSystemLike | undefined {
    if (typeof navigator === "undefined" || !("xr" in navigator)) return undefined;
    const system: unknown = navigator.xr;
    return isXRSystem(system) ? system : undefined;
}

/** The browser's `XRWebGLLayer` class, or `undefined`. */
export function browserLayerConstructor(): XRWebGLLayerConstructor | undefined {
    const layer: unknown = Reflect.get(globalThis, "XRWebGLLayer");
    return isLayerConstructor(layer) ? layer : undefined;
}
