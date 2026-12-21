// The page of one run: `/?frame=run&engine=<id>&scenario=<id>&mode=<vsync|unlocked>&w=<px>&h=<px>`, loaded by the
// site in an iframe for every (engine build, scenario) pair. Each run gets a fresh page, so a build's module state,
// caches and garbage never reach the next run, and two builds never share a page. The parent page keeps the
// interface (HUD, fullscreen, results) and talks to this page through `postMessage` (same origin only).
import { engineById, supports, unsupportedReason, useEngine } from "./engines";
import { runScenario, type LoopMode, type RunProgress, type ScenarioResult } from "./runner/runner";
import { ALL } from "./scenarios";

/** Messages from a run page to the site. */
export type FrameMessage =
    | { type: "brio-bench:progress"; progress: RunProgress }
    | { type: "brio-bench:result"; result: ScenarioResult }
    | { type: "brio-bench:error"; message: string }
    | { type: "brio-bench:stop" };

/** Messages from the site to a run page. */
export type ParentMessage = { type: "brio-bench:abort" };

export function frameUrl(engine: string, scenario: string, mode: LoopMode, width: number, height: number): string {
    const params = new URLSearchParams({ frame: "run", engine, scenario, mode, w: String(width), h: String(height) });
    return `/?${params}`;
}

export async function runFrame(params: URLSearchParams): Promise<void> {
    const post = (message: FrameMessage): void => window.parent.postMessage(message, location.origin);
    document.body.className = "frame";
    const stage = document.createElement("div");
    stage.className = "stage";
    document.getElementById("app")!.append(stage);

    const controller = new AbortController();
    window.addEventListener("message", (event: MessageEvent<ParentMessage>) => {
        if (event.origin === location.origin && event.source === window.parent && event.data?.type === "brio-bench:abort") controller.abort();
    });
    // Keys go to the frame once it has focus: forward Esc to the site, which owns the Stop button
    window.addEventListener("keydown", (event) => {
        if (event.key === "Escape") post({ type: "brio-bench:stop" });
    });

    try {
        const engine = engineById(params.get("engine") ?? "");
        const def = ALL[params.get("scenario") ?? ""];
        if (!engine) throw new Error(`This deployment has no BrioJS build "${params.get("engine")}".`);
        if (!def) throw new Error(`Unknown scenario "${params.get("scenario")}".`);
        if (!supports(def, engine)) throw new Error(unsupportedReason(def, engine));
        const mode: LoopMode = params.get("mode") === "unlocked" ? "unlocked" : "vsync";
        const width = Number(params.get("w")) || 1280;
        const height = Number(params.get("h")) || 720;

        post({ type: "brio-bench:progress", progress: { phase: "loading", progress: 0, segment: "Loading the engine", fps: 0, frameMs: 0, cpuMs: 0, drawCalls: 0, triangles: 0, recent: [] } });
        const engineStart = performance.now();
        await useEngine(engine);
        const engineMs = performance.now() - engineStart;
        const result = await runScenario(def, {
            mode,
            settings: { width, height, pixelRatio: 1, container: stage },
            engineMs,
            signal: controller.signal,
            onProgress: (progress) => post({ type: "brio-bench:progress", progress }),
        });
        post({ type: "brio-bench:result", result });
    } catch (error) {
        console.error(error);
        post({ type: "brio-bench:error", message: (error as Error).message ?? String(error) });
    }
}
