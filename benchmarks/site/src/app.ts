// Brio Bench: the site. Home (engine builds, scenarios, settings, history), the run view (full-screen scene with a
// live HUD), the results (score, per-scenario metrics, charts, segments, device, JSON export) and the comparison of
// several engine builds side by side. Every run happens in its own page (an iframe, see src/frame.ts).
import { DEV_ENGINE, ENGINES, compareVersions, engineById, supports, unsupportedReason, type EngineBuild } from "./engines";
import { frameUrl, type FrameMessage, type ParentMessage } from "./frame";
import { collectDevice, type DeviceInfo } from "./runner/device";
import type { LoopMode, RunProgress, ScenarioResult } from "./runner/runner";
import { geometricMean } from "./runner/stats";
import { SCENARIOS } from "./scenarios";
import type { ScenarioDefinition } from "./scenarios/types";
import {
    copyReport,
    createReport,
    downloadReport,
    downloadReports,
    loadHistory,
    newId,
    parseReports,
    removeFromHistory,
    saveToHistory,
    type BenchmarkReport,
    type RunSettings,
    type SkippedScenario,
} from "./report";
import { frameTimeChart, histogram, sparkline } from "./ui/charts";
import { fmt, h } from "./ui/dom";

type Resolution = "720p" | "1080p" | "native";
interface Preferences {
    mode: LoopMode;
    resolution: Resolution;
    selected: string[];
    /** Ids of the engine builds to run (src/engines.ts). */
    engines: string[];
}

const PREFS_KEY = "brio-bench/preferences";
const REPO = "https://github.com/glgreg/brio-js";
const app = document.getElementById("app")!;
let device: DeviceInfo | null = null;
let comparison: BenchmarkReport | null = null;

function loadPreferences(): Preferences {
    const fallback: Preferences = { mode: "vsync", resolution: "720p", selected: SCENARIOS.map((s) => s.id), engines: [DEV_ENGINE.id] };
    try {
        const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<Preferences> | null;
        if (!saved) return fallback;
        return {
            mode: saved.mode === "unlocked" ? "unlocked" : "vsync",
            resolution: saved.resolution === "1080p" || saved.resolution === "native" ? saved.resolution : "720p",
            selected: Array.isArray(saved.selected) ? saved.selected.filter((id) => SCENARIOS.some((s) => s.id === id)) : fallback.selected,
            engines: Array.isArray(saved.engines) && saved.engines.some((id) => engineById(id)) ? saved.engines.filter((id) => engineById(id)) : fallback.engines,
        };
    } catch {
        return fallback;
    }
}
const prefs = loadPreferences();
const savePreferences = (): void => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));

function resolutionSize(resolution: Resolution): { width: number; height: number; label: string } {
    if (resolution === "1080p") return { width: 1920, height: 1080, label: "1920 × 1080" };
    if (resolution === "native") {
        const dpr = window.devicePixelRatio || 1;
        const width = Math.round(window.innerWidth * dpr);
        const height = Math.round(window.innerHeight * dpr);
        return { width, height, label: `${width} × ${height} (native)` };
    }
    return { width: 1280, height: 720, label: "1280 × 720" };
}

const totalSeconds = (defs: ScenarioDefinition[], engines: EngineBuild[] = [DEV_ENGINE]): number =>
    defs.reduce((sum, d) => sum + engines.filter((e) => supports(d, e)).length * (d.duration + d.warmup + 4), 0);
/** The selected builds in the order of ENGINES (development build, then releases from the newest). */
const selectedEngines = (): EngineBuild[] => ENGINES.filter((e) => prefs.engines.includes(e.id));
/** Columns of a comparison: releases from the oldest, development builds last. */
const byEngineAge = (a: BenchmarkReport, b: BenchmarkReport): number =>
    (a.engine.source === "source" ? 1 : 0) - (b.engine.source === "source" ? 1 : 0) || compareVersions(a.engine.version, b.engine.version) || a.createdAt.localeCompare(b.createdAt);
/** Series colors of a comparison, by column (validated categorical palette for the dark panels). */
const BUILD_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23"];
const engineName = (report: BenchmarkReport): string => `BrioJS ${report.engine.label}`;
const minutes = (seconds: number): string => (seconds < 90 ? `${Math.round(seconds)} s` : `≈${Math.round(seconds / 60)} min`);

// ------------------------------------------------------------------------------------------------ shared chrome
function brand(): HTMLElement {
    return h("a.brand", { href: "/", onclick: (e: Event) => (e.preventDefault(), renderHome()) }, h("img", { src: "/favicon.svg", alt: "" }), h("span", "Brio", h("b", "Bench")));
}

function topbar(...right: (Node | string)[]): HTMLElement {
    return h("header.topbar", h("div.wrap", brand(), h("nav", ...right)));
}

function footer(): HTMLElement {
    return h(
        "footer.footer",
        h(
            "div.wrap",
            h(
                "span",
                `Site ${__ENGINE_COMMIT__.slice(0, 7)} · built ${__BUILT_AT__.slice(0, 10)} · BrioJS builds: ${ENGINES.map((e) => (e.source === "source" ? e.label : e.version)).join(", ")}`,
            ),
            h("a", { href: REPO, target: "_blank", rel: "noopener" }, "Source on GitHub"),
        ),
    );
}

function segmented<T extends string>(name: string, options: [T, string, string][], value: T, onChange: (v: T) => void): HTMLElement {
    const group = h("div.segmented", { role: "radiogroup", "aria-label": name });
    for (const [v, label, hint] of options) {
        const button = h("button", { type: "button", role: "radio", "aria-checked": String(v === value), title: hint, class: v === value ? "on" : "" }, label);
        button.addEventListener("click", () => {
            for (const b of group.querySelectorAll("button")) {
                b.classList.remove("on");
                b.setAttribute("aria-checked", "false");
            }
            button.classList.add("on");
            button.setAttribute("aria-checked", "true");
            onChange(v);
        });
        group.append(button);
    }
    return group;
}

function toast(message: string): void {
    const el = h("div.toast", message);
    document.body.append(el);
    setTimeout(() => el.classList.add("show"), 10);
    setTimeout(() => {
        el.classList.remove("show");
        setTimeout(() => el.remove(), 400);
    }, 2600);
}

function pickJson(onReports: (reports: BenchmarkReport[]) => void): void {
    const input = h("input", { type: "file", accept: "application/json,.json" });
    input.addEventListener("change", async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
            onReports(parseReports(await file.text()));
        } catch (error) {
            toast((error as Error).message);
        }
    });
    input.click();
}

/** Opens one report, or the comparison of several (a file of a run on several builds). */
function openReports(reports: BenchmarkReport[]): void {
    if (reports.length === 1) renderResults(reports[0]);
    else renderComparison(reports);
}

