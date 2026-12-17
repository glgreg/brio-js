import { BrioSprite } from "../assets/BrioSprite";
import { BrioGame } from "./BrioGame";
import { BrioObject2D } from "../objects/BrioObject2D";
import type { BrioTransform2D } from "../objects/BrioTransform2D";
import { BrioText } from "../objects/BrioText";
import { Vec2 } from "../math/index";
import { BrioAssetManager } from "./BrioAssetManager";
import { ScratchVec2 } from "../math/scratch";
import { CanvasMatrix } from "../rendering/CanvasMatrix";

/**
 * Screen anchor positions for the debug FPS counter overlay.
 *
 * @example
 * ```ts
 * game.debugging.render.fpsOverlay.position = "right-top";
 * ```
 */
export type CanvasFPSPosition =
    | "left-top"
    | "left-center"
    | "left-bottom"
    | "center-top"
    | "center-center"
    | "center-bottom"
    | "right-top"
    | "right-center"
    | "right-bottom";

/** Scratch local position of the sprite being drawn (read from the ECS slot without boxing). */
const SPRITE_POSITION = new ScratchVec2();
/** Matrix of the sprite being drawn on the fast path (layer matrix times the sprite's own transform). */
const SPRITE_MATRIX = new CanvasMatrix();
/** Render size of the sprite handed to the fast path. */
const DRAW_SIZE = new ScratchVec2();

/**
 * Applies the child frame of `transform` and of all its ancestors to `ctx`, root first: translation, rotation and
 * skew around the pivot, then scale (the same order as `BrioTransform2D.getWorldPosition`).
 */
function applyParentFrame(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    transform: BrioTransform2D,
): void {
    if (transform.parent) applyParentFrame(ctx, transform.parent);
    ctx.translate(transform.position.x, transform.position.y);
    const rotation = transform.rotation;
    const skew = transform.skew;
    if (rotation !== 0 || skew.x !== 0 || skew.y !== 0) {
        const px = transform.renderSize.x * transform.pivot.x;
        const py = transform.renderSize.y * transform.pivot.y;
        ctx.translate(px, py);
        if (rotation !== 0) ctx.rotate(rotation);
        if (skew.x !== 0 || skew.y !== 0)
            ctx.transform(1, Math.tan(skew.x), Math.tan(skew.y), 1, 0, 0);
        ctx.translate(-px, -py);
    }
    const scale = transform.scale;
    if (scale.x !== 1 || scale.y !== 1) ctx.scale(scale.x, scale.y);
}

/**
 * 2D Canvas renderer responsible for drawing `BrioObject2D` sprites, transforms, and visual debug overlays
 * (`grid`, `axisRulers`, `renderBounds`, `collisionBounds`, and `fpsOverlay`).
 */
export class BrioSpriteRenderer {
    #game: BrioGame;
    #ctx: CanvasRenderingContext2D | null;
    #assets: BrioAssetManager;
    #appliedMode?: "smooth" | "pixelated";
    #appliedSmoothness?: ImageSmoothingQuality;
    /**
     * Context whose transform the fast path left at a sprite's own matrix (rotated, skewed or mirrored sprite), so
     * the next axis-aligned sprite applies the layer transform again first; `null` when no sprite changed it.
     */
    #offBase: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
    /** Opacity of the sprite handed to the fast path. */
    #drawOpacity: number = 1;
    /** Most recent measured frames-per-second value displayed by `renderFPSOverlay`. */
    public gameLastFPS: number;

    /**
     * Creates a new `BrioSpriteRenderer` instance.
     *
     * @param game Owning `BrioGame` instance
     * @param assets Central `BrioAssetManager` registry
     * @param canvasContext 2D rendering context of the game canvas
     * @param gameScale Initial global scale factor
     * @param width Initial canvas width in pixels
     * @param height Initial canvas height in pixels
     * @param gameLastFPS Initial FPS counter value
     */
    constructor(
        game: BrioGame,
        assets: BrioAssetManager,
        canvasContext: CanvasRenderingContext2D | null,
        gameScale: number,
        width: number,
        height: number,
        gameLastFPS: number,
    ) {
        this.#game = game;
        this.#assets = assets;
        this.#ctx = canvasContext;
        void gameScale;
        void width;
        void height;
        this.gameLastFPS = gameLastFPS;
    }

