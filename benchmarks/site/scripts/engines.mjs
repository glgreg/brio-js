// Prepares the engine builds the site can measure: every published release of @brio-js/core, read from the npm
// registry, plus the engine of this repository (bundled from ../../src through the Vite alias, see src/engines.ts).
//
// For each release it downloads the tarball, checks it against the registry's `dist.integrity` (SHA-512), extracts
// `package/dist` into `.engines/<version>/` and lists it in `src/engines.generated.ts` as a lazy `import()`. Vite then
// bundles every release into its own chunk with the same settings as the development build, so all versions run
// through the same bundler, minifier and target, and the deployed site does not depend on npm or a CDN at run time.
// A new release reaches the site with the next build: nothing here names a version.
//
// Environment:
//   BRIO_BENCH_ENGINES   "all" (default): every stable release; "none": only the development build;
//                        or a comma-separated list such as "0.3.0,0.4.0".
//   BRIO_BENCH_REGISTRY  registry base URL (default https://registry.npmjs.org).
//
// Tarballs are cached in node_modules/.cache/brio-engines and reused while their integrity matches. Without network,
// the last registry answer in that cache is used; without either, the build fails rather than silently dropping
// versions (set BRIO_BENCH_ENGINES=none to build the development engine only).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const PACKAGE = "@brio-js/core";
const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const enginesDir = join(site, ".engines");
const cacheDir = join(site, "node_modules", ".cache", "brio-engines");
const generated = join(site, "src", "engines.generated.ts");
const registry = (process.env.BRIO_BENCH_REGISTRY ?? "https://registry.npmjs.org").replace(/\/+$/, "");
const wanted = (process.env.BRIO_BENCH_ENGINES ?? "all").trim();

/** `x.y.z` without a prerelease suffix, as numbers; null otherwise. */
function stable(version) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    return match ? match.slice(1).map(Number) : null;
}
const byVersion = (a, b) => {
    const x = stable(a);
    const y = stable(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

async function fetchMetadata() {
    const cached = join(cacheDir, "registry.json");
    try {
        const response = await fetch(`${registry}/${PACKAGE.replace("/", "%2F")}`, { headers: { accept: "application/json" } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(cached, text);
        return JSON.parse(text);
    } catch (error) {
        if (existsSync(cached)) {
            console.warn(`engines: the registry is unreachable (${error.message}); using the cached answer.`);
            return JSON.parse(readFileSync(cached, "utf8"));
        }
        throw new Error(
            `engines: cannot read ${PACKAGE} from ${registry} (${error.message}). ` +
                `Set BRIO_BENCH_ENGINES=none to build with the development engine only.`,
        );
    }
}

function integrityOf(bytes, expected) {
    const [algorithm] = expected.split("-", 1);
    if (algorithm !== "sha512") throw new Error(`engines: unsupported integrity ${algorithm}`);
    return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

async function tarball(version, meta) {
    const file = join(cacheDir, `core-${version}.tgz`);
    if (existsSync(file)) {
        const bytes = readFileSync(file);
        if (integrityOf(bytes, meta.dist.integrity) === meta.dist.integrity) return bytes;
    }
    const response = await fetch(meta.dist.tarball);
    if (!response.ok) throw new Error(`engines: ${meta.dist.tarball}: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (integrityOf(bytes, meta.dist.integrity) !== meta.dist.integrity) {
        throw new Error(`engines: ${PACKAGE}@${version} does not match the registry's integrity; refusing to use it.`);
    }
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(file, bytes);
    return bytes;
}

/** The regular files of a tar archive (ustar, with pax path records), as `[path, bytes]`. */
function* untar(buffer) {
    let paxPath = null;
    for (let offset = 0; offset + 512 <= buffer.length; ) {
        const header = buffer.subarray(offset, offset + 512);
        if (header.every((byte) => byte === 0)) break;
        const field = (start, length) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "");
        const size = parseInt(field(124, 12).trim() || "0", 8);
        const type = field(156, 1) || "0";
        const prefix = field(257, 6).startsWith("ustar") ? field(345, 155) : "";
        const name = paxPath ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
        const body = buffer.subarray(offset + 512, offset + 512 + size);
        offset += 512 + Math.ceil(size / 512) * 512;
        if (type === "x") {
            const match = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString("utf8"));
            paxPath = match ? match[1] : null;
            continue;
        }
        paxPath = null;
        if (type === "0" || type === "7") yield [name, body];
    }
}

function extract(version, bytes, integrity) {
    const target = join(enginesDir, version);
    const marker = join(target, ".integrity");
    if (existsSync(marker) && readFileSync(marker, "utf8") === integrity) return;
    rmSync(target, { recursive: true, force: true });
    let files = 0;
    for (const [name, body] of untar(gunzipSync(bytes))) {
        // npm tarballs keep everything under package/; only the build output and the manifest are needed
        if (!name.startsWith("package/dist/") && name !== "package/package.json") continue;
        const path = normalize(join(target, name.slice("package/".length)));
        if (!path.startsWith(target + sep)) throw new Error(`engines: ${PACKAGE}@${version} has an unsafe path ${name}`);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, body);
        files++;
    }
    if (!existsSync(join(target, "dist", "index.js"))) throw new Error(`engines: ${PACKAGE}@${version} has no dist/index.js`);
    writeFileSync(marker, integrity);
    console.log(`engines: ${PACKAGE}@${version} extracted (${files} files)`);
}

async function main() {
    let releases = [];
    if (wanted !== "none") {
        const metadata = await fetchMetadata();
        const published = Object.keys(metadata.versions ?? {}).filter((v) => stable(v) && !metadata.versions[v].deprecated);
        if (wanted === "all") releases = published;
        else {
            releases = wanted.split(",").map((v) => v.trim()).filter(Boolean);
            const missing = releases.filter((v) => !published.includes(v));
            if (missing.length) throw new Error(`engines: not published as stable releases: ${missing.join(", ")}`);
        }
        releases.sort(byVersion);
        for (const version of releases) {
            const meta = metadata.versions[version];
            extract(version, await tarball(version, meta), meta.dist.integrity);
        }
        releases = releases.map((version) => ({
            version,
            published: metadata.time?.[version] ?? "",
            integrity: metadata.versions[version].dist.integrity,
        }));
    }

    const entries = releases.map(
        (r) =>
            `    {\n        version: ${JSON.stringify(r.version)},\n        published: ${JSON.stringify(r.published)},\n` +
            `        integrity: ${JSON.stringify(r.integrity)},\n` +
            `        load: () => import("../.engines/${r.version}/dist/index.js"),\n    },`,
    );
    const source = [
        "// Generated by scripts/engines.mjs (run by `bun run dev` and `bun run build`); not in Git, do not edit.",
        `// The published releases of ${PACKAGE} this build bundles, oldest first.`,
        'import type { PublishedEngine } from "./engines";',
        "",
        `export const PUBLISHED_ENGINES: PublishedEngine[] = [${entries.length ? `\n${entries.join("\n")}\n` : ""}];`,
        "",
    ].join("\n");
    if (!existsSync(generated) || readFileSync(generated, "utf8") !== source) writeFileSync(generated, source);
    console.log(`engines: ${releases.length ? releases.map((r) => r.version).join(", ") : "no releases"} + the development build`);
}

main().catch((error) => {
    console.error(error.message ?? error);
    process.exit(1);
});
