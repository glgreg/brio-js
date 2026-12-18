// Screenshots of scenario frames through the preview mode, for visual checks and for the posters.
//   node scripts/capture.mjs <base url> <out dir> <scenario>@<seconds>[,...] [--w=1280 --h=720 --gpu --clean --poster]
// --poster writes <scenario>.jpg (the cards' posters: node scripts/capture.mjs <url> public/posters ... --clean --poster).
// Uses the Playwright of the repository root (or any installed `playwright`).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
let playwright;
try {
    playwright = require("playwright");
} catch {
    playwright = require(resolve(import.meta.dirname, "../../../node_modules/playwright"));
}
const args = process.argv.slice(2);
const flags = Object.fromEntries(args.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")).map(([k, v]) => [k, v ?? true]));
const [base, out, list] = args.filter((a) => !a.startsWith("--"));
const width = Number(flags.w ?? 1280);
const height = Number(flags.h ?? 720);
mkdirSync(out, { recursive: true });
const browser = await playwright.chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: flags.gpu ? ["--enable-gpu", "--ignore-gpu-blocklist"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width, height } });
page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && console.log(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
for (const item of list.split(",")) {
    const [id, t] = item.split("@");
    const url = `${base}/?preview=${id}&t=${t ?? 0}&w=${width}&h=${height}${flags.clean ? "&clean" : ""}${flags.fine ? "&fine" : ""}`;
    const started = Date.now();
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__previewReady === true, null, { timeout: 300000 });
    const stats = await page.evaluate(() => window.__previewStats);
    const file = join(out, flags.poster ? `${id}.jpg` : `${id}-${t ?? 0}.png`);
    await page.screenshot(flags.poster ? { path: file, type: "jpeg", quality: 84 } : { path: file });
    console.log(`${file} ${Date.now() - started} ms draws=${stats.drawCalls3D} tris=${stats.triangles3D} drawn=${stats.objects3DDrawn}`);
}
await browser.close();