// ------------------------------------------------------------------------------------------------ home
function renderHome(): void {
    document.body.className = "home";
    window.scrollTo(0, 0);
    const selected = (): ScenarioDefinition[] => SCENARIOS.filter((s) => prefs.selected.includes(s.id));
    const runButton = h("button.primary.big", { type: "button" });
    const supportNotes = new Map<string, HTMLElement>();
    const updateRunButton = (): void => {
        const defs = selected();
        const engines = selectedEngines();
        const seconds = totalSeconds(defs, engines);
        runButton.disabled = defs.length === 0 || seconds === 0;
        const what = defs.length === SCENARIOS.length ? "Run the full suite" : defs.length ? `Run ${defs.length} scenario${defs.length > 1 ? "s" : ""}` : "Select a scenario";
        runButton.replaceChildren(
            defs.length && engines.length > 1 ? `${what} on ${engines.length} builds` : what,
            h("small", defs.length ? (seconds ? minutes(seconds) : "not supported by these builds") : ""),
        );
        for (const def of SCENARIOS) {
            const missing = engines.filter((e) => !supports(def, e)).map((e) => e.version);
            supportNotes.get(def.id)?.replaceChildren(
                missing.length ? h("span.support.off", `Not supported in ${missing.join(", ")}: skipped there`) : h("span.support", `BrioJS ${def.requires.version} and later`),
            );
        }
    };
    runButton.addEventListener("click", () => void runSuite(selected(), selectedEngines()));

    const enginePicker = h("div.engines", { role: "group", "aria-label": "Engine builds" });
    for (const engine of ENGINES) {
        const on = prefs.engines.includes(engine.id);
        const title =
            engine.source === "source"
                ? `The engine of this site's commit (${engine.ref.slice(0, 7)}), bundled from the repository sources`
                : `Published on npm on ${engine.published?.slice(0, 10) ?? "unknown date"}, bundled from its checked tarball`;
        const button = h(
            "button.chip",
            { type: "button", "aria-pressed": String(on), class: on ? "chip on" : "chip", title },
            engine.source === "source" ? ["dev ", h("small", engine.label)] : engine.version,
        );
        button.addEventListener("click", () => {
            const next = prefs.engines.includes(engine.id) ? prefs.engines.filter((id) => id !== engine.id) : [...prefs.engines, engine.id];
            if (next.length === 0) return toast("Keep at least one engine build.");
            prefs.engines = next;
            button.classList.toggle("on", next.includes(engine.id));
            button.setAttribute("aria-pressed", String(next.includes(engine.id)));
            savePreferences();
            updateRunButton();
        });
        enginePicker.append(button);
    }

    const hero = h(
        "section.hero",
        h(
            "div.wrap.hero-grid",
            h(
                "div.hero-copy",
                h("p.eyebrow", "BrioJS engine benchmark"),
                h("h1", "Real game scenes,", h("br"), "measured frame by frame."),
                h(
                    "p.lead",
                    "Six scenes built from real, openly licensed game assets: a living village, a 2,800-tile kingdom, a night of lights and shadows, a hall of particles, an island of heavy shaders and a 2D sprite storm. Every run renders the exact same frames, so results compare across machines, browsers and engine versions: pick any published BrioJS release or the development build, run them side by side, and export everything as JSON.",
                ),
                h(
                    "div.controls",
                    h(
                        "label.control",
                        h("span", "Frame pacing"),
                        segmented<LoopMode>(
                            "Frame pacing",
                            [
                                ["vsync", "Display-synced", "One frame per display refresh, as a game runs: shows pacing and stutter. Capped at the refresh rate."],
                                ["unlocked", "Unlocked", "Frames back to back, waiting for the GPU after each: measures the full cost of a frame, uncapped."],
                            ],
                            prefs.mode,
                            (v) => ((prefs.mode = v), savePreferences()),
                        ),
                    ),
                    h("div.control.control-wide", h("span", "Engine builds"), enginePicker, h("small.hint", "Pick several to compare versions: each scenario runs on each build in turn, in its own page.")),
                    h(
                        "label.control",
                        h("span", "Resolution"),
                        segmented<Resolution>(
                            "Resolution",
                            [
                                ["720p", "1280 × 720", "The reference resolution"],
                                ["1080p", "1920 × 1080", "Full HD"],
                                ["native", "Native", "The window size at the device pixel ratio"],
                            ],
                            prefs.resolution,
                            (v) => ((prefs.resolution = v), savePreferences()),
                        ),
                    ),
                ),
                h("div.cta", runButton, h("a.ghost", { href: "#scenarios" }, "Choose scenarios")),
                h("p.note", "Keep this tab visible and plugged in while it runs. Press Esc to stop."),
            ),
            h("div.hero-art", h("img", { src: SCENARIOS[0].poster, alt: "The Hearthvale village scene at golden hour" }), h("span.hero-caption", "Hearthvale · the complete game scene")),
        ),
    );

    const cards = SCENARIOS.map((def) => {
        const toggle = h("input", { type: "checkbox", checked: prefs.selected.includes(def.id), "aria-label": `Include ${def.title}` });
        const card = h(
            "article.card",
            { style: { "--accent": def.accent } },
            h("div.poster", h("img", { src: def.poster, alt: "", loading: "lazy" }), h("span.duration", `${def.duration} s · ${def.segments.length} parts`)),
            h(
                "div.card-body",
                h("p.kicker", def.subtitle),
                h("h3", def.title),
                h("p", def.description),
                h("ul.tags", def.tags.map((t) => h("li", t))),
                (() => {
                    const note = h("p.support-note");
                    supportNotes.set(def.id, note);
                    return note;
                })(),
                h(
                    "div.card-actions",
                    h("label.include", toggle, h("span", "In the suite")),
                    h("button.secondary", { type: "button", onclick: () => void runSuite([def], selectedEngines()) }, "Run only this"),
                ),
            ),
        );
        toggle.addEventListener("change", () => {
            prefs.selected = toggle.checked ? [...new Set([...prefs.selected, def.id])] : prefs.selected.filter((id) => id !== def.id);
            card.classList.toggle("off", !toggle.checked);
            savePreferences();
            updateRunButton();
        });
        card.classList.toggle("off", !toggle.checked);
        return card;
    });
    updateRunButton();

    const history = loadHistory();
    const picked = new Set<string>();
    const compareButton = h("button.secondary", { type: "button", disabled: true }, "Compare selected");
    compareButton.addEventListener("click", () => renderComparison(history.filter((r) => picked.has(r.id))));
    const groupSize = (group: string): number => history.filter((r) => r.group === group).length;
    const historyList = history.length
        ? h(
              "div.history",
              h("div.history-tools", h("span.muted", "Tick runs of different builds (or machines) to compare them side by side."), compareButton),
              history.map((report) => {
                  const tick = h("input", { type: "checkbox", "aria-label": `Select the run of ${new Date(report.createdAt).toLocaleString()} to compare` });
                  tick.addEventListener("change", () => {
                      if (tick.checked) picked.add(report.id);
                      else picked.delete(report.id);
                      compareButton.disabled = picked.size < 2;
                      compareButton.textContent = picked.size >= 2 ? `Compare ${picked.size} runs` : "Compare selected";
                  });
                  return h(
                      "div.history-row",
                      h("label.history-pick", tick),
                      h("span.history-score", report.score ? fmt.fps(report.score) : "–", h("small", "score")),
                      h(
                          "span.history-meta",
                          h("b", `${engineName(report)} · ${new Date(report.createdAt).toLocaleString()}`),
                          h("span", `${report.settings.mode === "vsync" ? "Display-synced" : "Unlocked"} · ${report.settings.resolution} · ${report.summary.length} scenario(s)${report.skipped.length ? `, ${report.skipped.length} skipped` : ""}`),
                          h("span.muted", report.label),
                      ),
                      groupSize(report.group) > 1
                          ? h("button.secondary", { type: "button", title: "Compare the builds of this run", onclick: () => renderComparison(history.filter((r) => r.group === report.group)) }, "Compare run")
                          : null,
                      h("button.secondary", { type: "button", onclick: () => renderResults(report) }, "Open"),
                      h("button.icon", { type: "button", title: "Delete", "aria-label": "Delete", onclick: () => (removeFromHistory(report.id), renderHome()) }, "×"),
                  );
              }),
          )
        : h("p.muted", "Your runs appear here, kept in this browser. Download a run as JSON to keep it or share it.");

    const drop = h("div.drop", h("b", "Open a report"), h("span", "Drop a Brio Bench JSON file here, or "), h("button.link", { type: "button", onclick: () => pickJson(openReports) }, "choose a file"));
    drop.addEventListener("dragover", (e) => (e.preventDefault(), drop.classList.add("over")));
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", async (e) => {
        e.preventDefault();
        drop.classList.remove("over");
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        try {
            openReports(parseReports(await file.text()));
        } catch (error) {
            toast((error as Error).message);
        }
    });

    const credits = new Map<string, { what: string; author: string; url: string; license: string; used: string[] }>();
    for (const def of SCENARIOS)
        for (const c of def.credits) {
            const entry = credits.get(c.what) ?? { ...c, used: [] };
            entry.used.push(def.title);
            credits.set(c.what, entry);
        }

    app.replaceChildren(
        topbar(h("a", { href: "#scenarios" }, "Scenarios"), h("a", { href: "#results" }, "Results"), h("a", { href: "#method" }, "Method"), h("a", { href: "#credits" }, "Credits")),
        hero,
        h("section#scenarios.section", h("div.wrap", h("div.section-head", h("h2", "Scenarios"), h("p", "Each scene stresses something a real game does. Untick a scene to leave it out of the suite.")), h("div.grid", cards))),
        h("section#results.section", h("div.wrap", h("div.section-head", h("h2", "Results"), h("p", "Open a past run or a report someone sent you, and compare runs or engine versions side by side.")), h("div.results-home", historyList, drop))),
        methodology(),
        h(
            "section#credits.section",
            h(
                "div.wrap",
                h("div.section-head", h("h2", "Credits and licenses"), h("p", "Every asset is free to use, publicly shown included. The scenes are built for BrioJS; the assets come from these packs.")),
                h(
                    "ul.credits",
                    [...credits.values()].map((c) =>
                        h("li", h("a", { href: c.url, target: "_blank", rel: "noopener" }, c.what), h("span", ` by ${c.author}`), h("span.license", c.license), h("span.muted", `Used in ${c.used.join(", ")}`)),
                    ),
                ),
            ),
        ),
        footer(),
    );
}

