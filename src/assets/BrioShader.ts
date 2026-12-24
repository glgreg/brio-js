/** One language variant of a `BrioShader`: its two hooks, inline or in a file. */
export interface BrioShaderVariant {
    /** Fragment hook (`surface`): runs per pixel after the base color and texture and before lighting. */
    fragment?: string;
    /** Vertex hook (`vertex`): runs per vertex, in object space, before the world transform. */
    vertex?: string;
    /**
     * URL of a file with the hooks, loaded by `preload()`: the fragment hook, then optionally the vertex hook after a
     * line containing only `// @vertex`.
     */
    url?: string;
}

/**
 * Source options of a `BrioShader`: a GLSL variant, a WGSL variant or both. The options `fragment`, `vertex` and `url`
 * are the short form of `glsl`.
 */
export interface BrioShaderOptions {
    /**
     * GLSL ES 3.00 code defining `void surface(inout BrioSurface s)`, plus any `uniform` it reads. Runs per pixel
     * after the base color and texture and before lighting.
     */
    fragment?: string;
    /**
     * GLSL ES 3.00 code defining `void vertex(inout vec3 position, inout vec3 normal)` in object space, plus any
     * `uniform` it reads. Runs per vertex before the world transform.
     */
    vertex?: string;
    /**
     * URL of a `.glsl` file loaded by `preload()`. The file holds the fragment hook; a vertex hook can follow a line
     * containing only `// @vertex`.
     */
    url?: string;
    /** The GLSL ES 3.00 variant, used by the WebGL2 backend (instead of `fragment`, `vertex` and `url`). */
    glsl?: BrioShaderVariant;
    /**
     * The WGSL variant, used by the WebGPU backend: `fn surface(s: ptr<function, BrioSurface>)` and
     * `fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>)`. A hook that reads
     * `material.parameters` declares them as `struct BrioParameters { name: type, ... }` (`f32`, `vec2f`, `vec3f` or
     * `vec4f` fields) and reads `parameters.name`.
     */
    wgsl?: BrioShaderVariant;
    /** Source limit in characters, against oversized or hostile files (defaults to `65536`). */
    maxLength?: number;
}

/** The loaded hooks of one language variant of a `BrioShader`. */
export interface BrioShaderHooks {
    /** Fragment hook source (`surface`). */
    readonly fragment?: string | undefined;
    /** Vertex hook source (`vertex`). */
    readonly vertex?: string | undefined;
}

/** Marker line separating the fragment hook from the vertex hook in a shader file. */
const VERTEX_MARKER = /^\s*\/\/\s*@vertex\s*$/m;
/** Prefix reserved for engine identifiers: user hooks may not declare names starting with it. */
const RESERVED_PREFIX = /\bbrio_\w*/;

let nextShaderId = 1;

