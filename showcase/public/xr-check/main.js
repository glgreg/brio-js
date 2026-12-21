// VR check: tries @brio-js/xr on a headset (phase 0 to 2 of docs/plans/XR_STUDY_PLAN.md) and reports what the device
// offers and how fast the engine runs there. The scene scales from 6 to 1500 boxes, with or without the shadow map,
// at a chosen resolution scale and frame rate; the report lists the frame intervals, the CPU time of the engine step
// and the size of the frame, ready to copy.
import {
    BrioGame,
    BrioMesh,
    BrioMaterial,
    BrioObject3D,
    BrioCamera3D,
    BrioLight,
} from "@brio-js/core";
import { BrioXR } from "/engine/brio-xr.js";

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const status = $("status");
const reportBox = $("report");
const enterButton = /** @type {HTMLButtonElement} */ ($("enter"));
const select = (id) => /** @type {HTMLSelectElement} */ ($(id)).value;

/** Errors of the page, so a failure on the headset reaches the report. */
const errors = [];
addEventListener("error", (event) => errors.push(String(event.message)));
addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));

const game = new BrioGame({
    width: 960,
    height: 540,
    container: $("game"),
    dimension: "3d",
    renderBackend: "webgl2",
    seed: 7,
});

const COLORS = ["#f97316", "#22d3ee", "#a3e635", "#e879f9", "#facc15", "#60a5fa"];
game.preload(() => [
    BrioMesh.createPlane("mesh_floor", 60, 60, 8),
    BrioMesh.createBox("mesh_box", 0.4, 0.4, 0.4),
    new BrioMaterial("mat_floor", { color: "#334155" }),
    ...COLORS.map((color, i) => new BrioMaterial(`mat_${i}`, { color })),
]);

const camera = new BrioCamera3D("cam", {
    position: { x: 0, y: 1.6, z: 0 },
    target: { x: 0, y: 1.4, z: -3 },
    clearColor: "#0f172a",
    near: 0.05,
    far: 80,
});
const sun = new BrioLight("sun", "directional", {
    intensity: 2,
    direction: { x: -0.4, y: -1, z: -0.6 },
    shadow: { size: 12 },
});

game.load(() => [
    camera,
    sun,
    new BrioLight("sky", "hemisphere", {
        color: "#cfe0ff",
        groundColor: "#3a3026",
        intensity: 0.7,
    }),
    new BrioObject3D("floor", "mesh_floor", "mat_floor"),
]);

/** Boxes in front of the player, in a fixed pseudo-random layout so every run draws the same scene. */
const boxes = [];
let seed = 1;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
function setBoxCount(count) {
    while (boxes.length < count) {
        const i = boxes.length;
        const box = new BrioObject3D(`box_${i}`, "mesh_box", `mat_${i % COLORS.length}`);
        box.transform.position = {
            x: (random() - 0.5) * 14,
            y: 0.3 + random() * 2.6,
            z: -1.5 - random() * 16,
        };
        game.addObject(box);
        boxes.push(box);
    }
    while (boxes.length > count) game.removeObject(boxes.pop());
}

// Frame samples of the current run, preallocated so measuring does not allocate per frame
const MAX_SAMPLES = 20000;
const WARMUP_MS = 1500;
const intervals = new Float64Array(MAX_SAMPLES);
const cpuFrame = new Float64Array(MAX_SAMPLES);
const cpuRender = new Float64Array(MAX_SAMPLES);
let samples = 0;
// Long frames: every gap between two XR frames over LONG_FRAME_MS, with what happened in it, to tell a pause of
// the engine from garbage collection and from a stall outside the page (browser, compositor, GPU)
const LONG_FRAME_MS = 50;
const MAX_LONG_FRAMES = 64;
const longStart = new Float64Array(MAX_LONG_FRAMES);
const longGap = new Float64Array(MAX_LONG_FRAMES);
const longStep = new Float64Array(MAX_LONG_FRAMES);
const longRender = new Float64Array(MAX_LONG_FRAMES);
const longHeapBefore = new Float64Array(MAX_LONG_FRAMES);
const longHeapAfter = new Float64Array(MAX_LONG_FRAMES);
let longCount = 0;
let longTotal = 0;
let lastHeap = 0;
/** Main-thread tasks over 50 ms reported by the browser (Chromium): start and duration, in page time. */
const longTasks = [];
try {
    new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            if (longTasks.length < 512) longTasks.push([entry.startTime, entry.duration]);
        }
    }).observe({ type: "longtask" });
} catch {
    // Browsers without the Long Tasks API: the report says so (mainThreadBusyMs stays null)
}
const hasLongTasks = PerformanceObserver.supportedEntryTypes?.includes("longtask") ?? false;
/** JS heap in use, in MB (Chromium only, and coarse there: rounded and refreshed at intervals). */
const heapMB = () => {
    const memory = Reflect.get(performance, "memory");
    return memory ? memory.usedJSHeapSize / 1048576 : 0;
};
let runStart = 0;
let lastFrame = 0;
let runSeconds = 0;
let elapsed = 0;
let snapReady = true;
/** @type {number | undefined} */
let latestFrameRate;
/** @type {BrioXR | undefined} */
let xr;
/** @type {Record<string, unknown>} */
let session = {};
let lastRun;
/** The layer set at session start applies from the next frame: its facts are read on the first frame of the run. */
let layerFactsPending = false;
/** Milliseconds the next frame blocks for (`xrCheck.stall()`), to check the long-frame report. */
let stallMs = 0;

