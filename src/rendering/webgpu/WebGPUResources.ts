import type { BrioMesh } from "../../assets/BrioMesh";
import type { BrioTexture } from "../../assets/BrioTexture";
import { BrioConsole } from "../../debugging/BrioConsole";
import {
    isRenderTarget,
    renderTargetAttachment,
    type BrioRenderTarget,
    type RenderTargetColorFormat,
} from "../BrioRenderTarget";
import { wireframeIndices } from "../gpu/InstancePacking";
import { INSTANCE_FLOATS, type SubmittedInstances } from "../gpu/RenderSubmission";
import { MIPMAP_WGSL } from "./WebGPUShaders";

/** Depth format of the canvas and of render targets. @internal */
export const DEPTH_FORMAT: GPUTextureFormat = "depth24plus";
/** Texture format of each render target color format. @internal */
export const COLOR_FORMATS: Readonly<Record<RenderTargetColorFormat, GPUTextureFormat>> = {
    srgba8: "rgba8unorm-srgb",
    rgba8: "rgba8unorm",
    rgba16f: "rgba16float",
};
/** Anisotropy of filtered textures: the same limit as WebGL2. */
const MAX_ANISOTROPY = 8;

/** GPU buffers of a mesh. @internal */
export interface GpuGeometry {
    readonly position: GPUBuffer;
    readonly normal: GPUBuffer;
    readonly uv: GPUBuffer;
    readonly index: GPUBuffer;
    readonly indexFormat: GPUIndexFormat;
    readonly indexCount: number;
    /** Edge list of wireframe materials, built on first use. */
    wire: GPUBuffer | undefined;
    wireCount: number;
}

/** A texture as the shaders sample it. @internal */
export interface GpuImage {
    readonly texture: GPUTexture;
    readonly view: GPUTextureView;
    readonly sampler: GPUSampler;
    /** Bind group of the draws that use the image, valid while the uniform buffer is `groupBuffer`. */
    group: GPUBindGroup | undefined;
    groupBuffer: GPUBuffer | undefined;
}

/** GPU copy of the instances of a `BrioInstancedMesh`. @internal */
export interface GpuInstances {
    data: GPUBuffer;
    colors: GPUBuffer | undefined;
    version: number;
}

/** GPU copy of a `BrioRenderTarget`. @internal */
export interface GpuTarget {
    readonly version: number;
    /** One per color attachment, ready to be sampled. */
    readonly colors: readonly GpuImage[];
    readonly depth: GPUTexture | undefined;
    readonly depthView: GPUTextureView | undefined;
}

/**
 * The GPU copies `WebGPUBackend` makes of meshes, textures, instances and render targets: created on first use, keyed
 * by the engine object, so they go away with it. One instance belongs to one device; a lost device drops it whole.
 *
 * @internal
 */
export class WebGPUResources {
    /** A 1x1 white image, for materials without a texture. */
    public readonly white: GpuImage;
    readonly #device: GPUDevice;
    readonly #geometries = new WeakMap<BrioMesh, GpuGeometry>();
    readonly #textures = new WeakMap<BrioTexture, GpuImage>();
    readonly #instances = new WeakMap<SubmittedInstances, GpuInstances>();
    readonly #targets = new WeakMap<BrioRenderTarget, GpuTarget>();
    /** Textures and render target versions that the device cannot hold, reported once. */
    readonly #failedTextures = new WeakSet<BrioTexture>();
    readonly #failedTargets = new WeakMap<BrioRenderTarget, number>();
    readonly #samplers = new Map<string, GPUSampler>();
    readonly #mipmapPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
    #mipmapModule: GPUShaderModule | undefined;