/**
 * Custom shader code for a `BrioMaterial` (`BrioShader`): small hooks that change what the built-in pipeline computes,
 * while lighting, shadows, fog and tone mapping keep working. Use it for water, holograms, dissolves, wind and other
 * animated surfaces. Loaded like any asset (`preload()`), shared by name or by reference, and recompiled when its
 * source changes (`shader.fragment = ...`).
 *
 * The fragment hook edits a `BrioSurface`:
 *
 * ```glsl
 * struct BrioSurface {
 *     vec3 baseColor;      // linear color after `material.color` and `material.texture`
 *     float opacity;
 *     vec3 normal;         // world-space unit normal
 *     vec3 emissive;       // linear light added after lighting
 *     float roughness;     // "standard" shading
 *     float metalness;
 *     vec3 worldPosition;
 *     vec2 uv;
 * };
 * ```
 *
 * Built-ins available to both hooks: `TIME` (`game.time` in seconds) and `CAMERA_POSITION`. Every
 * `material.parameters` entry is uploaded to the uniform of the same name: numbers to `float`, `[x, y]` /
 * `[x, y, z]` / `[x, y, z, w]` arrays to vectors, and CSS color strings to linear `vec3`. Names starting with
 * `brio_` are reserved. A shader that fails to compile is logged once (with the driver message and line numbers of
 * the generated source) and the material falls back to the built-in shader. The Canvas2D fallback draws the plain
 * material, and the shadow pass ignores the vertex hook.
 *
 * GLSL (WebGL2) and WGSL (WebGPU) are separate languages, kept as separate variants of one shader: the engine never
 * translates one into the other. Give both (`glsl` and `wgsl`) to run on either backend. Under `renderBackend: "auto"`,
 * a game with a GLSL-only shader runs on WebGL2, and the console names that shader; under an explicit `"webgpu"` its
 * materials use the built-in shader.
 *
 * @example
 * ```ts
 * const water = new BrioShader("shd_water", {
 *     vertex: `
 *         uniform float uWaveHeight;
 *         void vertex(inout vec3 position, inout vec3 normal) {
 *             position.y += sin(position.x * 2.0 + TIME * 1.5) * uWaveHeight;
 *         }`,
 *     fragment: `
 *         uniform vec3 uDeepColor;
 *         void surface(inout BrioSurface s) {
 *             float crest = 0.5 + 0.5 * sin(s.worldPosition.x * 2.0 + TIME * 1.5);
 *             s.baseColor = mix(uDeepColor, s.baseColor, crest);
 *             s.roughness = 0.1;
 *         }`,
 * });
 * game.preload(() => [
 *     water,
 *     new BrioMaterial("mat_water", {
 *         shading: "standard",
 *         color: "#5fb3d9",
 *         shader: "shd_water",
 *         parameters: { uWaveHeight: 0.15, uDeepColor: "#0b3c5d" },
 *     }),
 * ]);
 * ```
 * @example
 * ```ts
 * // One shader for both GPU backends
 * new BrioShader("shd_glow", {
 *     glsl: {
 *         fragment: `
 *             uniform vec3 uGlow;
 *             void surface(inout BrioSurface s) { s.emissive += uGlow * (0.5 + 0.5 * sin(TIME)); }`,
 *     },
 *     wgsl: {
 *         fragment: `
 *             struct BrioParameters { uGlow: vec3f };
 *             fn surface(s: ptr<function, BrioSurface>) {
 *                 (*s).emissive += parameters.uGlow * (0.5 + 0.5 * sin(TIME));
 *             }`,
 *     },
 * });
 * ```
 */
export class BrioShader {
    readonly #name: string;
    readonly #id: number = nextShaderId++;
    readonly #url?: string;
    readonly #wgslUrl?: string;
    readonly #maxLength: number = 0;
    #fragment?: string;
    #vertex?: string;
    #wgsl?: BrioShaderHooks;
    #version: number = 0;
    #loaded: boolean;

    /**
     * Creates a new `BrioShader`.
     *
     * @param name Unique asset name (materials reference it through `shader`)
     * @param options Inline hooks or a `url`
     * @throws {Error} When an inline hook exceeds `maxLength` or uses a reserved `brio_` name
     */
    constructor(name: string, options: BrioShaderOptions = {}) {
        this.#name = name;
        const glsl = options.glsl ?? options;
        this.#url = glsl.url;
        this.#wgslUrl = options.wgsl?.url;
        this.#maxLength = Math.max(1, options.maxLength ?? 65536);
        this.#fragment = this.#checked(glsl.fragment);
        this.#vertex = this.#checked(glsl.vertex);
        this.#wgsl = this.#checkedHooks(options.wgsl);
        this.#loaded = this.#url === undefined && this.#wgslUrl === undefined;
    }

    /** Unique asset name. */
    public get name(): string {
        return this.#name;
    }

    /** Process-unique numeric id (part of the program cache key). */
    public get id(): number {
        return this.#id;
    }

    /** Incremented on every source change; backends recompile when it differs from what they built. */
    public get version(): number {
        return this.#version;
    }

    /** Whether the source is available (inline, or `load()` finished). */
    public get isLoaded(): boolean {
        return this.#loaded;
    }

    /** URL of the `.glsl` file, if the GLSL variant is loaded from one. */
    public get url(): string | undefined {
        return this.#url;
    }

