import type { BrioMaterial } from "../assets/BrioMaterial";
import type { BrioMesh } from "../assets/BrioMesh";
import type { BrioShader } from "../assets/BrioShader";
import type { BrioTexture } from "../assets/BrioTexture";
import { BrioConsole } from "../debugging/BrioConsole";
import { BrioLight } from "../objects/BrioLight";
import {
    renderTargetAttachment,
    type BrioRenderTarget,
    type RenderTargetColorFormat,
} from "./BrioRenderTarget";
import type {
    RenderBackend,
    RenderBackendStats,
    RenderBackendType,
    RenderCapabilities,
    RenderPassDescriptor,
    SpriteDraw,
} from "./contracts/RenderBackend";
import { CanvasComposite, copyCanvasRect } from "./gpu/CanvasComposite";
import { ColorCache } from "./gpu/ColorCache";
import { DrawQueue, type DrawItem } from "./gpu/DrawQueue";
import {
    LIGHTS_FLOATS,
    packBaseColor,
    packEmissive,
    packLights,
    packPassParameters,
    PASS_ENCODE,
    PASS_FLOATS,
    PASS_VIEW_PROJ,
} from "./gpu/FrameBlocks";
import { MIN_AUTO_INSTANCES, packInstances } from "./gpu/InstancePacking";
import { FEATURE_MAP, FEATURE_PREMULTIPLIED_MAP, FEATURE_SHADOW } from "./gpu/MaterialFeatures";
import {
    INSTANCE_FLOATS,
    type RenderSubmission,
    type SubmittedInstances,
} from "./gpu/RenderSubmission";
import { ShadowBox } from "./gpu/ShadowBox";
import { SpriteRunRect } from "./gpu/SpritePacking";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    type LightingEnvironment,
} from "./lighting";
import { GpuArena, UNIFORM_ALIGNMENT } from "./webgpu/GpuArena";
import {
    SHADOW_FORMAT,
    STATE_CULL,
    STATE_MIRRORED,
    STATE_TRANSPARENT,
    STATE_WIREFRAME,
    WebGPUPipelines,
    type PassTarget,
    type ShaderVariant,
} from "./webgpu/WebGPUPipelines";
import {
    COLOR_FORMATS,
    DEPTH_FORMAT,
    WebGPUResources,
    type GpuGeometry,
    type GpuImage,
    type GpuTarget,
} from "./webgpu/WebGPUResources";
import { FEATURE_TINT, MAX_PARAMETER_FLOATS, type ParameterField } from "./webgpu/WebGPUShaders";
import { WebGPUSpriteBatcher } from "./webgpu/WebGPUSpriteBatcher";
import { WebGPUTimer } from "./webgpu/WebGPUTimer";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Offset of the shadow matrix in the pass block (after the floats shared with WebGL2). */
const PASS_SHADOW_MATRIX = PASS_FLOATS;
/** Offset of the shadow parameters: bias, normal bias, texel, light index, strength. */
const PASS_SHADOW_PARAMETERS = PASS_SHADOW_MATRIX + 16;
/** Floats of the whole pass block. */
const PASS_BLOCK_FLOATS = PASS_SHADOW_PARAMETERS + 8;
/** Floats of the material block: color, emissive + alpha cutoff, roughness, metalness. */
const MATERIAL_FLOATS = 12;
/** Bytes of a view-projection matrix. */
const MATRIX_BYTES = 64;
/** Bytes of the color of the fill pipeline. */
const COLOR_BYTES = 16;

/** Capabilities before `init()`; the device then sets the attachment limit and the GPU timer. */
const WEBGPU_CAPABILITIES: RenderCapabilities = Object.freeze({
    gpu: true,
    textures: true,
    depthBuffer: true,
    shadows: true,
    shadowMapReuse: true,
    customShaders: true,
    gpuTimer: false,
    maxColorAttachments: 4,
    floatRenderTargets: true,
    sprites2D: true,
});

/** Uncaptured GPU errors reported per device: an error that repeats every frame must not flood the console. */
const MAX_REPORTED_ERRORS = 8;
/** Presented frames after which a device counts as healthy again. */
const HEALTHY_FRAMES = 120;
/** Losses in a row, without `HEALTHY_FRAMES` between them, after which the backend gives up. */
const MAX_LOSSES = 3;
/**
 * Wait after a failed self-test, in milliseconds. The failure can take the browser's GPU process down with it, and a
 * WebGL2 context asked for before that process is back is refused, which would end the cascade in Canvas2D.
 */
const SETTLE_MS = 100;

/** Settings of a `WebGPUBackend` made by a test or a tool. @internal */
export interface WebGPUBackendOptions {
    /** Samples per pixel of the canvas: `4` (the default) or `1`, without antialiasing. */
    sampleCount?: 1 | 4;
    /** Feature level of the first adapter request (defaults to `"core"`). */
    featureLevel?: "core" | "compatibility";
}

/** One recorded draw. Pooled: a steady scene allocates none. */
interface DrawCommand {
    pipeline: GPURenderPipeline | undefined;
    geometry: GpuGeometry | undefined;
    wireframe: boolean;
    image: GpuImage | undefined;
    /** Byte offsets of the material block and of the hook parameters, fragment then vertex. */
    readonly offsets: Uint32Array;
    /** Instance data, or `undefined` for the instances recorded by the pass. */
    instances: GPUBuffer | undefined;
    colors: GPUBuffer | undefined;
    first: number;
    count: number;
}

/** The draws of one render pass, in order. */
class CommandList {
    readonly commands: DrawCommand[] = [];
    count: number = 0;

    next(): DrawCommand {
        return (this.commands[this.count++] ??= {
            pipeline: undefined,
            geometry: undefined,
            wireframe: false,
            image: undefined,
            offsets: new Uint32Array(3),
            instances: undefined,
            colors: undefined,
            first: 0,
            count: 0,
        });
    }

    /** Empties the list, without keeping the GPU objects of its draws alive. */
    reset(): void {
        for (let i = 0; i < this.count; i++) {
            const command = this.commands[i];
            command.pipeline = undefined;
            command.geometry = undefined;
            command.image = undefined;
            command.instances = undefined;
            command.colors = undefined;
        }
        this.count = 0;
    }
}