    /** @param device Device that owns the copies */
    public constructor(device: GPUDevice) {
        this.#device = device;
        const texture = device.createTexture({
            size: [1, 1],
            format: "rgba8unorm",
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        device.queue.writeTexture({ texture }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
        this.white = this.#imageOf(texture, this.sampler("nearest", "clamp-to-edge", false));
    }

    /**
     * A sampler, created once per setting.
     *
     * @param filter Filter of magnification, minification and mip levels
     * @param wrap Address mode of both axes
     * @param mipmaps Whether levels below the first one are used
     * @param anisotropic Whether minification is anisotropic
     */
    public sampler(
        filter: GPUFilterMode,
        wrap: GPUAddressMode,
        mipmaps: boolean,
        anisotropic: boolean = false,
    ): GPUSampler {
        const key = `${filter}/${wrap}/${mipmaps}/${anisotropic}`;
        let sampler = this.#samplers.get(key);
        if (!sampler) {
            sampler = this.#device.createSampler({
                addressModeU: wrap,
                addressModeV: wrap,
                magFilter: filter,
                minFilter: filter,
                mipmapFilter: filter,
                lodMaxClamp: mipmaps ? 32 : 0,
                maxAnisotropy: anisotropic ? MAX_ANISOTROPY : 1,
            });
            this.#samplers.set(key, sampler);
        }
        return sampler;
    }

    /** The buffers of `mesh`, uploaded on first use. */
    public geometry(mesh: BrioMesh): GpuGeometry {
        return this.#geometries.get(mesh) ?? this.#uploadGeometry(mesh);
    }

    #uploadGeometry(mesh: BrioMesh): GpuGeometry {
        const count = mesh.vertexCount;
        // Every attribute of the shader needs a buffer: missing normals are (0, 1, 0) and missing UVs (0, 0), the
        // constant attribute values of WebGL2Backend
        let normals = mesh.normals;
        if (normals.length < count * 3) {
            normals = new Float32Array(count * 3);
            for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
        }
        const uvs = mesh.uvs.length < count * 2 ? new Float32Array(count * 2) : mesh.uvs;
        const geometry: GpuGeometry = {
            position: this.#buffer(mesh.positions, GPUBufferUsage.VERTEX),
            normal: this.#buffer(normals, GPUBufferUsage.VERTEX),
            uv: this.#buffer(uvs, GPUBufferUsage.VERTEX),
            index: this.#buffer(mesh.indices, GPUBufferUsage.INDEX),
            indexFormat: mesh.indices instanceof Uint32Array ? "uint32" : "uint16",
            indexCount: mesh.indices.length,
            wire: undefined,
            wireCount: 0,
        };
        this.#geometries.set(mesh, geometry);
        return geometry;
    }

    /** Builds the edge list of `geometry` on first use. */
    public ensureWireframe(geometry: GpuGeometry, mesh: BrioMesh): void {
        if (geometry.wire) return;
        const lines = wireframeIndices(mesh.indices);
        geometry.wire = this.#buffer(lines, GPUBufferUsage.INDEX);
        geometry.wireCount = lines.length;
    }