const profile = game.debugging.profile;
profile.smoothing = 1;

game.update((_updater, dt) => {
    elapsed += dt;
    for (let i = 0; i < boxes.length; i++)
        boxes[i].transform.rotation.y = elapsed * (0.5 + (i % 7) * 0.1);
    if (!xr?.isPresenting) return;
    if (layerFactsPending) readLayer();
    const now = performance.now();
    const heap = heapMB();
    if (now - runStart > WARMUP_MS && lastFrame > 0 && samples < MAX_SAMPLES) {
        const gap = now - lastFrame;
        intervals[samples] = gap;
        // The profiler holds the previous frame's step, which ended before this one started: it ran inside the gap
        const step = profile.section("frame");
        const render = profile.section("render");
        cpuFrame[samples] = step;
        cpuRender[samples] = render;
        samples++;
        if (gap > LONG_FRAME_MS) {
            longTotal++;
            if (longCount < MAX_LONG_FRAMES) {
                longStart[longCount] = lastFrame;
                longGap[longCount] = gap;
                longStep[longCount] = step;
                longRender[longCount] = render;
                longHeapBefore[longCount] = lastHeap;
                longHeapAfter[longCount] = heap;
                longCount++;
            }
        }
    }
    lastFrame = now;
    lastHeap = heap;
    if (stallMs > 0) {
        const until = performance.now() + stallMs;
        stallMs = 0;
        while (performance.now() < until) {
            // Blocks this step on purpose
        }
    }
    latestFrameRate = currentSession().frameRate;
    moveWithThumbsticks(dt);
    if (runSeconds > 0 && now - runStart > WARMUP_MS + runSeconds * 1000) void xr.exit();
});

/** Left stick walks where the head looks; right stick turns in 30 degree snaps. */
function moveWithThumbsticks(dt) {
    if (!xr) return;
    /** @type {{ inputSources?: Iterable<{ handedness: string, gamepad?: { axes: readonly number[] } | null }> } | undefined} */
    const current = xr.session;
    for (const source of current?.inputSources ?? []) {
        const axes = source.gamepad?.axes;
        if (!axes || axes.length < 4) continue;
        const x = axes[2];
        const y = axes[3];
        if (source.handedness === "left") {
            const q = xr.head.orientation;
            const fx = -2 * (q.x * q.z + q.w * q.y);
            const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
            const length = Math.hypot(fx, fz) || 1;
            const speed = 1.5 * dt;
            xr.origin.position.x += ((fx / length) * -y + (-fz / length) * x) * speed;
            xr.origin.position.z += ((fz / length) * -y + (fx / length) * x) * speed;
        } else if (source.handedness === "right") {
            if (snapReady && Math.abs(x) > 0.7) {
                xr.origin.yaw -= Math.sign(x) * (Math.PI / 6);
                snapReady = false;
            } else if (Math.abs(x) < 0.3) {
                snapReady = true;
            }
        }
    }
}

/** What the browser and the GPU offer, read once without a session. */
async function probeDevice() {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    const xrSystem =
        /** @type {{ isSessionSupported?: (mode: string) => Promise<boolean> } | undefined} */ (
            Reflect.get(navigator, "xr")
        );
    const supports = async (mode) => {
        try {
            return (await xrSystem?.isSessionSupported?.(mode)) ?? false;
        } catch (error) {
            return `error: ${error instanceof Error ? error.message : String(error)}`;
        }
    };
    return {
        userAgent: navigator.userAgent,
        devicePixelRatio,
        cores: navigator.hardwareConcurrency,
        webxr: xrSystem !== undefined,
        immersiveVR: await supports("immersive-vr"),
        immersiveAR: await supports("immersive-ar"),
        webgl2: gl !== null,
        renderer:
            gl && info
                ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
                : gl?.getParameter(gl.RENDERER),
        maxTextureSize: gl?.getParameter(gl.MAX_TEXTURE_SIZE),
        maxSamples: gl?.getParameter(gl.MAX_SAMPLES),
        multiview: gl ? gl.getExtension("OVR_multiview2") !== null : false,
        gpuTimer: gl ? gl.getExtension("EXT_disjoint_timer_query_webgl2") !== null : false,
        extensions: gl?.getSupportedExtensions()?.length ?? 0,
    };
}

