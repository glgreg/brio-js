// Runs one scenario and records every frame. The runner owns the loop: scenarios never call `game.update()`; each
// frame advances the simulation by exactly 1/60 s (`game.step`), so every run renders the same frames on every
// machine, whatever its frame rate. Two loop modes:
//   "vsync":    one frame per requestAnimationFrame, as a game runs. Frame time = interval between frames, so it
//               includes waiting for the display; the browser caps the rate at the refresh rate.
//   "unlocked": frames back to back in tasks (MessageChannel), each followed by a 1-pixel readPixels that waits for
//               the GPU. Frame time = CPU + GPU cost of the frame, uncapped. Good for throughput and the score.
import type { ScenarioDefinition, ScenarioInstance, ScenarioSettings } from "../scenarios/types";
import { distribution, fpsSummary, pacingSummary, type Distribution, type FpsSummary, type PacingSummary } from "./stats";

/**
 * Draw calls of the frame: GPU draws of the 3D passes plus one Canvas2D draw per 2D object and tile chunk (the 2D path
 * issues one `drawImage` per object, so it is counted as a draw call).
 */
function drawCallsOf(stats: { drawCalls3D: number; objectsDrawn: number; tileChunksDrawn: number }): number {
    return stats.drawCalls3D + stats.objectsDrawn + stats.tileChunksDrawn;
}

export type LoopMode = "vsync" | "unlocked";

export interface RunOptions {
    mode: LoopMode;
    settings: ScenarioSettings;
    /** Called about four times per second while measuring. */
    onProgress?(progress: RunProgress): void;
    signal?: AbortSignal;
}

export interface RunProgress {
    phase: "loading" | "warmup" | "measuring";
    /** 0..1 over the whole run. */
    progress: number;
    segment: string;
    fps: number;
    frameMs: number;
    cpuMs: number;
    drawCalls: number;
    triangles: number;
    /** Recent frame times for a sparkline (ms). */
    recent: number[];
}

export interface FrameSeries {
    /** Frame time in ms (see the loop modes). */
    frameMs: number[];
    /** Main-thread time of scenario update + game.step in ms. */
    cpuMs: number[];
    /** GPU time of the 3D pass in ms when the timer extension exists (null otherwise; results arrive late). */
    gpuMs: (number | null)[];
    drawCalls: number[];
    triangles: number[];
}

export interface SectionSummary {
    name: string;
    detail?: string;
    frames: number;
    fps: FpsSummary;
    frameMs: Distribution;
    cpuMs: Distribution;
    gpuMs: Distribution | null;
    drawCalls: { mean: number; max: number };
    triangles: { mean: number; max: number };
}

export interface ScenarioResult {
    id: string;
    version: number;
    title: string;
    mode: LoopMode;
    completed: boolean;
    spec: Record<string, string | number>;
    load: {
        /** Building the scene: downloads, decoding, parsing (ms). */
        buildMs: number;
        /** The first rendered frame, which compiles most shaders and uploads buffers (ms). */
        firstFrameMs: number;
        /** Slowest warm-up frame (ms). */
        warmupMaxMs: number;
    };
    frames: number;
    wallMs: number;
    fps: FpsSummary;
    frameMs: Distribution;
    pacing: PacingSummary;
    cpu: { stepMs: Distribution; updateMs: Distribution; renderMs: Distribution };
    gpuMs: Distribution | null;
    rendering: {
        drawCalls: { mean: number; max: number };
        triangles: { mean: number; max: number };
        objectsDrawn: { mean: number; max: number };
        objectsCulled: { mean: number; max: number };
    };
    counters: Record<string, { mean: number; max: number }>;
    memory: { heapStartMB: number; heapEndMB: number; heapPeakMB: number } | null;
    segments: SectionSummary[];
    series: FrameSeries;
}

const DT = 1 / 60;

type HeapPerformance = Performance & { memory?: { usedJSHeapSize: number } };
const heapMB = (): number | null => {
    const memory = (performance as HeapPerformance).memory;
    return memory ? memory.usedJSHeapSize / 1048576 : null;
};

function meanMax(values: ArrayLike<number>, from = 0, to = values.length): { mean: number; max: number } {
    let sum = 0;
    let max = 0;
    for (let i = from; i < to; i++) {
        sum += values[i];
        if (values[i] > max) max = values[i];
    }
    return { mean: to > from ? sum / (to - from) : 0, max };
}

