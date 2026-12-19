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
} from "./contracts/RenderBackend";
import type { RenderSubmission } from "./gpu/RenderSubmission";
import type { LightingEnvironment } from "./lighting";

/**
 * Drives a backend written against the first render contract (`beginFrame()` / `renderMesh3D()` / `endFrame()`)
 * through the v2 calls of the compositor. Each pass becomes one `beginFrame()`, one `setPassParameters()` (when
 * implemented), one `renderMesh3D()` per draw with the pass view-projection, and one `endFrame()`, which composites
 * the pass as before; `present()` does nothing.
 *
 * @internal Created by `adaptRenderBackend()`.
 */
class LegacyBackendAdapter implements RenderBackend {
    readonly #inner: LegacyRenderBackend;
    readonly #capabilities: RenderCapabilities;
    readonly #stats = { drawCalls: 0, triangles: 0, programs: 0 };
    #viewProjection: Mat4 | undefined;

    constructor(inner: LegacyRenderBackend) {
        this.#inner = inner;
        this.#capabilities = Object.freeze({
            gpu: inner.backendType !== "canvas2d",
            textures: false,
            depthBuffer: false,
            shadows: inner.renderShadowCaster3D !== undefined,
            customShaders: false,
            gpuTimer: inner.beginGpuTimer !== undefined,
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

    public init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean> {
        return this.#inner.init(surface);
    }

    public setLights(environment: LightingEnvironment): void {
        this.#inner.setLights?.(environment);
    }

    public beginPass(pass: Readonly<RenderPassDescriptor>): void {
        const viewport: ViewportRect = pass.viewport;
        this.#inner.beginFrame(viewport, pass.clearColor);
        this.#inner.setPassParameters?.(pass.parameters);
        this.#viewProjection = pass.viewProjection;
    }

    public submit(submission: Readonly<RenderSubmission>): void {
        const inner = this.#inner;
        const viewProjection = this.#viewProjection;
        if (!viewProjection) return;
        const draws = submission.draws;
        for (let i = 0; i < submission.count; i++) {
            const draw = draws[i];
            if (draw.shadowOnly) {
                inner.renderShadowCaster3D?.(draw.mesh, draw.material, draw.world);
            } else {
                inner.renderMesh3D(
                    draw.mesh,
                    draw.material,
                    draw.world,
                    viewProjection,
                    draw.opacity,
                    draw.shadowFlags,
                );
            }
        }
    }

    public endPass(): void {
        this.#inner.endFrame();
        this.#viewProjection = undefined;
        this.#stats.drawCalls = this.#inner.drawCalls ?? 0;
        this.#stats.triangles = this.#inner.trianglesRendered ?? 0;
    }

    public present(): void {}

    public release(resource: BrioMesh | BrioTexture): void {
        // Duck-typed: a mesh has index data, a texture does not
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
