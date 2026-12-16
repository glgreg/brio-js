// Fails a pull request into main that would not release a new version. Every merge into main is a release (see
// .github/workflows/release.yml and "Releasing" in CONTRIBUTING.md), so the version in package.json must be greater
// than the one on main, have no tag yet, and have its own section in CHANGELOG.md, with [Unreleased] left empty.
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

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const baseVersion = JSON.parse(git("show", `${base}:package.json`)).version;
const next = parse(version);
const current = parse(baseVersion);

if (!next) errors.push(`package.json has "${version}", which is not a semantic version.`);
else if (!current)
    errors.push(`${base} has version "${baseVersion}", which is not a semantic version.`);
else if (compare(next, current) <= 0) {
    errors.push(
        `package.json still has ${version}, and ${base} has ${baseVersion}: every merge into main is a release, so ` +
            `bump the version first (npm version <x.y.z> --no-git-tag-version on develop).`,
    );
}

if (git("tag", "--list", `v${version}`) !== "") errors.push(`The tag v${version} already exists.`);

const changelog = readFileSync("CHANGELOG.md", "utf8").split("\n");
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
if (
    !changelog.some((line) => new RegExp(`^## \\[${escaped}\\] - \\d{4}-\\d{2}-\\d{2}$`).test(line))
) {
    errors.push(`CHANGELOG.md has no "## [${version}] - <yyyy-mm-dd>" section.`);
}
if (!changelog.some((line) => line.startsWith(`[${version}]: `))) {
    errors.push(`CHANGELOG.md has no "[${version}]: " link at the bottom.`);
}
const unreleased = changelog.findIndex((line) => line === "## [Unreleased]");
if (unreleased !== -1) {
    const end = changelog.findIndex((line, i) => i > unreleased && line.startsWith("## "));
    const body = changelog
        .slice(unreleased + 1, end === -1 ? undefined : end)
        .join("\n")
        .trim();
    if (body !== "")
        errors.push(`[Unreleased] in CHANGELOG.md still has entries: move them to [${version}].`);
}

if (errors.length > 0) {
    console.error(errors.map((error) => `- ${error}`).join("\n"));
    process.exit(1);
}
console.log(`Releases ${version} (main has ${baseVersion}).`);