/** A frame scheduler: requestAnimationFrame, or back-to-back tasks for the unlocked mode. */
function scheduler(mode: LoopMode): { next(callback: (time: number) => void): void; stop(): void } {
    if (mode === "vsync") {
        let id = 0;
        return {
            next: (callback) => {
                id = requestAnimationFrame(callback);
            },
            stop: () => cancelAnimationFrame(id),
        };
    }
    const channel = new MessageChannel();
    let pending: ((time: number) => void) | null = null;
    let lastYield = performance.now();
    channel.port1.onmessage = () => {
        const callback = pending;
        pending = null;
        callback?.(performance.now());
    };
    return {
        next: (callback) => {
            pending = callback;
            // Give the browser a display frame now and then, so the page stays responsive and shows progress
            const now = performance.now();
            if (now - lastYield > 250) {
                lastYield = now;
                requestAnimationFrame(() => channel.port2.postMessage(0));
            } else channel.port2.postMessage(0);
        },
        stop: () => {
            pending = null;
            channel.port1.close();
        },
    };
}

export async function runScenario(def: ScenarioDefinition, options: RunOptions): Promise<ScenarioResult> {
    const { mode, settings, onProgress, signal } = options;
    onProgress?.({ phase: "loading", progress: 0, segment: "Loading", fps: 0, frameMs: 0, cpuMs: 0, drawCalls: 0, triangles: 0, recent: [] });

    const buildStart = performance.now();
    const instance: ScenarioInstance = await def.build(settings);
    const buildMs = performance.now() - buildStart;
    const game = instance.game;
    const profile = game.debugging.profile;
    profile.smoothing = 1;
    profile.enabled = true;

    // The WebGL2 backend renders into its own canvas, so the GPU work is waited for through the backend
    // (RenderBackend.finish(); a 2D canvas readback could drop the game canvas out of acceleration)
    const backend = game.renderBackend;
    // Kept to release the context right after the run (browsers cap live contexts; dispose() leaves it to the GC)
    const context = (backend as { context?: WebGL2RenderingContext | null } | undefined)?.context ?? null;
    const sync = (): void => {
        if (mode === "unlocked") backend?.finish();
    };

    const warmupFrames = Math.round(def.warmup / DT);
    const measuredFrames = Math.round(def.duration / DT);
    const total = warmupFrames + measuredFrames;

    // Preallocated per-frame records: the measured loop allocates nothing of its own
    const frameMs = new Float64Array(measuredFrames);
    const cpuMs = new Float64Array(measuredFrames);
    const updateMs = new Float64Array(measuredFrames);
    const renderMs = new Float64Array(measuredFrames);
    const gpuMs = new Float64Array(measuredFrames).fill(NaN);
    const drawCalls = new Float64Array(measuredFrames);
    const triangles = new Float64Array(measuredFrames);
    const drawn = new Float64Array(measuredFrames);
    const culled = new Float64Array(measuredFrames);
    const counterNames = Object.keys(instance.counters?.() ?? {});
    const counters = counterNames.map(() => new Float64Array(measuredFrames));

    let firstFrameMs = 0;
    let warmupMaxMs = 0;
    let heapStart: number | null = null;
    let heapPeak = 0;
    let measureStart = 0;
    let measureEnd = 0;
    let frame = 0;
    let lastTime = -1;
    let lastProgress = 0;
    let completed = true;

    const segments = def.segments;
    const segmentAt = (t: number): string => {
        let name = segments[0]?.name ?? "";
        for (const s of segments) if (t >= s.start) name = s.name;
        return name;
    };

    const loop = scheduler(mode);
    await new Promise<void>((resolve) => {
        const finish = (): void => {
            loop.stop();
            resolve();
        };
        const tick = (time: number): void => {
            if (signal?.aborted) {
                completed = false;
                finish();
                return;
            }
            const simTime = (frame - warmupFrames) * DT;
            const start = performance.now();
            instance.update(simTime, DT);
            game.step(DT);
            sync();
            const end = performance.now();
            const cost = end - start;

            if (frame < warmupFrames) {
                if (frame === 0) firstFrameMs = cost;
                else warmupMaxMs = Math.max(warmupMaxMs, cost);
            } else {
                const i = frame - warmupFrames;
                if (i === 0) {
                    measureStart = mode === "vsync" && lastTime >= 0 ? lastTime : start;
                    heapStart = heapMB();
                }
                // vsync: the interval between this frame and the previous one; unlocked: the frame's own cost
                frameMs[i] = mode === "vsync" ? time - lastTime : cost;
                cpuMs[i] = cost;
                updateMs[i] = profile.section("update") + profile.section("fixed") + profile.section("collisions");
                renderMs[i] = profile.section("render");
                const gpu = profile.gpu;
                gpuMs[i] = gpu === undefined ? NaN : gpu;
                const stats = game.renderStats;
                drawCalls[i] = drawCallsOf(stats);
                triangles[i] = stats.triangles3D;
                drawn[i] = stats.objects3DDrawn + stats.objectsDrawn;
                culled[i] = stats.objects3DCulled + stats.objectsCulled;
                if (counters.length) {
                    const values = instance.counters!();
                    for (let c = 0; c < counterNames.length; c++) counters[c][i] = values[counterNames[c]] ?? 0;
                }
                if ((i & 31) === 0) heapPeak = Math.max(heapPeak, heapMB() ?? 0);
                measureEnd = mode === "vsync" ? time : end;
            }
            lastTime = mode === "vsync" ? time : end;
            frame++;

            if (onProgress && end - lastProgress > 250) {
                lastProgress = end;
                const i = Math.max(0, frame - warmupFrames - 1);
                const from = Math.max(0, i - 90);
                const recent = frame > warmupFrames ? Array.from(frameMs.subarray(from, i + 1)) : [];
                const last = recent.length ? recent[recent.length - 1] : cost;
                const avg = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : cost;
                const stats = game.renderStats;
                onProgress({
                    phase: frame <= warmupFrames ? "warmup" : "measuring",
                    progress: frame / total,
                    segment: frame <= warmupFrames ? "Warm-up" : segmentAt(simTime),
                    fps: avg > 0 ? 1000 / avg : 0,
                    frameMs: last,
                    cpuMs: cost,
                    drawCalls: drawCallsOf(stats),
                    triangles: stats.triangles3D,
                    recent,
                });
            }
            if (frame >= total) finish();
            else loop.next(tick);
        };
        loop.next(tick);
    });

    const measured = Math.max(0, frame - warmupFrames);
    const heapEnd = heapMB();
    const cut = <T extends Float64Array>(a: T): T => a.subarray(0, measured) as T;
    const fm = cut(frameMs);
    const gpuValid = Array.from(cut(gpuMs)).filter((v) => !Number.isNaN(v));
    const wallMs = measureEnd - measureStart;

    const segmentSummaries: SectionSummary[] = segments.map((segment, s) => {
        const from = Math.min(measured, Math.round(segment.start / DT));
        const to = Math.min(measured, s + 1 < segments.length ? Math.round(segments[s + 1].start / DT) : measured);
        const times = fm.subarray(from, to);
        let wall = 0;
        for (let i = 0; i < times.length; i++) wall += times[i];
        const gpu = Array.from(gpuMs.subarray(from, to)).filter((v) => !Number.isNaN(v));
        return {
            name: segment.name,
            detail: segment.detail,
            frames: to - from,
            fps: fpsSummary(times, wall),
            frameMs: distribution(times),
            cpuMs: distribution(cpuMs.subarray(from, to)),
            gpuMs: gpu.length ? distribution(gpu) : null,
            drawCalls: meanMax(drawCalls, from, to),
            triangles: meanMax(triangles, from, to),
        };
    });

    const result: ScenarioResult = {
        id: def.id,
        version: def.version,
        title: def.title,
        mode,
        completed: completed && measured === measuredFrames,
        spec: def.spec,
        load: { buildMs, firstFrameMs, warmupMaxMs },
        frames: measured,
        wallMs,
        fps: fpsSummary(fm, wallMs),
        frameMs: distribution(fm),
        pacing: pacingSummary(fm),
        cpu: {
            stepMs: distribution(cut(cpuMs)),
            updateMs: distribution(cut(updateMs)),
            renderMs: distribution(cut(renderMs)),
        },
        gpuMs: gpuValid.length ? distribution(gpuValid) : null,
        rendering: {
            drawCalls: meanMax(cut(drawCalls)),
            triangles: meanMax(cut(triangles)),
            objectsDrawn: meanMax(cut(drawn)),
            objectsCulled: meanMax(cut(culled)),
        },
        counters: Object.fromEntries(counterNames.map((name, c) => [name, meanMax(counters[c].subarray(0, measured))])),
        memory:
            heapStart !== null && heapEnd !== null
                ? { heapStartMB: heapStart, heapEndMB: heapEnd, heapPeakMB: Math.max(heapPeak, heapEnd) }
                : null,
        segments: segmentSummaries,
        series: {
            frameMs: Array.from(fm, (v) => Math.round(v * 100) / 100),
            cpuMs: Array.from(cut(cpuMs), (v) => Math.round(v * 100) / 100),
            gpuMs: Array.from(cut(gpuMs), (v) => (Number.isNaN(v) ? null : Math.round(v * 100) / 100)),
            drawCalls: Array.from(cut(drawCalls)),
            triangles: Array.from(cut(triangles)),
        },
    };

    instance.dispose?.();
    game.end();
    context?.getExtension("WEBGL_lose_context")?.loseContext();
    settings.container.replaceChildren();
    return result;
}