/**
 * The parts of an XRSession this page reads beyond what @brio-js/xr wraps.
 * @typedef {{
 *   frameRate?: number,
 *   supportedFrameRates?: ArrayLike<number>,
 *   enabledFeatures?: ArrayLike<string>,
 *   environmentBlendMode?: string,
 *   updateTargetFrameRate?: (rate: number) => Promise<void>,
 *   renderState?: { baseLayer?: { framebufferWidth: number, framebufferHeight: number, fixedFoveation?: number, antialias?: boolean } },
 * }} SessionFacts
 */
/** @returns {SessionFacts} */
const currentSession = () => xr?.session ?? {};

/** Session facts read when it starts: frame rates, layer size and features. */
function readSession() {
    const s = currentSession();
    const layer = s.renderState?.baseLayer;
    /** @type {{ getNativeFramebufferScaleFactor?: (session: unknown) => number } | undefined} */
    const layerClass = Reflect.get(globalThis, "XRWebGLLayer");
    return {
        frameRate: s.frameRate,
        supportedFrameRates: s.supportedFrameRates ? Array.from(s.supportedFrameRates) : undefined,
        enabledFeatures: s.enabledFeatures ? Array.from(s.enabledFeatures) : undefined,
        framebuffer: layer ? `${layer.framebufferWidth} x ${layer.framebufferHeight}` : undefined,
        nativeScale: layerClass?.getNativeFramebufferScaleFactor?.(s),
        fixedFoveation: layer?.fixedFoveation,
        antialias: layer?.antialias,
        environmentBlendMode: s.environmentBlendMode,
    };
}

/** Size, foveation and antialiasing of the session's layer, once the browser applied it. */
function readLayer() {
    const layer = currentSession().renderState?.baseLayer;
    if (!layer) return;
    layerFactsPending = false;
    session.framebuffer = `${layer.framebufferWidth} x ${layer.framebufferHeight}`;
    session.fixedFoveation = layer.fixedFoveation;
    session.antialias = layer.antialias;
}

const percentile = (values, p) =>
    values[Math.min(values.length - 1, Math.floor(p * values.length))];
const round = (value) =>
    value === undefined || Number.isNaN(value) ? value : Math.round(value * 100) / 100;

/** Main-thread time inside [start, end] covered by the long tasks the browser reported. */
function busyBetween(start, end) {
    let busy = 0;
    for (const [taskStart, duration] of longTasks) {
        busy += Math.max(0, Math.min(end, taskStart + duration) - Math.max(start, taskStart));
    }
    return busy;
}

/**
 * The long frames of the run. `stepMs` is the engine step that ran in the gap (update and render, CPU side);
 * `mainThreadBusyMs` is how much of the gap the browser saw the main thread busy; a heap drop means a garbage
 * collection finished in it. `hint` reads those three together.
 */
function longFrames() {
    const list = [];
    for (let i = 0; i < longCount; i++) {
        const gap = longGap[i];
        const busy = hasLongTasks ? busyBetween(longStart[i], longStart[i] + gap) : null;
        const heapDrop = longHeapBefore[i] - longHeapAfter[i];
        let hint;
        if (longStep[i] > gap * 0.5) hint = "engine step (update or render) took most of the gap";
        else if (heapDrop > 1) hint = "heap dropped: garbage collection likely";
        else if (busy !== null && busy > gap * 0.5)
            hint = "main thread busy outside the engine step";
        else if (busy !== null)
            hint = "main thread idle: stall outside the page (browser, compositor or GPU)";
        else hint = "unknown (no Long Tasks API)";
        list.push({
            atS: round((longStart[i] - runStart) / 1000),
            gapMs: round(gap),
            stepMs: round(longStep[i]),
            renderMs: round(longRender[i]),
            heapMB: [round(longHeapBefore[i]), round(longHeapAfter[i])],
            mainThreadBusyMs: busy === null ? null : round(busy),
            hint,
        });
    }
    return list;
}

