import { BrioTexture, type TextureFilter } from "../assets/BrioTexture";

/**
 * Storage of one color attachment of a `BrioRenderTarget`:
 * - `"srgba8"`: 8-bit color stored sRGB-encoded (the default). Shaders write linear values, the GPU encodes them, and
 *   sampling decodes them, so a target used as a texture looks like the same scene drawn on the canvas.
 * - `"rgba8"`: 8-bit linear data (normals, masks, ids). Colors written into it (clear colors, material colors) are
 *   converted from sRGB to linear like for `"srgba8"`, but stored without encoding: `#808080` becomes about 0.22.
 * - `"rgba16f"`: 16-bit float data, for values above 1 (HDR color, motion vectors). Needs
 *   `RenderCapabilities.floatRenderTargets`.
 */
export type RenderTargetColorFormat = "srgba8" | "rgba8" | "rgba16f";

/** Options of a `BrioRenderTarget`. */
export interface BrioRenderTargetOptions {
    /** Width in pixels (rounded down, at least 1). */
    width: number;
    /** Height in pixels (rounded down, at least 1). */
    height: number;
    /**
     * Format of each color attachment, in attachment order (defaults to `["srgba8"]`). Built-in materials write the
     * first attachment; the others are cleared to zero at the start of each pass and no built-in program writes them
     * yet (programs with several outputs arrive with the effects that need them). At most
     * `RenderCapabilities.maxColorAttachments`.
     */
    colors?: readonly RenderTargetColorFormat[];
    /** Whether the target has a depth buffer, so 3D passes drawn into it are depth-tested (defaults to `true`). */
    depth?: boolean;
    /** How the color textures are sampled when a material uses them (defaults to `"linear"`). */
    filter?: TextureFilter;
}

/** Color texture of a target, and which attachment it is. */
interface Attachment {
    readonly target: BrioRenderTarget;
    readonly index: number;
}

const attachments = new WeakMap<BrioTexture, Attachment>();

/**
 * Whether `resource` is a render target. Duck-typed, so a target from another copy of the module is recognized too
 * (meshes and textures have no `resize()`).
 *
 * @internal Used by `RenderBackend.release()` implementations.
 */
export function isRenderTarget(resource: object): resource is BrioRenderTarget {
    return (
        resource instanceof BrioRenderTarget ||
        (typeof (resource as Partial<BrioRenderTarget>).resize === "function" &&
            Array.isArray((resource as Partial<BrioRenderTarget>).colors))
    );
}

/**
 * The render target and attachment index behind `texture`, when it is one of `BrioRenderTarget.texture()`.
 *
 * @internal Read by the backends to sample a target instead of uploading an image.
 */
export function renderTargetAttachment(texture: BrioTexture): Attachment | undefined {
    return attachments.get(texture);
}

/**
 * An off-screen image a 3D pass can draw into (`RenderPassDescriptor.target`), with one or more color attachments
 * and an optional depth buffer (`BrioRenderTarget`). It holds no GPU object itself: each backend allocates its copy
 * the first time the target is drawn into or sampled, and frees it with `RenderBackend.release(target)`. That keeps
 * it backend-neutral, like `BrioMesh` and `BrioTexture`, and lets a target exist before any backend is ready.
 *
 * `texture(index)` returns a `BrioTexture` that samples one color attachment, so a material can show what a pass
 * drew: a minimap, a mirror, a security-camera screen, or the input of a post-processing effect. A pass never samples
 * the target it is drawing into (the texture is ignored in that pass). The attachments hold premultiplied color, as
 * blending writes it; built-in materials account for that when they sample one, so a target cleared to a
 * half-transparent color blends like that color.
 *
 * @example
 * ```ts
 * const minimap = new BrioRenderTarget("rt_minimap", { width: 256, height: 256 });
 * screen.material = new BrioMaterial("mat_screen", { texture: minimap.texture(), shading: "unlit" });
 * backend.beginPass({ target: minimap, viewport, clearColor: "#000000", viewProjection, parameters });
 * ```
 */
export class BrioRenderTarget {
    /** Name of the target, used in diagnostics. */
    public readonly name: string;
    /** Format of each color attachment, in attachment order. */
    public readonly colors: readonly RenderTargetColorFormat[];
    /** Whether the target has a depth buffer. */
    public readonly depth: boolean;
    /** How the color textures are sampled. */
    public readonly filter: TextureFilter;
    #width: number;
    #height: number;
    #version: number = 0;
    readonly #textures: BrioTexture[] = [];

    /**
     * Creates a render target. No GPU memory is used until a backend draws into it or samples it.
     *
     * @param name Name used in diagnostics
     * @param options Size, color formats, depth and sampling filter
     * @throws When `colors` is empty
     */
    constructor(name: string, options: BrioRenderTargetOptions) {
        this.name = name;
        this.#width = pixels(options.width);
        this.#height = pixels(options.height);
        const colors = options.colors ?? ["srgba8"];
        if (colors.length === 0) {
            throw new Error(`BrioRenderTarget '${name}': at least one color attachment is needed.`);
        }
        this.colors = Object.freeze([...colors]);
        this.depth = options.depth ?? true;
        this.filter = options.filter ?? "linear";
    }

    /** Width in pixels. */
    public get width(): number {
        return this.#width;
    }

    /** Height in pixels. */
    public get height(): number {
        return this.#height;
    }

    /** Increases on every size change, so backends know to reallocate their copy. */
    public get version(): number {
        return this.#version;
    }

    /**
     * Changes the size. Backends reallocate their copy on next use, and the content is lost.
     *
     * @param width New width in pixels (rounded down, at least 1)
     * @param height New height in pixels (rounded down, at least 1)
     */
    public resize(width: number, height: number): void {
        const w = pixels(width);
        const h = pixels(height);
        if (w === this.#width && h === this.#height) return;
        this.#width = w;
        this.#height = h;
        this.#version++;
    }

    /**
     * A texture that samples color attachment `index`, for use as `BrioMaterial.texture`. The same texture is
     * returned on every call.
     *
     * @param index Color attachment (defaults to `0`)
     * @returns The attachment's texture
     * @throws When the target has no such attachment
     */
    public texture(index: number = 0): BrioTexture {
        if (!Number.isInteger(index) || index < 0 || index >= this.colors.length) {
            throw new Error(
                `BrioRenderTarget '${this.name}': no color attachment ${index} (it has ${this.colors.length}).`,
            );
        }
        let texture = this.#textures[index];
        if (!texture) {
            // An empty source: a texture with a source URI would make the browser fetch it
            texture = new BrioTexture("");
            texture.filter = this.filter;
            texture.wrap = "clamp";
            attachments.set(texture, { target: this, index });
            this.#textures[index] = texture;
        }
        return texture;
    }
}

function pixels(value: number): number {
    return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}
