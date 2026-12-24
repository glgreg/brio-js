/** Passes measured per frame (each takes two timestamps); the time of later passes is left out. */
const MAX_TIMED_PASSES = 64;
/** Frames whose results may be in flight; frames past that are not measured. */
const MAX_FRAMES = 4;
const BYTES = MAX_TIMED_PASSES * 2 * 8;

/**
 * GPU time of a frame (`RenderBackend.gpuTime`): the sum of its render passes, from a pair of timestamps around each.
 * Results are read without stalling, a few frames later. Needs the `"timestamp-query"` feature.
 *
 * @internal
 */
export class WebGPUTimer {
    readonly #device: GPUDevice;
    readonly #queries: GPUQuerySet;
    readonly #resolved: GPUBuffer;
    readonly #free: GPUBuffer[] = [];
    #active: GPUBuffer | undefined;
    #passes: number = 0;
    #time: number | undefined;

    /** @param device Device created with the `"timestamp-query"` feature */
    public constructor(device: GPUDevice) {
        this.#device = device;
        this.#queries = device.createQuerySet({ type: "timestamp", count: MAX_TIMED_PASSES * 2 });
        this.#resolved = device.createBuffer({
            size: BYTES,
            usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        });
        for (let i = 0; i < MAX_FRAMES; i++) {
            this.#free.push(
                device.createBuffer({
                    size: BYTES,
                    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
                }),
            );
        }
    }

    /** Milliseconds of the latest frame whose result arrived. */
    public get time(): number | undefined {
        return this.#time;
    }

    /** Starts measuring the following passes. */
    public begin(): void {
        if (this.#active) return;
        this.#active = this.#free.pop();
        this.#passes = 0;
    }

    /** Timestamps of the next render pass; `undefined` when it is not measured. */
    public next(): GPURenderPassTimestampWrites | undefined {
        if (!this.#active || this.#passes === MAX_TIMED_PASSES) return undefined;
        const at = this.#passes++ * 2;
        return {
            querySet: this.#queries,
            beginningOfPassWriteIndex: at,
            endOfPassWriteIndex: at + 1,
        };
    }

    /** Ends the measure and asks for its result. */
    public end(): void {
        const buffer = this.#active;
        this.#active = undefined;
        if (!buffer) return;
        const count = this.#passes * 2;
        if (count === 0) {
            this.#free.push(buffer);
            return;
        }
        const encoder = this.#device.createCommandEncoder();
        encoder.resolveQuerySet(this.#queries, 0, count, this.#resolved, 0);
        encoder.copyBufferToBuffer(this.#resolved, 0, buffer, 0, count * 8);
        this.#device.queue.submit([encoder.finish()]);
        buffer.mapAsync(GPUMapMode.READ, 0, count * 8).then(
            () => {
                const stamps = new BigUint64Array(buffer.getMappedRange(0, count * 8));
                let nanoseconds = 0;
                for (let i = 0; i < count; i += 2) {
                    // Timestamps of one pass may run backwards on some hardware: such a pair counts as zero
                    if (stamps[i + 1] > stamps[i]) nanoseconds += Number(stamps[i + 1] - stamps[i]);
                }
                this.#time = nanoseconds / 1e6;
                buffer.unmap();
                this.#free.push(buffer);
            },
            () => {
                // The device was lost or destroyed: this timer goes away with it
            },
        );
    }
}
