import type { BrioShader } from "../../assets/BrioShader";
import { BrioConsole } from "../../debugging/BrioConsole";
import { FEATURE_KEY_SPAN } from "../gpu/MaterialFeatures";
import { INSTANCE_FLOATS } from "../gpu/RenderSubmission";
import {
    buildWgslSources,
    DEPTH_WGSL,
    ERROR_MATERIAL_WGSL,
    FEATURE_TINT,
    FILL_WGSL,
    parameterLayout,
    type ParameterField,
    type WgslSources,
} from "./WebGPUShaders";

/** The transform of the draw mirrors: its front faces wind clockwise. @internal */
export const STATE_MIRRORED = 1;
/** Back faces are culled. @internal */
export const STATE_CULL = 2;
/** Blended over the pass, without writing depth. @internal */
export const STATE_TRANSPARENT = 4;
/** Lines instead of triangles. @internal */
export const STATE_WIREFRAME = 8;
/** Number of combinations of the `STATE_*` bits. */
const STATE_SPAN = 16;

/** Slope-scaled depth offset of the shadow pass against acne: `gl.polygonOffset(1.5, 2)`. */
const SHADOW_BIAS = 2;
const SHADOW_SLOPE_BIAS = 1.5;

/** Depth format of the shadow map. @internal */
export const SHADOW_FORMAT: GPUTextureFormat = "depth32float";

/** What a pass draws into, as far as a pipeline has to know. @internal */
export interface PassTarget {
    /** Distinguishes the targets of one pipeline cache. */
    readonly id: number;
    readonly format: GPUTextureFormat;
    readonly depth: GPUTextureFormat | undefined;
    readonly samples: number;
}

/**
 * One shader variant: a feature combination of the built-in shader, or of one `BrioShader`, with its pipelines.
 *
 * @internal
 */
export interface ShaderVariant {
    readonly features: number;
    readonly shader: BrioShader | undefined;
    /** Set when the compiler rejected it; draws then use what replaces it. */
    failed: boolean;
    readonly vertex: GPUShaderModule;
    readonly fragment: GPUShaderModule;
    readonly vertexParameters: readonly ParameterField[];
    readonly fragmentParameters: readonly ParameterField[];
    /** Pipelines by target id and `STATE_*` bits, created on first use. */
    readonly pipelines: (GPURenderPipeline | undefined)[];
    /** Hook positions, to translate the lines of compiler messages. */
    readonly sources: WgslSources | undefined;
}

const VERTEX_LAYOUT: readonly GPUVertexBufferLayout[] = [
    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
    { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: "float32x3" }] },
    { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },
];
const WORLD_ATTRIBUTES: readonly GPUVertexAttribute[] = [
    { shaderLocation: 3, offset: 0, format: "float32x4" },
    { shaderLocation: 4, offset: 16, format: "float32x4" },
    { shaderLocation: 5, offset: 32, format: "float32x4" },
    { shaderLocation: 6, offset: 48, format: "float32x4" },
];
const INSTANCE_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: INSTANCE_FLOATS * 4,
    stepMode: "instance",
    attributes: [
        ...WORLD_ATTRIBUTES,
        { shaderLocation: 7, offset: 64, format: "float32x3" },
        { shaderLocation: 8, offset: 76, format: "float32x3" },
        { shaderLocation: 9, offset: 88, format: "float32x3" },
    ],
};
const TINT_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: 12,
    stepMode: "instance",
    attributes: [{ shaderLocation: 10, offset: 0, format: "float32x3" }],
};
/** Premultiplied "over" blending. @internal */
export const PREMULTIPLIED_BLEND: GPUBlendState = {
    color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
};

/** Dynamic uniform range of a bind group layout. */
function uniform(binding: number, visibility: GPUShaderStageFlags): GPUBindGroupLayoutEntry {
    return { binding, visibility, buffer: { type: "uniform", hasDynamicOffset: true } };
}

/**
 * Shader variants and pipelines of `WebGPUBackend`, created on first use and cached per device.
 *
 * The compiler answers later than the draw that needs a variant. A variant is therefore used at once, and the frames
 * drawn before the answer are lost if it is an error (an invalid pipeline invalidates the commands of its whole
 * pass). From then on the variant is replaced: a custom shader by the built-in one, a built-in one by the magenta
 * error material (D-07), and the console has the compiler messages, with the lines of the hook.
 *
 * @internal
 */
