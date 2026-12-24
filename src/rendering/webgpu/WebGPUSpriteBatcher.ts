import type { SpriteDraw, SpriteImage } from "../contracts/RenderBackend";
import {
    FLOATS_PER_SPRITE,
    imageHeight,
    imageWidth,
    isDynamicImage,
    packSprite,
    SPRITE_BATCH_CAPACITY,
} from "../gpu/SpritePacking";
import { GpuArena } from "./GpuArena";
import { PREMULTIPLIED_BLEND } from "./WebGPUPipelines";
import type { WebGPUResources } from "./WebGPUResources";
import { SPRITE_WGSL } from "./WebGPUShaders";

/** GPU copy of a sprite image. */
interface SpriteTexture {
    texture: GPUTexture;
    width: number;
    height: number;
    /** Bind groups by filter: nearest, then smooth. */
    groups: [GPUBindGroup | undefined, GPUBindGroup | undefined];
    /** The image loaded another source since the upload. */
    stale: boolean;
    /** The pixels can change without notice (a canvas), so they are uploaded once per run. */
    readonly dynamic: boolean;
    run: number;
}

/** Consecutive sprites that share a texture. */
interface SpriteBatch {
    texture: SpriteTexture | undefined;
    first: number;
    count: number;
}

const STRIDE = FLOATS_PER_SPRITE * 4;

/**
 * Draws 2D sprites as instanced quads for `WebGPUBackend` (T-01), the twin of `WebGL2SpriteBatcher`: one instance per
 * sprite, one draw call per run of sprites that share an image, at most `SPRITE_BATCH_CAPACITY` per call. Images are
 * uploaded once (canvases once per run), premultiplied, without sRGB decoding, so blending matches the 2D canvas,
 * with mipmaps so sprites drawn smaller than their image do not shimmer.
 *
 * @internal
 */
export class WebGPUSpriteBatcher {
    readonly #device: GPUDevice;
    readonly #resources: WebGPUResources;
    readonly #sprites: GpuArena;
    readonly #canvasSize = new Float32Array(4);
    readonly #canvasBuffer: GPUBuffer;
    readonly #canvasGroup: GPUBindGroup;
    readonly #imageLayout: GPUBindGroupLayout;
    readonly #pipeline: GPURenderPipeline;
    #textures = new WeakMap<SpriteImage, SpriteTexture>();
    readonly #batches: SpriteBatch[] = [];
    #batchCount: number = 0;
    #count: number = 0;
    #lastImage: SpriteImage | undefined;
    #smooth: boolean = true;
    #run: number = 0;

