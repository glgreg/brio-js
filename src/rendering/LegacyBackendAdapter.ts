import type { BrioMaterial } from "../assets/BrioMaterial";
import type { BrioMesh } from "../assets/BrioMesh";
import type { BrioTexture } from "../assets/BrioTexture";
import type { ViewportRect } from "../core/BrioViewport";
import type { Mat4 } from "../math/mat4";
import type {
    LegacyRenderBackend,
    RenderBackend,
    RenderBackendStats,
    RenderBackendType,
    RenderCapabilities,
    RenderPassDescriptor,
    RenderPassParameters,
} from "./contracts/RenderBackend";
import {
    INSTANCE_FLOATS,
    type RenderSubmission,
    type SubmittedInstances,
} from "./gpu/RenderSubmission";
import type { LightingEnvironment } from "./lighting";
import { isRenderTarget, type BrioRenderTarget } from "./BrioRenderTarget";

/**
 * Drives a backend written against the first render contract (`beginFrame()` / `renderMesh3D()` / `endFrame()`)
 * through the v2 calls of the compositor. Each pass becomes one `beginFrame()`, one `setPassParameters()` (when
 * implemented), one `renderMesh3D()` per draw with the pass view-projection, and one `endFrame()`, which composites
 * the pass as before; `present()` does nothing. The first-contract members are forwarded too, so code that still
 * calls them on `game.renderBackend` reaches the wrapped backend.
 *
 * @internal Created by `adaptRenderBackend()`.
 */
class LegacyBackendAdapter implements RenderBackend {
    readonly #inner: LegacyRenderBackend;
    readonly #capabilities: RenderCapabilities;
    readonly #stats = { drawCalls: 0, triangles: 0, programs: 0 };
    #viewProjection: Mat4 | undefined;
    /** World matrices of instances expanded into single draws, reused pass after pass (`beginPass()` rewinds). */
    readonly #instanceWorlds: Mat4[] = [];
    #instanceWorldsUsed = 0;
    /** Whether the current pass targets a render target, which the first contract cannot draw into. */
    #skipPass = false;