export class WebGPUPipelines {
    /** Pass uniforms, lights, shadow map and its sampler. */
    public readonly frameLayout: GPUBindGroupLayout;
    /** Material uniforms, map and its sampler, parameters of the fragment and vertex hooks. */
    public readonly materialLayout: GPUBindGroupLayout;
    /** One uniform range. */
    public readonly uniformLayout: GPUBindGroupLayout;
    readonly #device: GPUDevice;
    readonly #drawLayout: GPUPipelineLayout;
    readonly #uniformPipelineLayout: GPUPipelineLayout;
    /** Variants by feature bits plus `FEATURE_KEY_SPAN` times the shader id. */
    readonly #variants = new Map<number, ShaderVariant>();
    readonly #shaderVersions = new Map<number, number>();
    readonly #shadowPipelines: (GPURenderPipeline | undefined)[] = [];
    readonly #fillPipelines: (GPURenderPipeline | undefined)[] = [];
    readonly #pending = new Set<Promise<void>>();
    #errorVariant: ShaderVariant | undefined;
    #count: number = 0;
    /** Variants rejected so far. */
    #failures: number = 0;

    /** @param device Device that owns the pipelines */
    public constructor(device: GPUDevice) {
        this.#device = device;
        const { VERTEX, FRAGMENT } = GPUShaderStage;
        this.frameLayout = device.createBindGroupLayout({
            entries: [
                uniform(0, VERTEX | FRAGMENT),
                uniform(1, FRAGMENT),
                { binding: 2, visibility: FRAGMENT, texture: { sampleType: "depth" } },
                { binding: 3, visibility: FRAGMENT, sampler: { type: "comparison" } },
            ],
        });
        this.materialLayout = device.createBindGroupLayout({
            entries: [
                uniform(0, FRAGMENT),
                { binding: 1, visibility: FRAGMENT, texture: {} },
                { binding: 2, visibility: FRAGMENT, sampler: {} },
                uniform(3, FRAGMENT),
                uniform(4, VERTEX),
            ],
        });
        this.uniformLayout = device.createBindGroupLayout({
            entries: [uniform(0, VERTEX | FRAGMENT)],
        });
        this.#drawLayout = device.createPipelineLayout({
            bindGroupLayouts: [this.frameLayout, this.materialLayout],
        });
        this.#uniformPipelineLayout = device.createPipelineLayout({
            bindGroupLayouts: [this.uniformLayout],
        });
    }

    /** Pipelines created so far. */
    public get count(): number {
        return this.#count;
    }

    /** Whether the compiler still owes an answer for a pipeline. */
    public get compiling(): boolean {
        return this.#pending.size > 0;
    }

    /**
     * Follows the validation of commands encoded while `compiling`: an error that comes with a rejected shader is only
     * its consequence, and the shader is reported on its own; any other error goes to `report`.
     *
     * @param errors Error scope of the commands
     * @param report Receives an error no shader explains
     */
    public explain(errors: Promise<GPUError | null>, report: (error: GPUError) => void): void {
        const failures = this.#failures;
        const compilers = [...this.#pending];
        Promise.all([errors, ...compilers])
            .then(([error]) => {
                if (error && this.#failures === failures) report(error);
            })
            .catch(ignore);
    }

    /** Resolves when the compiler has answered for every variant created so far (for tests). */
    public async settled(): Promise<void> {
        while (this.#pending.size > 0) await Promise.all(this.#pending);
    }

    /**
     * The variant to draw with: the one asked for, or what replaces it when it failed.
     *
     * @param features `FEATURE_*` bits
     * @param shader Custom shader with a WGSL variant
     * @returns `undefined` when even the error material failed: the draw is skipped
     */
    public variant(features: number, shader: BrioShader | undefined): ShaderVariant | undefined {
        if (shader && this.#shaderVersions.get(shader.id) !== shader.version) {
            // A new source (hot reload) drops the variants of the previous one, and its failures
            for (const key of this.#variants.keys()) {
                if (Math.floor(key / FEATURE_KEY_SPAN) === shader.id) this.#variants.delete(key);
            }
            this.#shaderVersions.set(shader.id, shader.version);
        }
        const key = shader ? features + FEATURE_KEY_SPAN * shader.id : features;
        let variant = this.#variants.get(key);
        if (!variant) {
            variant = this.#createVariant(features, shader);
            this.#variants.set(key, variant);
        }
        if (!variant.failed) return variant;
        if (shader) return this.variant(features, undefined);
        const error = (this.#errorVariant ??= this.#createErrorVariant());
        return error.failed ? undefined : error;
    }

    #createVariant(features: number, shader: BrioShader | undefined): ShaderVariant {
        const hooks = shader?.wgsl;
        let sources = buildWgslSources(features, hooks);
        let vertexParameters: readonly ParameterField[] = [];
        let fragmentParameters: readonly ParameterField[] = [];
        let failed = false;
        try {
            vertexParameters = parameterLayout(hooks?.vertex);
            fragmentParameters = parameterLayout(hooks?.fragment);
        } catch (err) {
            failed = true;
            // Never drawn, but its modules must exist
            sources = buildWgslSources(features);
            this.#report(features, shader, err instanceof Error ? err.message : String(err));
        }
        const variant: ShaderVariant = {
            features,
            shader,
            failed,
            vertex: this.#module(sources.vertex),
            fragment: this.#module(sources.fragment),
            vertexParameters,
            fragmentParameters,
            pipelines: [],
            sources: hooks ? sources : undefined,
        };
        return variant;
    }

    #createErrorVariant(): ShaderVariant {
        const module = this.#module(ERROR_MATERIAL_WGSL);
        return {
            features: 0,
            shader: undefined,
            failed: false,
            vertex: module,
            fragment: module,
            vertexParameters: [],
            fragmentParameters: [],
            pipelines: [],
            sources: undefined,
        };
    }

    /** Creates a shader module; its errors surface again in every pipeline that uses it, so they are dropped here. */
    #module(code: string): GPUShaderModule {
        this.#device.pushErrorScope("validation");
        const module = this.#device.createShaderModule({ code });
        this.#device.popErrorScope().catch(ignore);
        return module;
    }

    /**
     * The pipeline of `variant` for one kind of draw.
     *
     * @param variant Shader variant
     * @param state `STATE_*` bits
     * @param target What the pass draws into
     */
    public pipeline(variant: ShaderVariant, state: number, target: PassTarget): GPURenderPipeline {
        return (
            variant.pipelines[target.id * STATE_SPAN + state] ??
            this.#createPipeline(variant, state, target)
        );
    }

    #createPipeline(variant: ShaderVariant, state: number, target: PassTarget): GPURenderPipeline {
        const device = this.#device;
        const transparent = (state & STATE_TRANSPARENT) !== 0;
        const buffers = [...VERTEX_LAYOUT, INSTANCE_LAYOUT];
        if (variant.features & FEATURE_TINT) buffers.push(TINT_LAYOUT);
        device.pushErrorScope("validation");
        const pipeline = device.createRenderPipeline({
            layout: this.#drawLayout,
            vertex: { module: variant.vertex, buffers },
            fragment: {
                module: variant.fragment,
                targets: [
                    {
                        format: target.format,
                        blend: transparent ? PREMULTIPLIED_BLEND : undefined,
                    },
                ],
            },
            primitive: primitiveOf(state),
            depthStencil: target.depth
                ? {
                      format: target.depth,
                      depthCompare: "less-equal",
                      depthWriteEnabled: !transparent,
                  }
                : undefined,
            multisample: { count: target.samples },
        });
        const answer = device
            .popErrorScope()
            .then((error) => (error ? this.#fail(variant, error) : undefined))
            .catch(ignore)
            .finally(() => this.#pending.delete(answer));
        this.#pending.add(answer);
        variant.pipelines[target.id * STATE_SPAN + state] = pipeline;
        this.#count++;
        return pipeline;
    }

    /** Marks `variant` as failed and reports the compiler messages, once per variant. */
    async #fail(variant: ShaderVariant, error: GPUError): Promise<void> {
        if (variant.failed) return;
        variant.failed = true;
        this.#failures++;
        const { sources } = variant;
        const messages = [
            ...(await compilerErrors(variant.vertex, "vertex", sources?.vertexHookOffset)),
            ...(variant.fragment === variant.vertex
                ? []
                : await compilerErrors(variant.fragment, "fragment", sources?.fragmentHookOffset)),
        ];
        const detail = messages.length > 0 ? messages.join("\n") : error.message;
        if (variant === this.#errorVariant) {
            BrioConsole.report(
                "error",
                "BrioJS WebGPUBackend: the error material failed too; meshes of failed shaders are not drawn.",
                detail,
            );
        } else this.#report(variant.features, variant.shader, detail);
    }

    #report(features: number, shader: BrioShader | undefined, detail: string): void {
        BrioConsole.report(
            "error",
            shader
                ? `BrioJS WebGPUBackend: BrioShader '${shader.name}' failed to compile; its materials use the built-in shader. "hook" line numbers are lines of the WGSL hook.`
                : `BrioJS WebGPUBackend: shader variant (features ${features}) failed; its meshes are drawn with the magenta error material.`,
            detail,
        );
    }

    /** The depth-only pipeline of the shadow pass (`STATE_MIRRORED` and `STATE_CULL` bits). */
    public shadowPipeline(state: number): GPURenderPipeline {
        let pipeline = this.#shadowPipelines[state];
        if (!pipeline) {
            pipeline = this.#device.createRenderPipeline({
                layout: this.#uniformPipelineLayout,
                vertex: {
                    module: this.#device.createShaderModule({ code: DEPTH_WGSL }),
                    buffers: [
                        VERTEX_LAYOUT[0],
                        null,
                        null,
                        { ...INSTANCE_LAYOUT, attributes: WORLD_ATTRIBUTES },
                    ],
                },
                primitive: primitiveOf(state),
                depthStencil: {
                    format: SHADOW_FORMAT,
                    depthCompare: "less-equal",
                    depthWriteEnabled: true,
                    depthBias: SHADOW_BIAS,
                    depthBiasSlopeScale: SHADOW_SLOPE_BIAS,
                },
            });
            this.#shadowPipelines[state] = pipeline;
            this.#count++;
        }
        return pipeline;
    }

    /** The pipeline that fills the scissor rectangle with a color. */
    public fillPipeline(target: PassTarget): GPURenderPipeline {
        let pipeline = this.#fillPipelines[target.id];
        if (!pipeline) {
            const module = this.#device.createShaderModule({ code: FILL_WGSL });
            pipeline = this.#device.createRenderPipeline({
                layout: this.#uniformPipelineLayout,
                vertex: { module },
                fragment: { module, targets: [{ format: target.format }] },
                depthStencil: target.depth
                    ? { format: target.depth, depthCompare: "always", depthWriteEnabled: false }
                    : undefined,
                multisample: { count: target.samples },
            });
            this.#fillPipelines[target.id] = pipeline;
            this.#count++;
        }
        return pipeline;
    }
}

function primitiveOf(state: number): GPUPrimitiveState {
    return {
        topology: state & STATE_WIREFRAME ? "line-list" : "triangle-list",
        frontFace: state & STATE_MIRRORED ? "cw" : "ccw",
        cullMode: state & STATE_CULL ? "back" : "none",
    };
}

/** Errors of a module, with lines of the hook where they are in it. */
async function compilerErrors(
    module: GPUShaderModule,
    stage: string,
    hookOffset: number | undefined,
): Promise<string[]> {
    const { messages } = await module.getCompilationInfo();
    return messages
        .filter((message) => message.type === "error")
        .map((message) => {
            const line = message.lineNum - (hookOffset ?? 0);
            const place =
                hookOffset !== undefined && hookOffset >= 0 && line > 0
                    ? `${stage} hook, line ${line}`
                    : `${stage} shader, line ${message.lineNum}`;
            return `${place}: ${message.message}`;
        });
}

/** A lost device rejects its pending scopes; the loss itself is handled by the backend. */
function ignore(): void {}
