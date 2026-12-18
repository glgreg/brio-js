import { BrioMaterial } from "../../assets/BrioMaterial";
import { BrioMesh } from "../../assets/BrioMesh";
import type { BrioTexture } from "../../assets/BrioTexture";
import type { ToneMappingMode } from "../../cameras/BrioCamera3D";
import { ViewportRect } from "../../core/BrioViewport";
import { Mat4 } from "../../math/mat4";
import { LightingEnvironment } from "../lighting";

/** `renderMesh3D` shadow flag: the mesh casts shadows. */
export const SHADOW_CAST = 1;
/** `renderMesh3D` shadow flag: the mesh receives shadows. */
export const SHADOW_RECEIVE = 2;

/**
 * Camera-dependent values of one 3D pass (`RenderBackend.setPassParameters()`).
 */
export interface RenderPassParameters {
    /** Camera world position, X (`BrioCamera3D.position`). */
    cameraX: number;
    /** Camera world position, Y. */
    cameraY: number;
    /** Camera world position, Z. */
    cameraZ: number;
    /** Point the camera looks at (`BrioCamera3D.target`), X: the center of the directional shadow box. */
    targetX: number;
    /** Point the camera looks at, Y. */
    targetY: number;
    /** Point the camera looks at, Z. */
    targetZ: number;
    /** Game time in seconds (`game.time`), exposed to custom shaders as `TIME`. */
    time: number;
    /** Tone mapping operator (`ToneMappingMode`). */
    toneMapping: ToneMappingMode;
    /** Exposure multiplier applied before tone mapping. */
    exposure: number;
    /** Fog mode: `0` none, `1` linear, `2` exponential, `3` exponential squared. */
    fogMode: number;
    /** Fog CSS color (`BrioFog.color`, else the camera `clearColor`, else `"#c8d2dc"`). */
    fogColor: string;
    /** Distance from the camera, in world units, where `"linear"` fog starts (`BrioFog.near`, defaults to `10`). */
    fogNear: number;
    /** Distance from the camera, in world units, where `"linear"` fog is full (`BrioFog.far`, defaults to `50`). */
    fogFar: number;
    /** Density of exponential fog, per world unit (`BrioFog.density`, defaults to `0.04`). */
    fogDensity: number;
    /**
     * Whether this pass may reuse the shadow map of the previous pass: set by the compositor for the second and
     * later views of one camera in a frame (the eyes of a headset), which share the light box and the casters.
     * A backend without a valid map from the previous pass renders one as usual.
     */
    reuseShadowMap?: boolean;
}

/**
 * Rendering backend identifiers. The automatic cascade is `webgpu -> webgl2 -> canvas2d` (ADR-0001).
 *
 * `"webgl1"` is deprecated and will be removed in 1.0: BrioJS has no WebGL1 backend and does not plan one (decision
 * DL-03). It is never chosen by `"auto"`; a backend registered for it with `BrioRenderer.registerBackend()` is used
 * only when asked for explicitly.
 */
export type RenderBackendType = "webgpu" | "webgl2" | "webgl1" | "canvas2d";

/**
 * Rendering contract (`RenderBackend`) implemented by every BrioJS graphics backend (ADR-0001), so the same
 * compositor calls drive each API. Backends render the 3D passes only (2D layers are drawn by the game canvas
 * context). Output is equivalent in geometry, camera and draw order, not pixel-identical: `Canvas2DBackend`, for
 * example, has no texture sampling and shades one color per triangle. `WebGL2Backend` and `Canvas2DBackend` are
 * implemented; other types are plugged in with `BrioRenderer.registerBackend()`.
 */
export interface RenderBackend {
    /** Identifier of the active graphics API. */
    readonly backendType: RenderBackendType;

    /**
     * Initializes the backend on the provided `<canvas>` or `OffscreenCanvas`.
     *
     * @param surface Target rendering surface
     * @returns Promise resolving to `true` if initialization succeeded
     */
    init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean>;

    /**
     * Begins a frame pass within the specified normalized `viewport`.
     *
     * @param viewport Normalized `[0..1]` viewport region
     * @param clearColor Optional CSS color the viewport is filled with first (cleared to transparent when omitted)
     */
    beginFrame(viewport: ViewportRect, clearColor?: string): void;

    /**
     * Sets the lights used by the following `renderMesh3D()` calls (called by the compositor before each 3D pass).
     * Backends without lighting support may omit it; until it is called, the default rig is used.
     *
     * @param environment Lights of the pass reduced to linear-light shader values
     */
    setLights?(environment: LightingEnvironment): void;

    /**
     * Sets the camera-dependent values of the following pass (camera position for specular highlights, fog, tone
     * mapping, exposure); called by the compositor after `beginFrame()` of each 3D camera. Optional.
     *
     * @param parameters Values of the pass (the object is reused by the caller; copy what you keep)
     */
    setPassParameters?(parameters: Readonly<RenderPassParameters>): void;

    /**
     * Renders a 3D `BrioMesh` with `BrioMaterial` transformed by `worldMatrix` and `viewProjMatrix`.
     *
     * @param mesh 3D geometry buffers
     * @param material 3D surface appearance
     * @param worldMatrix Object 4x4 local-to-world matrix
     * @param viewProjMatrix Camera 4x4 view-projection matrix
     * @param opacity Object opacity (`transform.opacity`, defaults to `1`), multiplied with `material.opacity`
     * @param shadowFlags `SHADOW_CAST | SHADOW_RECEIVE` bits of the object (defaults to both)
     */
    renderMesh3D(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        viewProjMatrix: Mat4,
        opacity?: number,
        shadowFlags?: number,
    ): void;

    /**
     * Optional: queues a mesh for the shadow map of the pass only. The mesh is not drawn, but it still casts into
     * the visible part of the scene. The compositor calls this for `castShadow` objects that frustum culling
     * dropped but that lie inside the shadow light's box, so a shadow does not vanish when its caster leaves the
     * view. Backends without shadows omit it.
     *
     * @param mesh 3D geometry buffers
     * @param material Surface of the mesh (wireframe materials do not cast)
     * @param worldMatrix Object 4x4 local-to-world matrix
     */
    renderShadowCaster3D?(mesh: BrioMesh, material: BrioMaterial, worldMatrix: Mat4): void;

    /**
     * Finalizes the current frame pass and flushes pending draw calls.
     */
    endFrame(): void;

    /** Optional: draw calls issued by the last `endFrame()` (read by the compositor after each 3D pass). */
    readonly drawCalls?: number;

    /** Optional: triangles submitted by the last `endFrame()`. */
    readonly trianglesRendered?: number;

    /**
     * Optional: starts measuring the GPU time of the following passes (called by `BrioGame` before a frame while
     * the profiler runs). Backends without a GPU timer omit it.
     */
    beginGpuTimer?(): void;

    /** Optional: ends the measure started by `beginGpuTimer()`. */
    endGpuTimer?(): void;

    /**
     * Optional: GPU milliseconds of the latest measured frame whose result has arrived (results arrive a few frames
     * late), or `undefined` when none has.
     */
    readonly gpuTime?: number;

    /**
     * Optional: frees the GPU copy of `mesh` (called when the mesh is unloaded with `game.unloadAsset()`).
     */
    releaseMesh?(mesh: BrioMesh): void;

    /**
     * Optional: frees the GPU copy of `texture` (called when its last material is unloaded).
     */
    releaseTexture?(texture: BrioTexture): void;

    /**
     * Releases all GPU/context resources associated with this backend.
     */
    dispose(): void;
}