    #buffer(data: Float32Array | Uint16Array | Uint32Array, usage: GPUBufferUsageFlags): GPUBuffer {
        // Sizes are multiples of 4 bytes: an odd number of 16-bit indices is padded
        const buffer = this.#device.createBuffer({
            size: Math.max(4, Math.ceil(data.byteLength / 4) * 4),
            usage,
            mappedAtCreation: true,
        });
        new Uint8Array(buffer.getMappedRange()).set(
            new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        );
        buffer.unmap();
        return buffer;
    }

    /** The GPU copy of `instances`, uploaded again when its version changed. */
    public instances(instances: SubmittedInstances): GpuInstances {
        let copy = this.#instances.get(instances);
        const floats = instances.count * INSTANCE_FLOATS;
        if (!copy) {
            copy = { data: this.#vertexBuffer(floats), colors: undefined, version: -1 };
            this.#instances.set(instances, copy);
        }
        if (copy.version === instances.version) return copy;
        copy.version = instances.version;
        const queue = this.#device.queue;
        if (copy.data.size < floats * 4) {
            copy.data.destroy();
            copy.data = this.#vertexBuffer(floats);
        }
        queue.writeBuffer(copy.data, 0, instances.data, 0, floats);
        const colors = instances.colors;
        if (colors) {
            const colorFloats = instances.count * 3;
            if (!copy.colors || copy.colors.size < colorFloats * 4) {
                copy.colors?.destroy();
                copy.colors = this.#vertexBuffer(colorFloats);
            }
            queue.writeBuffer(copy.colors, 0, colors, 0, colorFloats);
        }
        return copy;
    }

    #vertexBuffer(floats: number): GPUBuffer {
        return this.#device.createBuffer({
            size: Math.max(4, floats * 4),
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
    }

    /** The image of `texture`, uploaded once as sRGB with mipmaps; `undefined` while it cannot be sampled. */
    public image(texture: BrioTexture): GpuImage | undefined {
        const cached = this.#textures.get(texture);
        if (cached) return cached;
        const attachment = renderTargetAttachment(texture);
        if (attachment) return this.target(attachment.target)?.colors[attachment.index];
        const source =
            texture.bitmap ??
            (texture.isDecoded || (texture.element.complete && texture.element.naturalWidth > 0)
                ? texture.element
                : undefined);
        const { width, height } = texture;
        if (!source || width === 0 || height === 0 || this.#failedTextures.has(texture))
            return undefined;
        const limit = this.#device.limits.maxTextureDimension2D;
        if (width > limit || height > limit) {
            // Using it would invalidate every command of the frame, not only the draws of this material
            this.#failedTextures.add(texture);
            BrioConsole.report(
                "error",
                `BrioJS WebGPUBackend: texture '${texture.src}' is ${width}x${height}, the device allows ${limit}; it is not drawn.`,
            );
            return undefined;
        }
        // "nearest" textures (pixel art) keep a single level: mipmaps would blur them when minified
        const smooth = texture.filter !== "nearest";
        const copy = this.upload(source, width, height, "rgba8unorm-srgb", smooth, false);
        const image = this.#imageOf(
            copy,
            this.sampler(
                smooth ? "linear" : "nearest",
                texture.wrap === "clamp" ? "clamp-to-edge" : "repeat",
                smooth,
                smooth,
            ),
        );
        this.#textures.set(texture, image);
        return image;
    }

    #imageOf(texture: GPUTexture, sampler: GPUSampler): GpuImage {
        return {
            texture,
            view: texture.createView(),
            sampler,
            group: undefined,
            groupBuffer: undefined,
        };
    }

    /**
     * Copies `source` into a texture, with its mip levels when asked.
     *
     * @param existing Texture of an earlier upload with the same size and levels, to write into instead of a new one
     */
    public upload(
        source: GPUCopyExternalImageSource,
        width: number,
        height: number,
        format: GPUTextureFormat,
        mipmaps: boolean,
        premultipliedAlpha: boolean,
        existing?: GPUTexture,
    ): GPUTexture {
        const levels = mipmaps ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
        const texture =
            existing ??
            this.#device.createTexture({
                size: [width, height],
                format,
                mipLevelCount: levels,
                usage:
                    GPUTextureUsage.TEXTURE_BINDING |
                    GPUTextureUsage.COPY_DST |
                    GPUTextureUsage.RENDER_ATTACHMENT,
            });
        this.#device.queue.copyExternalImageToTexture({ source }, { texture, premultipliedAlpha }, [
            width,
            height,
        ]);
        if (levels > 1) this.#generateMipmaps(texture, format, levels);
        return texture;
    }

    /** Draws each mip level from the one above it (WebGPU has no `generateMipmap()`). */
    #generateMipmaps(texture: GPUTexture, format: GPUTextureFormat, levels: number): void {
        const device = this.#device;
        let pipeline = this.#mipmapPipelines.get(format);
        if (!pipeline) {
            const module = (this.#mipmapModule ??= device.createShaderModule({
                code: MIPMAP_WGSL,
            }));
            pipeline = device.createRenderPipeline({
                layout: "auto",
                vertex: { module },
                fragment: { module, targets: [{ format }] },
            });
            this.#mipmapPipelines.set(format, pipeline);
        }
        const layout = pipeline.getBindGroupLayout(0);
        const sampler = this.sampler("linear", "clamp-to-edge", false);
        const encoder = device.createCommandEncoder();
        for (let level = 1; level < levels; level++) {
            const source = texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 });
            const pass = encoder.beginRenderPass({
                colorAttachments: [
                    {
                        view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
                        loadOp: "clear",
                        storeOp: "store",
                    },
                ],
            });
            pass.setPipeline(pipeline);
            pass.setBindGroup(
                0,
                device.createBindGroup({
                    layout,
                    entries: [
                        { binding: 0, resource: source },
                        { binding: 1, resource: sampler },
                    ],
                }),
            );
            pass.draw(3);
            pass.end();
        }
        device.queue.submit([encoder.finish()]);
    }

    /**
     * The attachments of `target`, allocated on first use and again after `resize()`; `undefined` when the device
     * cannot hold it, reported once.
     */
    public target(target: BrioRenderTarget): GpuTarget | undefined {
        const cached = this.#targets.get(target);
        if (cached && cached.version === target.version) return cached;
        if (this.#failedTargets.get(target) === target.version) return undefined;
        if (cached) this.release(target);
        const limits = this.#device.limits;
        const { width, height, version } = target;
        let problem: string | undefined;
        if (target.colors.length > limits.maxColorAttachments) {
            problem = `${target.colors.length} color attachments, the device allows ${limits.maxColorAttachments}`;
        } else if (Math.max(width, height) > limits.maxTextureDimension2D) {
            problem = `${width}x${height} pixels, the device allows ${limits.maxTextureDimension2D}`;
        }
        if (problem) {
            this.#failedTargets.set(target, version);
            BrioConsole.report(
                "error",
                `BrioJS WebGPUBackend: render target '${target.name}' cannot be used (${problem}); passes into it draw nothing.`,
            );
            return undefined;
        }
        const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
        const sampler = this.sampler(target.filter, "clamp-to-edge", false);
        const colors = target.colors.map((color) =>
            this.#imageOf(
                this.#device.createTexture({
                    size: [width, height],
                    format: COLOR_FORMATS[color],
                    usage,
                }),
                sampler,
            ),
        );
        const depth = target.depth
            ? this.#device.createTexture({ size: [width, height], format: DEPTH_FORMAT, usage })
            : undefined;
        const copy = { version, colors, depth, depthView: depth?.createView() };
        this.#targets.set(target, copy);
        return copy;
    }

    /** Frees the GPU copy of `resource`. */
    public release(resource: BrioMesh | BrioTexture | BrioRenderTarget | SubmittedInstances): void {
        // Duck-typed, so resources from another copy of the module are still recognized: only meshes have indices
        if (isRenderTarget(resource)) {
            const target = this.#targets.get(resource);
            for (const image of target?.colors ?? []) image.texture.destroy();
            target?.depth?.destroy();
            this.#targets.delete(resource);
        } else if ("mirroredStart" in resource) {
            const copy = this.#instances.get(resource);
            copy?.data.destroy();
            copy?.colors?.destroy();
            this.#instances.delete(resource);
        } else if ("indices" in resource) {
            const geometry = this.#geometries.get(resource);
            geometry?.position.destroy();
            geometry?.normal.destroy();
            geometry?.uv.destroy();
            geometry?.index.destroy();
            geometry?.wire?.destroy();
            this.#geometries.delete(resource);
        } else {
            this.#textures.get(resource)?.texture.destroy();
            this.#textures.delete(resource);
        }
    }
}
