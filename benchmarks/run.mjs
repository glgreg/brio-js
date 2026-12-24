// Benchmark runner (package F-03 of docs/plans/GAME_LIFECYCLE_PLAN.md).
//
// Runs the scenes of benchmarks/scenes.js in headless Chromium against the built dist/, driven by
// game.step(1 / 60), and measures the bundle size of each preset. Writes one JSON file with the machine, the
// browser and the commit, so results are only compared with results from the same machine.
//
// Usage (from the repository root, after `npm run build`):
//   node benchmarks/run.mjs [options]
//     --scenes a,b       scene ids (default: all)
//     --runs n           fresh page per run (default: 5)
//     --frames n         measured frames per run (default: 600)
//     --warmup n         frames before measuring, for pools and the JIT (default: 120)
//     --out file         output path (default: benchmarks/results/<date>-<commit>.json)
//     --backend b        backend of the scenes: auto (default), webgpu, webgl2 or canvas2d; the run fails when the
//                        browser gives a scene another one
//     --gpu              use the machine's GPU instead of SwiftShader (desktop measurements)
//     --browser-path p   Chromium executable to launch instead of Playwright's own
//     --no-bundles       skip the bundle size measurement
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, platform, release, totalmem, type } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FORMAT_VERSION = 1;
const PORT = 4191;
const BACKENDS = ["auto", "webgpu", "webgl2", "canvas2d"];

function parseArgs(argv) {
    const options = {
        scenes: undefined,
        runs: 5,
        frames: 600,
        warmup: 120,
        out: undefined,
        backend: "auto",
        gpu: false,
        browserPath: undefined,
        bundles: true,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = () => {
            const value = argv[++i];
            if (value === undefined) throw new Error(`${arg} needs a value`);
            return value;
        };
        if (arg === "--scenes") options.scenes = next().split(",");
        else if (arg === "--runs") options.runs = positive(arg, next());
        else if (arg === "--frames") options.frames = positive(arg, next());
        else if (arg === "--warmup") options.warmup = positive(arg, next(), true);
        else if (arg === "--out") options.out = next();
        else if (arg === "--backend") options.backend = oneOf(arg, next(), BACKENDS);
        else if (arg === "--gpu") options.gpu = true;
        else if (arg === "--browser-path") options.browserPath = next();
        else if (arg === "--no-bundles") options.bundles = false;
        else throw new Error(`Unknown option ${arg}`);
    }
    return options;
}

function oneOf(name, value, allowed) {
    if (!allowed.includes(value)) throw new Error(`${name} must be ${allowed.join(", ")}`);
    return value;
}

function positive(name, text, allowZero = false) {
    const value = Number(text);
    if (!Number.isInteger(value) || value < (allowZero ? 0 : 1)) {
        throw new Error(`${name} must be an integer ${allowZero ? ">= 0" : ">= 1"}, got ${text}`);
    }
    return value;
}