    /**
     * Synchronizes `imageSmoothingEnabled` and `imageSmoothingQuality` on the 2D canvas context
     * only when `game.rendering.mode` or `game.rendering.smoothness` has changed.
     */
    public syncSmoothingState(): void {
        if (!this.#ctx) return;

        const mode = this.#game.rendering.mode;
        const smoothness = this.#game.rendering.smoothness;

        if (this.#appliedMode === mode && this.#appliedSmoothness === smoothness) {
            return;
        }

        if (mode === "smooth") {
            this.#ctx.imageSmoothingEnabled = true;
            this.#ctx.imageSmoothingQuality = smoothness;
        } else if (mode === "pixelated") {
            this.#ctx.imageSmoothingEnabled = false;
        }

        this.#appliedMode = mode;
        this.#appliedSmoothness = smoothness;
    }

    /**
     * Clears the entire 2D canvas viewport in a single operation.
     * Prevents ghosting artifacts left behind by rotated, skewed, or destroyed objects.
     */
    public clearScreen(): void {
        if (!this.#ctx) return;
        this.#ctx.clearRect(0, 0, this.#game.width, this.#game.height);
    }

    /**
     * Applies `game.rendering` smoothing settings to an auxiliary context (e.g. a `"static"` layer cache).
     *
     * @param ctx Target 2D context
     */
    public applySmoothingTo(
        ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    ): void {
        const mode = this.#game.rendering.mode;
        ctx.imageSmoothingEnabled = mode === "smooth";
        if (mode === "smooth") {
            ctx.imageSmoothingQuality = this.#game.rendering.smoothness;
        }
    }

    /**
     * Draws a single `BrioObject2D` onto `target` (the game canvas by default), applying `game.scale`, `transform.position`,
     * `transform.renderSize`, `transform.flip`, `transform.rotation`, `transform.skew`, `transform.pivot`, and `transform.opacity`.
     * When the sprite has a `sourceRect`, only that region of its image is drawn, scaled to the render size.
     * When `game.rendering.mode === "pixelated"`, translation coordinates are rounded to integer pixels to prevent Chromium sub-pixel shimmering.
     *
     * With `base` (the matrix the context holds, built by the compositor), a sprite object without a parent is drawn
     * without `save()` / `restore()`, which cost more than the draw itself for small sprites: an axis-aligned,
     * unmirrored sprite on whole logical pixels is drawn into its destination rectangle under the context's
     * transform as it is, and any other with one absolute `setTransform`. The context then keeps the last transform and opacity: the caller
     * restores them after the run of objects (the compositor wraps every layer in `save()` / `restore()`).
     *
     * @param object The `BrioObject2D` instance to render
     * @param target Destination context (defaults to the game canvas context)
     * @param base Current transform of `target`, enabling the fast path (internal; omit it otherwise)
     */
    public renderObject<T extends BrioObject2D>(
        object: T,
        target?: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
        base?: CanvasMatrix,
    ): void {
        const ctx = target ?? this.#ctx;
        if (!ctx || !object) return;
        // Read once: the accessors of ECS-bound transforms (visibility, opacity) look their slot up on every read,
        // and this runs once per drawn object per frame
        const transform = object.transform;
        if (!transform.visibility) return;
        const opacity = transform.opacity;
        if (opacity === 0) return;

        if (ctx === this.#ctx) {
            this.syncSmoothingState();
        }

        const renderSize = transform.renderSize;
        const size = transform.size;
        const renderWidth = renderSize.x || size.x;
        const renderHeight = renderSize.y || size.y;
        const isPixelated = this.#game.rendering.mode === "pixelated";

        // Text sets font, alignment and stroke state on the context, so it keeps the save() / restore() path
        if (base !== undefined && !transform.parent && !(object instanceof BrioText)) {
            // Numbers travel in scratch fields: loose floating-point arguments of a call that is not inlined are boxed
            DRAW_SIZE.x = renderWidth;
            DRAW_SIZE.y = renderHeight;
            this.#drawOpacity = opacity;
            this.#renderUnparented(object, ctx, base, isPixelated);
            return;
        }
        // The calls below are relative to the layer transform, which a sprite drawn before may have replaced
        if (base !== undefined && this.#offBase === ctx) {
            base.applyTo(ctx);
            this.#offBase = null;
        }

        ctx.save();

        // A child is drawn inside its ancestors' frames (D-01): game scale first, then every ancestor from the root
        // down, so the object's own transform below is relative to its parent
        let gameScale = this.#game.scale;
        const parent = transform.parent;
        if (parent) {
            if (gameScale !== 1) ctx.scale(gameScale, gameScale);
            applyParentFrame(ctx, parent);
            gameScale = 1;
        }

        // Scale or flipped scale for sprites
        const flip = transform.flip;
        const scaleX = (flip.x ? -1 : 1) * gameScale;
        const scaleY = (flip.y ? -1 : 1) * gameScale;
        // Offset for flipped sprites
        const offsetX = flip.x ? renderWidth * gameScale : 0;
        const offsetY = flip.y ? renderHeight * gameScale : 0;

        const position = transform.copyPosition(SPRITE_POSITION);
        const rawTx = position.x * gameScale + offsetX;
        const rawTy = position.y * gameScale + offsetY;

        ctx.translate(
            isPixelated ? Math.round(rawTx) : rawTx,
            isPixelated ? Math.round(rawTy) : rawTy,
        );

        // Scaling by 1 is the identity: skipped, as most sprites are unflipped at game scale 1
        if (scaleX !== 1 || scaleY !== 1) ctx.scale(scaleX, scaleY);

        let translated = false;
        const rotation = transform.rotation;
        const skew = transform.skew;
        const pivot = transform.pivot;
        const pivotX = renderWidth * pivot.x;
        const pivotY = renderHeight * pivot.y;

        if (rotation !== 0) {
            ctx.translate(pivotX, pivotY);
            ctx.rotate(rotation);
            translated = true;
        }

        if (skew.x !== 0 || skew.y !== 0) {
            if (!translated) {
                ctx.translate(pivotX, pivotY);
            }
            ctx.transform(1, Math.tan(skew.x), Math.tan(skew.y), 1, 0, 0);
            translated = true;
        }

        // Sprite opacity
        ctx.globalAlpha = opacity;
        const dx = translated ? -pivotX : 0;
        const dy = translated ? -pivotY : 0;

        if (object instanceof BrioText) {
            object.drawText(
                ctx,
                dx,
                dy,
                size.x > 0 ? renderWidth / size.x : 1,
                size.y > 0 ? renderHeight / size.y : 1,
            );
            ctx.restore();
            return;
        }

        const sprite = this.#assets.sprites.byId(object.spriteId) ?? BrioSprite.getEmptyInstance();

        // Sprite rendering: a sprite with a source rectangle (spritesheet cell, atlas region) draws only
        // that part of its image
        const source = sprite.sourceRect;
        if (source) {
            ctx.drawImage(
                sprite.element,
                source.x,
                source.y,
                source.width,
                source.height,
                dx,
                dy,
                renderWidth,
                renderHeight,
            );
        } else {
            ctx.drawImage(sprite.element, dx, dy, renderWidth, renderHeight);
        }

        ctx.restore();
    }

    /**
     * Fast path of `renderObject()` for a sprite object without a parent: the same placement as the `save()` /
     * `restore()` path, either folded into the destination rectangle (axis-aligned, unmirrored, whole pixels) or
     * built on a copy of `base` and applied with one `setTransform`.
     */
    #renderUnparented(
        object: BrioObject2D,
        ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
        base: CanvasMatrix,
        isPixelated: boolean,
    ): void {
        const renderWidth = DRAW_SIZE.x;
        const renderHeight = DRAW_SIZE.y;
        const opacity = this.#drawOpacity;
        const transform = object.transform;
        const gameScale = this.#game.scale;
        const flip = transform.flip;
        const scaleX = (flip.x ? -1 : 1) * gameScale;
        const scaleY = (flip.y ? -1 : 1) * gameScale;
        const offsetX = flip.x ? renderWidth * gameScale : 0;
        const offsetY = flip.y ? renderHeight * gameScale : 0;
        const position = transform.copyPosition(SPRITE_POSITION);
        const rawTx = position.x * gameScale + offsetX;
        const rawTy = position.y * gameScale + offsetY;

        const tx = isPixelated ? Math.round(rawTx) : rawTx;
        const ty = isPixelated ? Math.round(rawTy) : rawTy;
        const rotation = transform.rotation;
        const skew = transform.skew;
        const sprite = this.#assets.sprites.byId(object.spriteId) ?? BrioSprite.getEmptyInstance();
        const source = sprite.sourceRect;

        const w = renderWidth * scaleX;
        const h = renderHeight * scaleY;
        if (
            rotation === 0 &&
            skew.x === 0 &&
            skew.y === 0 &&
            scaleX > 0 &&
            scaleY > 0 &&
            (tx | 0) === tx &&
            (ty | 0) === ty &&
            (w | 0) === w &&
            (h | 0) === h
        ) {
            // Axis-aligned, unmirrored, on whole logical pixels: the translation and scale go into the destination
            // rectangle, under the layer transform itself, so the context transform does not change at all. Only
            // whole numbers: `drawImage` is not a fast API call, so V8 allocates a heap number for every fractional
            // argument, while `setTransform` below takes them unboxed
            if (this.#offBase === ctx) {
                base.applyTo(ctx);
                this.#offBase = null;
            }
            ctx.globalAlpha = opacity;
            if (source) {
                ctx.drawImage(
                    sprite.element,
                    source.x,
                    source.y,
                    source.width,
                    source.height,
                    tx,
                    ty,
                    w,
                    h,
                );
            } else {
                ctx.drawImage(sprite.element, tx, ty, w, h);
            }
            return;
        }

        const m = SPRITE_MATRIX.copy(base);
        m.translate(tx, ty);
        if (scaleX !== 1 || scaleY !== 1) m.scale(scaleX, scaleY);

        let translated = false;
        const pivot = transform.pivot;
        const pivotX = renderWidth * pivot.x;
        const pivotY = renderHeight * pivot.y;
        if (rotation !== 0) {
            m.translate(pivotX, pivotY);
            m.rotate(rotation);
            translated = true;
        }
        if (skew.x !== 0 || skew.y !== 0) {
            if (!translated) m.translate(pivotX, pivotY);
            m.shear(Math.tan(skew.x), Math.tan(skew.y));
            translated = true;
        }
        m.applyTo(ctx);
        this.#offBase = ctx;
        ctx.globalAlpha = opacity;
        const dx = translated ? -pivotX : 0;
        const dy = translated ? -pivotY : 0;

        if (source) {
            ctx.drawImage(
                sprite.element,
                source.x,
                source.y,
                source.width,
                source.height,
                dx,
                dy,
                renderWidth,
                renderHeight,
            );
        } else {
            ctx.drawImage(sprite.element, dx, dy, renderWidth, renderHeight);
        }
    }

    /**
     * Clears the canvas region occupied by a specific `BrioObject2D`, accounting for its scale, rotation, and skew.
     *
     * @param gameObject The `BrioObject2D` whose rendered area should be cleared
     */
    public clearObject<T extends BrioObject2D>(gameObject: T): void {
        if (!this.#ctx || !gameObject) {
            return;
        }

        const gameScale = this.#game.scale;
        const renderWidth = gameObject.transform.renderSize.x || gameObject.transform.size.x;
        const renderHeight = gameObject.transform.renderSize.y || gameObject.transform.size.y;

        this.#ctx.save();

        if (
            gameObject.transform.rotation !== 0 ||
            gameObject.transform.skew.x !== 0 ||
            gameObject.transform.skew.y !== 0
        ) {
            const scaleX = (gameObject.transform.flip.x ? -1 : 1) * gameScale;
            const scaleY = (gameObject.transform.flip.y ? -1 : 1) * gameScale;
            const offsetX = gameObject.transform.flip.x ? renderWidth * gameScale : 0;
            const offsetY = gameObject.transform.flip.y ? renderHeight * gameScale : 0;

            this.#ctx.translate(
                gameObject.transform.position.x * gameScale + offsetX,
                gameObject.transform.position.y * gameScale + offsetY,
            );
            this.#ctx.scale(scaleX, scaleY);
            this.#ctx.translate(
                renderWidth * gameObject.transform.pivot.x,
                renderHeight * gameObject.transform.pivot.y,
            );
            if (gameObject.transform.rotation !== 0) {
                this.#ctx.rotate(gameObject.transform.rotation);
            }
            if (gameObject.transform.skew.x !== 0 || gameObject.transform.skew.y !== 0) {
                this.#ctx.transform(
                    1,
                    Math.tan(gameObject.transform.skew.x),
                    Math.tan(gameObject.transform.skew.y),
                    1,
                    0,
                    0,
                );
            }
            this.#ctx.clearRect(
                -renderWidth * gameObject.transform.pivot.x - 1,
                -renderHeight * gameObject.transform.pivot.y - 1,
                renderWidth + 2,
                renderHeight + 2,
            );
        } else {
            this.#ctx.scale(gameScale, gameScale);
            this.#ctx.clearRect(
                gameObject.transform.position.x - 1,
                gameObject.transform.position.y - 1,
                renderWidth + 2,
                renderHeight + 2,
            );
        }

        this.#ctx.restore();
    }

    /**
     * Renders red wireframe outlines for `objects` with active colliders when `game.debugging.render.showCollisionBounds` is `true`.
     *
     * @param objects Objects to outline (in the current context transform, e.g. a camera pass)
     */
    public renderCollisions(objects: readonly BrioObject2D[]): void {
        const gameScale = this.#game.scale;
        for (let i = 0; i < objects.length; i++) {
            const gameObject = objects[i];
            if (
                this.#ctx &&
                gameObject.collision &&
                gameObject.collision.enabled &&
                gameObject.collision.colliderType
            ) {
                this.#ctx.save();
                this.#ctx.scale(gameScale, gameScale);
                this.#ctx.beginPath();

                switch (gameObject.collision.shape) {
                    case "square":
                    case "rectangle":
                        this.#ctx.rect(
                            gameObject.transform.position.x + gameObject.collision.pos.x,
                            gameObject.transform.position.y + gameObject.collision.pos.y,
                            gameObject.collision.size.x,
                            gameObject.collision.size.y,
                        );
                        break;
                    case "circle":
                        this.#ctx.arc(
                            gameObject.transform.position.x +
                                (gameObject.collision.pos.x + gameObject.collision.size.x / 2),
                            gameObject.transform.position.y +
                                (gameObject.collision.pos.y + gameObject.collision.size.y / 2),
                            gameObject.collision.size.x / 2,
                            0,
                            2 * Math.PI,
                        );
                        break;
                }

                this.#ctx.lineWidth = 2 / gameScale;
                this.#ctx.strokeStyle = "#F00";
                this.#ctx.stroke();
                this.#ctx.closePath();

                this.#ctx.restore();
            }
        }
    }

    /**
     * Renders green bounding-box outlines around the `renderSize` of `objects` when `game.debugging.render.showRenderBounds` is `true`.
     *
     * @param objects Objects to outline (in the current context transform, e.g. a camera pass)
     */
    public renderBounds(objects: readonly BrioObject2D[]): void {
        const gameScale = this.#game.scale;
        for (let i = 0; i < objects.length; i++) {
            const gameObject = objects[i];
            if (this.#ctx) {
                const renderWidth =
                    gameObject.transform.renderSize.x || gameObject.transform.size.x;
                const renderHeight =
                    gameObject.transform.renderSize.y || gameObject.transform.size.y;

                this.#ctx.save();

                this.#ctx.scale(gameScale, gameScale);
                this.#ctx.beginPath();
                this.#ctx.rect(
                    gameObject.transform.position.x,
                    gameObject.transform.position.y,
                    renderWidth,
                    renderHeight,
                );
                this.#ctx.lineWidth = 2 / gameScale;
                this.#ctx.strokeStyle = "#0F0";
                this.#ctx.stroke();
                this.#ctx.closePath();

                this.#ctx.restore();
            }
        }
    }

    /**
     * Renders a coordinate alignment grid across the canvas with cell dimensions `(gridX, gridY)`.
     *
     * @param gridX Cell width in pixels
     * @param gridY Cell height in pixels
     */
    public renderGrid(gridX: number, gridY: number): void {
        const ctx = this.#ctx;
        if (!ctx) return;
        const maxWidth = this.#game.width;
        const maxHeight = this.#game.height;

        const cellWidth = Math.max(1, gridX);
        const cellHeight = Math.max(1, gridY);

        const maxAxis = Math.max(maxWidth, maxHeight);
        const maxRowsOrCols = maxAxis / Math.min(cellWidth, cellHeight);

        for (let i = 1; i <= maxRowsOrCols; i++) {
            const currentHeight = cellHeight * i;
            const currentWidth = cellWidth * i;

            // Draws the X axis grid line
            ctx.beginPath();
            ctx.moveTo(0, currentHeight);
            ctx.lineTo(maxWidth, currentHeight);
            ctx.lineWidth = 1;
            ctx.strokeStyle = "#DDD";
            ctx.stroke();
            ctx.closePath();

            // Draws the Y axis grid line
            ctx.beginPath();
            ctx.moveTo(currentWidth, 0);
            ctx.lineTo(currentWidth, maxHeight);
            ctx.lineWidth = 1;
            ctx.strokeStyle = "#DDD";
            ctx.stroke();
            ctx.closePath();
        }
    }

    /**
     * Renders horizontal and vertical center axis rulers across the middle of the canvas.
     */
    public renderAxisRulers(): void {
        const ctx = this.#ctx;
        if (!ctx) return;
        const gameWidth = this.#game.width;
        const gameHeight = this.#game.height;
        const midWidth = gameWidth / 2;
        const midHeight = gameHeight / 2;

        // Draws the mid X line
        ctx.beginPath();
        ctx.lineWidth = 2;
        ctx.moveTo(0, midHeight);
        ctx.lineTo(gameWidth, midHeight);
        ctx.strokeStyle = "#DDD";
        ctx.stroke();
        ctx.closePath();

        // Draws the mid Y line
        ctx.beginPath();
        ctx.lineWidth = 3;
        ctx.moveTo(midWidth, 0);
        ctx.lineTo(midWidth, gameHeight);
        ctx.strokeStyle = "#DDD";
        ctx.stroke();
        ctx.closePath();
    }

    /**
     * Renders the real-time FPS counter overlay at the specified screen anchor.
     *
     * @param position Screen anchor position
     * @param offset Margin offset in pixels from the canvas edge
     * @param size Font and box base size in pixels
     * @param backgroundColor Box fill CSS color
     * @param textColor Text fill CSS color
     */
    public renderFPSOverlay(
        position: CanvasFPSPosition,
        offset: number,
        size: number,
        backgroundColor: string,
        textColor: string,
    ): void {
        if (!this.#ctx) return;

        const gameWidth = this.#game.width;
        const gameHeight = this.#game.height;
        let pos: Vec2 = { x: 0, y: 0 };
        const off = offset;

        const containerHeight = size * 1.5;
        const containerWidth = containerHeight * 2.25;

        const centerX = gameWidth / 2 - containerHeight;
        const centerY = gameHeight / 2 - containerHeight;
        const bottomY = gameHeight - (containerHeight + off);
        const rightX = gameWidth - (containerWidth + off);

        // prettier-ignore
        switch (position) {
            case "left-top": pos = { x: off, y: off }; break;
            case "left-center": pos = { x: off, y: centerY }; break;
            case "left-bottom": pos = { x: off, y: bottomY }; break;

            case "center-top": pos = { x: centerX, y: off }; break;
            case "center-center": pos = { x: centerX, y: centerY }; break;
            case "center-bottom": pos = { x: centerX, y: bottomY }; break;

            case "right-top": pos = { x: rightX, y: off }; break;
            case "right-center": pos = { x: rightX, y: centerY }; break;
            case "right-bottom": pos = { x: rightX, y: bottomY }; break;
        }

        // Draws the background box
        this.#ctx.fillStyle = backgroundColor;
        this.#ctx.fillRect(pos.x, pos.y, containerWidth, containerHeight);

        // Draws the FPS text
        this.#ctx.textRendering = "optimizeLegibility";
        this.#ctx.font = `${size}px monospace`;
        this.#ctx.fillStyle = textColor;
        this.#ctx.fillText(this.gameLastFPS.toFixed(1), pos.x + size / 2, pos.y + size * 1.1);
    }
}
