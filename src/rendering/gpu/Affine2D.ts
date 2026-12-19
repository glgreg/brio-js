/**
 * The transform calls shared by a 2D canvas context and `Affine2D`, so one function can build a frame on either: the
 * Canvas2D renderer applies it to the context, the GPU renderer to a matrix.
 *
 * @internal
 */
export interface Transform2DSink {
    translate(x: number, y: number): void;
    scale(x: number, y: number): void;
    rotate(angle: number): void;
    transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
}

/**
 * A 2D affine matrix `[a c e; b d f; 0 0 1]` with the semantics of the 2D canvas context: each call multiplies the
 * current matrix on the right, exactly like `ctx.translate()`, `ctx.scale()`, `ctx.rotate()` and `ctx.transform()`.
 * Mutable and allocation-free, for per-frame use. No graphics API calls.
 *
 * @internal Used by the compositor and the GPU sprite path.
 */
export class Affine2D implements Transform2DSink {
    public a = 1;
    public b = 0;
    public c = 0;
    public d = 1;
    public e = 0;
    public f = 0;

    /** Sets every coefficient (`ctx.setTransform()` order). */
    public set(a: number, b: number, c: number, d: number, e: number, f: number): this {
        this.a = a;
        this.b = b;
        this.c = c;
        this.d = d;
        this.e = e;
        this.f = f;
        return this;
    }

    /** Copies `other` into this matrix. */
    public copy(other: Readonly<Affine2D>): this {
        return this.set(other.a, other.b, other.c, other.d, other.e, other.f);
    }

    public translate(x: number, y: number): void {
        this.e += this.a * x + this.c * y;
        this.f += this.b * x + this.d * y;
    }

    public scale(x: number, y: number): void {
        this.a *= x;
        this.b *= x;
        this.c *= y;
        this.d *= y;
    }

    public rotate(angle: number): void {
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const a = this.a;
        const b = this.b;
        this.a = a * cos + this.c * sin;
        this.b = b * cos + this.d * sin;
        this.c = this.c * cos - a * sin;
        this.d = this.d * cos - b * sin;
    }

    public transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
        const ta = this.a;
        const tb = this.b;
        const tc = this.c;
        const td = this.d;
        this.a = ta * a + tc * b;
        this.b = tb * a + td * b;
        this.c = ta * c + tc * d;
        this.d = tb * c + td * d;
        this.e += ta * e + tc * f;
        this.f += tb * e + td * f;
    }
}
