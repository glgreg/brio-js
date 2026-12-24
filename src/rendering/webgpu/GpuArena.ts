/** Offset alignment of dynamic uniform ranges, in bytes (`minUniformBufferOffsetAlignment` is at most this). */
export const UNIFORM_ALIGNMENT = 256;

/**
 * A growable block of floats written on the CPU while a pass is recorded and uploaded once before it is encoded, so a
 * pass makes one buffer write whatever its number of draws, and draws only carry offsets into it.
 *
 * @internal
 */
export class GpuArena {
    /** Contents recorded so far. Read it again after `allocate()`: growing replaces the array. */
    public data: Float32Array;
    readonly #device: GPUDevice;
    readonly #usage: GPUBufferUsageFlags;
    #buffer: GPUBuffer;
    #used: number = 0;

    /**
     * @param device Device that owns the buffer
     * @param usage Usage of the buffer (`COPY_DST` is added)
     * @param floats Initial size in floats
     */
    public constructor(device: GPUDevice, usage: GPUBufferUsageFlags, floats: number) {
        this.#device = device;
        this.#usage = usage | GPUBufferUsage.COPY_DST;
        this.data = new Float32Array(floats);
        this.#buffer = device.createBuffer({ size: this.data.byteLength, usage: this.#usage });
    }

    /** GPU copy, up to date after `upload()`. A new object after the arena grew: bind groups must follow it. */
    public get buffer(): GPUBuffer {
        return this.#buffer;
    }

    /** Forgets the contents, before a pass is recorded. */
    public reset(): void {
        this.#used = 0;
    }

    /**
     * Reserves `floats` floats (not cleared).
     *
     * @param floats Size of the range in floats
     * @param alignment Alignment of its start in floats
     * @returns Offset of the range in floats
     */
    public allocate(floats: number, alignment: number): number {
        const at = Math.ceil(this.#used / alignment) * alignment;
        this.#used = at + floats;
        if (this.#used > this.data.length) {
            const grown = new Float32Array(Math.max(this.#used, this.data.length * 2));
            grown.set(this.data);
            this.data = grown;
        }
        return at;
    }

    /** Reserves a uniform range, writes `source` into it, and returns its offset in bytes. */
    public push(source: Float32Array): number {
        const at = this.allocate(source.length, UNIFORM_ALIGNMENT / 4);
        this.data.set(source, at);
        return at * 4;
    }

    /** Copies what was recorded into the GPU buffer, ahead of the next submitted commands. */
    public upload(): void {
        if (this.#buffer.size < this.data.byteLength) {
            // Submitted passes that read the old buffer keep it alive until they finish
            this.#buffer.destroy();
            this.#buffer = this.#device.createBuffer({
                size: this.data.byteLength,
                usage: this.#usage,
            });
        }
        if (this.#used > 0) {
            this.#device.queue.writeBuffer(this.#buffer, 0, this.data, 0, this.#used);
        }
    }

    /** Frees the GPU buffer. */
    public dispose(): void {
        this.#buffer.destroy();
    }
}
