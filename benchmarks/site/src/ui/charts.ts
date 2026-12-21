// Canvas charts for the results: frame time over the run (with segment bands and 60 / 30 fps guides), a frame time
// histogram and the live sparkline of the HUD. Drawn at the device pixel ratio, no library.

export interface Band {
    start: number;
    end: number;
    name: string;
}

const GRID = "rgba(255, 255, 255, 0.07)";
const LABEL = "rgba(232, 236, 244, 0.55)";
const FONT = "11px ui-sans-serif, system-ui, sans-serif";

function setup(canvas: HTMLCanvasElement, cssHeight: number): { ctx: CanvasRenderingContext2D; w: number; h: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || canvas.parentElement?.clientWidth || 600;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    canvas.style.height = `${cssHeight}px`;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, cssHeight);
    return { ctx, w, h: cssHeight };
}

function percentile(values: number[], p: number): number {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
}

/** Frame time per frame, with the CPU time and optional comparison series underneath. */
export function frameTimeChart(
    canvas: HTMLCanvasElement,
    series: { values: (number | null)[]; color: string; width?: number; fill?: boolean }[],
    bands: Band[],
    frames: number,
    height = 220,
): void {
    const { ctx, w, h } = setup(canvas, height);
    const left = 38;
    const right = 8;
    const top = 18;
    const bottom = 20;
    const pw = w - left - right;
    const ph = h - top - bottom;
    const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
    // Scale to the 99.5th percentile so one hitch does not flatten everything; clip above
    const ceiling = Math.max(20, percentile(all, 0.995) * 1.15);
    const niceStep = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => ceiling / s <= 6) ?? 1000;
    const yOf = (v: number): number => top + ph - (Math.min(v, ceiling) / ceiling) * ph;
    const xOf = (i: number): number => left + (i / Math.max(1, frames - 1)) * pw;

    // Segment bands
    ctx.font = FONT;
    bands.forEach((band, b) => {
        const x0 = xOf(band.start);
        const x1 = xOf(band.end);
        if (b % 2 === 1) {
            ctx.fillStyle = "rgba(255, 255, 255, 0.025)";
            ctx.fillRect(x0, top, x1 - x0, ph);
        }
        ctx.fillStyle = LABEL;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, 0, x1 - x0 - 4, top);
        ctx.clip();
        ctx.fillText(band.name, x0 + 4, 12);
        ctx.restore();
        if (b > 0) {
            ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
            ctx.beginPath();
            ctx.moveTo(x0 + 0.5, top);
            ctx.lineTo(x0 + 0.5, top + ph);
            ctx.stroke();
        }
    });
    // Grid
    ctx.strokeStyle = GRID;
    ctx.fillStyle = LABEL;
    ctx.textAlign = "right";
    for (let v = 0; v <= ceiling; v += niceStep) {
        const y = Math.round(yOf(v)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(left + pw, y);
        ctx.stroke();
        ctx.fillText(`${v}`, left - 6, y + 4);
    }
    ctx.fillText("ms", left - 6, top - 6);
    // 60 and 30 fps guides (labels only when they do not collide)
    let lastLabelY = Number.POSITIVE_INFINITY;
    for (const [ms, label] of [[1000 / 60, "60 fps"], [1000 / 30, "30 fps"]] as const) {
        if (ms > ceiling) continue;
        const y = Math.round(yOf(ms)) + 0.5;
        ctx.strokeStyle = "rgba(255, 214, 102, 0.35)";
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(left + pw, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(255, 214, 102, 0.7)";
        ctx.textAlign = "left";
        if (Math.abs(lastLabelY - y) >= 14) {
            ctx.fillText(label, left + pw - 40, y - 4);
            lastLabelY = y;
        }
    }
    // Series: min/max per pixel column so spikes stay visible at any width
    for (const s of series) {
        const columns = Math.max(1, Math.floor(pw));
        const per = s.values.length / columns;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.width ?? 1.25;
        ctx.beginPath();
        let started = false;
        const tops: [number, number][] = [];
        for (let c = 0; c < columns; c++) {
            const from = Math.floor(c * per);
            const to = Math.max(from + 1, Math.floor((c + 1) * per));
            let lo = Infinity;
            let hi = -Infinity;
            for (let i = from; i < to && i < s.values.length; i++) {
                const v = s.values[i];
                if (v === null || !Number.isFinite(v)) continue;
                if (v < lo) lo = v;
                if (v > hi) hi = v;
            }
            if (hi === -Infinity) continue;
            const x = left + c;
            if (!started) {
                ctx.moveTo(x, yOf(lo));
                started = true;
            }
            ctx.lineTo(x, yOf(lo));
            if (hi !== lo) ctx.lineTo(x, yOf(hi));
            tops.push([x, yOf(hi)]);
        }
        ctx.stroke();
        if (s.fill && tops.length) {
            ctx.globalAlpha = 0.12;
            ctx.fillStyle = s.color;
            ctx.beginPath();
            ctx.moveTo(tops[0][0], top + ph);
            for (const [x, y] of tops) ctx.lineTo(x, y);
            ctx.lineTo(tops[tops.length - 1][0], top + ph);
            ctx.fill();
            ctx.globalAlpha = 1;
        }
    }
    ctx.lineWidth = 1;
    // Time axis in seconds
    ctx.fillStyle = LABEL;
    ctx.textAlign = "center";
    const seconds = frames / 60;
    const step = seconds > 40 ? 10 : 5;
    for (let s = 0; s <= seconds; s += step) ctx.fillText(`${s}s`, xOf(s * 60), h - 5);
}

/** Histogram of frame times with the median and p99 marked. */
export function histogram(canvas: HTMLCanvasElement, values: number[], color: string, marks: { label: string; value: number }[], height = 160): void {
    const { ctx, w, h } = setup(canvas, height);
    const left = 8;
    const right = 8;
    const top = 10;
    const bottom = 20;
    const pw = w - left - right;
    const ph = h - top - bottom;
    const lo = Math.max(0, percentile(values, 0.001));
    const hi = Math.max(lo + 1, percentile(values, 0.995));
    const bins = 48;
    const counts = new Array<number>(bins).fill(0);
    for (const v of values) {
        if (!Number.isFinite(v)) continue;
        const b = Math.min(bins - 1, Math.max(0, Math.floor(((v - lo) / (hi - lo)) * bins)));
        counts[b]++;
    }
    const peak = Math.max(...counts, 1);
    const bw = pw / bins;
    ctx.fillStyle = color;
    for (let b = 0; b < bins; b++) {
        const bh = (counts[b] / peak) * ph;
        ctx.globalAlpha = 0.85;
        ctx.fillRect(left + b * bw + 1, top + ph - bh, Math.max(1, bw - 2), bh);
    }
    ctx.globalAlpha = 1;
    ctx.font = FONT;
    ctx.fillStyle = LABEL;
    ctx.textAlign = "left";
    ctx.fillText(`${lo.toFixed(1)} ms`, left, h - 5);
    ctx.textAlign = "right";
    ctx.fillText(`${hi.toFixed(1)} ms`, left + pw, h - 5);
    let lastMarkX = Number.NEGATIVE_INFINITY;
    let row = 0;
    for (const mark of marks) {
        if (mark.value < lo || mark.value > hi) continue;
        const x = Math.round(left + ((mark.value - lo) / (hi - lo)) * pw) + 0.5;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.6)";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + ph);
        ctx.stroke();
        ctx.setLineDash([]);
        // Label at the top, beside the line, flipped to the left near the right edge
        ctx.fillStyle = "rgba(255, 255, 255, 0.8)";
        const flip = x > left + pw - 60;
        ctx.textAlign = flip ? "right" : "left";
        row = x - lastMarkX < 60 ? row + 1 : 0;
        lastMarkX = x;
        ctx.fillText(mark.label, flip ? x - 4 : x + 4, top + 10 + row * 13);
    }
}

/** The HUD's live frame time line (last ~1.5 s). */
export function sparkline(canvas: HTMLCanvasElement, values: number[], color: string): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || 160;
    const h = canvas.clientHeight || 36;
    if (canvas.width !== Math.round(w * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (values.length < 2) return;
    const ceiling = Math.max(1000 / 30, ...values) * 1.1;
    const y = (v: number): number => h - (v / ceiling) * h;
    ctx.strokeStyle = "rgba(255, 214, 102, 0.35)";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, y(1000 / 60));
    ctx.lineTo(w, y(1000 / 60));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    values.forEach((v, i) => {
        const x = (i / (values.length - 1)) * w;
        if (i === 0) ctx.moveTo(x, y(v));
        else ctx.lineTo(x, y(v));
    });
    ctx.stroke();
}