    /**
     * @param device Device that owns the pipeline and buffers
     * @param resources Texture uploads and samplers of the backend
     * @param format Format of the canvas
     * @param samples Samples per pixel of the canvas
     */
    public constructor(
        device: GPUDevice,
        resources: WebGPUResources,
        format: GPUTextureFormat,
        samples: number,
    ) {
        this.#device = device;
        this.#resources = resources;
        this.#sprites = new GpuArena(device, GPUBufferUsage.VERTEX, FLOATS_PER_SPRITE * 256);
        const { VERTEX, FRAGMENT } = GPUShaderStage;
        const canvasLayout = device.createBindGroupLayout({
            entries: [{ binding: 0, visibility: VERTEX, buffer: {} }],
        });
        this.#imageLayout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: VERTEX | FRAGMENT, texture: {} },
                { binding: 1, visibility: FRAGMENT, sampler: {} },
            ],
        });
        this.#canvasBuffer = device.createBuffer({
            size: this.#canvasSize.byteLength,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this.#canvasGroup = device.createBindGroup({
            layout: canvasLayout,
            entries: [{ binding: 0, resource: { buffer: this.#canvasBuffer } }],
        });
        const module = device.createShaderModule({ code: SPRITE_WGSL });
        this.#pipeline = device.createRenderPipeline({
            layout: device.createPipelineLayout({
                bindGroupLayouts: [canvasLayout, this.#imageLayout],
            }),
            vertex: {
                module,
                buffers: [
                    {
                        arrayStride: STRIDE,
                        stepMode: "instance",
                        attributes: [
                            { shaderLocation: 0, offset: 0, format: "float32x2" },
                            { shaderLocation: 1, offset: 8, format: "float32x4" },
                            { shaderLocation: 2, offset: 24, format: "float32x4" },
                            { shaderLocation: 3, offset: 40, format: "float32x2" },
                        ],
                    },
                ],
            },
            fragment: { module, targets: [{ format, blend: PREMULTIPLIED_BLEND }] },
            primitive: { topology: "triangle-strip" },
            multisample: { count: samples },
        });
    }

    /** Draw calls the current run needs. */
    public get drawCalls(): number {
        return this.#batchCount;
    }

    /** Starts a run, dropping what an unfinished one queued. */
    public begin(width: number, height: number, smooth: boolean): void {
        this.discard();
        this.#smooth = smooth;
        this.#run++;
        const size = this.#canvasSize;
        if (size[0] !== 2 / width || size[1] !== 2 / height) {
            size[0] = 2 / width;
            size[1] = 2 / height;
            this.#device.queue.writeBuffer(this.#canvasBuffer, 0, size);
        }
    }

    /**
     * Queues one sprite.
     *
     * @returns `false` when the image is larger than the device allows: the caller draws it on the 2D canvas. An image
     * still loading returns `true` and draws nothing, like `drawImage()`.
     */
    public add(sprite: Readonly<SpriteDraw>): boolean {
        const image = sprite.image;
        if (!image) return true;
        let batch = this.#batchCount > 0 ? this.#batches[this.#batchCount - 1] : undefined;
        let entry = batch?.texture;
        if (image !== this.#lastImage || !entry || entry.stale) {
            const width = imageWidth(image);
            const height = imageHeight(image);
            // An image still loading (or broken) draws nothing, like drawImage()
            if (width === 0 || height === 0) return true;
            const limit = this.#device.limits.maxTextureDimension2D;
            if (width > limit || height > limit) return false;
            entry = this.#textureOf(image, width, height);
            this.#lastImage = image;
        }
        if (!batch || batch.texture !== entry || batch.count === SPRITE_BATCH_CAPACITY) {
            batch = this.#batches[this.#batchCount++] ??= {
                texture: undefined,
                first: 0,
                count: 0,
            };
            batch.texture = entry;
            batch.first = this.#count;
            batch.count = 0;
        }
        const at = this.#sprites.allocate(FLOATS_PER_SPRITE, FLOATS_PER_SPRITE);
        packSprite(this.#sprites.data, at / FLOATS_PER_SPRITE, sprite, entry.width, entry.height);
        batch.count++;
        this.#count++;
        return true;
    }

    /** Copies the queued sprites to the GPU, before the commands of the run are submitted. */
    public upload(): void {
        this.#sprites.upload();
    }

    /** Encodes the draws of the run. */
    public draw(pass: GPURenderPassEncoder): void {
        pass.setPipeline(this.#pipeline);
        pass.setBindGroup(0, this.#canvasGroup);
        pass.setVertexBuffer(0, this.#sprites.buffer);
        for (let i = 0; i < this.#batchCount; i++) {
            const { texture, first, count } = this.#batches[i];
            if (!texture) continue;
            pass.setBindGroup(1, this.#groupOf(texture));
            pass.draw(4, count, 0, first);
        }
    }

    /** Forgets the queued sprites. */
    public discard(): void {
        for (let i = 0; i < this.#batchCount; i++) this.#batches[i].texture = undefined;
        this.#batchCount = 0;
        this.#count = 0;
        this.#lastImage = undefined;
        this.#sprites.reset();
    }

    #groupOf(entry: SpriteTexture): GPUBindGroup {
        const smooth = this.#smooth;
        return (entry.groups[smooth ? 1 : 0] ??= this.#device.createBindGroup({
            layout: this.#imageLayout,
            entries: [
                { binding: 0, resource: entry.texture.createView() },
                {
                    binding: 1,
                    resource: this.#resources.sampler(
                        smooth ? "linear" : "nearest",
                        "clamp-to-edge",
                        smooth,
                    ),
                },
            ],
        }));
    }

    #textureOf(image: SpriteImage, width: number, height: number): SpriteTexture {
        const entry = this.#textures.get(image);
        if (entry && !entry.stale && (!entry.dynamic || entry.run === this.#run)) return entry;
        const reuse = entry?.width === width && entry.height === height;
        const texture = this.#resources.upload(
            image,
            width,
            height,
            "rgba8unorm",
            true,
            true,
            reuse ? entry?.texture : undefined,
        );
        if (entry) {
            if (!reuse) {
                entry.texture.destroy();
                entry.texture = texture;
                entry.width = width;
                entry.height = height;
                entry.groups = [undefined, undefined];
            }
            entry.stale = false;
            entry.run = this.#run;
            return entry;
        }
        const created: SpriteTexture = {
            texture,
            width,
            height,
            groups: [undefined, undefined],
            stale: false,
            dynamic: isDynamicImage(image),
            run: this.#run,
        };
        this.#textures.set(image, created);
        // A new src decodes into the same element: upload it again then
        (image as HTMLImageElement).addEventListener?.("load", () => {
            created.stale = true;
        });
        return created;
    }
}
