import { vi } from "vitest";
import { stubCanvasContext } from "./canvas";
import { fake } from "./fake";
import { createRecordingContext } from "./recordingContext";

/** One draw of a render pass. */
export interface RecordedDraw {
    pipeline: GPURenderPipelineDescriptor;
    /** Indices or vertices per instance. */
    count: number;
    instances: number;
    firstInstance: number;
}

/** One render pass, with the draws made in it. */
export interface RecordedPass {
    descriptor: GPURenderPassDescriptor;
    draws: RecordedDraw[];
    viewport: number[] | undefined;
}

interface Destroyable {
    destroyed: boolean;
    destroy(): void;
}

interface FakeBuffer extends Destroyable {
    size: number;
    usage: number;
    mapState: string;
    mapAsync(): Promise<void>;
    getMappedRange(): ArrayBuffer;
    unmap(): void;
}

interface FakeTexture extends Destroyable {
    width: number;
    height: number;
    format: string;
    sampleCount: number;
    createView(): { texture: FakeTexture };
}

/** A device double: it records passes and rejects what a browser would reject, by throwing. */
export interface FakeDevice {
    device: GPUDevice;
    passes: RecordedPass[];
    /** Number of `queue.submit()` calls. */
    submits: () => number;
    /** Live (created and not destroyed) buffers and textures. */
    live: () => number;
    /** Loses the device, as a driver reset does. */
    lose: (message?: string) => void;
    /** Raises an `uncapturederror` event. */
    raise: (message: string) => void;
}

/** A `navigator.gpu` double and the devices it created. */
export interface FakeGPU {
    devices: FakeDevice[];
    /** Feature levels asked of `requestAdapter()`, in order. */
    adapterRequests: string[];
    /** Whether `requestAdapter()` returns an adapter for a feature level. */
    hasAdapter: (featureLevel: string) => boolean;
    /** Replaces `adapter.requestDevice()` when set. */
    requestDevice: (() => Promise<GPUDevice>) | undefined;
    /** Shader modules whose code contains this text fail to compile. */
    brokenCode: string | undefined;
    /** Red channel that reading the canvas back returns: `255` when WebGPU frames reach a 2D canvas. */
    readback: number;
    /** Features of the adapter. */
    features: Set<string>;
    /** 2D context calls of every canvas. */
    canvas: ReturnType<typeof createRecordingContext>;
}

const LIMITS = { maxTextureDimension2D: 8192, maxBufferSize: 1 << 28, maxColorAttachments: 8 };
/** `GPUBufferUsage.UNIFORM` range alignment. */
const OFFSET_ALIGNMENT = 256;

function check(condition: boolean, message: string): void {
    if (!condition) throw new Error(`WebGPU validation: ${message}`);
}

