import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Versions of `@brio-js/core` this server works with (the peer dependency range). */
export const SUPPORTED_CORE_RANGE = ">=0.3.0 <1.0.0";
const MIN_CORE: Version = [0, 3, 0];
const MAX_CORE_EXCLUSIVE: Version = [1, 0, 0];

type Version = [number, number, number];

/** The copy of `@brio-js/core` a project uses, as found by `resolveCore()`. */
export interface CoreInfo {
    /** Folder of the installed package (the project root when the project is core itself). */
    dir: string;
    version: string;
    /** `dist/meta/api.json`, when the installed version ships it. */
    apiPath?: string;
    glossaryPath?: string;
    /** Whether the installed version has the headless mode and `game.introspect()` the runtime tools need. */
    hasAgentSurface: boolean;
}

/** A project the server works on. */
export interface BrioProject {
    root: string;
    name?: string;
    core: CoreInfo;
}

/** A project problem the server reports to the user instead of starting. */
export class ProjectError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ProjectError";
    }
}

function readJson(path: string): Record<string, unknown> {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ProjectError(`${path} is not a JSON object.`);
    }
    return { ...value };
}

function parseVersion(text: string): Version | undefined {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(text);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function compare(a: Version, b: Version): number {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
}

/**
 * Whether `version` is inside `SUPPORTED_CORE_RANGE`.
 *
 * @param version A semantic version such as `"0.3.0"`
 * @returns `true` when supported
 */
export function isSupportedCore(version: string): boolean {
    const v = parseVersion(version);
    return v !== undefined && compare(v, MIN_CORE) >= 0 && compare(v, MAX_CORE_EXCLUSIVE) < 0;
}

/**
 * Finds the project root: the nearest folder with a `package.json`, from `start` upwards.
 *
 * @param start Folder to start from
 * @returns The project root
 */
export function findProjectRoot(start: string): string {
    let dir = resolve(start);
    for (;;) {
        if (existsSync(join(dir, "package.json"))) return dir;
        const parent = dirname(dir);
        if (parent === dir) {
            throw new ProjectError(
                `No package.json found in ${resolve(start)} or above. Run the server from a BrioJS project or pass --project <folder>.`,
            );
        }
        dir = parent;
    }
}

function coreInfo(dir: string): CoreInfo {
    const pkg = readJson(join(dir, "package.json"));
    const version = typeof pkg.version === "string" ? pkg.version : "0.0.0";
    const apiPath = join(dir, "dist", "meta", "api.json");
    const glossaryPath = join(dir, "GLOSSARY.md");
    let hasAgentSurface = false;
    const gameTypes = join(dir, "dist", "game", "BrioGame.d.ts");
    if (existsSync(gameTypes)) {
        const text = readFileSync(gameTypes, "utf8");
        hasAgentSurface = text.includes("introspect()") && text.includes("headless");
    }
    const info: CoreInfo = { dir, version, hasAgentSurface };
    if (existsSync(apiPath)) info.apiPath = apiPath;
    if (existsSync(glossaryPath)) info.glossaryPath = glossaryPath;
    return info;
}

/**
 * Resolves the `@brio-js/core` the project at `root` uses: the project itself when it is core, or the package
 * installed for it. Throws a `ProjectError` naming both versions and the fix when it is missing or out of range.
 *
 * @param root Project root
 * @returns The installed core
 */
export function resolveCore(root: string): CoreInfo {
    const own = readJson(join(root, "package.json"));
    let info: CoreInfo;
    if (own.name === "@brio-js/core") {
        info = coreInfo(root);
    } else {
        let pkgPath: string;
        try {
            pkgPath = createRequire(join(root, "package.json")).resolve(
                "@brio-js/core/package.json",
            );
        } catch {
            throw new ProjectError(
                `@brio-js/core is not installed in ${root}. Install it with: npm install @brio-js/core`,
            );
        }
        info = coreInfo(dirname(pkgPath));
    }
    if (!isSupportedCore(info.version)) {
        throw new ProjectError(
            `@brio-js/mcp needs @brio-js/core ${SUPPORTED_CORE_RANGE}, but the project has ${info.version}. Install a supported version: npm install @brio-js/core@0`,
        );
    }
    return info;
}

/**
 * Opens a project: finds its root and its core.
 *
 * @param start Folder given by `--project` or the working folder
 * @returns The project
 */
export function openProject(start: string): BrioProject {
    const root = findProjectRoot(start);
    const pkg = readJson(join(root, "package.json"));
    const project: BrioProject = { root, core: resolveCore(root) };
    if (typeof pkg.name === "string") project.name = pkg.name;
    return project;
}

/**
 * Resolves `path` against the project root and checks that it stays inside it, after symbolic links are followed.
 *
 * @param root Project root
 * @param path Path given by a tool call (relative to the root, or absolute)
 * @returns The absolute path
 */
export function resolveInside(root: string, path: string): string {
    const realRoot = realpathSync(root);
    const target = isAbsolute(path) ? resolve(path) : resolve(realRoot, path);
    // Follow links of the deepest existing ancestor, so a link inside the project cannot lead outside it
    let existing = target;
    while (!existsSync(existing)) {
        const parent = dirname(existing);
        if (parent === existing) break;
        existing = parent;
    }
    const realExisting = existsSync(existing) ? realpathSync(existing) : existing;
    const real = resolve(realExisting, relative(existing, target));
    const rel = relative(realRoot, real);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new ProjectError(`The path ${path} is outside the project (${root}).`);
    }
    return real;
}

/** Entry files tried, in order, when a run names none. */
export const ENTRY_CANDIDATES = [
    "src/game.ts",
    "src/game.js",
    "src/main.ts",
    "src/main.js",
    "game.ts",
    "game.js",
];

/**
 * Finds the module that exports the game factory: `entry` when given, the `brio.entry` field of `package.json`, or
 * the first of `ENTRY_CANDIDATES` that exists.
 *
 * @param project The project
 * @param entry Entry given by the tool call
 * @returns Absolute path of the entry module
 */
export function findEntry(project: BrioProject, entry?: string): string {
    if (entry) {
        const path = resolveInside(project.root, entry);
        if (!existsSync(path) || !statSync(path).isFile()) {
            throw new ProjectError(`The entry ${entry} does not exist.`);
        }
        return path;
    }
    const pkg = readJson(join(project.root, "package.json"));
    const brio = pkg.brio;
    if (
        typeof brio === "object" &&
        brio !== null &&
        "entry" in brio &&
        typeof brio.entry === "string"
    ) {
        return findEntry(project, brio.entry);
    }
    for (const candidate of ENTRY_CANDIDATES) {
        const path = join(project.root, candidate);
        if (existsSync(path)) return path;
    }
    throw new ProjectError(
        `No game entry found. Export \`createGame(options)\` from one of ${ENTRY_CANDIDATES.join(", ")}, set "brio": { "entry": "<file>" } in package.json, or pass entry.`,
    );
}