function methodology(): HTMLElement {
    const items: [string, string][] = [
        ["Same frames everywhere", "The benchmark owns the loop: each frame advances the scene by exactly 1/60 s, camera paths and effects are functions of time and every random number is seeded. A slow machine renders the same frames as a fast one, just slower."],
        ["Warm-up excluded", "Each scene renders 2 to 3 seconds before measuring, so shader compilation and buffer uploads are reported separately (first frame, slowest warm-up frame, build time) instead of polluting the averages."],
        ["Two pacing modes", "Display-synced measures the interval between displayed frames, as players feel it: pacing, stutters and hitches. Unlocked renders back to back and waits for the GPU after each frame: the real cost of a frame, above the refresh rate. Compare runs of the same mode."],
        ["What is reported", "Average FPS (frames / wall time), median, peak, minimum, 1% and 0.1% lows (the slowest 1% and 0.1% of frames), the frame time distribution (p1 to p99.9, standard deviation), pacing (frame-to-frame jitter, stutters against the local average, hitches over 50 ms, share of frames near the median), CPU time split into update and render, GPU time where the browser exposes a timer, draw calls, triangles, objects drawn and culled, heap memory and load times."],
        ["Segments", "Every scene is split into named parts measured on their own. The lighting, particle and sprite scenes replay the same camera loop while the load grows, so the cost of each feature is the difference between two parts."],
        ["JSON for everything", "A run downloads as one JSON file (schema brio-bench/2) with the device, settings, engine build, every summary above and the raw per-frame series. Load it here to view or compare, or process it with any tool."],
        ["Every engine version", "Each published BrioJS release is bundled from its npm tarball (integrity checked) with the same bundler settings as the development build, and runs the same scenario code in its own page. A scenario that needs features newer than a release is shown as not supported there instead of running a different scene; compare scores only over the scenarios every build ran."],
        ["Private by design", "Nothing is uploaded. Results stay in this browser until you download them; the device details are what the browser itself reports (GPU name, threads, display), and only end up where you send the file."],
        ["Other engines", "The scenes use public KayKit and Kenney packs that also ship for Godot and Unity. Each scene lists its workload (objects, lights, particles, shaders, camera path) so it can be rebuilt elsewhere; the README in the repository describes them in full."],
    ];
    return h(
        "section#method.section",
        h("div.wrap", h("div.section-head", h("h2", "How it measures"), h("p", "Built after the methods of game benchmarks and frame-time tools: fixed workloads, warm-up, percentiles over averages.")), h("div.method", items.map(([t, d]) => h("div", h("h4", t), h("p", d))))),
    );
}

// ------------------------------------------------------------------------------------------------ running
interface FrameOutcome {
    result?: ScenarioResult;
    error?: string;
    /** Stopped before the scene started measuring: nothing to keep. */
    stopped?: boolean;
}

/** Runs one (build, scenario) pair in a fresh iframe and resolves with what it posted back. */
function runInFrame(stage: HTMLElement, url: string, signal: AbortSignal, onProgress: (p: RunProgress) => void, onStop: () => void): Promise<FrameOutcome> {
    return new Promise((resolve) => {
        const frame = h("iframe.run-frame", { src: url, title: "Benchmark run" });
        let started = false;
        const done = (outcome: FrameOutcome): void => {
            window.removeEventListener("message", onMessage);
            signal.removeEventListener("abort", onAbort);
            frame.remove();
            resolve(outcome);
        };
        const onMessage = (event: MessageEvent<FrameMessage>): void => {
            if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
            const message = event.data;
            if (message?.type === "brio-bench:progress") {
                if (message.progress.phase !== "loading") started = true;
                onProgress(message.progress);
            } else if (message?.type === "brio-bench:result") done({ result: message.result });
            else if (message?.type === "brio-bench:error") done({ error: message.message });
            else if (message?.type === "brio-bench:stop") onStop();
        };
        const onAbort = (): void => {
            // While loading, nothing is measured yet: drop the page. Once running, the page returns a partial result.
            if (!started) return done({ stopped: true });
            frame.contentWindow?.postMessage({ type: "brio-bench:abort" } satisfies ParentMessage, location.origin);
        };
        window.addEventListener("message", onMessage);
        signal.addEventListener("abort", onAbort);
        stage.replaceChildren(frame);
    });
}

