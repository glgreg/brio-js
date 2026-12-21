// Statistics over the frames of a run. Everything here runs after the measured frames, so it may allocate freely.

/** Order statistics and moments of a list of milliseconds. */
export interface Distribution {
    mean: number;
    stdev: number;
    min: number;
    p1: number;
    p5: number;
    p25: number;
    median: number;
    p75: number;
    p90: number;
    p95: number;
    p99: number;
    p999: number;
    max: number;
}

/** Frames per second derived from frame times. */
export interface FpsSummary {
    /** Frames divided by the wall time of the measured part: what a player sees on average. */
    average: number;
    /** 1000 / median frame time. */
    median: number;
    /** Peak: 1000 / the shortest frame time. */
    max: number;
    /** Minimum: 1000 / the longest frame time. */
    min: number;
    /** 1% low: 1000 / the mean of the slowest 1% of frame times (the usual definition of reviewers and CapFrameX). */
    low1: number;
    /** 0.1% low: 1000 / the mean of the slowest 0.1% of frame times. */
    low01: number;
}

/** How evenly frames arrive. */
export interface PacingSummary {
    /** Mean absolute difference between consecutive frame times (ms): the visible judder. */
    jitterMs: number;
    /** 95th percentile of that difference (ms). */
    jitterP95Ms: number;
    /** Frames longer than twice the median of their neighbours (a stutter the eye notices). */
    stutters: number;
    /** Frames longer than 50 ms (a hitch). */
    hitches: number;
    /** Share of frames within 20% of the median frame time, in [0, 1]. */
    stability: number;
    /** Share of frames that met 60, 30 Hz budgets (16.7, 33.3 ms), in [0, 1]. */
    within16ms: number;
    within33ms: number;
}

export function distribution(values: ArrayLike<number>): Distribution {
    const n = values.length;
    if (n === 0) {
        return { mean: 0, stdev: 0, min: 0, p1: 0, p5: 0, p25: 0, median: 0, p75: 0, p90: 0, p95: 0, p99: 0, p999: 0, max: 0 };
    }
    const sorted = Float64Array.from(values as ArrayLike<number>).sort();
    let sum = 0;
    for (let i = 0; i < n; i++) sum += sorted[i];
    const mean = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i++) sq += (sorted[i] - mean) ** 2;
    const q = (p: number): number => {
        const pos = (n - 1) * p;
        const lo = Math.floor(pos);
        const hi = Math.min(n - 1, lo + 1);
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
    };
    return {
        mean,
        stdev: Math.sqrt(sq / n),
        min: sorted[0],
        p1: q(0.01),
        p5: q(0.05),
        p25: q(0.25),
        median: q(0.5),
        p75: q(0.75),
        p90: q(0.9),
        p95: q(0.95),
        p99: q(0.99),
        p999: q(0.999),
        max: sorted[n - 1],
    };
}

/** Mean of the slowest `share` of the values (at least one value). */
function slowestMean(sortedDescending: Float64Array, share: number): number {
    const count = Math.max(1, Math.round(sortedDescending.length * share));
    let sum = 0;
    for (let i = 0; i < count; i++) sum += sortedDescending[i];
    return sum / count;
}

export function fpsSummary(frameTimes: ArrayLike<number>, wallMs: number): FpsSummary {
    const n = frameTimes.length;
    if (n === 0) return { average: 0, median: 0, max: 0, min: 0, low1: 0, low01: 0 };
    const descending = Float64Array.from(frameTimes as ArrayLike<number>).sort().reverse();
    const d = distribution(frameTimes);
    const safe = (ms: number): number => (ms > 0 ? 1000 / ms : 0);
    return {
        average: wallMs > 0 ? (n * 1000) / wallMs : safe(d.mean),
        median: safe(d.median),
        max: safe(d.min),
        min: safe(d.max),
        low1: safe(slowestMean(descending, 0.01)),
        low01: safe(slowestMean(descending, 0.001)),
    };
}

export function pacingSummary(frameTimes: ArrayLike<number>): PacingSummary {
    const n = frameTimes.length;
    if (n < 2) {
        return { jitterMs: 0, jitterP95Ms: 0, stutters: 0, hitches: 0, stability: 1, within16ms: 1, within33ms: 1 };
    }
    const deltas = new Float64Array(n - 1);
    for (let i = 1; i < n; i++) deltas[i - 1] = Math.abs(frameTimes[i] - frameTimes[i - 1]);
    const jitter = distribution(deltas);
    const median = distribution(frameTimes).median;
    let stutters = 0;
    let hitches = 0;
    let stable = 0;
    let within16 = 0;
    let within33 = 0;
    const window = 8;
    for (let i = 0; i < n; i++) {
        const t = frameTimes[i];
        // A stutter is judged against the local pace, so a scene that slows down gradually does not count
        let local = 0;
        let count = 0;
        for (let k = Math.max(0, i - window); k < Math.min(n, i + window + 1); k++) {
            if (k === i) continue;
            local += frameTimes[k];
            count++;
        }
        if (count > 0 && t > (local / count) * 2 && t > 8) stutters++;
        if (t > 50) hitches++;
        if (Math.abs(t - median) <= median * 0.2) stable++;
        // A small tolerance: a 60 Hz display reports intervals of 16.6 to 16.8 ms
        if (t <= 17.2) within16++;
        if (t <= 34.2) within33++;
    }
    return {
        jitterMs: jitter.mean,
        jitterP95Ms: jitter.p95,
        stutters,
        hitches,
        stability: stable / n,
        within16ms: within16 / n,
        within33ms: within33 / n,
    };
}

/** Rounds every number of a value to `digits` decimals, for compact JSON. */
export function round<T>(value: T, digits = 3): T {
    const f = 10 ** digits;
    const walk = (v: unknown): unknown => {
        if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * f) / f : null;
        if (Array.isArray(v)) return v.map(walk);
        if (v && typeof v === "object") {
            const out: Record<string, unknown> = {};
            for (const [k, x] of Object.entries(v)) out[k] = walk(x);
            return out;
        }
        return v;
    };
    return walk(value) as T;
}

/** Geometric mean, ignoring non-positive values. */
export function geometricMean(values: number[]): number {
    const valid = values.filter((v) => v > 0);
    if (valid.length === 0) return 0;
    return Math.exp(valid.reduce((sum, v) => sum + Math.log(v), 0) / valid.length);
}