/** Everything that belongs to one device and is made again after it is lost. */
interface DeviceState {
    readonly device: GPUDevice;
    /** Reports a GPU error, once per message and a few per device. */
    readonly report: (error: GPUError) => void;
    readonly resources: WebGPUResources;
    readonly pipelines: WebGPUPipelines;
    readonly sprites: WebGPUSpriteBatcher;
    readonly timer: WebGPUTimer | undefined;
    readonly uniforms: GpuArena;
    readonly instances: GpuArena;
    readonly compareSampler: GPUSampler;
    /** Shadow map bound while no light casts. */
    readonly noShadow: GPUTextureView;
    shadow: GPUTexture | undefined;
    shadowView: GPUTextureView | undefined;
    /** Whether `shadow` holds the map of the current lights and casters. */
    shadowValid: boolean;
    /** Multisampled color and depth of the canvas. */
    color: GPUTexture | undefined;
    colorView: GPUTextureView | undefined;
    depth: GPUTexture | undefined;
    depthView: GPUTextureView | undefined;
    width: number;
    height: number;
    /** Bind groups over the uniform buffer, valid while it is `groupBuffer`. */
    groupBuffer: GPUBuffer | undefined;
    frameGroup: GPUBindGroup | undefined;
    frameShadow: GPUTextureView | undefined;
    matrixGroup: GPUBindGroup | undefined;
    colorGroup: GPUBindGroup | undefined;
}

/**
 * WebGPU 3D rendering backend (`WebGPUBackend`), the first of the cascade (ADR 0001): `BrioGame` uses it wherever the
 * browser supports WebGPU and the device really starts, and moves on to `WebGL2Backend` elsewhere. It draws the same
 * scenes with the same formulas as `WebGL2Backend` (lighting, shadows, fog, tone mapping, instancing, render targets,
 * 2D sprites), and shares its draw order and packing (`src/rendering/gpu/`).
 *
 * Passes are recorded first: the matrices and uniforms of every draw go into two buffers that are uploaded once per
 * pass, and the draws carry offsets into them. Like `WebGL2Backend`, it renders into an internal canvas that
 * `present()` copies onto the 2D canvas of the game.
 *
 * Custom shaders need a WGSL variant (`BrioShaderOptions.wgsl`). A lost device is requested again and its resources
 * uploaded again from the engine objects; when that is not possible, `onDeviceLost` lets the game move on.
 */
export class WebGPUBackend implements RenderBackend {
    /** Always `"webgpu"`. */
    public readonly backendType: RenderBackendType = "webgpu";
    /** Called when the device was lost and no other one could be created (`RenderBackend.onDeviceLost`). */
    public onDeviceLost?: () => void;
    /** Called for a GLSL-only custom shader (`RenderBackend.onUnsupportedShader`). */
    public onUnsupportedShader?: ((shader: BrioShader) => void) | undefined;

    readonly #sampleCount: number;
    readonly #featureLevel: "core" | "compatibility";
    #capabilities: RenderCapabilities = WEBGPU_CAPABILITIES;
    #surface: HTMLCanvasElement | OffscreenCanvas | undefined;
    #ctx2d: Context2D | null = null;
    #canvas: HTMLCanvasElement | OffscreenCanvas | undefined;
    #context: GPUCanvasContext | undefined;
    #format: GPUTextureFormat = "rgba8unorm";
    /** `undefined` before `init()`, while a lost device is replaced, and after `dispose()`. */
    #state: DeviceState | undefined;
    #disposed: boolean = false;
    #losses: number = 0;
    #healthyFrames: number = 0;
    readonly #targets = new Map<string, PassTarget>();