/**
 * Runs scenarios on one or more engine builds. Each (scenario, build) pair runs in its own page; with several builds
 * the pairs interleave (every build runs a scene before the next scene), so slow drifts such as heat spread over all
 * builds alike. Pairs a build does not support are skipped and listed in its report.
 */
async function runSuite(defs: ScenarioDefinition[], engines: EngineBuild[]): Promise<void> {
    if (!defs.length || !engines.length) return;
    const steps: { def: ScenarioDefinition; engine: EngineBuild }[] = [];
    const skipped = new Map<string, SkippedScenario[]>(engines.map((e) => [e.id, []]));
    for (const def of defs)
        for (const engine of engines) {
            if (supports(def, engine)) steps.push({ def, engine });
            else skipped.get(engine.id)!.push({ id: def.id, title: def.title, version: def.version, status: "unsupported", reason: unsupportedReason(def, engine) });
        }
    if (!steps.length) {
        toast("None of the selected scenarios runs on the selected builds.");
        return;
    }
    const size = resolutionSize(prefs.resolution);
    const settings: RunSettings = { mode: prefs.mode, width: size.width, height: size.height, pixelRatio: 1, resolution: size.label };
    document.body.className = "running";
    const controller = new AbortController();
    const stage = h("div.stage");
    const title = h("h2");
    const segment = h("p.segment");
    const bar = h("div.bar-fill");
    const fps = h("b.fps-value", "–");
    const frame = h("span");
    const extra = h("span");
    const spark = h("canvas.spark");
    const counter = h("span.counter");
    const loader = h("div.loader", h("div.loader-card", h("div.spinner"), h("p", "Preparing")));
    const hud = h(
        "div.hud",
        h("div.hud-left", counter, title, segment, h("div.bar", bar)),
        h("div.hud-right", h("div.fps", fps, h("small", "fps")), spark, h("div.hud-stats", frame, extra)),
    );
    const stop = h("button.stop", { type: "button", onclick: () => controller.abort() }, "Stop (Esc)");
    const view = h("div.run", stage, hud, loader, stop);
    app.replaceChildren(view);
    const onKey = (e: KeyboardEvent): void => {
        if (e.key === "Escape") controller.abort();
    };
    const onHide = (): void => {
        if (document.hidden) controller.abort();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onHide);
    const fit = (): void => {
        const scale = Math.min(window.innerWidth / size.width, window.innerHeight / size.height);
        stage.style.width = `${Math.floor(size.width * scale)}px`;
        stage.style.height = `${Math.floor(size.height * scale)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    try {
        await document.documentElement.requestFullscreen?.({ navigationUI: "hide" });
    } catch {
        // Fullscreen is optional
    }

    if (!device) {
        loader.querySelector("p")!.textContent = "Measuring the display";
        device = await collectDevice();
    }
    const results = new Map<string, ScenarioResult[]>(engines.map((e) => [e.id, []]));
    const failures: string[] = [];
    const several = engines.length > 1;
    for (let i = 0; i < steps.length && !controller.signal.aborted; i++) {
        const { def, engine } = steps[i];
        view.style.setProperty("--accent", def.accent);
        counter.textContent = `${several ? "Run" : "Scene"} ${i + 1} of ${steps.length} · BrioJS ${engine.label}`;
        title.textContent = def.title;
        segment.textContent = "Loading";
        loader.style.backgroundImage = `url(${def.poster})`;
        loader.querySelector("p")!.textContent = `Loading ${def.title} on BrioJS ${engine.label}`;
        loader.classList.remove("hidden");
        let shown = false;
        const outcome = await runInFrame(
            stage,
            frameUrl(engine.id, def.id, settings.mode, size.width, size.height),
            controller.signal,
            (p: RunProgress) => {
                if (!shown && p.phase !== "loading") {
                    shown = true;
                    loader.classList.add("hidden");
                }
                segment.textContent = p.segment;
                bar.style.width = `${(((i + p.progress) / steps.length) * 100).toFixed(1)}%`;
                fps.textContent = p.phase === "measuring" ? fmt.fps(p.fps) : "–";
                frame.textContent = `${fmt.ms(p.frameMs)} ms frame`;
                extra.textContent = p.drawCalls ? `${fmt.int(p.drawCalls)} draws${p.triangles ? ` · ${fmt.compact(p.triangles)} tris` : ""}` : `${fmt.ms(p.cpuMs)} ms CPU`;
                sparkline(spark, p.recent, def.accent);
            },
            () => controller.abort(),
        );
        if (outcome.result) results.get(engine.id)!.push(outcome.result);
        else if (outcome.error) {
            failures.push(`${def.title} on BrioJS ${engine.label}: ${outcome.error}`);
            skipped.get(engine.id)!.push({ id: def.id, title: def.title, version: def.version, status: "failed", reason: outcome.error });
        }
    }
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", fit);
    document.removeEventListener("visibilitychange", onHide);
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    if (failures.length) toast(failures.length === 1 ? `Could not run ${failures[0]}` : `${failures.length} runs failed; see the results.`);
    const ran = [...results.values()].some((list) => list.length > 0);
    if (!ran) {
        renderHome();
        if (controller.signal.aborted) toast(document.hidden ? "Stopped: the tab was hidden." : "Stopped.");
        return;
    }
    const group = newId();
    const reports = engines.map((engine) => createReport(device!, settings, engine, results.get(engine.id)!, skipped.get(engine.id), group));
    for (const report of reports) if (report.scenarios.length) saveToHistory(report);
    if (several) renderComparison(reports);
    else renderResults(reports[0]);
    if (controller.signal.aborted) toast("Stopped early: the last scene is marked incomplete.");
}

// ------------------------------------------------------------------------------------------------ results
function metric(label: string, value: string, unit = "", hint?: string, tone = ""): HTMLElement {
    return h("div.metric", { title: hint, class: `metric ${tone}` }, h("span.metric-label", label), h("b", value, unit ? h("small", unit) : null));
}

function renderResults(report: BenchmarkReport): void {
    document.body.className = "results";
    window.scrollTo(0, 0);
    const defs = new Map(SCENARIOS.map((s) => [s.id, s]));
    const base = comparison && comparison.id !== report.id ? comparison : null;
    const baseOf = (id: string): ScenarioResult | undefined => base?.scenarios.find((s) => s.id === id);
    const charts: (() => void)[] = [];

    const vsync = report.settings.mode === "vsync";
    const capped = vsync && report.scenarios.some((s) => s.fps.average > report.device.refreshRateHz * 0.95);
    const summaryRows = report.scenarios.map((s) => {
        const b = baseOf(s.id);
        return h(
            "tr",
            h("td", h("a", { href: `#scn-${s.id}` }, s.title), s.completed ? null : h("span.badge.warn", "incomplete")),
            h("td.num.strong", fmt.fps(s.fps.average), b ? h("span.delta", { class: `delta ${s.fps.average >= b.fps.average ? "up" : "down"}` }, fmt.delta(s.fps.average, b.fps.average)) : null),
            h("td.num", fmt.fps(s.fps.low1)),
            h("td.num", fmt.fps(s.fps.low01)),
            h("td.num", fmt.fps(s.fps.min)),
            h("td.num", fmt.fps(s.fps.max)),
            h("td.num", fmt.ms(s.frameMs.median)),
            h("td.num", fmt.ms(s.frameMs.p99)),
            h("td.num", fmt.int(s.pacing.stutters)),
            b ? h("td.num.muted", fmt.fps(b.fps.average)) : null,
        );
    });
    for (const skip of report.skipped)
        summaryRows.push(
            h(
                "tr.skipped",
                h("td", skip.title),
                h("td.muted", { colSpan: base ? 9 : 8, title: skip.reason }, skip.status === "unsupported" ? `Not supported in BrioJS ${report.engine.version}` : `Failed: ${skip.reason}`),
            ),
        );
    const rerun = (): void => {
        const engine = engineById(report.engine.id);
        if (!engine) return toast(`This deployment has no BrioJS ${report.engine.label} build.`);
        const ids = [...report.scenarios.map((s) => s.id), ...report.skipped.filter((s) => s.status === "failed").map((s) => s.id)];
        void runSuite(SCENARIOS.filter((d) => ids.includes(d.id)), [engine]);
    };

    const actions = h(
        "div.actions",
        h("button.primary", { type: "button", onclick: () => downloadReport(report) }, "Download JSON"),
        h("button.secondary", { type: "button", onclick: async () => toast((await copyReport(report)) ? "Report copied to the clipboard." : "The clipboard is not available here.") }, "Copy JSON"),
        h(
            "button.secondary",
            {
                type: "button",
                onclick: () =>
                    pickJson((others) => {
                        if (others.length > 1) return renderComparison([report, ...others]);
                        comparison = others[0];
                        renderResults(report);
                        toast(`Comparing with the run of ${new Date(others[0].createdAt).toLocaleString()}.`);
                    }),
            },
            base ? "Change comparison" : "Compare with a report",
        ),
        base ? h("button.secondary", { type: "button", onclick: () => ((comparison = null), renderResults(report)) }, "Clear comparison") : null,
        base ? h("button.secondary", { type: "button", onclick: () => renderComparison([base, report]) }, "Side by side") : null,
        h("button.secondary", { type: "button", onclick: rerun }, "Run again"),
    );

    const summary = h(
        "section.result-hero",
        h(
            "div.wrap",
            h(
                "div.score",
                h("span.score-label", "Suite score"),
                h("b", report.score ? fmt.fps(report.score) : "–"),
                h("span.score-unit", "fps, geometric mean of average FPS"),
                base?.score && report.score ? h("span", { class: `delta ${report.score >= base.score ? "up" : "down"}` }, `${fmt.delta(report.score, base.score)} vs comparison (${fmt.fps(base.score)})`) : null,
            ),
            h(
                "div.run-meta",
                h(
                    "p",
                    h("b", new Date(report.createdAt).toLocaleString()),
                    ` · ${engineName(report)}`,
                    report.engine.source === "npm" ? ` (npm release, ${report.engine.ref})` : ` (development build, ${report.engine.ref.slice(0, 7)}${report.engine.branch ? `, ${report.engine.branch}` : ""})`,
                ),
                h("p", `${vsync ? "Display-synced" : "Unlocked"} · ${report.settings.resolution} · ${report.device.browser} · ${report.device.gpuRenderer || "unknown GPU"}`),
                base ? h("p.muted", `Compared with: ${engineName(base)} · ${new Date(base.createdAt).toLocaleString()} · ${base.settings.mode === "vsync" ? "Display-synced" : "Unlocked"} · ${base.settings.resolution} · ${base.label}`) : null,
                capped ? h("p.notice", `Some scenes reached the display refresh rate (${report.device.refreshRateHz} Hz), which caps display-synced runs. Run in Unlocked mode to measure the headroom.`) : null,
                base && base.settings.mode !== report.settings.mode ? h("p.notice", "The comparison was run in another pacing mode: its numbers are not comparable.") : null,
                actions,
            ),
            h(
                "div.table-wrap",
                h(
                    "table.summary",
                    h(
                        "thead",
                        h(
                            "tr",
                            h("th", "Scenario"),
                            h("th.num", "Avg FPS"),
                            h("th.num", { title: "1000 / mean of the slowest 1% frame times" }, "1% low"),
                            h("th.num", "0.1% low"),
                            h("th.num", "Min"),
                            h("th.num", "Peak"),
                            h("th.num", "Median ms"),
                            h("th.num", "p99 ms"),
                            h("th.num", "Stutters"),
                            base ? h("th.num", "Compared") : null,
                        ),
                    ),
                    h("tbody", summaryRows),
                ),
            ),
        ),
    );

    const sections = report.scenarios.map((s) => {
        const def = defs.get(s.id);
        const accent = def?.accent ?? "#8ab4ff";
        const b = baseOf(s.id);
        const frameCanvas = h("canvas.chart");
        const histCanvas = h("canvas.chart");
        const bands = s.segments.reduce<{ start: number; end: number; name: string }[]>((list, seg) => {
            const start = list.length ? list[list.length - 1].end : 0;
            list.push({ start, end: start + seg.frames, name: seg.name });
            return list;
        }, []);
        charts.push(() => {
            const series: { values: (number | null)[]; color: string; width?: number; fill?: boolean }[] = [];
            if (b?.series.frameMs.length) series.push({ values: b.series.frameMs, color: "rgba(255, 255, 255, 0.35)", width: 1 });
            if (s.series.cpuMs.length) series.push({ values: s.series.cpuMs, color: "rgba(140, 160, 190, 0.55)", width: 1 });
            series.push({ values: s.series.frameMs, color: accent, width: 1.4, fill: true });
            frameTimeChart(frameCanvas, series, bands, s.series.frameMs.length || s.frames);
            histogram(histCanvas, s.series.frameMs, accent, [
                { label: "median", value: s.frameMs.median },
                { label: "p99", value: s.frameMs.p99 },
            ]);
        });
        const d = (v: number, bv: number | undefined): HTMLElement | null =>
            bv !== undefined ? h("span", { class: `delta ${v >= bv ? "up" : "down"}` }, fmt.delta(v, bv)) : null;
        const counters = Object.entries(s.counters);
        return h(
            "section.scenario-result",
            { id: `scn-${s.id}`, style: { "--accent": accent } },
            h(
                "div.wrap",
                h(
                    "header.scn-head",
                    def ? h("img", { src: def.poster, alt: "" }) : null,
                    h("div", h("p.kicker", def?.subtitle ?? ""), h("h2", s.title, s.completed ? null : h("span.badge.warn", "incomplete")), h("p.muted", `${fmt.int(s.frames)} frames in ${(s.wallMs / 1000).toFixed(1)} s · version ${s.version}`)),
                ),
                h(
                    "div.metrics",
                    h("div.metric.hero-metric", h("span.metric-label", "Average"), h("b", fmt.fps(s.fps.average), h("small", "fps")), d(s.fps.average, b?.fps.average)),
                    metric("1% low", fmt.fps(s.fps.low1), "fps", "1000 / mean of the slowest 1% of frame times"),
                    metric("0.1% low", fmt.fps(s.fps.low01), "fps", "1000 / mean of the slowest 0.1% of frame times"),
                    metric("Minimum", fmt.fps(s.fps.min), "fps", "The slowest frame"),
                    metric("Peak", fmt.fps(s.fps.max), "fps", "The fastest frame"),
                    metric("Median frame", fmt.ms(s.frameMs.median), "ms"),
                    metric("p99 frame", fmt.ms(s.frameMs.p99), "ms", "99% of frames were faster"),
                    metric("Std. deviation", fmt.ms(s.frameMs.stdev), "ms"),
                    metric("Jitter", fmt.ms(s.pacing.jitterMs), "ms", "Mean absolute change between consecutive frame times"),
                    metric("Stutters", fmt.int(s.pacing.stutters), "", "Frames over twice the local average and 8 ms slower", s.pacing.stutters > 0 ? "warn" : ""),
                    metric("Hitches", fmt.int(s.pacing.hitches), "", "Frames over 50 ms", s.pacing.hitches > 0 ? "bad" : ""),
                    metric("Stable frames", fmt.pct(s.pacing.stability), "", "Frames within 20% of the median"),
                    metric("Worst frame", fmt.ms(s.frameMs.max), "ms", "The longest frame time"),
                ),
                h("div.chart-card", h("div.chart-title", h("b", "Frame time"), h("span.legend", h("i", { style: { background: accent } }), "frame", h("i.cpu"), "CPU", b ? [h("i.cmp"), "comparison"] : null)), frameCanvas),
                h(
                    "div.two",
                    h("div.chart-card", h("div.chart-title", h("b", "Distribution")), histCanvas),
                    h(
                        "div.chart-card.facts",
                        h("div.chart-title", h("b", "Cost and workload")),
                        h(
                            "dl",
                            h("dt", "CPU per frame"),
                            h("dd", `${fmt.ms(s.cpu.stepMs.median)} ms median · ${fmt.ms(s.cpu.stepMs.p99)} ms p99`),
                            h("dt", "Update / render"),
                            h("dd", s.cpu.updateMs && s.cpu.renderMs ? `${fmt.ms(s.cpu.updateMs.median)} / ${fmt.ms(s.cpu.renderMs.median)} ms (median)` : "not measured by this engine version (no profiler)"),
                            h("dt", "GPU per frame"),
                            h("dd", s.gpuMs ? `${fmt.ms(s.gpuMs.median)} ms median · ${fmt.ms(s.gpuMs.p99)} ms p99` : "not exposed by this browser"),
                            h("dt", "Draw calls"),
                            h("dd", `${fmt.int(s.rendering.drawCalls.mean)} avg · ${fmt.int(s.rendering.drawCalls.max)} max`),
                            h("dt", "Triangles"),
                            h("dd", `${fmt.compact(s.rendering.triangles.mean)} avg · ${fmt.compact(s.rendering.triangles.max)} max`),
                            h("dt", "Objects drawn / culled"),
                            h("dd", `${fmt.int(s.rendering.objectsDrawn.mean)} / ${fmt.int(s.rendering.objectsCulled.mean)} avg`),
                            counters.map(([name, v]) => [h("dt", name.replace(/([A-Z])/g, " $1").toLowerCase()), h("dd", `${fmt.int(v.mean)} avg · ${fmt.int(v.max)} max`)]),
                            h("dt", "Load"),
                            h("dd", `${fmt.int(s.load.buildMs)} ms build · ${fmt.int(s.load.firstFrameMs)} ms first frame · ${fmt.int(s.load.warmupMaxMs)} ms slowest warm-up`),
                            s.memory ? [h("dt", "JS heap"), h("dd", `${s.memory.heapStartMB.toFixed(0)} → ${s.memory.heapEndMB.toFixed(0)} MB · ${s.memory.heapPeakMB.toFixed(0)} MB peak`)] : null,
                        ),
                    ),
                ),
                h(
                    "div.table-wrap",
                    h(
                        "table.segments",
                        h(
                            "thead",
                            h(
                                "tr",
                                h("th", "Part"),
                                h("th.num", "Avg FPS"),
                                h("th.num", "1% low"),
                                h("th.num", "Median ms"),
                                h("th.num", "p99 ms"),
                                h("th.num", "CPU ms"),
                                h("th.num", "GPU ms"),
                                h("th.num", "Draws"),
                                h("th.num", "Triangles"),
                                b ? h("th.num", "Compared") : null,
                            ),
                        ),
                        h(
                            "tbody",
                            s.segments.map((seg) => {
                                const bs = b?.segments.find((x) => x.name === seg.name);
                                return h(
                                    "tr",
                                    h("td", h("b", seg.name), seg.detail ? h("span.detail", seg.detail) : null),
                                    h("td.num.strong", fmt.fps(seg.fps.average), bs ? d(seg.fps.average, bs.fps.average) : null),
                                    h("td.num", fmt.fps(seg.fps.low1)),
                                    h("td.num", fmt.ms(seg.frameMs.median)),
                                    h("td.num", fmt.ms(seg.frameMs.p99)),
                                    h("td.num", fmt.ms(seg.cpuMs.median)),
                                    h("td.num", seg.gpuMs ? fmt.ms(seg.gpuMs.median) : "–"),
                                    h("td.num", fmt.int(seg.drawCalls.mean)),
                                    h("td.num", fmt.compact(seg.triangles.mean)),
                                    b ? h("td.num.muted", bs ? fmt.fps(bs.fps.average) : "–") : null,
                                );
                            }),
                        ),
                    ),
                ),
            ),
        );
    });

    const dv = report.device;
    const deviceSection = h(
        "section.section.device",
        h(
            "div.wrap",
            h("div.section-head", h("h2", "Device")),
            h(
                "dl.device-grid",
                [
                    ["Browser", dv.browser],
                    ["Platform", `${dv.platform}${dv.mobile ? " (mobile)" : ""}`],
                    ["GPU", dv.gpuRenderer || "unknown"],
                    ["GPU vendor", dv.gpuVendor || "unknown"],
                    ["CPU threads", dv.cpuThreads ?? "unknown"],
                    ["Memory", dv.memoryGiB ? `≥ ${dv.memoryGiB} GiB` : "unknown"],
                    ["Display", `${dv.screen.width} × ${dv.screen.height} @ ${dv.screen.devicePixelRatio}x · ${dv.refreshRateHz} Hz`],
                    ["WebGL2 / GPU timer", `${dv.webgl2 ? "yes" : "no"} / ${dv.gpuTimer ? "yes" : "no"}`],
                    ["Max texture", dv.maxTextureSize ?? "unknown"],
                    ["Report id", report.id],
                ].map(([k, v]) => [h("dt", String(k)), h("dd", String(v))]),
            ),
        ),
    );

    app.replaceChildren(
        topbar(h("button.link", { type: "button", onclick: renderHome }, "← All scenarios"), h("button.link", { type: "button", onclick: () => downloadReport(report) }, "Download JSON")),
        summary,
        ...sections,
        deviceSection,
        footer(),
    );
    const draw = (): void => charts.forEach((c) => c());
    requestAnimationFrame(draw);
    let resizeTimer = 0;
    const onResize = (): void => {
        clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
            if (document.body.className === "results") draw();
            else window.removeEventListener("resize", onResize);
        }, 150);
    };
    window.addEventListener("resize", onResize);
}

