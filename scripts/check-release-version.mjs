// Fails a pull request into main that would not release a new version. Every merge into main is a release (see
// .github/workflows/release.yml and "Releasing" in CONTRIBUTING.md) of @brio-js/core, of @brio-js/xr, or of both.
// A package releases when its package.json version is greater than the one on main (for @brio-js/xr: when it is not
// private and main has no public version of it, or a smaller one). Each released version must have no tag yet
// (v<x.y.z> for core, xr-v<x.y.z> for xr) and its own dated section in the package's CHANGELOG.md, with
// [Unreleased] left empty.
//
// Usage: node scripts/check-release-version.mjs [base-ref=origin/main]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const base = process.argv[2] ?? "origin/main";
const errors = [];

/** Parses `x.y.z` or `x.y.z-pre.release`; null when the text is not a version. */
function parse(text) {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text);
    if (!match) return null;
    return {
        core: [Number(match[1]), Number(match[2]), Number(match[3])],
        pre: match[4]?.split(".") ?? [],
    };
}

/** Semantic Versioning precedence: negative when `a` comes before `b`. */
function compare(a, b) {
    for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
    // A version without a prerelease suffix comes after any of its prereleases
    if (a.pre.length === 0 || b.pre.length === 0) return b.pre.length - a.pre.length;
    for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
        const x = a.pre[i];
        const y = b.pre[i];
        if (x === y) continue;
        const xNumeric = /^\d+$/.test(x);
        const yNumeric = /^\d+$/.test(y);
        if (xNumeric && yNumeric) return Number(x) - Number(y);
        if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
        return x < y ? -1 : 1;
    }
    return a.pre.length - b.pre.length;
}

function git(...args) {
    return execFileSync("git", args, { encoding: "utf8" }).trim();
}

/** The manifest of `path` on the base ref, or null when the base has no such file. */
function baseManifest(path) {
    try {
        const text = execFileSync("git", ["show", `${base}:${path}`], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        });
        return JSON.parse(text);
    } catch {
        return null;
    }
}

/** Checks the tag and the CHANGELOG.md sections of a version that is being released. */
function checkRelease({ version, tag, changelogPath }) {
    if (git("tag", "--list", tag) !== "") errors.push(`The tag ${tag} already exists.`);
    const changelog = readFileSync(changelogPath, "utf8").split("\n");
    const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (
        !changelog.some((line) =>
            new RegExp(`^## \\[${escaped}\\] - \\d{4}-\\d{2}-\\d{2}$`).test(line),
        )
    ) {
        errors.push(`${changelogPath} has no "## [${version}] - <yyyy-mm-dd>" section.`);
    }
    if (!changelog.some((line) => line.startsWith(`[${version}]: `))) {
        errors.push(`${changelogPath} has no "[${version}]: " link at the bottom.`);
    }
    const unreleased = changelog.findIndex((line) => line === "## [Unreleased]");
    if (unreleased !== -1) {
        const end = changelog.findIndex((line, i) => i > unreleased && line.startsWith("## "));
        const body = changelog
            .slice(unreleased + 1, end === -1 ? undefined : end)
            .join("\n")
            .trim();
        if (body !== "")
            errors.push(
                `[Unreleased] in ${changelogPath} still has entries: move them to [${version}].`,
            );
    }
}

const released = [];

// @brio-js/core, the package at the repository root
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const baseVersion = baseManifest("package.json")?.version;
const next = parse(version);
const current = parse(baseVersion ?? "");
if (!next) errors.push(`package.json has "${version}", which is not a semantic version.`);
else if (!current)
    errors.push(`${base} has version "${baseVersion}", which is not a semantic version.`);
else if (compare(next, current) > 0) {
    released.push(`@brio-js/core ${version} (main has ${baseVersion})`);
    checkRelease({ version, tag: `v${version}`, changelogPath: "CHANGELOG.md" });
} else if (compare(next, current) < 0) {
    errors.push(`package.json has ${version}, lower than ${baseVersion} on ${base}.`);
}

// @brio-js/xr (packages/xr), released on its own cadence; a private manifest never releases
const xrPath = "packages/xr/package.json";
const xr = JSON.parse(readFileSync(xrPath, "utf8"));
if (!xr.private) {
    const xrBase = baseManifest(xrPath);
    const xrBaseVersion = xrBase && !xrBase.private ? xrBase.version : undefined;
    const xrNext = parse(xr.version);
    const xrCurrent = xrBaseVersion === undefined ? null : parse(xrBaseVersion);
    if (!xrNext) errors.push(`${xrPath} has "${xr.version}", which is not a semantic version.`);
    else if (xrBaseVersion !== undefined && !xrCurrent)
        errors.push(
            `${base} has ${xrPath} version "${xrBaseVersion}", which is not a semantic version.`,
        );
    else if (!xrCurrent || compare(xrNext, xrCurrent) > 0) {
        released.push(
            `@brio-js/xr ${xr.version} (main has ${xrBaseVersion ?? "no public version"})`,
        );
        checkRelease({
            version: xr.version,
            tag: `xr-v${xr.version}`,
            changelogPath: "packages/xr/CHANGELOG.md",
        });
    } else if (compare(xrNext, xrCurrent) < 0) {
        errors.push(`${xrPath} has ${xr.version}, lower than ${xrBaseVersion} on ${base}.`);
    }
}

if (released.length === 0) {
    errors.push(
        `Nothing to release: package.json still has ${version}, as on ${base}, and @brio-js/xr has no new version. ` +
            `Every merge into main is a release, so bump a version first (npm version <x.y.z> ` +
            `--no-git-tag-version on develop, at the root or in packages/xr).`,
    );
}

if (errors.length > 0) {
    console.error(errors.map((error) => `- ${error}`).join("\n"));
    process.exit(1);
}
console.log(`Releases ${released.join(" and ")}.`);