/** Value at quantile `q` (0..1) of an ascending array, linearly interpolated. */
function quantile(sorted, q) {
    if (sorted.length === 0) return NaN;
    const position = (sorted.length - 1) * q;
    const low = Math.floor(position);
    const high = Math.ceil(position);
    return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

const round = (value, digits = 3) => Number(value.toFixed(digits));

function summarize(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return {
        median: round(quantile(sorted, 0.5)),
        p95: round(quantile(sorted, 0.95)),
        min: round(sorted[0]),
        max: round(sorted[sorted.length - 1]),
        iqr: round(quantile(sorted, 0.75) - quantile(sorted, 0.25)),
    };
}

function git(args) {
    try {
        return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
    } catch {
        return "unknown";
    }
}

async function measureBundles() {
    let esbuild;
    try {
        esbuild = await import("esbuild");
    } catch {
        console.warn("esbuild is not installed; bundle sizes are skipped (npm ci installs it).");
        return [];
    }
    const results = [];
    for (const preset of ["2d", "3d", "hybrid"]) {
        const output = await esbuild.build({
            entryPoints: [join(ROOT, "benchmarks", "bundle", `${preset}.js`)],
            bundle: true,
            minify: true,
            format: "esm",
            platform: "browser",
            target: "es2022",
            write: false,
            logLevel: "silent",
            // The 3D backends and loaders are split out with import(); count only what the page loads first
            splitting: true,
            outdir: join(ROOT, "benchmarks", ".bundle-out"),
        });
        const entry = output.outputFiles.find((file) => file.path.endsWith(`${preset}.js`));
        const chunks = output.outputFiles.filter((file) => file !== entry);
        const size = (files) => files.reduce((sum, file) => sum + file.contents.byteLength, 0);
        const gzip = (files) =>
            files.reduce((sum, file) => sum + gzipSync(file.contents, { level: 9 }).byteLength, 0);
        results.push({
            preset,
            entryBytes: entry.contents.byteLength,
            entryGzipBytes: gzipSync(entry.contents, { level: 9 }).byteLength,
            lazyChunks: chunks.length,
            lazyBytes: size(chunks),
            lazyGzipBytes: gzip(chunks),
        });
    }
    return results;
}

async function runScene(browser, id, options) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    try {
        await page.goto(`http://127.0.0.1:${PORT}/e2e/pages/blank.html`);
        await page.evaluate(
            async ({ id, warmup, backend }) => {
                const B = await import("/dist/index.js");
                const { SCENES, setBackend } = await import("/benchmarks/scenes.js");
                setBackend(backend);
                const scene = SCENES[id];
                const built = await scene.build(B);
                const { game, tick } = built;
                for (let i = 0; i < warmup; i++) {
                    tick();
                    game.step(1 / 60);
                }
                window.__bench = built;
            },
            { id, warmup: options.warmup, backend: options.backend },
        );
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("HeapProfiler.enable");
        await cdp.send("HeapProfiler.collectGarbage");
        const before = await cdp.send("Runtime.getHeapUsage");
        const result = await page.evaluate((frames) => {
            const { game, tick } = window.__bench;
            const times = new Float64Array(frames);
            for (let i = 0; i < frames; i++) {
                const start = performance.now();
                tick();
                game.step(1 / 60);
                times[i] = performance.now() - start;
            }
            const backend = game.renderBackend;
            const stats = game.renderStats;
            return {
                times: Array.from(times),
                drawCalls: backend?.stats.drawCalls,
                triangles: backend?.stats.triangles,
                backend: backend ? backend.backendType : "canvas2d (2D compositor)",
                objectsDrawn: stats.objectsDrawn + stats.objects3DDrawn,
                objectsCulled: stats.objectsCulled + stats.objects3DCulled,
                instances: stats.instances3D,
                instancedDraws: stats.instancedDraws3D,
            };
        }, options.frames);
        await cdp.send("HeapProfiler.collectGarbage");
        const after = await cdp.send("Runtime.getHeapUsage");
        // A 2D scene has no backend when its sprites draw on the 2D canvas
        const expected = options.backend === "auto" ? result.backend : options.backend;
        if (!result.backend.startsWith(expected) && !id.endsWith("-canvas2d")) {
            throw new Error(`${id} ran on ${result.backend}, not on ${expected}`);
        }
        if (errors.length > 0) throw new Error(`page errors in ${id}: ${errors.join("; ")}`);
        return { ...result, heapGrowthBytes: after.usedSize - before.usedSize };
    } finally {
        await page.close();
    }
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const server = spawn(process.execPath, [join(ROOT, "e2e", "serve.mjs"), String(PORT)], {
        stdio: "ignore",
    });
    try {
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
        const { SCENES } = await import(join(ROOT, "benchmarks", "scenes.js"));
        const ids = options.scenes ?? Object.keys(SCENES);
        for (const id of ids) if (!SCENES[id]) throw new Error(`Unknown scene ${id}`);

        const args = options.gpu
            ? ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"]
            : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
        if (options.backend === "webgpu") {
            args.push("--enable-unsafe-webgpu", "--enable-features=Vulkan");
            if (!options.gpu) args.push("--use-vulkan=swiftshader");
        }
        const browser = await chromium.launch({ args, executablePath: options.browserPath });
        const scenes = [];
        const browserVersion = browser.version();
        let renderer = "unknown";
        try {
            const probe = await browser.newPage();
            renderer = await probe.evaluate(() => {
                const gl = document.createElement("canvas").getContext("webgl2");
                if (!gl) return "no WebGL2";
                const info = gl.getExtension("WEBGL_debug_renderer_info");
                return info
                    ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
                    : gl.getParameter(gl.RENDERER);
            });
            await probe.close();

            for (const id of ids) {
                const scene = SCENES[id];
                if (scene.pending) {
                    scenes.push({ id, description: scene.description, pending: scene.pending });
                    console.log(`${id}: pending (${scene.pending})`);
                    continue;
                }
                const runs = [];
                for (let run = 0; run < options.runs; run++)
                    runs.push(await runScene(browser, id, options));
                const medians = runs.map((r) => summarize(r.times).median);
                const pooled = summarize(runs.flatMap((r) => r.times));
                const last = runs[runs.length - 1];
                const entry = {
                    id,
                    description: scene.description,
                    objects: scene.objects,
                    backend: last.backend,
                    frameMs: { ...pooled, medianOfRunMedians: summarize(medians).median },
                    runMedianSpreadMs: round(Math.max(...medians) - Math.min(...medians)),
                    drawCalls: last.drawCalls ?? null,
                    triangles: last.triangles ?? null,
                    objectsDrawn: last.objectsDrawn,
                    objectsCulled: last.objectsCulled,
                    instances: last.instances ?? null,
                    instancedDraws: last.instancedDraws ?? null,
                    heapGrowthBytesPerRun: summarize(runs.map((r) => r.heapGrowthBytes)),
                };
                scenes.push(entry);
                console.log(
                    `${id}: median ${entry.frameMs.median} ms, p95 ${entry.frameMs.p95} ms, ` +
                        `spread of run medians ${entry.runMedianSpreadMs} ms, draw calls ${entry.drawCalls ?? "-"}`,
                );
            }
        } finally {
            await browser.close();
        }

        const bundles = options.bundles ? await measureBundles() : [];
        for (const b of bundles) {
            console.log(
                `bundle ${b.preset}: ${b.entryBytes} B (${b.entryGzipBytes} B gzip) + ${b.lazyChunks} lazy chunks ` +
                    `${b.lazyBytes} B (${b.lazyGzipBytes} B gzip)`,
            );
        }

        const commit = git(["rev-parse", "--short", "HEAD"]);
        const result = {
            formatVersion: FORMAT_VERSION,
            date: new Date().toISOString(),
            commit,
            dirty: git(["status", "--porcelain", "--", "src"]) !== "",
            settings: {
                runs: options.runs,
                frames: options.frames,
                warmup: options.warmup,
                backend: options.backend,
                rendering: options.gpu ? "gpu" : "swiftshader",
            },
            machine: {
                os: `${type()} ${release()} (${platform()})`,
                cpu: cpus()[0]?.model ?? "unknown",
                cores: cpus().length,
                memoryBytes: totalmem(),
                ci: Boolean(process.env.CI),
            },
            browser: { name: "chromium", version: browserVersion, renderer },
            node: process.version,
            scenes,
            bundles,
        };
        const out =
            options.out ??
            join(ROOT, "benchmarks", "results", `${result.date.slice(0, 10)}-${commit}.json`);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, `${JSON.stringify(result, null, 4)}\n`);
        console.log(`Wrote ${out}`);
    } finally {
        server.kill();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