    /** URL of the `.wgsl` file, if the WGSL variant is loaded from one. */
    public get wgslUrl(): string | undefined {
        return this.#wgslUrl;
    }

    /** Whether the shader has a GLSL variant (WebGL2), loaded or still to be loaded from its file. */
    public get hasGlsl(): boolean {
        return Boolean(this.#fragment || this.#vertex || (this.#url && !this.#loaded));
    }

    /** Whether the shader has a WGSL variant (WebGPU), loaded or still to be loaded from its file. */
    public get hasWgsl(): boolean {
        return Boolean(
            this.#wgsl?.fragment || this.#wgsl?.vertex || (this.#wgslUrl && !this.#loaded),
        );
    }

    /**
     * GLSL fragment hook source (`surface()`); assigning it recompiles the shader on the next draw (hot reload).
     *
     * @throws {Error} When the source exceeds `maxLength` or uses a reserved `brio_` name
     */
    public get fragment(): string | undefined {
        return this.#fragment;
    }
    public set fragment(source: string | undefined) {
        this.#fragment = this.#checked(source);
        this.#version++;
    }

    /**
     * GLSL vertex hook source (`vertex()`); assigning it recompiles the shader on the next draw.
     *
     * @throws {Error} When the source exceeds `maxLength` or uses a reserved `brio_` name
     */
    public get vertex(): string | undefined {
        return this.#vertex;
    }
    public set vertex(source: string | undefined) {
        this.#vertex = this.#checked(source);
        this.#version++;
    }

    /**
     * Hooks of the WGSL variant; assigning them recompiles the shader on the next draw.
     *
     * @throws {Error} When a source exceeds `maxLength` or uses a reserved `brio_` name
     * @example
     * ```ts
     * shader.wgsl = { fragment: "fn surface(s: ptr<function, BrioSurface>) { (*s).roughness = 0.2; }" };
     * ```
     */
    public get wgsl(): BrioShaderHooks | undefined {
        return this.#wgsl;
    }
    public set wgsl(hooks: BrioShaderHooks | undefined) {
        this.#wgsl = this.#checkedHooks(hooks);
        this.#version++;
    }

    /**
     * Fetches the files given as `url` (called by `preload()`); resolves at once for inline shaders.
     *
     * @returns This shader
     * @throws {Error} When a file cannot be fetched or breaks the source rules
     */
    public async load(): Promise<this> {
        if (this.#loaded) return this;
        const [glsl, wgsl] = await Promise.all([
            this.#fetchHooks(this.#url),
            this.#fetchHooks(this.#wgslUrl),
        ]);
        if (glsl) {
            this.#fragment = glsl.fragment;
            this.#vertex = glsl.vertex;
        }
        if (wgsl) this.#wgsl = wgsl;
        this.#loaded = true;
        this.#version++;
        return this;
    }

    /** Fetches a shader file and splits its hooks; `undefined` without a URL. */
    async #fetchHooks(url: string | undefined): Promise<BrioShaderHooks | undefined> {
        if (url === undefined) return undefined;
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`Failed to load the shader '${this.#name}': HTTP ${response.status}.`);
        }
        const text = await response.text();
        const split = text.split(VERTEX_MARKER);
        return {
            fragment: this.#check(split[0]),
            vertex: split.length > 1 ? this.#check(split.slice(1).join("\n")) : undefined,
        };
    }

    #checkedHooks(hooks: BrioShaderHooks | undefined): BrioShaderHooks | undefined {
        if (!hooks) return undefined;
        return { fragment: this.#checked(hooks.fragment), vertex: this.#checked(hooks.vertex) };
    }

    #checked(source: string | undefined): string | undefined {
        return source !== undefined ? this.#check(source) : undefined;
    }

    #check(source: string): string {
        if (source.length > this.#maxLength) {
            throw new Error(
                `Shader '${this.#name}' is ${source.length} characters long (limit ${this.#maxLength}).`,
            );
        }
        const reserved = RESERVED_PREFIX.exec(source);
        if (reserved) {
            throw new Error(`Shader '${this.#name}' uses the reserved name '${reserved[0]}'.`);
        }
        return source;
    }
}