/** Summary of the samples of a run. */
function summarize(settings) {
    const sorted = (array) => Array.from(array.subarray(0, samples)).sort((a, b) => a - b);
    const iv = sorted(intervals);
    const cpu = sorted(cpuFrame);
    const render = sorted(cpuRender);
    const median = percentile(iv, 0.5);
    const total = iv.reduce((sum, value) => sum + value, 0);
    const late = iv.filter((value) => value > median * 1.5).length;
    const stats = game.renderStats;
    return {
        settings,
        session,
        frames: samples,
        seconds: round(total / 1000),
        fps: round((samples * 1000) / total),
        intervalMs: {
            p50: round(median),
            p95: round(percentile(iv, 0.95)),
            p99: round(percentile(iv, 0.99)),
            max: round(iv[iv.length - 1]),
        },
        lateFrames: `${late} (${round((late / Math.max(1, samples)) * 100)}% over 1.5x the median)`,
        longFrames: { over: `${LONG_FRAME_MS} ms`, count: longTotal, frames: longFrames() },
        cpuStepMs: { p50: round(percentile(cpu, 0.5)), p95: round(percentile(cpu, 0.95)) },
        cpuRenderMs: { p50: round(percentile(render, 0.5)), p95: round(percentile(render, 0.95)) },
        gpuMs: round(profile.gpu),
        lastFrame: {
            // Summed over both eyes: each view is its own pass
            objectsDrawn: stats.objects3DDrawn,
            objectsCulled: stats.objects3DCulled,
            drawCalls: stats.drawCalls3D,
            triangles: stats.triangles3D,
        },
    };
}

const report = { engine: undefined, device: undefined, runs: [], errors };
function showReport() {
    reportBox.textContent = JSON.stringify(report, null, 2);
}

$("copy").addEventListener("click", async () => {
    try {
        await navigator.clipboard.writeText(reportBox.textContent ?? "");
        status.textContent = "Report copied.";
    } catch {
        // Clipboard access can be refused: select the text so it can be copied by hand
        const range = document.createRange();
        range.selectNodeContents(reportBox);
        getSelection()?.removeAllRanges();
        getSelection()?.addRange(range);
        status.textContent = "Copy was refused: the report is selected, copy it by hand.";
    }
});

enterButton.addEventListener("click", () => {
    if (xr?.isPresenting) {
        void xr.exit();
        return;
    }
    const settings = {
        boxes: Number(select("boxes")),
        shadows: select("shadows") === "on",
        scale: Number(select("scale")),
        rate: select("rate"),
        seconds: Number(select("duration")),
    };
    setBoxCount(settings.boxes);
    sun.castShadow = settings.shadows;
    runSeconds = settings.seconds;
    xr = new BrioXR(game, camera, { framebufferScaleFactor: settings.scale });
    xr.onSessionStart(() => {
        samples = 0;
        longCount = 0;
        longTotal = 0;
        longTasks.length = 0;
        lastFrame = 0;
        runStart = performance.now();
        profile.enabled = true;
        const current = currentSession();
        session = readSession();
        layerFactsPending = session.framebuffer === undefined;
        if (settings.rate !== "default" && current.updateTargetFrameRate) {
            // While the change is pending the session reports a frame rate of 0: record the rate once applied
            current
                .updateTargetFrameRate(Number(settings.rate))
                .then(() => {
                    session.frameRate = currentSession().frameRate;
                })
                .catch((error) => errors.push(`frame rate: ${error}`));
        }
        enterButton.textContent = "Exit VR";
        status.textContent = "In VR.";
    });
    xr.onSessionEnd(() => {
        // The frame rate may change after the request above, so the last value seen in the run is kept too
        session.frameRateAtEnd = latestFrameRate;
        lastRun = summarize(settings);
        report.runs.push(lastRun);
        profile.enabled = false;
        enterButton.textContent = "Enter VR";
        status.textContent = `Run ${report.runs.length} done: ${lastRun.fps} fps, step ${lastRun.cpuStepMs.p50} ms (p50). Change a setting for another run, or copy the report.`;
        showReport();
    });
    // enterVR must run inside the click, which is the user gesture WebXR asks for
    xr.enterVR().catch((error) => {
        errors.push(`enterVR: ${error instanceof Error ? error.message : String(error)}`);
        status.textContent = `Could not enter VR: ${error instanceof Error ? error.message : String(error)}`;
        showReport();
    });
});

window.brioGame = game;
// For the smoke test and for checks from the console
window.xrCheck = {
    setBoxCount,
    sun,
    camera,
    boxes,
    /** Blocks the next frame's step for `ms`: it should show in the report as a long frame of the engine step. */
    stall: (ms) => {
        stallMs = ms;
    },
};
await game.ready();
report.engine = await fetch("/engine/version.json")
    .then((response) => response.json())
    .catch(() => undefined);
report.device = await probeDevice();
showReport();
if (report.device.immersiveVR === true) {
    enterButton.disabled = false;
    status.textContent = "Ready: put on the headset and press Enter VR.";
} else {
    status.textContent =
        "This browser does not offer immersive-vr. Open this page in the headset's browser.";
}