    constructor(inner: LegacyRenderBackend) {
        this.#inner = inner;
        this.#capabilities = Object.freeze({
            gpu: inner.backendType !== "canvas2d",
            textures: false,
            depthBuffer: false,
            shadows: inner.renderShadowCaster3D !== undefined,
            // The reuse flag reaches the backend only through setPassParameters()
            shadowMapReuse:
                inner.renderShadowCaster3D !== undefined && inner.setPassParameters !== undefined,
            customShaders: false,
            gpuTimer: inner.beginGpuTimer !== undefined,
            maxColorAttachments: 0,
            floatRenderTargets: false,
            sprites2D: false,
        });
    }

    /** The adapted backend. */
    public get inner(): LegacyRenderBackend {
        return this.#inner;
    }

    public get backendType(): RenderBackendType {
        return this.#inner.backendType;
    }

    public get capabilities(): RenderCapabilities {
        return this.#capabilities;
    }

    public get stats(): Readonly<RenderBackendStats> {
        return this.#stats;
    }

    public get gpuTime(): number | undefined {
        return this.#inner.gpuTime;
    }

    /** @deprecated Since 0.3: read `stats.drawCalls`. */
    public get drawCalls(): number | undefined {
        return this.#inner.drawCalls;
    }

    /** @deprecated Since 0.3: read `stats.triangles`. */
    public get trianglesRendered(): number | undefined {
        return this.#inner.trianglesRendered;
    }

    public init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean> {
        return this.#inner.init(surface);
    }

    public setLights(environment: LightingEnvironment): void {
        this.#inner.setLights?.(environment);
    }

    public beginPass(pass: Readonly<RenderPassDescriptor>): void {
        this.#instanceWorldsUsed = 0;
        this.#skipPass = pass.target !== undefined;
        if (this.#skipPass) return;
        const viewport: ViewportRect = pass.viewport;
        this.#inner.beginFrame(viewport, pass.clearColor);
        this.#inner.setPassParameters?.(pass.parameters);
        this.#viewProjection = pass.viewProjection;
    }

    public submit(submission: Readonly<RenderSubmission>): void {
        const inner = this.#inner;
        const viewProjection = this.#viewProjection;
        if (!viewProjection || this.#skipPass) return;
        const draws = submission.draws;
        let used = this.#instanceWorldsUsed;
        for (let i = 0; i < submission.count; i++) {
            const draw = draws[i];
            const instances = draw.instances;
            // Instances become single draws; a first-contract backend may keep the matrix until the pass ends,
            // so each instance of the pass gets its own pooled matrix
            const count = instances ? instances.count : 1;
            for (let k = 0; k < count; k++) {
                let world = draw.world;
                if (instances) {
                    world = this.#instanceWorlds[used] ??= new Float32Array(16);
                    used++;
                    const o = k * INSTANCE_FLOATS;
                    for (let c = 0; c < 16; c++) world[c] = instances.data[o + c];
                }
                if (draw.shadowOnly) {
                    inner.renderShadowCaster3D?.(draw.mesh, draw.material, world);
                } else {
                    inner.renderMesh3D(
                        draw.mesh,
                        draw.material,
                        world,
                        viewProjection,
                        draw.opacity,
                        draw.shadowFlags,
                    );
                }
            }
        }
        this.#instanceWorldsUsed = used;
    }

    public endPass(): void {
        if (this.#skipPass) {
            this.#skipPass = false;
            this.#stats.drawCalls = 0;
            this.#stats.triangles = 0;
            return;
        }
        this.#inner.endFrame();
        this.#viewProjection = undefined;
        this.#stats.drawCalls = this.#inner.drawCalls ?? 0;
        this.#stats.triangles = this.#inner.trianglesRendered ?? 0;
    }

    public present(): void {}

    public finish(): void {
        this.#inner.finish?.();
    }

    /** @deprecated Since 0.3: use `beginPass()`. */
    public beginFrame(viewport: ViewportRect, clearColor?: string): void {
        this.#inner.beginFrame(viewport, clearColor);
    }

    /** @deprecated Since 0.3: `beginPass()` carries the pass parameters. */
    public setPassParameters(parameters: Readonly<RenderPassParameters>): void {
        this.#inner.setPassParameters?.(parameters);
    }

    /** @deprecated Since 0.3: use `submit()`. */
    public renderMesh3D(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        viewProjMatrix: Mat4,
        opacity?: number,
        shadowFlags?: number,
    ): void {
        this.#inner.renderMesh3D(mesh, material, worldMatrix, viewProjMatrix, opacity, shadowFlags);
    }

    /** @deprecated Since 0.3: submit the draw with `shadowOnly` set. */
    public renderShadowCaster3D(mesh: BrioMesh, material: BrioMaterial, worldMatrix: Mat4): void {
        this.#inner.renderShadowCaster3D?.(mesh, material, worldMatrix);
    }

    /** @deprecated Since 0.3: use `endPass()` and `present()`. */
    public endFrame(): void {
        this.#inner.endFrame();
    }

    /** @deprecated Since 0.3: use `release()`. */
    public releaseMesh(mesh: BrioMesh): void {
        this.#inner.releaseMesh?.(mesh);
    }

    /** @deprecated Since 0.3: use `release()`. */
    public releaseTexture(texture: BrioTexture): void {
        this.#inner.releaseTexture?.(texture);
    }

    public release(resource: BrioMesh | BrioTexture | BrioRenderTarget | SubmittedInstances): void {
        // The first contract has no render targets and keeps no instance data; a mesh has index data, a texture does not
        if (isRenderTarget(resource) || "mirroredStart" in resource) return;
        if ("indices" in resource) this.#inner.releaseMesh?.(resource);
        else this.#inner.releaseTexture?.(resource);
    }

    public beginGpuTimer(): void {
        this.#inner.beginGpuTimer?.();
    }

    public endGpuTimer(): void {
        this.#inner.endGpuTimer?.();
    }

    public dispose(): void {
        this.#inner.dispose();
    }
}

/**
 * Returns `backend` when it implements render contract v2 (`submit()`), else a wrapper that drives its first-contract
 * calls. Used by `BrioRenderer` and the compositor so backends registered before 0.3 keep working.
 *
 * @internal
 */
export function adaptRenderBackend(backend: RenderBackend | LegacyRenderBackend): RenderBackend {
    return typeof (backend as Partial<RenderBackend>).submit === "function"
        ? (backend as RenderBackend)
        : new LegacyBackendAdapter(backend as LegacyRenderBackend);
}
