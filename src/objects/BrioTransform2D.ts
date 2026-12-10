import {
    ComponentStorage,
    DirtyFlag,
    VISUAL_FLAGS_OFFSET,
    VISUAL_VISIBILITY_OFFSET,
    VisualFlag,
    type VisualSlotOwner,
} from "../ecs/ComponentStorage";
import { clamp } from "../math/BrioMath";
import type { Vec2, Vec2Bool } from "../math/index";
import { BrioVec2, create } from "../math/vec2";

/**
 * Mirror flags of a `BrioTransform2D`. While the transform is bound to an ECS slot, the flags live as
 * `VisualFlag.FLIP_X` and `VisualFlag.FLIP_Y` bits in the slot's `visual` buffer, so direct writes such as
 * `transform.flip.x = true` reach the buffer and mark the transform dirty.
 */
class BrioFlip2D implements Vec2Bool {
    // Own enumerable accessors (defined in the constructor with shared functions), so `toEqual({ x, y })` and
    // spreading keep working as they did with the plain object this class replaces
    declare x: boolean;
    declare y: boolean;

    #x: boolean = false;
    #y: boolean = false;
    #visual?: Uint32Array;
    #offset: number = 0;
    readonly #onChange: () => void;

    static readonly #descriptors: PropertyDescriptorMap = {
        x: {
            get(this: BrioFlip2D): boolean {
                return this.#read(VisualFlag.FLIP_X);
            },
            set(this: BrioFlip2D, value: boolean) {
                this.#write(VisualFlag.FLIP_X, value);
            },
            enumerable: true,
        },
        y: {
            get(this: BrioFlip2D): boolean {
                return this.#read(VisualFlag.FLIP_Y);
            },
            set(this: BrioFlip2D, value: boolean) {
                this.#write(VisualFlag.FLIP_Y, value);
            },
            enumerable: true,
        },
    };

    constructor(onChange: () => void) {
        this.#onChange = onChange;
        Object.defineProperties(this, BrioFlip2D.#descriptors);
    }

    /** Moves the flags into `visual[offset]`, keeping the other bits of that slot. */
    public bind(visual: Uint32Array, offset: number): void {
        const x = this.x;
        const y = this.y;
        this.#visual = visual;
        this.#offset = offset;
        const others = visual[offset] & ~(VisualFlag.FLIP_X | VisualFlag.FLIP_Y);
        visual[offset] = others | (x ? VisualFlag.FLIP_X : 0) | (y ? VisualFlag.FLIP_Y : 0);
    }

    /** Copies the flags back out of the buffer. */
    public unbind(): void {
        if (!this.#visual) return;
        this.#x = this.x;
        this.#y = this.y;
        this.#visual = undefined;
    }

    #read(bit: VisualFlag): boolean {
        if (this.#visual) return (this.#visual[this.#offset] & bit) !== 0;
        return bit === VisualFlag.FLIP_X ? this.#x : this.#y;
    }

    #write(bit: VisualFlag, value: boolean): void {
        if (this.#visual) {
            const flags = this.#visual[this.#offset];
            this.#visual[this.#offset] = value ? flags | bit : flags & ~bit;
        } else if (bit === VisualFlag.FLIP_X) {
            this.#x = value;
        } else {
            this.#y = value;
        }
        this.#onChange();
    }
}

/**
 * Contract representing a 2D spatial transform component with local and world hierarchy support.
 */
export interface Transform2D {
    /** Local 2D position in pixels. */
    position: Vec2;
    /** Base unscaled dimensions in pixels. */
    size: Vec2;
    /** Initial unscaled dimensions recorded when the transform was initialized. */
    initialSize: Vec2;
    /** Effective rendered dimensions (`|size * scale|`) in pixels. */
    renderSize: Vec2;
    /** Scale multiplier along the X and Y axes. */
    scale: Vec2;
    /** Horizontal and vertical mirror flags. */
    flip: Vec2Bool;
    /** Normalized origin point in `[0, 1]` for rotation and skew. */
    pivot: Vec2;
    /** Clockwise rotation angle in radians. */
    rotation: number;
    /** Skew angles in radians along the X and Y axes. */
    skew: Vec2;
    /** Whether the object is visible during rendering. */
    visibility: boolean;
    /** Opacity factor clamped to `[0, 1]`. */
    opacity: number;
    /** Non-negative drawing order inside the object's `BrioLayer` (higher draws on top). */
    depth: number;
    /** Optional parent `BrioTransform2D` in the scene hierarchy. */
    parent?: BrioTransform2D;
    /** Read-only list of child `BrioTransform2D` nodes attached to this transform. */
    readonly children: readonly BrioTransform2D[];
}

