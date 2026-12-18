// The benchmark report: what a run produces, what is downloaded as JSON, kept in the local history and loaded back to
// compare. The format is versioned ("brio-bench/1"); every number in it is also explained in the site's README.
import type { DeviceInfo } from "./runner/device";
import type { LoopMode, ScenarioResult } from "./runner/runner";
import { geometricMean, round } from "./runner/stats";

export const SCHEMA = "brio-bench/1";

export interface RunSettings {
    mode: LoopMode;
    /** Rendered pixels (logical size × pixel ratio). */
    width: number;
    height: number;
    pixelRatio: number;
    resolution: string;
}

export interface ScenarioSummary {
    id: string;
    title: string;
    completed: boolean;
    avgFps: number;
    low1Fps: number;
    low01Fps: number;
    minFps: number;
    maxFps: number;
    medianFrameMs: number;
    p99FrameMs: number;
    stutters: number;
}

export interface BenchmarkReport {
    schema: typeof SCHEMA;
    id: string;
    createdAt: string;
    label: string;
    engine: { name: "BrioJS"; version: string; commit: string; branch: string; builtAt: string };
    device: DeviceInfo;
    settings: RunSettings;
    /** Geometric mean of the average FPS of the completed scenarios (null when none completed). */
    score: number | null;
    summary: ScenarioSummary[];
    scenarios: ScenarioResult[];
}

export function summarize(result: ScenarioResult): ScenarioSummary {
    return {
        id: result.id,
        title: result.title,
        completed: result.completed,
        avgFps: result.fps.average,
        low1Fps: result.fps.low1,
        low01Fps: result.fps.low01,
        minFps: result.fps.min,
        maxFps: result.fps.max,
        medianFrameMs: result.frameMs.median,
        p99FrameMs: result.frameMs.p99,
        stutters: result.pacing.stutters,
    };
}

export function suiteScore(results: ScenarioResult[]): number | null {
    const done = results.filter((r) => r.completed && r.fps.average > 0);
    return done.length ? geometricMean(done.map((r) => r.fps.average)) : null;
}

export function createReport(device: DeviceInfo, settings: RunSettings, results: ScenarioResult[]): BenchmarkReport {
    const createdAt = new Date().toISOString();
    return round(
        {
            schema: SCHEMA,
            id: crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
            createdAt,
            label: `${device.gpuRenderer || device.platform} · ${device.browser}`,
            engine: { name: "BrioJS", version: __ENGINE_VERSION__, commit: __ENGINE_COMMIT__, branch: __ENGINE_BRANCH__, builtAt: __BUILT_AT__ },
            device,
            settings,
            score: suiteScore(results),
            summary: results.map(summarize),
            scenarios: results,
        },
        3,
    );
}

export function reportFileName(report: BenchmarkReport): string {
    const date = report.createdAt.slice(0, 19).replace(/[:T]/g, "-");
    return `brio-bench-${report.engine.version}-${report.settings.mode}-${date}.json`;
}

export function downloadReport(report: BenchmarkReport): void {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = reportFileName(report);
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function copyReport(report: BenchmarkReport): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
        return true;
    } catch {
        return false;
    }
}

/** Parses a downloaded report; throws a readable error for anything else. */
export function parseReport(text: string): BenchmarkReport {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error("This file is not JSON.");
    }
    const report = data as Partial<BenchmarkReport>;
    if (report?.schema !== SCHEMA) throw new Error(`Not a Brio Bench report (expected schema "${SCHEMA}").`);
    if (!Array.isArray(report.scenarios) || !report.device || !report.settings) throw new Error("The report is incomplete.");
    return report as BenchmarkReport;
}

// ------------------------------------------------------------------------------------------------ local history
const HISTORY_KEY = "brio-bench/history";
const HISTORY_LIMIT = 12;

/** Saved reports, newest first. The raw frame series are dropped to keep localStorage small. */
export function loadHistory(): BenchmarkReport[] {
    try {
        const list = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]") as BenchmarkReport[];
        return Array.isArray(list) ? list.filter((r) => r?.schema === SCHEMA) : [];
    } catch {
        return [];
    }
}

export function saveToHistory(report: BenchmarkReport): void {
    const light: BenchmarkReport = {
        ...report,
        scenarios: report.scenarios.map((s) => ({ ...s, series: { frameMs: s.series.frameMs, cpuMs: [], gpuMs: [], drawCalls: [], triangles: [] } })),
    };
    const list = [light, ...loadHistory().filter((r) => r.id !== report.id)].slice(0, HISTORY_LIMIT);
    for (let n = list.length; n > 0; n--) {
        try {
            localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, n)));
            return;
        } catch {
            // Quota: keep fewer reports
        }
    }
}

export function removeFromHistory(id: string): void {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(loadHistory().filter((r) => r.id !== id)));
}