    readonly #colors = new ColorCache();
    readonly #lightData = new Float32Array(LIGHTS_FLOATS);
    #lightsVersion: number = -1;
    readonly #passData = new Float32Array(PASS_BLOCK_FLOATS);
    readonly #shadow = new ShadowBox();
    readonly #queue = new DrawQueue({
        mapFeatures: (material) => this.#mapFeatures(material),
        shaderOf: (material) => this.#shaderOf(material),
    });
    /** GLSL-only shaders already reported. */
    readonly #reportedShaders = new WeakSet<BrioShader>();

    // Current pass
    #open: boolean = false;
    #target: BrioRenderTarget | undefined;
    #targetWidth: number = 0;
    #targetHeight: number = 0;
    /** Pixel rectangle of the pass, clipped to its target. */
    #x: number = 0;
    #y: number = 0;
    #width: number = 0;
    #height: number = 0;
    readonly #clearValue = new Float32Array(4);
    #opaqueClear: boolean = false;
    #reuseShadowMap: boolean = false;

    readonly #draws = new CommandList();
    readonly #shadowDraws = new CommandList();
    /** Material block, parameters and variant of the previous draw, which the next one reuses when it matches. */
    #lastMaterial: BrioMaterial | undefined;
    #lastFeatures: number = -1;
    #lastOpacity: number = 0;
    #lastVariant: ShaderVariant | undefined;
    #lastImage: GpuImage | undefined;
    readonly #lastOffsets = new Uint32Array(3);
    readonly #materialData = new Float32Array(MATERIAL_FLOATS);
    readonly #passOffsets = new Uint32Array(2);

    /** Passes ended since the last `present()`. */
    readonly #passes = new CanvasComposite();
    /** Whether the canvas holds pixels of an earlier frame or sprite run, which the next pass clears whole. */
    #canvasStale: boolean = true;
    readonly #spriteRect = new SpriteRunRect();
    #spriteRunOpen: boolean = false;
    #finishContext: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
    readonly #stats = { drawCalls: 0, triangles: 0, programs: 0, instances: 0, instancedDraws: 0 };

    /**
     * Creates the backend; `init()` acquires the device.
     *
     * @param options Settings for tests and tools
     */
    constructor(options: WebGPUBackendOptions = {}) {
        this.#sampleCount = options.sampleCount ?? 4;
        this.#featureLevel = options.featureLevel ?? "core";
        this.#passData[3] = 1;
        this.#passData[PASS_ENCODE] = 1;
        this.setLights(
            buildLightingEnvironment(BrioLight.createDefaultRig(), createLightingEnvironment()),
        );
    }

    /** Features of the backend; the attachment limit and the GPU timer come from the device, after `init()`. */
    public get capabilities(): RenderCapabilities {
        return this.#capabilities;
    }

    /** Counters of the last ended pass. */
    public get stats(): Readonly<RenderBackendStats> {
        return this.#stats;
    }

    /** Whether runs of draws sharing mesh, material and program merge into instanced draws (same image either way). */
    public get autoInstancing(): boolean {
        return this.#queue.autoInstancing;
    }
    public set autoInstancing(enabled: boolean) {
        this.#queue.autoInstancing = enabled;
    }

    /** GPU milliseconds of the latest measured frame, `undefined` without the `"timestamp-query"` feature. */
    public get gpuTime(): number | undefined {
        return this.#state?.timer?.time;
    }

    /**
     * Acquires a WebGPU device and checks that what it draws reaches a 2D canvas.
     *
     * @param surface Target canvas (its 2D context receives the rendered viewports)
     * @returns `false` when WebGPU is missing, no adapter or device is available, or the check fails: the cascade
     * then tries the next backend
     */
    public async init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean> {
        this.#surface = surface;
        this.#ctx2d = surface.getContext("2d") as Context2D | null;
        if (!this.#ctx2d || typeof navigator === "undefined" || !("gpu" in navigator)) return false;
        this.#colors.context = this.#ctx2d;
        const adapter =
            (await this.#requestAdapter(this.#featureLevel)) ??
            // Devices of the OpenGL ES 3.1 class only offer the compatibility level; the shaders stay inside it
            (await this.#requestAdapter("compatibility"));
        if (!adapter || this.#disposed) return false;

        const canvas = createCanvas(surface.width, surface.height);
        const context = canvas?.getContext("webgpu") as GPUCanvasContext | null | undefined;
        if (!canvas || !context) return false;
        this.#canvas = canvas;
        this.#context = context;
        this.#format = navigator.gpu.getPreferredCanvasFormat();
        if (!(await this.#start(adapter)) || this.#disposed) return false;
        if (this.#reachesCanvas()) return true;
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
        return false;
    }

    async #requestAdapter(featureLevel: string): Promise<GPUAdapter | null> {
        return navigator.gpu.requestAdapter({ powerPreference: "high-performance", featureLevel });
    }

    /** Creates a device of `adapter` and everything that lives on it. */
    async #start(adapter: GPUAdapter): Promise<boolean> {
        const context = this.#context;
        if (!context) return false;
        const { maxTextureDimension2D, maxBufferSize, maxColorAttachments } = adapter.limits;
        const timer = adapter.features.has("timestamp-query");
        const device = await adapter.requestDevice({
            requiredFeatures: timer ? ["timestamp-query"] : [],
            // The default limits are below what WebGL2 offers on the same device
            requiredLimits: { maxTextureDimension2D, maxBufferSize, maxColorAttachments },
        });
        if (this.#disposed) {
            device.destroy();
            return false;
        }
        const reported = new Set<string>();
        const report = (error: GPUError): void => {
            if (this.#state !== state || reported.size >= MAX_REPORTED_ERRORS) return;
            if (reported.has(error.message)) return;
            reported.add(error.message);
            BrioConsole.report("error", "BrioJS WebGPUBackend: GPU error.", error.message);
        };
        device.addEventListener("uncapturederror", (event) => report(event.error));
        const format = this.#format;
        context.configure({ device, format, alphaMode: "premultiplied" });
        const resources = new WebGPUResources(device);
        const noShadow = device.createTexture({
            size: [1, 1],
            format: SHADOW_FORMAT,
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const state: DeviceState = {
            device,
            report,
            resources,
            pipelines: new WebGPUPipelines(device),
            sprites: new WebGPUSpriteBatcher(device, resources, format, this.#sampleCount),
            timer: timer ? new WebGPUTimer(device) : undefined,
            uniforms: new GpuArena(device, GPUBufferUsage.UNIFORM, 1 << 14),
            instances: new GpuArena(device, GPUBufferUsage.VERTEX, 1 << 12),
            compareSampler: device.createSampler({
                compare: "less-equal",
                magFilter: "linear",
                minFilter: "linear",
            }),
            noShadow: noShadow.createView(),
            shadow: undefined,
            shadowView: undefined,
            shadowValid: false,
            color: undefined,
            colorView: undefined,
            depth: undefined,
            depthView: undefined,
            width: 0,
            height: 0,
            groupBuffer: undefined,
            frameGroup: undefined,
            frameShadow: undefined,
            matrixGroup: undefined,
            colorGroup: undefined,
        };
        this.#capabilities = Object.freeze({
            ...WEBGPU_CAPABILITIES,
            gpuTimer: timer,
            maxColorAttachments,
        });
        void device.lost.then((info) => this.#onLost(state, info));
        this.#canvasStale = true;
        this.#state = state;
        return true;
    }

    /**
     * Draws one frame and reads a pixel of it back through a 2D canvas. An adapter alone does not prove that this
     * works: some systems create a device but cannot copy a WebGPU canvas onto a 2D one.
     */
    #reachesCanvas(): boolean {
        const device = this.#state?.device;
        const context = this.#context;
        if (!device || !context) return false;
        const encoder = device.createCommandEncoder();
        encoder
            .beginRenderPass({
                colorAttachments: [
                    {
                        view: context.getCurrentTexture().createView(),
                        clearValue: [1, 0, 0, 1],
                        loadOp: "clear",
                        storeOp: "store",
                    },
                ],
            })
            .end();
        device.queue.submit([encoder.finish()]);
        return this.#readPixel() === 255;
    }

    /** Red channel of the top-left pixel of the canvas. The readback waits for the GPU. */
    #readPixel(): number {
        const canvas = this.#canvas;
        const context = (this.#finishContext ??=
            (createCanvas(1, 1)?.getContext("2d", {
                willReadFrequently: true,
            }) as Context2D | null) ?? null);
        if (!canvas || !context) return 0;
        context.drawImage(canvas, 0, 0, 1, 1, 0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[0];
    }

    /** Replaces a lost device; gives up after `MAX_LOSSES` in a row or without a new one. */
    async #onLost(state: DeviceState, info: GPUDeviceLostInfo): Promise<void> {
        if (this.#state !== state || this.#disposed) return;
        this.#state = undefined;
        this.#open = false;
        this.#spriteRunOpen = false;
        this.#losses++;
        if (this.#losses <= MAX_LOSSES) {
            try {
                // An adapter gives one device only: a new device needs a new adapter
                const adapter =
                    (await this.#requestAdapter(this.#featureLevel)) ??
                    (await this.#requestAdapter("compatibility"));
                if (adapter && !this.#disposed && (await this.#start(adapter))) return;
            } catch {
                // The device was refused: reported below
            }
        }
        if (this.#disposed) return;
        BrioConsole.report(
            "error",
            "BrioJS WebGPUBackend: the GPU device was lost and could not be created again.",
            info.message,
        );
        this.onDeviceLost?.();
    }

    /**
     * Sets the lights of the following passes.
     *
     * @param environment Lights reduced to linear-light shader values
     */
    public setLights(environment: LightingEnvironment): void {
        if (environment.version === this.#lightsVersion) return;
        this.#lightsVersion = environment.version;
        packLights(this.#lightData, environment);
        this.#shadow.configure(environment);
        if (this.#state) this.#state.shadowValid = false;
    }

    /**
     * Begins a pass: draws of `submit()` are recorded and drawn by `endPass()`, inside its viewport.
     *
     * @param pass Viewport, clear color, camera matrix and parameters of the pass
     */
    public beginPass(pass: Readonly<RenderPassDescriptor>): void {
        this.#queue.reset();
        this.#open = false;
        const surface = this.#surface;
        const state = this.#state;
        if (!state || !surface) return;
        const target = pass.target;
        if (target && !state.resources.target(target)) return;
        this.#target = target;
        const width = target ? target.width : Math.max(1, surface.width);
        const height = target ? target.height : Math.max(1, surface.height);
        this.#targetWidth = width;
        this.#targetHeight = height;
        const { viewport, parameters } = pass;
        const x = Math.round(viewport.x * width);
        const y = Math.round(viewport.y * height);
        const w = Math.round(viewport.width * width);
        const h = Math.round(viewport.height * height);
        this.#x = Math.max(0, x);
        this.#y = Math.max(0, y);
        this.#width = Math.min(width, x + w) - this.#x;
        this.#height = Math.min(height, y + h) - this.#y;
        if (this.#width <= 0 || this.#height <= 0) return;
        this.#open = true;
        this.#opaqueClear = this.#colors.clearValue(
            this.#clearValue,
            pass.clearColor,
            target !== undefined,
        );

        const data = this.#passData;
        packPassParameters(data, parameters, this.#colors);
        data[PASS_ENCODE] = target ? 0 : 1;
        data.set(pass.viewProjection, PASS_VIEW_PROJ);
        this.#toClipSpace(data, x, y, w, h);
        const center = this.#shadow.center;
        center.x = parameters.targetX;
        center.y = parameters.targetY;
        center.z = parameters.targetZ;
        this.#reuseShadowMap = parameters.reuseShadowMap === true;
    }

    /**
     * Turns the OpenGL-style view-projection in the pass block into WebGPU's: depth `[-1, 1]` becomes `[0, 1]`, so
     * cameras and culling keep one convention. A viewport that ends outside its target (rounded split screens) is
     * clipped here too, because WebGPU rejects one: the clip space is scaled so the picture stays where it was.
     */
    #toClipSpace(data: Float32Array, x: number, y: number, w: number, h: number): void {
        const clipped = this.#width !== w || this.#height !== h;
        const scaleX = w / this.#width;
        const offsetX = (2 * (x - this.#x) + w) / this.#width - 1;
        const scaleY = h / this.#height;
        const offsetY = 1 - (2 * (y - this.#y) + h) / this.#height;
        for (let i = PASS_VIEW_PROJ; i < PASS_VIEW_PROJ + 16; i += 4) {
            const row = data[i + 3];
            data[i + 2] = 0.5 * (data[i + 2] + row);
            if (clipped) {
                data[i] = data[i] * scaleX + row * offsetX;
                data[i + 1] = data[i + 1] * scaleY + row * offsetY;
            }
        }
    }

    /**
     * Queues the draws of `submission` for the current pass.
     *
     * @param submission Draws recorded for this pass; read now, so it can be reset right after
     */
    public submit(submission: Readonly<RenderSubmission>): void {
        if (!this.#open) return;
        this.#queue.submit(submission, this.#passData, PASS_VIEW_PROJ, this.#shadow.light >= 0);
    }

    /**
     * Draws the queued items (shadow map, opaque, then transparent) and updates `stats`. The next `present()` copies
     * the viewport onto the 2D canvas.
     */
    public endPass(): void {
        const stats = this.#stats;
        stats.drawCalls = 0;
        stats.triangles = 0;
        stats.instances = 0;
        stats.instancedDraws = 0;
        const state = this.#state;
        if (!this.#open || !state) {
            this.#queue.reset();
            return;
        }
        this.#open = false;
        const target = this.#target ? state.resources.target(this.#target) : undefined;
        const passTarget = this.#passTarget();
        const { uniforms, instances, device } = state;
        uniforms.reset();
        instances.reset();
        this.#lastMaterial = undefined;

        // 1. Record: matrices and uniforms go to the arenas, draws become commands with offsets
        this.#queue.list.sort();
        const shadowPass = this.#recordShadowPass(state);
        const matrixOffset = shadowPass ? uniforms.push(this.#shadow.matrix) : 0;
        this.#recordItems(state, passTarget);
        const data = this.#passData;
        data.set(this.#shadow.matrix, PASS_SHADOW_MATRIX);
        this.#shadow.packParameters(data, PASS_SHADOW_PARAMETERS);
        this.#passOffsets[0] = uniforms.push(data);
        this.#passOffsets[1] = uniforms.push(this.#lightData);
        const clearOffset = uniforms.push(this.#clearValue);

        // 2. Upload once, 3. encode and submit
        uniforms.upload();
        instances.upload();
        this.#refreshGroups(state);
        // Commands that use a shader the compiler has not accepted yet may turn out invalid
        const unsure = state.pipelines.compiling;
        if (unsure) device.pushErrorScope("validation");
        const encoder = device.createCommandEncoder();
        if (shadowPass) this.#encodeShadowPass(state, encoder, matrixOffset);
        this.#encodePass(state, encoder, passTarget, target, clearOffset);
        device.queue.submit([encoder.finish()]);
        if (unsure) state.pipelines.explain(device.popErrorScope(), state.report);

        this.#draws.reset();
        this.#shadowDraws.reset();
        this.#queue.reset();
        this.#lastVariant = undefined;
        this.#lastImage = undefined;
        stats.programs = state.pipelines.count;
        if (!this.#target) {
            this.#canvasStale = false;
            this.#passes.add(this.#x, this.#y, this.#width, this.#height, !this.#opaqueClear);
        }
        this.#target = undefined;
    }

    /** What the pipelines of the current pass draw into. */
    #passTarget(): PassTarget {
        const target = this.#target;
        const color: RenderTargetColorFormat | "canvas" = target ? target.colors[0] : "canvas";
        const depth = !target || target.depth;
        const key = depth ? color : `${color}/no-depth`;
        let entry = this.#targets.get(key);
        if (!entry) {
            entry = {
                id: this.#targets.size,
                format: color === "canvas" ? this.#format : COLOR_FORMATS[color],
                depth: depth ? DEPTH_FORMAT : undefined,
                samples: target ? 1 : this.#sampleCount,
            };
            this.#targets.set(key, entry);
        }
        return entry;
    }

    /** Records the draws of the shadow map; `false` when the pass renders none (no casters, or a map to reuse). */
    #recordShadowPass(state: DeviceState): boolean {
        if (this.#shadow.light < 0) return false;
        // Another view of the same camera this frame: same light box, same casters, same map
        if (this.#reuseShadowMap && state.shadowValid) return false;
        state.shadowValid = false;
        const queue = this.#queue;
        if (!queue.hasCasters) return false;
        const resolution = this.#shadow.resolution;
        if (!state.shadow || state.shadow.width !== resolution) {
            state.shadow?.destroy();
            state.shadow = state.device.createTexture({
                size: [resolution, resolution],
                format: SHADOW_FORMAT,
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
            });
            state.shadowView = state.shadow.createView();
        }
        this.#shadow.fit(true);
        const { opaque, opaqueCount } = queue.list;
        for (let i = 0; i < opaqueCount; ) {
            const item = opaque[i];
            if (!item.castsShadow || item.material.wireframe) {
                i++;
                continue;
            }
            const end = queue.casterRunEnd(i);
            this.#recordRun(state, this.#shadowDraws, opaque, i, end, undefined, undefined);
            i = end;
        }
        state.shadowValid = true;
        return true;
    }

    /** Records the opaque, then the transparent draws of the pass. */
    #recordItems(state: DeviceState, target: PassTarget): void {
        const { opaque, opaqueCount, transparent, transparentCount } = this.#queue.list;
        for (let i = 0; i < opaqueCount; ) {
            if (opaque[i].shadowOnly) {
                i++;
                continue;
            }
            const end = this.#queue.opaqueRunEnd(i);
            const variant = this.#prepareMaterial(state, opaque[i]);
            if (variant) this.#recordRun(state, this.#draws, opaque, i, end, variant, target);
            i = end;
        }
        for (let i = 0; i < transparentCount; i++) {
            const variant = this.#prepareMaterial(state, transparent[i]);
            if (variant)
                this.#recordRun(
                    state,
                    this.#draws,
                    transparent,
                    i,
                    i + 1,
                    variant,
                    target,
                    STATE_TRANSPARENT,
                );
        }
    }

    /**
     * Records the draws of `items[start..end)`, which share mesh and material: one, or two when some transforms
     * mirror. Runs shorter than `MIN_AUTO_INSTANCES` keep one draw per item, like `WebGL2Backend`.
     *
     * @param variant Shader variant, `undefined` for the shadow map
     */
    #recordRun(
        state: DeviceState,
        list: CommandList,
        items: readonly DrawItem[],
        start: number,
        end: number,
        variant: ShaderVariant | undefined,
        target: PassTarget | undefined,
        flags: number = 0,
    ): void {
        const item = items[start];
        const { mesh, material } = item;
        const geometry = state.resources.geometry(mesh);
        const wireframe = variant !== undefined && material.wireframe;
        if (wireframe) {
            state.resources.ensureWireframe(geometry, mesh);
            flags |= STATE_WIREFRAME;
        } else if (!material.doubleSided) flags |= STATE_CULL;

        const instances = item.instances;
        if (instances) {
            const copy = state.resources.instances(instances);
            const split = instances.mirroredStart;
            const rest = instances.count - split;
            const colors = variant && variant.features & FEATURE_TINT ? copy.colors : undefined;
            for (let mirrored = 0; mirrored < 2; mirrored++) {
                const count = mirrored ? rest : split;
                if (count === 0) continue;
                const command = this.#record(
                    state,
                    list,
                    geometry,
                    variant,
                    target,
                    flags | mirrored,
                );
                command.instances = copy.data;
                command.colors = colors;
                command.first = mirrored ? split : 0;
                command.count = count;
                this.#countDraw(mesh, count, true);
            }
            return;
        }
        if (end - start < MIN_AUTO_INSTANCES) {
            for (let i = start; i < end; i++)
                this.#recordSpan(state, list, geometry, items, i, i + 1, variant, target, flags);
        } else this.#recordSpan(state, list, geometry, items, start, end, variant, target, flags);
    }

    /** Packs `items[start..end)` into the instance arena and records their draws. */
    #recordSpan(
        state: DeviceState,
        list: CommandList,
        geometry: GpuGeometry,
        items: readonly DrawItem[],
        start: number,
        end: number,
        variant: ShaderVariant | undefined,
        target: PassTarget | undefined,
        flags: number,
    ): void {
        const count = end - start;
        const arena = state.instances;
        const first = arena.allocate(count * INSTANCE_FLOATS, INSTANCE_FLOATS) / INSTANCE_FLOATS;
        const front = packInstances(arena.data, first, count, items, start, end);
        const merged = count > 1;
        if (front > 0) {
            const command = this.#record(state, list, geometry, variant, target, flags);
            command.first = first;
            command.count = front;
            this.#countDraw(items[start].mesh, front, merged);
        }
        if (front < count) {
            const command = this.#record(
                state,
                list,
                geometry,
                variant,
                target,
                flags | STATE_MIRRORED,
            );
            command.first = first + front;
            command.count = count - front;
            this.#countDraw(items[start].mesh, count - front, merged);
        }
    }

    #record(
        state: DeviceState,
        list: CommandList,
        geometry: GpuGeometry,
        variant: ShaderVariant | undefined,
        target: PassTarget | undefined,
        flags: number,
    ): DrawCommand {
        const command = list.next();
        command.geometry = geometry;
        command.instances = undefined;
        command.colors = undefined;
        if (variant && target) {
            command.pipeline = state.pipelines.pipeline(variant, flags, target);
            command.wireframe = (flags & STATE_WIREFRAME) !== 0;
            command.image = this.#lastImage;
            command.offsets.set(this.#lastOffsets);
        } else {
            command.pipeline = state.pipelines.shadowPipeline(flags);
            command.wireframe = false;
        }
        return command;
    }

    #countDraw(mesh: BrioMesh, count: number, instanced: boolean): void {
        const stats = this.#stats;
        stats.drawCalls++;
        stats.triangles += mesh.triangleCount * count;
        if (instanced) {
            stats.instances += count;
            stats.instancedDraws++;
        }
    }

    /**
     * Chooses the shader variant of `item` and writes its material block and hook parameters, unless the previous
     * draw already did (`#lastOffsets`, `#lastImage`).
     *
     * @returns `undefined` when the item cannot be drawn
     */
    #prepareMaterial(state: DeviceState, item: DrawItem): ShaderVariant | undefined {
        const material = item.material;
        let features = item.features;
        if (!state.shadowValid) features &= ~FEATURE_SHADOW;
        if (item.instances?.colors && !material.wireframe) features |= FEATURE_TINT;
        if (
            this.#lastMaterial === material &&
            this.#lastFeatures === features &&
            this.#lastOpacity === item.opacity
        ) {
            return this.#lastVariant;
        }
        this.#lastMaterial = material;
        this.#lastFeatures = features;
        this.#lastOpacity = item.opacity;
        const variant = state.pipelines.variant(features, item.shader);
        this.#lastVariant = variant;
        if (!variant) return undefined;

        const block = this.#materialData;
        packBaseColor(block, 0, material, item.opacity, this.#colors);
        packEmissive(block, 4, material, this.#colors);
        block[7] = material.alphaCutoff;
        block[8] = material.roughness;
        block[9] = material.metalness;
        const offsets = this.#lastOffsets;
        offsets[0] = state.uniforms.push(block);
        offsets[1] = this.#pushParameters(state.uniforms, variant.fragmentParameters, material);
        offsets[2] = this.#pushParameters(state.uniforms, variant.vertexParameters, material);
        const { resources } = state;
        this.#lastImage =
            (features & FEATURE_MAP) !== 0 && material.texture
                ? (resources.image(material.texture) ?? resources.white)
                : resources.white;
        return variant;
    }

    /** Writes `material.parameters` as a hook declares them; what the material does not set is zero, like in GLSL. */
    #pushParameters(
        uniforms: GpuArena,
        fields: readonly ParameterField[],
        material: BrioMaterial,
    ): number {
        if (fields.length === 0) return 0;
        const at = uniforms.allocate(MAX_PARAMETER_FLOATS, UNIFORM_ALIGNMENT / 4);
        const data = uniforms.data;
        data.fill(0, at, at + MAX_PARAMETER_FLOATS);
        for (let i = 0; i < fields.length; i++) {
            const { name, size, offset } = fields[i];
            const value = material.parameters[name];
            if (value === undefined) continue;
            if (typeof value === "number") {
                data[at + offset] = value;
                continue;
            }
            const values = typeof value === "string" ? this.#colors.linear(value) : value;
            for (let k = 0; k < size && k < values.length; k++) data[at + offset + k] = values[k];
        }
        return at * 4;
    }

    /** Map bits of the material: `0` without a texture, or while it cannot be sampled. */
    #mapFeatures(material: BrioMaterial): number {
        const texture = material.texture;
        const state = this.#state;
        if (!texture || material.wireframe || !state) return 0;
        // A pass never samples the render target it draws into (a feedback loop): the texture is left out
        const attachment = renderTargetAttachment(texture);
        if (attachment && attachment.target === this.#target) return 0;
        if (!state.resources.image(texture)) return 0;
        return attachment ? FEATURE_MAP | FEATURE_PREMULTIPLIED_MAP : FEATURE_MAP;
    }

    /** The custom shader of the material when it has a loaded WGSL variant. */
    #shaderOf(material: BrioMaterial): BrioShader | undefined {
        const shader = material.shader;
        if (typeof shader !== "object" || !shader.isLoaded) return undefined;
        if (shader.wgsl?.fragment || shader.wgsl?.vertex) return shader;
        if (!shader.hasGlsl || this.#reportedShaders.has(shader)) return undefined;
        if (this.onUnsupportedShader) {
            this.onUnsupportedShader(shader);
            return undefined;
        }
        this.#reportedShaders.add(shader);
        BrioConsole.report(
            "warn",
            `BrioJS WebGPUBackend: BrioShader '${shader.name}' has no WGSL variant; its materials use the built-in shader.`,
        );
        return undefined;
    }

    /** Makes the bind groups over the uniform buffer again after it grew or the shadow map changed. */
    #refreshGroups(state: DeviceState): void {
        const { device, pipelines } = state;
        const buffer = state.uniforms.buffer;
        if (state.groupBuffer !== buffer) {
            state.groupBuffer = buffer;
            state.frameGroup = undefined;
            const group = (size: number): GPUBindGroup =>
                device.createBindGroup({
                    layout: pipelines.uniformLayout,
                    entries: [{ binding: 0, resource: { buffer, size } }],
                });
            state.matrixGroup = group(MATRIX_BYTES);
            state.colorGroup = group(COLOR_BYTES);
        }
        const shadow = state.shadowValid && state.shadowView ? state.shadowView : state.noShadow;
        if (state.frameGroup && state.frameShadow === shadow) return;
        state.frameShadow = shadow;
        state.frameGroup = device.createBindGroup({
            layout: pipelines.frameLayout,
            entries: [
                { binding: 0, resource: { buffer, size: PASS_BLOCK_FLOATS * 4 } },
                { binding: 1, resource: { buffer, size: LIGHTS_FLOATS * 4 } },
                { binding: 2, resource: shadow },
                { binding: 3, resource: state.compareSampler },
            ],
        });
    }

    #encodeShadowPass(state: DeviceState, encoder: GPUCommandEncoder, matrixOffset: number): void {
        const { shadowView, matrixGroup } = state;
        if (!shadowView || !matrixGroup) return;
        const pass = encoder.beginRenderPass({
            colorAttachments: [],
            depthStencilAttachment: {
                view: shadowView,
                depthClearValue: 1,
                depthLoadOp: "clear",
                depthStoreOp: "store",
            },
            timestampWrites: state.timer?.next(),
        });
        pass.setBindGroup(0, matrixGroup, [matrixOffset]);
        this.#encodeDraws(state, pass, this.#shadowDraws, false);
        pass.end();
    }

    /** Encodes the color pass: clears the viewport, then draws the recorded items inside it. */
    #encodePass(
        state: DeviceState,
        encoder: GPUCommandEncoder,
        passTarget: PassTarget,
        target: GpuTarget | undefined,
        clearOffset: number,
    ): void {
        const full = this.#width === this.#targetWidth && this.#height === this.#targetHeight;
        const color: GPURenderPassColorAttachment = {
            view: target ? target.colors[0].view : this.#canvasView(state),
            // A clear covers the whole attachment, so a partial viewport is filled by a draw instead
            clearValue: full ? this.#clearValue : [0, 0, 0, 0],
            loadOp: full || (!target && this.#canvasStale) ? "clear" : "load",
            storeOp: "store",
        };
        if (!target && this.#sampleCount > 1 && state.colorView) {
            color.resolveTarget = color.view;
            color.view = state.colorView;
        }
        // Built-in shaders write the first attachment; the others are cleared, each on its own so that the limit of
        // bytes per sample does not apply
        for (let i = 1; target && i < target.colors.length; i++) {
            encoder
                .beginRenderPass({
                    colorAttachments: [
                        { view: target.colors[i].view, loadOp: "clear", storeOp: "store" },
                    ],
                })
                .end();
        }
        const depthView = target ? target.depthView : state.depthView;
        const pass = encoder.beginRenderPass({
            colorAttachments: [color],
            depthStencilAttachment: depthView && {
                view: depthView,
                depthClearValue: 1,
                depthLoadOp: "clear",
                depthStoreOp: target ? "store" : "discard",
            },
            timestampWrites: state.timer?.next(),
        });
        pass.setViewport(this.#x, this.#y, this.#width, this.#height, 0, 1);
        pass.setScissorRect(this.#x, this.#y, this.#width, this.#height);
        if (!full && state.colorGroup) {
            pass.setPipeline(state.pipelines.fillPipeline(passTarget));
            pass.setBindGroup(0, state.colorGroup, [clearOffset]);
            pass.draw(3);
        }
        if (this.#draws.count > 0 && state.frameGroup) {
            pass.setBindGroup(0, state.frameGroup, this.#passOffsets, 0, 2);
            this.#encodeDraws(state, pass, this.#draws, true);
        }
        pass.end();
    }

    /** Encodes recorded draws, setting only what changed since the previous one. */
    #encodeDraws(
        state: DeviceState,
        pass: GPURenderPassEncoder,
        list: CommandList,
        shaded: boolean,
    ): void {
        const recorded = state.instances.buffer;
        let pipeline: GPURenderPipeline | undefined;
        let geometry: GpuGeometry | undefined;
        let wireframe = false;
        let instances: GPUBuffer | undefined;
        let image: GpuImage | undefined;
        let material = -1;
        for (let i = 0; i < list.count; i++) {
            const command = list.commands[i];
            const mesh = command.geometry;
            if (!command.pipeline || !mesh) continue;
            if (command.pipeline !== pipeline) {
                pipeline = command.pipeline;
                pass.setPipeline(pipeline);
            }
            const indices = command.wireframe && mesh.wire ? mesh.wire : mesh.index;
            if (mesh !== geometry || command.wireframe !== wireframe) {
                geometry = mesh;
                wireframe = command.wireframe;
                pass.setVertexBuffer(0, mesh.position);
                if (shaded) {
                    pass.setVertexBuffer(1, mesh.normal);
                    pass.setVertexBuffer(2, mesh.uv);
                }
                pass.setIndexBuffer(indices, mesh.indexFormat);
            }
            const buffer = command.instances ?? recorded;
            if (buffer !== instances) {
                instances = buffer;
                pass.setVertexBuffer(3, buffer);
            }
            if (command.colors) pass.setVertexBuffer(4, command.colors);
            if (command.image && (command.image !== image || command.offsets[0] !== material)) {
                image = command.image;
                material = command.offsets[0];
                pass.setBindGroup(1, this.#materialGroup(state, image), command.offsets, 0, 3);
            }
            pass.drawIndexed(
                wireframe ? mesh.wireCount : mesh.indexCount,
                command.count,
                0,
                0,
                command.first,
            );
        }
    }

    /** Bind group of the material uniforms with `image` as the map. */
    #materialGroup(state: DeviceState, image: GpuImage): GPUBindGroup {
        const buffer = state.uniforms.buffer;
        if (image.group && image.groupBuffer === buffer) return image.group;
        const parameters = { buffer, size: MAX_PARAMETER_FLOATS * 4 };
        image.groupBuffer = buffer;
        image.group = state.device.createBindGroup({
            layout: state.pipelines.materialLayout,
            entries: [
                { binding: 0, resource: { buffer, size: MATERIAL_FLOATS * 4 } },
                { binding: 1, resource: image.view },
                { binding: 2, resource: image.sampler },
                { binding: 3, resource: parameters },
                { binding: 4, resource: parameters },
            ],
        });
        return image.group;
    }

    /** The canvas image of this frame, with the canvas and its multisampled buffers at the size of the surface. */
    #canvasView(state: DeviceState): GPUTextureView {
        const { device } = state;
        const canvas = this.#canvas;
        const context = this.#context;
        const surface = this.#surface;
        if (!canvas || !context || !surface) throw new Error("WebGPUBackend: not initialized.");
        const width = Math.max(1, surface.width);
        const height = Math.max(1, surface.height);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        if (state.width !== width || state.height !== height) {
            state.width = width;
            state.height = height;
            state.color?.destroy();
            state.depth?.destroy();
            const sampleCount = this.#sampleCount;
            const attachment = (format: GPUTextureFormat): GPUTexture =>
                device.createTexture({
                    size: [width, height],
                    sampleCount,
                    format,
                    usage: GPUTextureUsage.RENDER_ATTACHMENT,
                });
            state.color = sampleCount > 1 ? attachment(this.#format) : undefined;
            state.colorView = state.color?.createView();
            state.depth = attachment(DEPTH_FORMAT);
            state.depthView = state.depth.createView();
            this.#canvasStale = true;
        }
        return context.getCurrentTexture().createView();
    }

    /** Copies the passes drawn since the last `present()` onto the 2D canvas, in one draw. */
    public present(): void {
        if (!this.#passes.present(this.#ctx2d, this.#canvas)) return;
        this.#canvasStale = true;
        if (++this.#healthyFrames >= HEALTHY_FRAMES) {
            this.#healthyFrames = 0;
            this.#losses = 0;
        }
    }

    /**
     * Blocks until the GPU has finished the submitted commands; for benchmarks and tools only. WebGPU has no blocking
     * wait, so one pixel of the canvas is read back through a 2D canvas.
     */
    public finish(): void {
        if (this.#state) this.#readPixel();
    }

    /**
     * Frees the GPU copy of `resource` (it is uploaded again if drawn later).
     *
     * @param resource Mesh, texture, render target or instance data
     */
    public release(resource: BrioMesh | BrioTexture | BrioRenderTarget | SubmittedInstances): void {
        this.#state?.resources.release(resource);
    }

    /** Starts measuring the GPU time of the following passes. */
    public beginGpuTimer(): void {
        this.#state?.timer?.begin();
    }

    /** Ends the measure started by `beginGpuTimer()`; `gpuTime` has the result a few frames later. */
    public endGpuTimer(): void {
        this.#state?.timer?.end();
    }

    /**
     * Starts a run of 2D sprites in a rectangle of the canvas (canvas pixels).
     *
     * @returns `false` without a device or outside the canvas (sprites then draw through the 2D canvas)
     */
    public beginSprites(
        x: number,
        y: number,
        width: number,
        height: number,
        smooth: boolean,
    ): boolean {
        const state = this.#state;
        const surface = this.#surface;
        // A run never ended (an exception mid-frame): its sprites are dropped, not blended over newer 2D draws
        this.#spriteRunOpen = false;
        if (!state || !surface) return false;
        const w = Math.max(1, surface.width);
        const h = Math.max(1, surface.height);
        if (!this.#spriteRect.open(x, y, width, height, w, h)) return false;
        state.sprites.begin(w, h, smooth);
        this.#spriteRunOpen = true;
        return true;
    }

    /**
     * Adds one sprite to the open run.
     *
     * @returns `false` when no run is open or the image is larger than the device allows: the caller draws the sprite
     * through the 2D canvas
     */
    public drawSprite(sprite: Readonly<SpriteDraw>): boolean {
        if (!this.#spriteRunOpen || !this.#state?.sprites.add(sprite)) return false;
        this.#spriteRect.include(sprite);
        return true;
    }

    /** Draws the sprites of the run and blends what they cover over the 2D canvas. */
    public endSprites(): void {
        if (!this.#spriteRunOpen) return;
        this.#spriteRunOpen = false;
        const state = this.#state;
        if (!state) return;
        const { sprites, device } = state;
        const drawCalls = sprites.drawCalls;
        this.#stats.drawCalls = drawCalls;
        this.#stats.triangles = 0;
        if (drawCalls === 0) return;
        sprites.upload();
        const rect = this.#spriteRect;
        const view = this.#canvasView(state);
        const multisampled = this.#sampleCount > 1 ? state.colorView : undefined;
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
            colorAttachments: [
                {
                    view: multisampled ?? view,
                    resolveTarget: multisampled ? view : undefined,
                    clearValue: [0, 0, 0, 0],
                    loadOp: "clear",
                    storeOp: multisampled ? "discard" : "store",
                },
            ],
            timestampWrites: state.timer?.next(),
        });
        pass.setScissorRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top);
        sprites.draw(pass);
        pass.end();
        device.queue.submit([encoder.finish()]);
        sprites.discard();
        // The sprites leave pixels on the canvas: the next 3D pass clears it whole
        this.#canvasStale = true;
        if (this.#ctx2d && this.#canvas && rect.close()) {
            copyCanvasRect(this.#ctx2d, this.#canvas, rect.x, rect.y, rect.width, rect.height);
        }
    }

    /**
     * Resolves when the compiler has answered for every shader used so far, for tests: a rejected shader is replaced
     * only from then on.
     *
     * @internal
     */
    public async shadersSettled(): Promise<void> {
        await this.#state?.pipelines.settled();
    }

    /** Frees the device with every resource on it, and the internal canvas. */
    public dispose(): void {
        this.#disposed = true;
        const state = this.#state;
        this.#state = undefined;
        this.#open = false;
        this.#spriteRunOpen = false;
        this.#context?.unconfigure();
        state?.device.destroy();
        this.#context = undefined;
        this.#canvas = undefined;
        this.#ctx2d = null;
        this.#surface = undefined;
        this.#finishContext = null;
    }
}

function createCanvas(
    width: number,
    height: number,
): HTMLCanvasElement | OffscreenCanvas | undefined {
    if (typeof document !== "undefined") {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        return canvas;
    }
    if (typeof OffscreenCanvas === "undefined") return undefined;
    return new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
}