/**
 * Concrete 2D spatial transformation class (`position`, `size`, `scale`, `rotation`, `skew`, `pivot`, `flip`, `visibility`, `opacity`, `layer`),
 * supporting parent-child scene hierarchy (`worldPosition`, `worldScale`, `worldRotation`) and direct ECS `ComponentStorage` binding.
 *
 * @example
 * ```ts
 * const parent = new BrioTransform2D({ x: 100, y: 50 }, { x: 64, y: 64 });
 * const child = new BrioTransform2D({ x: 20, y: 10 }, { x: 16, y: 16 });
 * parent.addChild(child);
 * console.log(child.worldPosition); // { x: 120, y: 60 }
 * ```
 */
export class BrioTransform2D implements Transform2D {
    #position: BrioVec2;
    #size: BrioVec2;
    #initialSize: Vec2;
    #renderSize: BrioVec2;
    #rotation: number = 0;
    #scale: BrioVec2;
    #pivot: BrioVec2;
    #skew: BrioVec2;
    readonly #flip: BrioFlip2D = new BrioFlip2D(() => {
        this.#markDirty();
    });
    #visibility: boolean = true;
    #opacity: number = 1;
    #depth: number = 1;

    #parent?: BrioTransform2D;
    #children: BrioTransform2D[] = [];
    #ecsStorage?: ComponentStorage;
    #entityId: number = -1;
    #visualOwner?: VisualSlotOwner;

    /**
     * Creates a new `BrioTransform2D` instance.
     *
     * @param position Initial 2D position `{ x, y }` (defaults to `{ x: 0, y: 0 }`)
     * @param size Initial base dimensions `{ x, y }` (defaults to `{ x: 0, y: 0 }`)
     * @example
     * ```ts
     * const transform = new BrioTransform2D({ x: 0, y: 0 }, { x: 32, y: 32 });
     * ```
     */
    constructor(position: Vec2 = create(0, 0), size: Vec2 = create(0, 0)) {
        this.#position = new BrioVec2(position.x, position.y, () => {
            this.#markDirty();
        });
        this.#initialSize = create(Math.abs(size.x), Math.abs(size.y));
        this.#renderSize = new BrioVec2(Math.abs(size.x), Math.abs(size.y));

        this.#size = new BrioVec2(size.x, size.y, (x, y) => {
            this.#flipSpriteVec2({ x, y });
            const absX = Math.abs(x);
            const absY = Math.abs(y);
            this.#size.setSilent(absX, absY);
            if (this.#initialSize.x === 0 && absX > 0) this.#initialSize.x = absX;
            if (this.#initialSize.y === 0 && absY > 0) this.#initialSize.y = absY;
            this.#updateRenderSize();
            this.#markDirty();
        });

        this.#scale = new BrioVec2(1, 1, (x, y) => {
            this.#flipSpriteVec2({ x, y });
            this.#updateRenderSize();
            this.#markDirty();
        });

        this.#pivot = new BrioVec2(0.5, 0.5, (x, y) => {
            this.#pivot.setSilent(clamp(x, 0, 1), clamp(y, 0, 1));
            this.#markDirty();
        });

        this.#skew = new BrioVec2(0, 0, () => {
            this.#markDirty();
        });
    }

    /**
     * Binds this transform's vectors and scalar fields directly to an entity slot in `ComponentStorage`.
     *
     * @param storage Target ECS `ComponentStorage`
     * @param entityId Allocated entity ID
     * @param adopt When `true`, adopts the values already stored in the slot (e.g. after a snapshot restore)
     * instead of writing the local transform state into it (defaults to `false`)
     * @returns This `BrioTransform2D` instance
     * @example
     * ```ts
     * transform.bindECS(world.storage, entityId);
     * ```
     */
    public bindECS(storage: ComponentStorage, entityId: number, adopt: boolean = false): this {
        this.#ecsStorage = storage;
        this.#entityId = entityId;
        const base = storage.getTransform2DOffset(entityId);
        const buf = storage.transform2D;

        this.#position.bindBuffer(buf, base, adopt);
        this.#size.bindBuffer(buf, base + 2, adopt);
        this.#scale.bindBuffer(buf, base + 4, adopt);
        this.#pivot.bindBuffer(buf, base + 6, adopt);
        this.#skew.bindBuffer(buf, base + 8, adopt);
        this.#renderSize.bindBuffer(buf, base + 10, adopt);
        const vis = storage.getVisualOffset(entityId) + VISUAL_VISIBILITY_OFFSET;
        // The object's own state stays authoritative for the flags until snapshots carry names (WP-10)
        this.#flip.bind(storage.visual, storage.getVisualOffset(entityId) + VISUAL_FLAGS_OFFSET);
        if (adopt) {
            this.#rotation = buf[base + 12];
            this.#opacity = buf[base + 13];
            this.#depth = buf[base + 14];
            this.#visibility = storage.visual[vis] !== 0;
        } else {
            buf[base + 12] = this.#rotation;
            buf[base + 13] = this.#opacity;
            buf[base + 14] = this.#depth;
            storage.visual[vis] = this.#visibility ? 1 : 0;
        }
        this.#visualOwner?.writeVisualSlot(storage.visual, storage.getVisualOffset(entityId));
        this.#visualOwner?.bindSlot?.(storage, entityId, adopt);
        return this;
    }

    /**
     * Detaches this transform from its ECS slot, keeping the last slot values as local state.
     * Called when the owning object is destroyed so later writes cannot corrupt a recycled slot.
     *
     * @returns This `BrioTransform2D` instance
     * @example
     * ```ts
     * transform.unbindECS();
     * ```
     */
    public unbindECS(): this {
        if (!this.#ecsStorage || this.#entityId < 0) return this;
        this.#visualOwner?.unbindSlot?.();
        const base = this.#ecsStorage.getTransform2DOffset(this.#entityId);
        const buf = this.#ecsStorage.transform2D;
        this.#rotation = buf[base + 12];
        this.#opacity = buf[base + 13];
        this.#depth = buf[base + 14];
        this.#visibility =
            this.#ecsStorage.visual[
                this.#ecsStorage.getVisualOffset(this.#entityId) + VISUAL_VISIBILITY_OFFSET
            ] !== 0;

        this.#flip.unbind();
        this.#position.unbindBuffer();
        this.#size.unbindBuffer();
        this.#scale.unbindBuffer();
        this.#pivot.unbindBuffer();
        this.#skew.unbindBuffer();
        this.#renderSize.unbindBuffer();
        this.#ecsStorage = undefined;
        this.#entityId = -1;
        return this;
    }

    /**
     * Registers the object whose asset ids and flags share this transform's `visual` slot; its `writeVisualSlot`
     * runs on every `bindECS`.
     *
     * @internal
     */
    public attachVisualOwner(owner: VisualSlotOwner): void {
        this.#visualOwner = owner;
    }

    /**
     * `visual` buffer of the slot this transform is bound to (`undefined` while unbound).
     *
     * @internal
     */
    public get visualBuffer(): Uint32Array | undefined {
        return this.#entityId >= 0 ? this.#ecsStorage?.visual : undefined;
    }

    /**
     * Start index of this transform's slot in `visualBuffer` (`-1` while unbound).
     *
     * @internal
     */
    public get visualOffset(): number {
        return this.#ecsStorage && this.#entityId >= 0
            ? this.#ecsStorage.getVisualOffset(this.#entityId)
            : -1;
    }

    /** Whether this transform is currently bound to an ECS slot. */
    public get isBoundToECS(): boolean {
        return this.#ecsStorage !== undefined && this.#entityId >= 0;
    }

    /**
     * Flags this transform (and its children) as changed so cached layers redraw on the next frame.
     * Setters call it automatically; call it manually after changes the transform cannot observe (e.g. swapping a sprite).
     *
     * @example
     * ```ts
     * player.transform.markDirty();
     * ```
     */
    public markDirty(): void {
        this.#markDirty();
    }

    /**
     * `transform2D` buffer of the slot this transform is bound to (`undefined` while unbound). The physics step
     * writes positions here (at `ecsOffset`) and then calls `markDirty()`.
     *
     * @internal
     */
    public get ecsBuffer(): Float32Array | undefined {
        return this.#entityId >= 0 ? this.#ecsStorage?.transform2D : undefined;
    }

    /**
     * Index of this transform's slot in `ecsBuffer` (`-1` while unbound).
     *
     * @internal
     */
    public get ecsOffset(): number {
        return this.#ecsStorage && this.#entityId >= 0
            ? this.#ecsStorage.getTransform2DOffset(this.#entityId)
            : -1;
    }

    /**
     * Local 2D coordinates (`x`, `y`) of the object in pixels.
     *
     * @default { x: 0, y: 0 }
     * @example
     * ```ts
     * player.transform.position.x += 200 * dt;
     * ```
     */
    public set position(position: Vec2) {
        this.#position.set(position.x, position.y);
    }
    public get position(): Vec2 {
        return this.#position;
    }

    /**
     * Computed world-space 2D position (top-left corner) accounting for the parent hierarchy, exactly as the
     * renderer places the object: each ancestor contributes its position, its rotation and skew around its own
     * pivot, and its scale. Allocates a new object; use `getWorldPosition(out)` in per-frame code.
     *
     * @example
     * ```ts
     * const worldPos = weapon.transform.worldPosition;
     * ```
     */
    public get worldPosition(): Vec2 {
        return this.getWorldPosition({ x: 0, y: 0 });
    }

    /**
     * Writes the world-space position (see `worldPosition`) into `out` without allocating.
     *
     * @param out Destination vector
     * @returns `out`
     * @example
     * ```ts
     * const hand = { x: 0, y: 0 };
     * game.update(() => sword.transform.getWorldPosition(hand));
     * ```
     */
    public getWorldPosition(out: { x: number; y: number }): {
        /** World x of the top-left corner. */
        x: number;
        /** World y of the top-left corner. */
        y: number;
    } {
        this.copyPosition(out);
        let parent = this.#parent;
        while (parent) {
            parent.#toParentFrame(out);
            parent = parent.#parent;
        }
        return out;
    }

    /**
     * Writes the local position into `out`. A bound transform is read from its ECS slot directly: the accessors of
     * a bound `BrioVec2` are not inlined by V8 and box every fractional value they return, so the per-object loops
     * of the engine (culling, collision events, sprite drawing) read positions through this.
     *
     * @param out Receives the local position
     * @returns `out`
     * @internal
     */
    public copyPosition(out: { x: number; y: number }): { x: number; y: number } {
        const storage = this.#ecsStorage;
        if (storage && this.#entityId >= 0) {
            const base = storage.getTransform2DOffset(this.#entityId);
            out.x = storage.transform2D[base];
            out.y = storage.transform2D[base + 1];
        } else {
            out.x = this.#position.x;
            out.y = this.#position.y;
        }
        return out;
    }

    /**
     * Maps `point` from this transform's child frame to its parent's frame, in place: scale, then rotation and
     * skew around the pivot, then translation (the same order the sprite renderer applies).
     */
    #toParentFrame(point: { x: number; y: number }): void {
        let x = point.x * this.#scale.x;
        let y = point.y * this.#scale.y;
        const rotation = this.rotation;
        const skewX = this.#skew.x;
        const skewY = this.#skew.y;
        if (rotation !== 0 || skewX !== 0 || skewY !== 0) {
            const px = this.#renderSize.x * this.#pivot.x;
            const py = this.#renderSize.y * this.#pivot.y;
            x -= px;
            y -= py;
            if (skewX !== 0 || skewY !== 0) {
                // ctx.transform(1, tan(skewX), tan(skewY), 1, 0, 0)
                const sx = x + y * Math.tan(skewY);
                const sy = x * Math.tan(skewX) + y;
                x = sx;
                y = sy;
            }
            if (rotation !== 0) {
                const cos = Math.cos(rotation);
                const sin = Math.sin(rotation);
                const rx = x * cos - y * sin;
                y = x * sin + y * cos;
                x = rx;
            }
            x += px;
            y += py;
        }
        point.x = this.#position.x + x;
        point.y = this.#position.y + y;
    }

    /**
     * Base unscaled dimensions (`x` width, `y` height) of the object in pixels.
     */
    public set size(size: Vec2) {
        this.#size.set(size.x, size.y);
    }
    public get size(): Vec2 {
        return this.#size;
    }

    /**
     * Initial unscaled dimensions recorded when the object's size was first non-zero.
     */
    public get initialSize(): Vec2 {
        return this.#initialSize;
    }

    /**
     * Computed rendering dimensions (`|size.x * scale.x|`, `|size.y * scale.y|`) in pixels.
     */
    public get renderSize(): Vec2 {
        return this.#renderSize;
    }

    /**
     * Local clockwise rotation angle of the object in radians around its `pivot`.
     *
     * @default 0
     */
    public set rotation(radian: number) {
        this.#rotation = radian;
        if (this.#ecsStorage && this.#entityId >= 0) {
            const base = this.#ecsStorage.getTransform2DOffset(this.#entityId);
            this.#ecsStorage.transform2D[base + 12] = radian;
        }
        this.#markDirty();
    }
    public get rotation(): number {
        if (this.#ecsStorage && this.#entityId >= 0) {
            const base = this.#ecsStorage.getTransform2DOffset(this.#entityId);
            return this.#ecsStorage.transform2D[base + 12];
        }
        return this.#rotation;
    }

    /**
     * Computed world-space rotation angle in radians accounting for parent hierarchy.
     */
    public get worldRotation(): number {
        return this.#parent ? this.#parent.worldRotation + this.rotation : this.rotation;
    }

    /**
     * Local scale multiplier of the object on the X and Y axes.
     *
     * @default { x: 1, y: 1 }
     */
    public set scale(scale: Vec2) {
        this.#scale.set(scale.x, scale.y);
    }
    public get scale(): Vec2 {
        return this.#scale;
    }

    /**
     * Computed world-space scale accounting for parent hierarchy.
     */
    public get worldScale(): Vec2 {
        if (!this.#parent) {
            return { x: this.#scale.x, y: this.#scale.y };
        }
        const ps = this.#parent.worldScale;
        return { x: ps.x * this.#scale.x, y: ps.y * this.#scale.y };
    }

    /**
     * Horizontal (`x`) and vertical (`y`) mirror flags. While bound to an ECS slot they live in the `visual` buffer
     * (`VisualFlag`), and direct writes such as `flip.x = true` mark the transform dirty too.
     */
    public set flip(flip: Vec2Bool) {
        this.#flip.x = flip.x;
        this.#flip.y = flip.y;
    }
    public get flip(): Vec2Bool {
        return this.#flip;
    }

    /**
     * Skew angles in radians along the X and Y axes relative to `pivot`.
     */
    public set skew(skew: Vec2) {
        this.#skew.set(skew.x, skew.y);
    }
    public get skew(): Vec2 {
        return this.#skew;
    }

    /**
     * Normalized pivot point in `[0, 1]` used as the origin for rotation and skew.
     */
    public set pivot(pivot: Vec2) {
        this.#pivot.set(pivot.x, pivot.y);
    }
    public get pivot(): Vec2 {
        return this.#pivot;
    }

    /**
     * Controls whether the object is rendered on the canvas.
     * When bound to an ECS slot the flag lives in the `visual` buffer, so checkpoints capture it.
     */
    public set visibility(visibility: boolean) {
        this.#visibility = visibility;
        if (this.#ecsStorage && this.#entityId >= 0) {
            this.#ecsStorage.visual[
                this.#ecsStorage.getVisualOffset(this.#entityId) + VISUAL_VISIBILITY_OFFSET
            ] = visibility ? 1 : 0;
        }
        this.#markDirty();
    }
    public get visibility(): boolean {
        if (this.#ecsStorage && this.#entityId >= 0) {
            return (
                this.#ecsStorage.visual[
                    this.#ecsStorage.getVisualOffset(this.#entityId) + VISUAL_VISIBILITY_OFFSET
                ] !== 0
            );
        }
        return this.#visibility;
    }

    /**
     * Opacity level clamped to `[0, 1]`.
     */
    public set opacity(opacity: number) {
        this.#opacity = clamp(opacity, 0, 1);
        if (this.#ecsStorage && this.#entityId >= 0) {
            const base = this.#ecsStorage.getTransform2DOffset(this.#entityId);
            this.#ecsStorage.transform2D[base + 13] = this.#opacity;
        }
        this.#markDirty();
    }
    public get opacity(): number {
        if (this.#ecsStorage && this.#entityId >= 0) {
            const base = this.#ecsStorage.getTransform2DOffset(this.#entityId);
            return this.#ecsStorage.transform2D[base + 13];
        }
        return this.#opacity;
    }

    /**
     * Drawing order inside the object's `BrioLayer` (higher values draw on top). Not to be confused with the
     * `BrioLayer` itself, which groups objects into composition planes. Negative values are converted to their
     * absolute value.
     *
     * @example
     * ```ts
     * shadow.transform.depth = 0;
     * player.transform.depth = 1; // drawn over the shadow in the same layer
     * ```
     */
    public set depth(depth: number) {
        this.#depth = Math.abs(depth);
        if (this.#ecsStorage && this.#entityId >= 0) {
            const base = this.#ecsStorage.getTransform2DOffset(this.#entityId);
            this.#ecsStorage.transform2D[base + 14] = this.#depth;
        }
        this.#markDirty();
    }
    public get depth(): number {
        if (this.#ecsStorage && this.#entityId >= 0) {
            const base = this.#ecsStorage.getTransform2DOffset(this.#entityId);
            return this.#ecsStorage.transform2D[base + 14];
        }
        return this.#depth;
    }

    /**
     * Optional parent `BrioTransform2D` in the scene hierarchy.
     */
    public get parent(): BrioTransform2D | undefined {
        return this.#parent;
    }

    public set parent(newParent: BrioTransform2D | undefined) {
        if (this.#parent === newParent) return;
        if (this.#parent) {
            this.#parent.removeChild(this);
        }
        if (newParent) {
            newParent.addChild(this);
        }
    }

    /**
     * Read-only array of child `BrioTransform2D` instances attached to this transform.
     */
    public get children(): readonly BrioTransform2D[] {
        return this.#children;
    }

    /**
     * Attaches `child` to this transform in the 2D hierarchy.
     *
     * @param child Child `BrioTransform2D` to attach
     * @returns This `BrioTransform2D` instance
     * @example
     * ```ts
     * player.transform.addChild(shield.transform);
     * ```
     */
    public addChild(child: BrioTransform2D): this {
        if (child === this) {
            throw new Error("BrioTransform2D cannot be a child of itself.");
        }
        if (child.#parent === this) return this;
        if (child.#parent) {
            child.#parent.removeChild(child);
        }
        child.#parent = this;
        this.#children.push(child);
        child.#markDirty();
        return this;
    }

    /**
     * Detaches `child` from this transform's children list.
     *
     * @param child Child `BrioTransform2D` to remove
     * @returns This `BrioTransform2D` instance
     */
    public removeChild(child: BrioTransform2D): this {
        const idx = this.#children.indexOf(child);
        if (idx !== -1) {
            this.#children.splice(idx, 1);
            child.#parent = undefined;
            child.#markDirty();
        }
        return this;
    }

    #markDirty(): void {
        if (this.#ecsStorage && this.#entityId >= 0) {
            this.#ecsStorage.markDirty(this.#entityId, DirtyFlag.TRANSFORM | DirtyFlag.RENDER);
        }
        for (let i = 0; i < this.#children.length; i++) {
            this.#children[i].#markDirty();
        }
    }

    #flipSprite(axis: "x" | "y", value: number) {
        if (axis === "x") {
            this.#flip.x = value < 0;
        } else {
            this.#flip.y = value < 0;
        }
    }

    #flipSpriteVec2(values: Vec2) {
        if (values.x < 0) this.#flipSprite("x", values.x);
        if (values.y < 0) this.#flipSprite("y", values.y);
    }

    #updateRenderSize() {
        this.#renderSize.setSilent(
            Math.abs(this.#size.x * this.#scale.x),
            Math.abs(this.#size.y * this.#scale.y),
        );
    }
}

export default BrioTransform2D;
