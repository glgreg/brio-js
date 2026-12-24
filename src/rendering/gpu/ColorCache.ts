import { parseCanvasColor, srgbToLinear } from "../color";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A resolved color: `r, g, b` in `0..255` (sRGB) and alpha in `0..1`. */
export type ResolvedColor = readonly [r: number, g: number, b: number, a: number];

/**
 * Resolves CSS colors for the GPU backends, once per color: resolving goes through the `fillStyle` of a 2D context and
 * allocates, so it must not run per pass or per draw.
 *
 * @internal
 */
export class ColorCache {
    /** 2D context that parses the colors; without one only the forms of `parseCanvasColor()` are understood. */
    public context: Context2D | null = null;
    readonly #linear = new Map<string, Float32Array>();
    /** Resolved clear colors (`null` when unresolvable). */
    readonly #clear = new Map<string, ResolvedColor | null>();

    /**
     * Linear-light `[r, g, b, a]` of a CSS color.
     *
     * @param color Any CSS color
     * @returns The cached color (do not write to it), white when it cannot be resolved
     */
    public linear(color: string): Float32Array {
        let linear = this.#linear.get(color);
        if (!linear) {
            const rgba = this.#resolve(color) ?? [255, 255, 255, 1];
            linear = new Float32Array([
                srgbToLinear(rgba[0] / 255),
                srgbToLinear(rgba[1] / 255),
                srgbToLinear(rgba[2] / 255),
                rgba[3],
            ]);
            this.#linear.set(color, linear);
        }
        return linear;
    }

    /**
     * Writes the clear value of a pass into `out`: premultiplied like the shader output, and linear for a render
     * target, whose storage encodes it.
     *
     * @param out Four floats, overwritten (transparent when there is no usable color)
     * @param color CSS clear color of the pass, if any
     * @param linear Whether the pass draws into a render target
     * @returns Whether the color is opaque, so the pass covers what was under it
     */
    public clearValue(out: Float32Array, color: string | undefined, linear: boolean): boolean {
        const rgba = color ? this.#clearColorOf(color) : undefined;
        if (!rgba) {
            out.fill(0);
            return false;
        }
        for (let i = 0; i < 3; i++) {
            const c = rgba[i] / 255;
            out[i] = (linear ? srgbToLinear(c) : c) * rgba[3];
        }
        out[3] = rgba[3];
        return rgba[3] >= 1;
    }

    #clearColorOf(color: string): ResolvedColor | undefined {
        let rgba = this.#clear.get(color);
        if (rgba === undefined) {
            rgba = this.#resolve(color) ?? null;
            this.#clear.set(color, rgba);
        }
        return rgba ?? undefined;
    }

    /** Resolves any CSS color through the 2D context; `undefined` when it is not a color. */
    #resolve(color: string): ResolvedColor | undefined {
        const ctx = this.context;
        if (!ctx) return parseCanvasColor(color);
        const previous = ctx.fillStyle;
        ctx.fillStyle = "#000000";
        ctx.fillStyle = color;
        const normalized = ctx.fillStyle;
        ctx.fillStyle = previous;
        return typeof normalized === "string" ? parseCanvasColor(normalized) : undefined;
    }
}
