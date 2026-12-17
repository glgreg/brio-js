type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * A 2D affine matrix with the semantics of the Canvas 2D transform (`[a c e; b d f; 0 0 1]`, each operation
 * multiplied on the right, like `ctx.translate` / `ctx.rotate` / `ctx.scale` / `ctx.transform`).
 *
 * The compositor builds the matrix of a layer pass here and applies it with one `setTransform`, and the sprite
 * renderer composes each sprite onto a copy of it, so a sprite costs one `setTransform` instead of a
 * `save` / `restore` pair around relative transform calls (the approach of the Canvas renderers of Phaser and
 * PixiJS). The fields start as numbers, so V8 keeps them unboxed (`.keystone/standards.md`, "Numbers in hot paths").
 *
 * @internal
 */
export class CanvasMatrix {
    public a: number = 1;
    public b: number = 0;
    public c: number = 0;
    public d: number = 1;
    public e: number = 0;
    public f: number = 0;

    /** Sets the matrix to a uniform scale (the base transform of a context that maps logical pixels). */
    public setScale(scale: number): this {
        this.a = scale;
        this.b = 0;
        this.c = 0;
        this.d = scale;
        this.e = 0;
        this.f = 0;
        return this;
    }

    /** Copies `other` into this matrix. */
    public copy(other: CanvasMatrix): this {
        this.a = other.a;
        this.b = other.b;
        this.c = other.c;
        this.d = other.d;
        this.e = other.e;
        this.f = other.f;
        return this;
    }

    /** `ctx.translate(x, y)`. */
    public translate(x: number, y: number): this {
        this.e += this.a * x + this.c * y;
        this.f += this.b * x + this.d * y;
        return this;
    }

    /** `ctx.scale(x, y)`. */
    public scale(x: number, y: number): this {
        this.a *= x;
        this.b *= x;
        this.c *= y;
        this.d *= y;
        return this;
    }

    /** `ctx.rotate(angle)` (radians, clockwise on screen). */
    public rotate(angle: number): this {
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const a = this.a;
        const b = this.b;
        this.a = a * cos + this.c * sin;
        this.b = b * cos + this.d * sin;
        this.c = this.c * cos - a * sin;
        this.d = this.d * cos - b * sin;
        return this;
    }

    /**
     * `ctx.transform(1, sb, sc, 1, 0, 0)`: a shear (the sprite renderer passes `tan(skew.x)` and `tan(skew.y)`).
     */
    public shear(sb: number, sc: number): this {
        const a = this.a;
        const b = this.b;
        this.a = a + this.c * sb;
        this.b = b + this.d * sb;
        this.c = a * sc + this.c;
        this.d = b * sc + this.d;
        return this;
    }

    /** Applies the matrix to `ctx` (replacing its transform). */
    public applyTo(ctx: Context2D): void {
        ctx.setTransform(this.a, this.b, this.c, this.d, this.e, this.f);
    }
}
