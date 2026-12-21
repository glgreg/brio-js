// The benchmark report: what a run produces, what is downloaded as JSON, kept in the local history and loaded back to
// compare. The format is versioned ("brio-bench/2"); every number in it is also explained in the site's README.
// A run on several engine builds produces one report per build, sharing a `group` id. Reports of schema
// "brio-bench/1" (before engine versions could be chosen) are read and upgraded.
import type { EngineBuild } from "./engines";
import type { DeviceInfo } from "./runner/device";
import type { LoopMode, ScenarioResult } from "./runner/runner";
import { geometricMean, round } from "./runner/stats";

export const SCHEMA = "brio-bench/2";
const SCHEMA_V1 = "brio-bench/1";

/** The engine build a report measured. */
export interface ReportEngine {
    name: "BrioJS";
    /** `"dev"` or the release version (the `engine` parameter of the site). */
    id: string;
    version: string;
    label: string;
    /** `"npm"`: the published release, bundled by the site from its checked tarball; `"source"`: the repository. */
    source: "npm" | "source";
    /** Commit of a development build, tag of a release. */
    ref: string;
    /** Branch the site was built from (development builds only). */
    branch?: string;
    /** npm publication time and tarball integrity (releases only). */
    published?: string;
    integrity?: string;
}

/** A selected scenario that has no result in this report. */
export interface SkippedScenario {
    id: string;
    title: string;
    version: number;
    status: "unsupported" | "failed";
    reason: string;
}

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
    /** Shared by the reports of one run on several engine builds. */
    group: string;
    createdAt: string;
    label: string;
    engine: ReportEngine;
    /** The site build that ran the scenarios (its commit holds the scenario and runner code). */
    site: { commit: string; builtAt: string };
    device: DeviceInfo;
    settings: RunSettings;
    /** Geometric mean of the average FPS of the completed scenarios (null when none completed). */
    score: number | null;
    summary: ScenarioSummary[];
    scenarios: ScenarioResult[];
    /** Scenarios of the run this build did not measure: not supported by its version, or failed. */
    skipped: SkippedScenario[];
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

export const newId = (): string => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function reportEngine(engine: EngineBuild): ReportEngine {
    return {
        name: "BrioJS",
        id: engine.id,
        version: engine.version,
        label: engine.label,
        source: engine.source,
        ref: engine.ref,
        ...(engine.source === "source" ? { branch: __ENGINE_BRANCH__ } : { published: engine.published, integrity: engine.integrity }),
    };
}

export function createReport(
    device: DeviceInfo,
    settings: RunSettings,
    engine: EngineBuild,
    results: ScenarioResult[],
    skipped: SkippedScenario[] = [],
    group = newId(),
): BenchmarkReport {
    const createdAt = new Date().toISOString();
    return round(
        {
            schema: SCHEMA,
            id: newId(),
            group,
            createdAt,
            label: `${device.gpuRenderer || device.platform} · ${device.browser}`,
            engine: reportEngine(engine),
            site: { commit: __ENGINE_COMMIT__, builtAt: __BUILT_AT__ },
            device,
            settings,
            score: suiteScore(results),
            summary: results.map(summarize),
            scenarios: results,
            skipped,
        },
        3,
    );
}

export function reportFileName(report: BenchmarkReport): string {
    const date = report.createdAt.slice(0, 19).replace(/[:T]/g, "-");
    const engine = report.engine.source === "source" ? `${report.engine.version}-dev` : report.engine.version;
    return `brio-bench-${engine}-${report.settings.mode}-${date}.json`;
}

/** Several reports in one file (a run on several engine builds), schema "brio-bench/2-set". */
export function downloadReports(reports: BenchmarkReport[]): void {
    if (reports.length === 1) return downloadReport(reports[0]);
    const date = reports[0].createdAt.slice(0, 19).replace(/[:T]/g, "-");
    save(JSON.stringify({ schema: `${SCHEMA}-set`, reports }, null, 2), `brio-bench-compare-${reports.length}-builds-${reports[0].settings.mode}-${date}.json`);
}

function save(text: string, name: string): void {
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadReport(report: BenchmarkReport): void {
    save(JSON.stringify(report, null, 2), reportFileName(report));
}

export async function copyReport(report: BenchmarkReport): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
        return true;
    } catch {
        return false;
    }
}

/** A report of schema "brio-bench/1", as the site wrote it before engine versions could be chosen. */
interface ReportV1 extends Omit<BenchmarkReport, "schema" | "engine" | "group" | "site" | "skipped"> {
    schema: typeof SCHEMA_V1;
    engine: { name: "BrioJS"; version: string; commit: string; branch: string; builtAt: string };
}

/** Brings a report of any known schema to the current one; null for anything else. */
function upgrade(data: unknown): BenchmarkReport | null {
    const report = data as Partial<BenchmarkReport> | Partial<ReportV1> | null;
    if (!report || typeof report !== "object") return null;
    if (report.schema === SCHEMA) return report as BenchmarkReport;
    if (report.schema !== SCHEMA_V1) return null;
    const v1 = report as ReportV1;
    return {
        ...v1,
        schema: SCHEMA,
        group: v1.id,
        // brio-bench/1 reports always measured the development build the site was built from
        engine: { name: "BrioJS", id: "dev", version: v1.engine.version, label: `${v1.engine.version}-dev (${v1.engine.commit.slice(0, 7)})`, source: "source", ref: v1.engine.commit, branch: v1.engine.branch },
        site: { commit: v1.engine.commit, builtAt: v1.engine.builtAt },
        scenarios: (v1.scenarios ?? []).map((s) => ({ ...s, gpuWait: s.gpuWait ?? (s.mode === "unlocked" ? "readPixels" : "none"), load: { ...s.load, engineMs: s.load?.engineMs ?? 0 } })),
        skipped: [],
    };
}

/** Parses a downloaded report, or a file of several (`brio-bench/2-set`); throws a readable error for anything else. */
export function parseReports(text: string): BenchmarkReport[] {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error("This file is not JSON.");
    }
    const set = data as { schema?: string; reports?: unknown[] } | null;
    const list = set?.schema === `${SCHEMA}-set` && Array.isArray(set.reports) ? set.reports : [data];
    return list.map((item) => {
        const report = upgrade(item);
        if (!report) throw new Error(`Not a Brio Bench report (expected schema "${SCHEMA}" or "${SCHEMA_V1}").`);
        if (!Array.isArray(report.scenarios) || !report.device || !report.settings) throw new Error("The report is incomplete.");
        return report;
    });
}

// ------------------------------------------------------------------------------------------------ local history
const HISTORY_KEY = "brio-bench/history";
const HISTORY_LIMIT = 24;

/** Saved reports, newest first. The raw frame series are dropped to keep localStorage small. */
export function loadHistory(): BenchmarkReport[] {
    try {
        const list = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]") as unknown[];
        return Array.isArray(list) ? list.map(upgrade).filter((r): r is BenchmarkReport => r !== null) : [];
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
