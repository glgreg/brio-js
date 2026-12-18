import { defineConfig } from "vite";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The benchmark runs the engine of this repository, bundled from ../../src (not a published version), so a result
// always names the exact engine it measured: the package version and the commit are compiled into the page.
const repo = resolve(__dirname, "../..");
const version = JSON.parse(readFileSync(resolve(repo, "package.json"), "utf8")).version as string;
function commit(): string {
    if (process.env.VERCEL_GIT_COMMIT_SHA) return process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7);
    try {
        return execSync("git rev-parse --short HEAD", { cwd: repo }).toString().trim();
    } catch {
        return "unknown";
    }
}
function branch(): string {
    if (process.env.VERCEL_GIT_COMMIT_REF) return process.env.VERCEL_GIT_COMMIT_REF;
    try {
        return execSync("git rev-parse --abbrev-ref HEAD", { cwd: repo }).toString().trim();
    } catch {
        return "unknown";
    }
}

export default defineConfig({
    resolve: { alias: { "@brio-js/core": resolve(repo, "src/index.ts") } },
    define: {
        __ENGINE_VERSION__: JSON.stringify(version),
        __ENGINE_COMMIT__: JSON.stringify(commit()),
        __ENGINE_BRANCH__: JSON.stringify(branch()),
        __BUILT_AT__: JSON.stringify(new Date().toISOString()),
    },
    build: { target: "es2022", assetsInlineLimit: 0 },
    server: { port: 5180, fs: { allow: [repo] } },
});