// ------------------------------------------------------------------------------------------------ comparison
const MAX_COMPARED = BUILD_COLORS.length;

/**
 * Several reports side by side, one column per run: usually one run per engine build, from a run on several builds,
 * the history or a file. Releases come first from the oldest, development builds last; deltas are relative to the
 * chosen baseline column. The score row only counts the scenarios every column completed, so a build that skipped
 * scenarios it does not support is not compared on a different set.
 */
function renderComparison(input: BenchmarkReport[], baseId?: string): void {
    if (input.length > MAX_COMPARED) toast(`Comparing the first ${MAX_COMPARED} runs.`);
    const reports = [...input].sort(byEngineAge).slice(0, MAX_COMPARED);
    if (reports.length === 1) return renderResults(reports[0]);
    document.body.className = "results";
    window.scrollTo(0, 0);
    const base = reports.find((r) => r.id === baseId) ?? reports[0];
    const defs = new Map(SCENARIOS.map((d) => [d.id, d]));
    const charts: (() => void)[] = [];
    const resultOf = (r: BenchmarkReport, id: string): ScenarioResult | undefined => r.scenarios.find((s) => s.id === id);
    const skipOf = (r: BenchmarkReport, id: string): SkippedScenario | undefined => r.skipped.find((s) => s.id === id);
    const seen = new Set(reports.flatMap((r) => [...r.scenarios.map((s) => s.id), ...r.skipped.map((s) => s.id)]));
    const ids = [...SCENARIOS.map((d) => d.id).filter((id) => seen.has(id)), ...[...seen].filter((id) => !defs.has(id))];
    const titleOf = (id: string): string => defs.get(id)?.title ?? reports.map((r) => resultOf(r, id)?.title ?? skipOf(r, id)?.title).find(Boolean) ?? id;
    const common = ids.filter((id) => reports.every((r) => resultOf(r, id)?.completed));
    const scoreOf = (r: BenchmarkReport): number | null => (common.length ? geometricMean(common.map((id) => resultOf(r, id)!.fps.average)) : null);
    const swatch = (i: number): HTMLElement => h("i.swatch", { style: { background: BUILD_COLORS[i] } });
    const delta = (v: number | undefined, b: number | undefined, higherIsBetter = true): HTMLElement | null =>
        v === undefined || b === undefined || !b ? null : h("span", { class: `delta ${(v >= b) === higherIsBetter ? "up" : "down"}` }, fmt.delta(v, b));

    // What makes the columns not comparable
    const notices: string[] = [];
    const distinct = (values: string[]): boolean => new Set(values).size > 1;
    if (distinct(reports.map((r) => r.settings.mode))) notices.push("The runs use different pacing modes: their numbers are not comparable.");
    if (distinct(reports.map((r) => r.settings.resolution))) notices.push("The runs use different resolutions.");
    if (distinct(reports.map((r) => `${r.device.gpuRenderer}|${r.device.browser}|${r.device.platform}`))) notices.push("The runs come from different devices or browsers: differences include the machine, not only the engine.");
    for (const id of ids) {
        const versions = reports.map((r) => resultOf(r, id)?.version).filter((v): v is number => v !== undefined);
        if (distinct(versions.map(String))) notices.push(`${titleOf(id)} ran in different scenario versions (${[...new Set(versions)].join(", ")}): its workload changed between the runs.`);
        const waits = reports.map((r) => resultOf(r, id)).filter((x): x is ScenarioResult => !!x && x.mode === "unlocked").map((x) => x.gpuWait);
        if (waits.includes("none") && waits.some((w) => w !== "none"))
            notices.push(`${titleOf(id)}: in unlocked mode some builds draw only on the 2D canvas, whose GPU work is not waited for, while others wait for the GPU after each frame. Compare it in display-synced mode.`);
    }
    if (!reports.some((r) => r.scenarios.length)) notices.push("No scenario results to compare.");

    const baseSelect = h("select", { "aria-label": "Baseline" }, reports.map((r) => h("option", { value: r.id, selected: r.id === base.id }, engineName(r))));
    baseSelect.addEventListener("change", () => renderComparison(reports, baseSelect.value));

    const head = h(
        "tr",
        h("th", "Scenario"),
        reports.map((r, i) => h("th.num.build", swatch(i), h("span", engineName(r)), h("small", `${new Date(r.createdAt).toLocaleDateString()} · ${r.settings.mode === "vsync" ? "synced" : "unlocked"}`))),
    );
    const cell = (r: BenchmarkReport, id: string): HTMLElement => {
        const res = resultOf(r, id);
        if (res) {
            const b = r === base ? undefined : resultOf(base, id);
            return h(
                "td.num.cmp-cell",
                h("b", fmt.fps(res.fps.average)),
                delta(res.fps.average, b?.fps.average),
                res.completed ? null : h("span.badge.warn", "incomplete"),
                h("small", `${fmt.fps(res.fps.low1)} 1% low · ${fmt.ms(res.frameMs.p99)} ms p99`),
            );
        }
        const skip = skipOf(r, id);
        if (skip) return h("td.num.na", { title: skip.reason }, skip.status === "unsupported" ? `Not supported in ${r.engine.version}` : "Failed");
        return h("td.num.na", "Not run");
    };
    const scoreRow = h(
        "tr.score-row",
        h("td", h("b", "Score"), h("span.detail", common.length ? `geometric mean of average FPS over the ${common.length} scenario${common.length > 1 ? "s" : ""} every run completed` : "no scenario was completed by every run")),
        reports.map((r) => {
            const v = scoreOf(r);
            const b = r === base ? null : scoreOf(base);
            return h("td.num.cmp-cell", h("b", fmt.fps(v)), v !== null && b !== null ? delta(v, b) : null);
        }),
    );

    const summary = h(
        "section.result-hero",
        h(
            "div.wrap.cmp-wrap",
            h(
                "div.run-meta",
                h("h1.cmp-title", `${reports.length} runs side by side`),
                h("p", `${[...new Set(reports.map((r) => (r.settings.mode === "vsync" ? "Display-synced" : "Unlocked")))].join(" / ")} · ${[...new Set(reports.map((r) => r.settings.resolution))].join(" / ")} · ${[...new Set(reports.map((r) => r.label))].join(" / ")}`),
                notices.map((n) => h("p.notice", n)),
                h(
                    "div.actions",
                    h("label.baseline", h("span", "Deltas relative to"), baseSelect),
                    h("button.primary", { type: "button", onclick: () => downloadReports(reports) }, "Download JSON"),
                    h("button.secondary", { type: "button", onclick: () => pickJson((more) => renderComparison([...reports, ...more], base.id)) }, "Add a report"),
                ),
            ),
            h("div.table-wrap", h("table.summary.compare", h("thead", head), h("tbody", scoreRow, ids.map((id) => h("tr", h("td", h("a", { href: `#cmp-${id}` }, titleOf(id))), reports.map((r) => cell(r, id))))))),
        ),
    );

    const metricRows: [string, (x: ScenarioResult) => number | null | undefined, (v: number | null | undefined) => string, boolean][] = [
        ["Average FPS", (x) => x.fps.average, fmt.fps, true],
        ["1% low FPS", (x) => x.fps.low1, fmt.fps, true],
        ["0.1% low FPS", (x) => x.fps.low01, fmt.fps, true],
        ["Median frame (ms)", (x) => x.frameMs.median, fmt.ms, false],
        ["p99 frame (ms)", (x) => x.frameMs.p99, fmt.ms, false],
        ["Stutters", (x) => x.pacing.stutters, fmt.int, false],
        ["CPU per frame (ms, median)", (x) => x.cpu.stepMs.median, fmt.ms, false],
        ["Update (ms, median)", (x) => x.cpu.updateMs?.median, fmt.ms, false],
        ["Render (ms, median)", (x) => x.cpu.renderMs?.median, fmt.ms, false],
        ["GPU (ms, median)", (x) => x.gpuMs?.median, fmt.ms, false],
        ["Draw calls (avg)", (x) => x.rendering.drawCalls.mean, fmt.int, false],
        ["Triangles (avg)", (x) => x.rendering.triangles.mean, fmt.compact, false],
        ["Build (ms)", (x) => x.load.buildMs, fmt.int, false],
        ["First frame (ms)", (x) => x.load.firstFrameMs, fmt.int, false],
    ];

    const sections = ids
        .filter((id) => reports.some((r) => resultOf(r, id)))
        .map((id) => {
            const def = defs.get(id);
            const accent = def?.accent ?? "#8ab4ff";
            const columns = reports.map((r, i) => ({ r, i, x: resultOf(r, id) }));
            const ran = columns.filter((c): c is { r: BenchmarkReport; i: number; x: ScenarioResult } => !!c.x);
            const first = ran[0].x;
            const canvas = h("canvas.chart");
            const bands = first.segments.reduce<{ start: number; end: number; name: string }[]>((list, seg) => {
                const start = list.length ? list[list.length - 1].end : 0;
                list.push({ start, end: start + seg.frames, name: seg.name });
                return list;
            }, []);
            charts.push(() =>
                frameTimeChart(
                    canvas,
                    ran.map((c) => ({ values: c.x.series.frameMs, color: BUILD_COLORS[c.i], width: 1.4 })),
                    bands,
                    Math.max(...ran.map((c) => c.x.series.frameMs.length || c.x.frames)),
                ),
            );
            const baseResult = resultOf(base, id);
            const segmentNames = def?.segments.map((seg) => seg.name) ?? first.segments.map((seg) => seg.name);
            return h(
                "section.scenario-result",
                { id: `cmp-${id}`, style: { "--accent": accent } },
                h(
                    "div.wrap",
                    h("header.scn-head", def ? h("img", { src: def.poster, alt: "" }) : null, h("div", h("p.kicker", def?.subtitle ?? ""), h("h2", titleOf(id)), h("p.muted", `scenario version ${[...new Set(ran.map((c) => c.x.version))].join(", ")}`))),
                    h(
                        "div.chart-card",
                        h("div.chart-title", h("b", "Frame time"), h("span.legend", ran.map((c) => [h("i", { style: { background: BUILD_COLORS[c.i] } }), engineName(c.r)]))),
                        canvas,
                    ),
                    h(
                        "div.table-wrap",
                        h(
                            "table.segments.compare",
                            h("thead", h("tr", h("th", "Metric"), columns.map((c) => h("th.num.build", swatch(c.i), h("span", engineName(c.r)))))),
                            h(
                                "tbody",
                                metricRows.map(([label, get, format, higher]) =>
                                    h(
                                        "tr",
                                        h("td", label),
                                        columns.map((c) => {
                                            if (!c.x) return h("td.num.na", { title: skipOf(c.r, id)?.reason ?? "" }, skipOf(c.r, id)?.status === "unsupported" ? "Not supported" : "–");
                                            const v = get(c.x);
                                            const b = c.r === base || !baseResult ? undefined : (get(baseResult) ?? undefined);
                                            return h("td.num", format(v), v === null || v === undefined ? null : delta(v, b, higher));
                                        }),
                                    ),
                                ),
                            ),
                        ),
                    ),
                    h(
                        "div.table-wrap",
                        h(
                            "table.segments.compare",
                            h("thead", h("tr", h("th", "Part (average FPS)"), columns.map((c) => h("th.num.build", swatch(c.i), h("span", engineName(c.r)))))),
                            h(
                                "tbody",
                                segmentNames.map((name) =>
                                    h(
                                        "tr",
                                        h("td", h("b", name), def?.segments.find((seg) => seg.name === name)?.detail ? h("span.detail", def.segments.find((seg) => seg.name === name)!.detail!) : null),
                                        columns.map((c) => {
                                            const seg = c.x?.segments.find((x) => x.name === name);
                                            if (!seg) return h("td.num.na", c.x ? "–" : skipOf(c.r, id)?.status === "unsupported" ? "Not supported" : "–");
                                            const b = c.r === base ? undefined : baseResult?.segments.find((x) => x.name === name)?.fps.average;
                                            return h("td.num", fmt.fps(seg.fps.average), delta(seg.fps.average, b));
                                        }),
                                    ),
                                ),
                            ),
                        ),
                    ),
                ),
            );
        });

    app.replaceChildren(
        topbar(h("button.link", { type: "button", onclick: renderHome }, "← All scenarios"), h("button.link", { type: "button", onclick: () => downloadReports(reports) }, "Download JSON")),
        summary,
        ...sections,
        footer(),
    );
    const draw = (): void => charts.forEach((c) => c());
    requestAnimationFrame(draw);
    let resizeTimer = 0;
    const onResize = (): void => {
        clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
            if (document.body.className === "results") draw();
            else window.removeEventListener("resize", onResize);
        }, 150);
    };
    window.addEventListener("resize", onResize);
}

export function start(): void {
    renderHome();
}