/** Creates one device double. */
function createFakeDevice(gpu: FakeGPU, descriptor: GPUDeviceDescriptor): FakeDevice {
    const passes: RecordedPass[] = [];
    const resources = new Set<Destroyable>();
    const listeners: ((event: { error: { message: string } }) => void)[] = [];
    const scopes: { message: string }[][] = [];
    let submits = 0;
    let lose!: (info: { reason: string; message: string }) => void;
    const lost = new Promise((resolve) => (lose = resolve));

    const invalidate = (message: string): void => {
        scopes[scopes.length - 1]?.push({ message });
    };
    const track = <T extends object>(value: T): T & Destroyable => {
        const resource = Object.assign(value, {
            destroyed: false,
            destroy() {
                resource.destroyed = true;
                resources.delete(resource);
            },
        });
        resources.add(resource);
        return resource;
    };
    const createTexture = (options: GPUTextureDescriptor): FakeTexture => {
        const [width = 1, height = 1] = options.size as number[];
        check(width >= 1 && height >= 1, "empty texture");
        const texture: FakeTexture = track({
            width,
            height,
            format: options.format,
            sampleCount: options.sampleCount ?? 1,
            createView: () => ({ texture }),
        });
        return texture;
    };

    const beginRenderPass = (target: GPURenderPassDescriptor) => {
        const pass: RecordedPass = { descriptor: target, draws: [], viewport: undefined };
        passes.push(pass);
        const attachments = [
            ...[...target.colorAttachments].map((a) => a?.view),
            target.depthStencilAttachment?.view,
        ].flatMap((view) => (view ? [fake<{ texture: FakeTexture }>(view).texture] : []));
        const { width, height, sampleCount } = attachments[0];
        for (const texture of attachments) {
            check(!texture.destroyed, "destroyed attachment");
            check(texture.width === width && texture.height === height, "attachment sizes differ");
            check(texture.sampleCount === sampleCount, "attachment sample counts differ");
        }
        let pipeline: GPURenderPipelineDescriptor | undefined;
        const inside = (x: number, y: number, w: number, h: number): boolean =>
            x >= 0 && y >= 0 && x + w <= width && y + h <= height;
        const draw = (count: number, instances = 1, firstInstance = 0): void => {
            if (!pipeline) throw new Error("WebGPU validation: draw without a pipeline");
            pass.draws.push({ pipeline, count, instances, firstInstance });
        };
        return {
            setPipeline(value: { descriptor: GPURenderPipelineDescriptor }) {
                pipeline = value.descriptor;
                check(
                    (pipeline.multisample?.count ?? 1) === sampleCount,
                    "pipeline sample count differs from the pass",
                );
            },
            setBindGroup(
                _index: number,
                group: { destroyed(): boolean },
                offsets: ArrayLike<number> = [],
                start: number = 0,
                length: number = offsets.length,
            ) {
                check(!group.destroyed(), "bind group of a destroyed resource");
                for (let i = start; i < start + length; i++) {
                    check(offsets[i] % OFFSET_ALIGNMENT === 0, `unaligned offset ${offsets[i]}`);
                }
            },
            setVertexBuffer(_slot: number, buffer: FakeBuffer | null) {
                check(!buffer?.destroyed, "destroyed vertex buffer");
            },
            setIndexBuffer(buffer: FakeBuffer) {
                check(!buffer.destroyed, "destroyed index buffer");
            },
            setViewport(x: number, y: number, w: number, h: number) {
                check(
                    inside(x, y, w, h),
                    `viewport ${x},${y},${w},${h} outside ${width}x${height}`,
                );
                pass.viewport = [x, y, w, h];
            },
            setScissorRect(x: number, y: number, w: number, h: number) {
                check(inside(x, y, w, h), `scissor ${x},${y},${w},${h} outside ${width}x${height}`);
            },
            draw: (count: number, instances?: number, _first?: number, firstInstance?: number) =>
                draw(count, instances, firstInstance),
            drawIndexed: (
                count: number,
                instances?: number,
                _firstIndex?: number,
                _baseVertex?: number,
                firstInstance?: number,
            ) => draw(count, instances, firstInstance),
            end() {},
        };
    };

    const isDestroyed = (resource: unknown): boolean => {
        const r = fake<{ destroyed?: boolean; buffer?: FakeBuffer; texture?: FakeTexture }>(
            resource,
        );
        return Boolean(r.destroyed ?? r.buffer?.destroyed ?? r.texture?.destroyed);
    };
    const createRenderPipeline = (pipeline: GPURenderPipelineDescriptor) => {
        for (const stage of [pipeline.vertex, pipeline.fragment]) {
            const module = fake<{ code: string } | undefined>(stage?.module);
            if (gpu.brokenCode && module?.code.includes(gpu.brokenCode)) invalidate("bad module");
        }
        return { descriptor: pipeline, getBindGroupLayout: () => ({}) };
    };

    const device = {
        limits: { ...LIMITS, ...descriptor.requiredLimits },
        features: new Set(descriptor.requiredFeatures),
        lost,
        queue: {
            submit: () => void submits++,
            writeBuffer(
                buffer: FakeBuffer,
                offset: number,
                data: ArrayBufferView,
                start: number = 0,
                size?: number,
            ) {
                const unit = "BYTES_PER_ELEMENT" in data ? Number(data.BYTES_PER_ELEMENT) : 1;
                const bytes = size === undefined ? data.byteLength - start * unit : size * unit;
                check(!buffer.destroyed, "write to a destroyed buffer");
                check(bytes % 4 === 0 && offset % 4 === 0, `unaligned write of ${bytes} bytes`);
                check(offset + bytes <= buffer.size, "write past the end of a buffer");
            },
            writeTexture() {},
            copyExternalImageToTexture() {},
            onSubmittedWorkDone: () => Promise.resolve(),
        },
        createBuffer: (options: GPUBufferDescriptor): FakeBuffer => {
            if (options.mappedAtCreation) check(options.size % 4 === 0, "unaligned mapped buffer");
            const mapped = new ArrayBuffer(options.size);
            const buffer: Omit<FakeBuffer, keyof Destroyable> = {
                size: options.size,
                usage: options.usage,
                mapState: "unmapped",
                mapAsync: () => {
                    // Results of two timestamp queries, 2 ms apart
                    new BigInt64Array(mapped).set([0n, 2_000_000n]);
                    return Promise.resolve();
                },
                getMappedRange: () => mapped,
                unmap() {},
            };
            return track(buffer);
        },
        createTexture,
        createSampler: (options: GPUSamplerDescriptor) => ({ options }),
        createQuerySet: () => track({}),
        createShaderModule: ({ code }: GPUShaderModuleDescriptor) => ({
            code,
            getCompilationInfo: () => {
                const lines = code.split("\n");
                const broken = gpu.brokenCode;
                const line = broken ? lines.findIndex((l) => l.includes(broken)) : -1;
                return Promise.resolve({
                    messages:
                        line < 0 ? [] : [{ type: "error", lineNum: line + 1, message: "broken" }],
                });
            },
        }),
        createBindGroupLayout: (options: GPUBindGroupLayoutDescriptor) => options,
        createPipelineLayout: (options: GPUPipelineLayoutDescriptor) => options,
        createBindGroup: (options: GPUBindGroupDescriptor) => ({
            destroyed: () => [...options.entries].some(({ resource }) => isDestroyed(resource)),
        }),
        createRenderPipeline,
        createCommandEncoder: () => ({
            beginRenderPass,
            resolveQuerySet() {},
            copyBufferToBuffer() {},
            finish: () => ({}),
        }),
        pushErrorScope: () => void scopes.push([]),
        popErrorScope: () => Promise.resolve(scopes.pop()?.[0] ?? null),
        addEventListener: (_type: string, listener: (typeof listeners)[number]) =>
            void listeners.push(listener),
        destroy() {
            for (const resource of [...resources]) resource.destroy();
            lose({ reason: "destroyed", message: "destroy() was called" });
        },
    };
    return {
        device: fake<GPUDevice>(device),
        passes,
        submits: () => submits,
        live: () => resources.size,
        lose: (message = "driver reset") => lose({ reason: "unknown", message }),
        raise: (message) => {
            for (const listener of listeners) listener({ error: { message } });
        },
    };
}

