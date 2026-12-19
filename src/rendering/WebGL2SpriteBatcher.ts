import type { SpriteDraw, SpriteImage } from "./contracts/RenderBackend";

/** Sprites per instance buffer (Godot's default batch size); a full buffer is drawn and refilled. */
export const SPRITE_BATCH_CAPACITY = 16384;
/** Floats per sprite: origin (2), edges (4), UV rectangle (4), opacity (1), padding (1). */
const FLOATS_PER_SPRITE = 12;
const STRIDE = FLOATS_PER_SPRITE * 4;

/** Instanced quad: four corners from `gl_VertexID`, placed in canvas pixels, then mapped to clip space. */
const SPRITE_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec2 aOrigin;
layout(location = 1) in vec4 aEdges;
layout(location = 2) in vec4 aUv;
layout(location = 3) in float aOpacity;
uniform vec2 uInvSize;
uniform vec2 uHalfTexel;
out highp vec2 vUv;
flat out highp vec4 vUvClamp;
out float vOpacity;
void main() {
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    vec2 p = aOrigin + aEdges.xy * corner.x + aEdges.zw * corner.y;
    vUv = mix(aUv.xy, aUv.zw, corner);
    // Like drawImage() with a source rectangle, filtering never reads texels outside it
    vUvClamp = vec4(aUv.xy + uHalfTexel, aUv.zw - uHalfTexel);
    vOpacity = aOpacity;
    gl_Position = vec4(p.x * uInvSize.x - 1.0, 1.0 - p.y * uInvSize.y, 0.0, 1.0);
}`;

/** Premultiplied texel times opacity, blended with `ONE, ONE_MINUS_SRC_ALPHA` like the 2D canvas. */
const SPRITE_FRAGMENT_SHADER = `#version 300 es
precision mediump float;
uniform sampler2D uImage;
in highp vec2 vUv;
flat in highp vec4 vUvClamp;
in float vOpacity;
out vec4 fragColor;
void main() {
    highp vec2 uv = clamp(vUv, vUvClamp.xy, max(vUvClamp.xy, vUvClamp.zw));
    fragColor = texture(uImage, uv) * vOpacity;
}`;

/** GPU copy of a sprite image. */
interface SpriteTexture {
    texture: WebGLTexture;
    width: number;
    height: number;
    /** Filter the texture currently samples with (`true`: linear). */
    smooth: boolean;
    /** Set when the image loads again (new `src`): uploaded again before its next use. */
    stale: boolean;
}

/** Natural size of `image`, `0` while an image element has not decoded. */
function imageWidth(image: SpriteImage): number {
    return "naturalWidth" in image ? (image.complete ? image.naturalWidth : 0) : image.width;
}
function imageHeight(image: SpriteImage): number {
    return "naturalHeight" in image ? (image.complete ? image.naturalHeight : 0) : image.height;
}

/**
 * Draws 2D sprites as instanced quads for `WebGL2Backend` (T-01): one instance per sprite in a pooled buffer, one
 * draw call per run of sprites that share an image, at most `SPRITE_BATCH_CAPACITY` per call. Images are uploaded
 * once, premultiplied, as 8-bit RGBA without sRGB decoding, so blending matches the 2D canvas.
 *
 * The caller (the backend) sets the framebuffer, viewport, scissor, blend and depth state, and forgets its cached
 * program, vertex array and texture bindings after a run: this class binds its own.
 *
 * @internal
 */
export class WebGL2SpriteBatcher {
    readonly #data = new Float32Array(SPRITE_BATCH_CAPACITY * FLOATS_PER_SPRITE);
    #count = 0;
    #program: WebGLProgram | null = null;
    #failed = false;
    #vao: WebGLVertexArrayObject | null = null;
    #buffer: WebGLBuffer | null = null;
    #uInvSize: WebGLUniformLocation | null = null;
    #uHalfTexel: WebGLUniformLocation | null = null;
    #textures = new WeakMap<SpriteImage, SpriteTexture>();
    #owned: WebGLTexture[] = [];
    /** Texture of the sprites in the buffer, and the image it came from. */
    #current: SpriteTexture | undefined;
    #lastImage: SpriteImage | undefined;
    #smooth = true;
    #drawCalls = 0;

    /** Draw calls issued since `begin()`. */
    public get drawCalls(): number {
        return this.#drawCalls;
    }

    /**
     * Prepares a run: compiles the program on first use, binds it and its vertex array, and sets the canvas size.
     *
     * @returns `false` when the program cannot be built (the caller draws through the 2D canvas)
     */
    public begin(
        gl: WebGL2RenderingContext,
        width: number,
        height: number,
        smooth: boolean,
    ): boolean {
        if (!this.#program && !this.#setup(gl)) return false;
        gl.useProgram(this.#program);
        gl.bindVertexArray(this.#vao);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform2f(this.#uInvSize, 2 / Math.max(1, width), 2 / Math.max(1, height));
        this.#smooth = smooth;
        this.#count = 0;
        this.#current = undefined;
        this.#lastImage = undefined;
        this.#drawCalls = 0;
        return true;
    }

    /** Adds one sprite; draws the buffer first when the image changes or the buffer is full. */
    public add(gl: WebGL2RenderingContext, sprite: Readonly<SpriteDraw>): void {
        const image = sprite.image;
        if (!image) return;
        let entry: SpriteTexture | undefined;
        if (image === this.#lastImage && this.#current && !this.#current.stale) {
            entry = this.#current;
        } else {
            entry = this.#textureOf(gl, image);
            if (!entry) return;
            if (entry !== this.#current) {
                this.flush(gl);
                this.#current = entry;
            }
            this.#lastImage = image;
        }
        if (this.#count === SPRITE_BATCH_CAPACITY) this.flush(gl);

        const width = entry.width;
        const height = entry.height;
        const whole = sprite.sw === 0 || sprite.sh === 0;
        const data = this.#data;
        const o = this.#count * FLOATS_PER_SPRITE;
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
        this.#count++;
    }

    /** Draws the sprites in the buffer with one instanced call. */
    public flush(gl: WebGL2RenderingContext): void {
        const entry = this.#current;
        if (this.#count === 0 || !entry) return;
        gl.bindTexture(gl.TEXTURE_2D, entry.texture);
        if (entry.smooth !== this.#smooth) {
            const filter = this.#smooth ? gl.LINEAR : gl.NEAREST;
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            entry.smooth = this.#smooth;
        }
        gl.uniform2f(this.#uHalfTexel, 0.5 / entry.width, 0.5 / entry.height);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.#data, 0, this.#count * FLOATS_PER_SPRITE);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.#count);
        this.#drawCalls++;
        this.#count = 0;
    }

    /** Forgets every GPU object after a context loss (they died with the context). */
    public reset(): void {
        this.#program = null;
        this.#failed = false;
        this.#vao = null;
        this.#buffer = null;
        this.#textures = new WeakMap();
        this.#owned = [];
        this.#current = undefined;
        this.#lastImage = undefined;
        this.#count = 0;
    }

    /** Deletes every GPU object this batcher created. */
    public dispose(gl: WebGL2RenderingContext | null): void {
        if (gl) {
            for (const texture of this.#owned) gl.deleteTexture(texture);
            if (this.#buffer) gl.deleteBuffer(this.#buffer);
            if (this.#vao) gl.deleteVertexArray(this.#vao);
            if (this.#program) gl.deleteProgram(this.#program);
        }
        this.reset();
    }

    #textureOf(gl: WebGL2RenderingContext, image: SpriteImage): SpriteTexture | undefined {
        let entry = this.#textures.get(image);
        if (entry && !entry.stale) return entry;
        const width = imageWidth(image);
        const height = imageHeight(image);
        // An image still loading (or broken) draws nothing, like drawImage()
        if (width === 0 || height === 0) return undefined;
        if (!entry) {
            const texture = gl.createTexture();
            this.#owned.push(texture);
            entry = { texture, width, height, smooth: this.#smooth, stale: false };
            this.#textures.set(image, entry);
            const created = entry;
            // A new src decodes into the same element: upload it again then
            (image as HTMLImageElement).addEventListener?.("load", () => {
                created.stale = true;
            });
        }
        // The buffer holds sprites of the previous texture: draw them before rebinding
        this.flush(gl);
        gl.bindTexture(gl.TEXTURE_2D, entry.texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        const filter = this.#smooth ? gl.LINEAR : gl.NEAREST;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        entry.width = width;
        entry.height = height;
        entry.smooth = this.#smooth;
        entry.stale = false;
        // The bound texture changed under the batch in progress
        this.#current = undefined;
        return entry;
    }

    #setup(gl: WebGL2RenderingContext): boolean {
        if (this.#failed) return false;
        const vs = gl.createShader(gl.VERTEX_SHADER);
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        const program = gl.createProgram();
        if (!vs || !fs || !program) {
            this.#failed = true;
            return false;
        }
        gl.shaderSource(vs, SPRITE_VERTEX_SHADER);
        gl.compileShader(vs);
        gl.shaderSource(fs, SPRITE_FRAGMENT_SHADER);
        gl.compileShader(fs);
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        const linked: unknown = gl.getProgramParameter(program, gl.LINK_STATUS);
        if (linked !== true) {
            gl.deleteProgram(program);
            this.#failed = true;
            return false;
        }
        this.#program = program;
        this.#uInvSize = gl.getUniformLocation(program, "uInvSize");
        this.#uHalfTexel = gl.getUniformLocation(program, "uHalfTexel");
        gl.useProgram(program);
        gl.uniform1i(gl.getUniformLocation(program, "uImage"), 0);

        this.#vao = gl.createVertexArray();
        this.#buffer = gl.createBuffer();
        gl.bindVertexArray(this.#vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.#data.byteLength, gl.STREAM_DRAW);
        const attribute = (location: number, size: number, offset: number): void => {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, STRIDE, offset);
            gl.vertexAttribDivisor(location, 1);
        };
        attribute(0, 2, 0);
        attribute(1, 4, 8);
        attribute(2, 4, 24);
        attribute(3, 1, 40);
        return true;
    }
}
