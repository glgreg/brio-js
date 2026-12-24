import type { SpriteDraw, SpriteImage } from "../contracts/RenderBackend";

/** Sprites per instance buffer (Godot's default batch size); a full buffer is drawn and refilled. @internal */
export const SPRITE_BATCH_CAPACITY = 16384;
/** Floats per sprite: origin (2), edges (4), UV rectangle (4), opacity (1), padding (1). @internal */
export const FLOATS_PER_SPRITE = 12;

/** Natural width of `image`, `0` while an image element has not decoded. @internal */
export function imageWidth(image: SpriteImage): number {
    return "naturalWidth" in image ? (image.complete ? image.naturalWidth : 0) : image.width;
}

/** Natural height of `image`, `0` while an image element has not decoded. @internal */
export function imageHeight(image: SpriteImage): number {
    return "naturalHeight" in image ? (image.complete ? image.naturalHeight : 0) : image.height;
}

/** Whether the pixels of `image` can change without a `load` event (canvases; images and bitmaps cannot). @internal */
export function isDynamicImage(image: SpriteImage): boolean {
    return (
        !("naturalWidth" in image) &&
        !(typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap)
    );
}

/**
 * Writes `sprite` as instance `index` of `data` (`FLOATS_PER_SPRITE` floats): its parallelogram in canvas pixels, its
 * source rectangle in texture coordinates and its opacity.
 *
 * @internal
 * @param width Width of the image in pixels
 * @param height Height of the image in pixels
 */
export function packSprite(
    data: Float32Array,
    index: number,
    sprite: Readonly<SpriteDraw>,
    width: number,
    height: number,
): void {
    const whole = sprite.sw === 0 || sprite.sh === 0;
    const o = index * FLOATS_PER_SPRITE;
    data[o] = sprite.x;
    data[o + 1] = sprite.y;
    data[o + 2] = sprite.ux;
    data[o + 3] = sprite.uy;
    data[o + 4] = sprite.vx;
    data[o + 5] = sprite.vy;
    data[o + 6] = whole ? 0 : sprite.sx / width;
    data[o + 7] = whole ? 0 : sprite.sy / height;
    data[o + 8] = whole ? 1 : (sprite.sx + sprite.sw) / width;
    data[o + 9] = whole ? 1 : (sprite.sy + sprite.sh) / height;
    data[o + 10] = sprite.opacity;
}

/**
 * The canvas rectangle of an open sprite run and the bounding box of what was drawn in it, so that ending the run
 * copies only the pixels the sprites can cover (a sparse run copies a small part of the canvas).
 *
 * @internal
 */
export class SpriteRunRect {
    /** Rectangle of the run in canvas pixels, clipped to the canvas. */
    public left: number = 0;
    public top: number = 0;
    public right: number = 0;
    public bottom: number = 0;
    /** Rectangle to copy, set by `close()`. */
    public x: number = 0;
    public y: number = 0;
    public width: number = 0;
    public height: number = 0;
    #inkLeft: number = Infinity;
    #inkTop: number = Infinity;
    #inkRight: number = -Infinity;
    #inkBottom: number = -Infinity;

    /**
     * Starts a run over a rectangle of a `canvasWidth` x `canvasHeight` canvas.
     *
     * @returns `false` when the rectangle holds no pixel of the canvas
     */
    public open(
        x: number,
        y: number,
        width: number,
        height: number,
        canvasWidth: number,
        canvasHeight: number,
    ): boolean {
        const left = Math.max(0, Math.round(x));
        const top = Math.max(0, Math.round(y));
        const right = Math.min(canvasWidth, Math.round(x + width));
        const bottom = Math.min(canvasHeight, Math.round(y + height));
        if (right <= left || bottom <= top) return false;
        this.left = left;
        this.top = top;
        this.right = right;
        this.bottom = bottom;
        this.#inkLeft = Infinity;
        this.#inkTop = Infinity;
        this.#inkRight = -Infinity;
        this.#inkBottom = -Infinity;
        return true;
    }

    /** Extends the bounding box by the corners of `sprite`. */
    public include(sprite: Readonly<SpriteDraw>): void {
        const x0 = sprite.x;
        const x1 = x0 + sprite.ux;
        const x2 = x0 + sprite.vx;
        const x3 = x1 + sprite.vx;
        const y0 = sprite.y;
        const y1 = y0 + sprite.uy;
        const y2 = y0 + sprite.vy;
        const y3 = y1 + sprite.vy;
        this.#inkLeft = Math.min(this.#inkLeft, x0, x1, x2, x3);
        this.#inkRight = Math.max(this.#inkRight, x0, x1, x2, x3);
        this.#inkTop = Math.min(this.#inkTop, y0, y1, y2, y3);
        this.#inkBottom = Math.max(this.#inkBottom, y0, y1, y2, y3);
    }

    /**
     * Ends the run and computes the rectangle to copy (`x`, `y`, `width`, `height`).
     *
     * @returns `false` when the sprites cover no pixel
     */
    public close(): boolean {
        this.x = Math.max(this.left, Math.floor(this.#inkLeft));
        this.y = Math.max(this.top, Math.floor(this.#inkTop));
        this.width = Math.min(this.right, Math.ceil(this.#inkRight)) - this.x;
        this.height = Math.min(this.bottom, Math.ceil(this.#inkBottom)) - this.y;
        return this.width > 0 && this.height > 0;
    }
}