/**
 * Installs a `navigator.gpu` double and the canvas contexts that WebGPU and 2D drawing need, which jsdom lacks. Undo it
 * with `vi.unstubAllGlobals()` and `vi.restoreAllMocks()`.
 *
 * @returns The controls and records of the double
 */
export function installFakeWebGPU(): FakeGPU {
    const canvas = createRecordingContext();
    const gpu: FakeGPU = {
        devices: [],
        adapterRequests: [],
        hasAdapter: () => true,
        requestDevice: undefined,
        brokenCode: undefined,
        readback: 255,
        features: new Set(["timestamp-query"]),
        canvas,
    };
    Object.assign(canvas.ctx, {
        getImageData: () => ({ data: new Uint8ClampedArray([gpu.readback, 0, 0, 255]) }),
    });
    vi.stubGlobal("GPUBufferUsage", {
        MAP_READ: 1,
        COPY_SRC: 4,
        COPY_DST: 8,
        INDEX: 16,
        VERTEX: 32,
        UNIFORM: 64,
        QUERY_RESOLVE: 512,
    });
    vi.stubGlobal("GPUTextureUsage", {
        COPY_SRC: 1,
        COPY_DST: 2,
        TEXTURE_BINDING: 4,
        RENDER_ATTACHMENT: 16,
    });
    vi.stubGlobal("GPUShaderStage", { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal("GPUMapMode", { READ: 1 });
    Object.defineProperty(navigator, "gpu", {
        configurable: true,
        value: {
            getPreferredCanvasFormat: () => "bgra8unorm",
            requestAdapter: ({ featureLevel = "core" }: GPURequestAdapterOptions = {}) => {
                gpu.adapterRequests.push(featureLevel);
                if (!gpu.hasAdapter(featureLevel)) return Promise.resolve(null);
                return Promise.resolve({
                    limits: LIMITS,
                    features: gpu.features,
                    requestDevice: (descriptor: GPUDeviceDescriptor) => {
                        if (gpu.requestDevice) return gpu.requestDevice();
                        const created = createFakeDevice(gpu, descriptor);
                        gpu.devices.push(created);
                        return Promise.resolve(created.device);
                    },
                });
            },
        },
    });
    const contexts = new WeakMap<HTMLCanvasElement, object>();
    stubCanvasContext(function (this: HTMLCanvasElement, type: string) {
        if (type !== "webgpu") return type === "2d" ? canvas.ctx : null;
        let context = contexts.get(this);
        if (!context) {
            let device: GPUDevice | undefined;
            let format: GPUTextureFormat = "rgba8unorm";
            context = {
                configure(options: GPUCanvasConfiguration) {
                    device = options.device;
                    format = options.format;
                },
                unconfigure: () => (device = undefined),
                getCurrentTexture: () => {
                    if (!device) throw new Error("the canvas is not configured");
                    const texture = {
                        width: this.width,
                        height: this.height,
                        format,
                        sampleCount: 1,
                        destroyed: false,
                        createView: () => ({ texture }),
                    };
                    return texture;
                },
            };
            contexts.set(this, context);
        }
        return context;
    });
    return gpu;
}

/** Removes the `navigator.gpu` double. */
export function removeFakeWebGPU(): void {
    Reflect.deleteProperty(navigator, "gpu");
    vi.unstubAllGlobals();
}
