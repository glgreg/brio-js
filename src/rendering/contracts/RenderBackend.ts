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
    /** Camera world position. */
    cameraX: number;
    cameraY: number;
    cameraZ: number;
    /** Point the camera looks at: the center of the directional shadow box. */
    targetX: number;
    targetY: number;
    targetZ: number;
    /** Game time in seconds (`game.time`), exposed to custom shaders as `TIME`. */
    time: number;
    /** Tone mapping operator (`ToneMappingMode`). */
    toneMapping: ToneMappingMode;
    /** Exposure multiplier applied before tone mapping. */
    exposure: number;
    /** Fog mode: `0` none, `1` linear, `2` exponential, `3` exponential squared. */
    fogMode: number;
    /** Fog CSS color. */
    fogColor: string;
    fogNear: number;
    fogFar: number;
    fogDensity: number;
}

/**
 * Supported rendering backend identifiers in priority order (`webgpu -> webgl2 -> webgl1 -> canvas2d`).
 */
export type RenderBackendType = "webgpu" | "webgl2" | "webgl1" | "canvas2d";

/**
 * Deterministic rendering contract (`RenderBackend`) implemented by all BrioJS graphics backends
 * (ADR-0001). Guarantees visual parity across WebGPU, WebGL2, WebGL1, and Canvas2D.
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
     * @param clearColor Optional CSS background clear color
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
