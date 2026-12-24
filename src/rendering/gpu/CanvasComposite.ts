type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * Copies `source` over `ctx` pixel by pixel in one rectangle, ignoring the transform and styles of the context.
 *
 * @internal
 */
export function copyCanvasRect(
    ctx: Context2D,
    source: CanvasImageSource,
    x: number,
    y: number,
    width: number,
    height: number,
): void {
    beginCopy(ctx);
    ctx.drawImage(source, x, y, width, height, x, y, width, height);
    ctx.restore();
}

function beginCopy(ctx: Context2D): void {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.imageSmoothingEnabled = false;
}

/**
 * The passes a GPU backend drew into its private canvas since the last `present()`: the union of their rectangles,
 * copied onto the 2D canvas in one `drawImage()`, and the rectangles whose 2D content is erased first (passes without
 * an opaque clear color). The space between viewports must be transparent on the private canvas, so the single copy
 * leaves the 2D content there as it was.
 *
 * @internal
 */
export class CanvasComposite {
    #left: number = 0;
    #top: number = 0;
    /** Below zero when no pass was added. */
    #right: number = -1;
    #bottom: number = -1;
    /** Rectangles to erase, four numbers each. */
    readonly #erase: number[] = [];
    #eraseCount: number = 0;

    /** Adds the rectangle of an ended pass, and to the erased ones when `erase` is set. */
    public add(x: number, y: number, width: number, height: number, erase: boolean): void {
        if (width <= 0 || height <= 0) return;
        const right = x + width;
        const bottom = y + height;
        if (this.#right < 0) {
            this.#left = x;
            this.#top = y;
            this.#right = right;
            this.#bottom = bottom;
        } else {
            this.#left = Math.min(this.#left, x);
            this.#top = Math.min(this.#top, y);
            this.#right = Math.max(this.#right, right);
            this.#bottom = Math.max(this.#bottom, bottom);
        }
        if (erase) {
            const rects = this.#erase;
            const at = this.#eraseCount * 4;
            rects[at] = x;
            rects[at + 1] = y;
            rects[at + 2] = width;
            rects[at + 3] = height;
            this.#eraseCount++;
        }
    }

    /**
     * Copies the added passes from `source` onto `ctx` and forgets them.
     *
     * @returns `false` when there was nothing to present
     */
    public present(ctx: Context2D | null, source: CanvasImageSource | undefined): boolean {
        const any = this.#right >= 0;
        if (any && ctx && source) {
            const x = this.#left;
            const y = this.#top;
            const w = this.#right - x;
            const h = this.#bottom - y;
            beginCopy(ctx);
            const rects = this.#erase;
            for (let i = 0; i < this.#eraseCount * 4; i += 4) {
                ctx.clearRect(rects[i], rects[i + 1], rects[i + 2], rects[i + 3]);
            }
            ctx.drawImage(source, x, y, w, h, x, y, w, h);
            ctx.restore();
        }
        this.#right = -1;
        this.#bottom = -1;
        this.#eraseCount = 0;
        return any;
    }
}
