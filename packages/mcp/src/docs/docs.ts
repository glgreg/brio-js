import { readFileSync, statSync } from "node:fs";
import type { CoreInfo } from "../project/project.js";

/** A public member of a class, interface or enum, as written by core's `scripts/build-api-meta.mjs`. */
export interface ApiMember {
    name: string;
    kind: string;
    signature: string;
    static?: boolean;
    summary?: string;
    example?: string;
    default?: string;
    returns?: string;
    throws?: string[];
    deprecated?: string | boolean;
}

/** An export of `@brio-js/core`, as written in `dist/meta/api.json`. */
export interface ApiSymbol {
    name: string;
    kind: string;
    module: string;
    signature: string;
    summary?: string;
    example?: string;
    returns?: string;
    throws?: string[];
    deprecated?: string | boolean;
    alias?: string;
    members?: ApiMember[];
}

/** A term of `GLOSSARY.md`. */
export interface GlossaryEntry {
    term: string;
    /** Code names in the heading, such as `BrioGame` or `fixedUpdate()`. */
    code: string[];
    section: string;
    definition: string;
    avoid?: string;
}

/** One search result. */
export interface DocsHit {
    type: "symbol" | "member" | "glossary";
    name: string;
    kind: string;
    signature?: string;
    summary?: string;
    score: number;
}

interface ApiFile {
    format: number;
    package: string;
    version: string;
    symbols: ApiSymbol[];
}

function isApiFile(value: unknown): value is ApiFile {
    return (
        typeof value === "object" &&
        value !== null &&
        "symbols" in value &&
        Array.isArray(value.symbols) &&
        "version" in value
    );
}

/** Parses `GLOSSARY.md`: `**Term (`code`)**:` headings, a definition, and an optional `_Avoid_:` line. */
export function parseGlossary(text: string): GlossaryEntry[] {
    const entries: GlossaryEntry[] = [];
    let section = "";
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const heading = /^##\s+(.+)$/.exec(line);
        if (heading) {
            section = heading[1].trim();
            continue;
        }
        const term = /^\*\*(.+?)\*\*:\s*$/.exec(line);
        if (!term) continue;
        const raw = term[1];
        const code = [...raw.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
        const name = raw.replace(/\s*\(.*\)\s*$/, "").trim();
        const body: string[] = [];
        let avoid: string | undefined;
        for (let j = i + 1; j < lines.length; j++) {
            const next = lines[j];
            if (next.trim() === "" || /^\*\*.+\*\*:\s*$/.test(next) || next.startsWith("#")) break;
            const avoidMatch = /^_Avoid_:\s*(.*)$/.exec(next);
            if (avoidMatch) avoid = avoidMatch[1].trim();
            else body.push(next.trim());
        }
        const entry: GlossaryEntry = { term: name, code, section, definition: body.join(" ") };
        if (avoid) entry.avoid = avoid;
        entries.push(entry);
    }
    return entries;
}

function tokens(text: string): string[] {
    return text
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length > 1);
}

/**
 * Documentation of the installed `@brio-js/core`: the API index and the glossary, read from the package files and
 * cached until they change on disk.
 */
export class DocsIndex {
    readonly #core: CoreInfo;
    #api?: { mtime: number; file: ApiFile; byName: Map<string, ApiSymbol> };
    #glossary?: { mtime: number; entries: GlossaryEntry[] };

    constructor(core: CoreInfo) {
        this.#core = core;
    }

    /** Whether the installed core ships `dist/meta/api.json`. */
    get hasApi(): boolean {
        return this.#core.apiPath !== undefined;
    }

    #loadApi(): { file: ApiFile; byName: Map<string, ApiSymbol> } {
        const path = this.#core.apiPath;
        if (!path) {
            throw new Error(
                `@brio-js/core ${this.#core.version} does not ship dist/meta/api.json. Update @brio-js/core, or read its .d.ts files in ${this.#core.dir}/dist.`,
            );
        }
        const mtime = statSync(path).mtimeMs;
        if (!this.#api || this.#api.mtime !== mtime) {
            const value: unknown = JSON.parse(readFileSync(path, "utf8"));
            if (!isApiFile(value)) throw new Error(`${path} is not an API index.`);
            const byName = new Map<string, ApiSymbol>();
            for (const symbol of value.symbols) byName.set(symbol.name.toLowerCase(), symbol);
            this.#api = { mtime, file: value, byName };
        }
        return this.#api;
    }

    /** Terms of `GLOSSARY.md` (empty when the package has none). */
    glossary(): GlossaryEntry[] {
        const path = this.#core.glossaryPath;
        if (!path) return [];
        const mtime = statSync(path).mtimeMs;
        if (!this.#glossary || this.#glossary.mtime !== mtime) {
            this.#glossary = { mtime, entries: parseGlossary(readFileSync(path, "utf8")) };
        }
        return this.#glossary.entries;
    }

    /** Raw text of `GLOSSARY.md`. */
    glossaryText(): string {
        return this.#core.glossaryPath ? readFileSync(this.#core.glossaryPath, "utf8") : "";
    }

    /** Names of every exported symbol, sorted. */
    symbolNames(): string[] {
        return this.#loadApi().file.symbols.map((s) => s.name);
    }

    /**
     * One exported symbol with its members, or `undefined`. `member` narrows the members to those whose name
     * contains it.
     */
    symbol(name: string, member?: string): ApiSymbol | undefined {
        const found = this.#loadApi().byName.get(name.toLowerCase());
        if (!found || member === undefined) return found;
        const needle = member.toLowerCase();
        return {
            ...found,
            members: (found.members ?? []).filter((m) => m.name.toLowerCase().includes(needle)),
        };
    }

    /**
     * Ranked search over symbol names, member names, signatures, summaries and glossary terms.
     *
     * @param query Words or a name, such as `"material options"` or `"fixedUpdate"`
     * @param limit Maximum results
     * @param kinds Restricts results to these symbol kinds (`class`, `interface`, `function`, ...)
     */
    search(query: string, limit: number = 10, kinds?: string[]): DocsHit[] {
        const q = query.trim().toLowerCase();
        const words = tokens(query);
        if (q === "") return [];
        const hits: DocsHit[] = [];
        const score = (name: string, text: string): number => {
            const n = name.toLowerCase();
            let s = 0;
            if (n === q) s += 100;
            else if (n.replace(/^brio/, "") === q.replace(/^brio/, "")) s += 80;
            else if (n.includes(q)) s += 40;
            const nameTokens = new Set(tokens(name));
            const textTokens = new Set(tokens(text));
            for (const w of words) {
                if (nameTokens.has(w)) s += 12;
                else if ([...nameTokens].some((t) => t.startsWith(w))) s += 6;
                if (textTokens.has(w)) s += 3;
            }
            return s;
        };
        const api = this.hasApi ? this.#loadApi().file.symbols : [];
        for (const symbol of api) {
            if (kinds && kinds.length > 0 && !kinds.includes(symbol.kind)) continue;
            const s = score(symbol.name, `${symbol.signature} ${symbol.summary ?? ""}`);
            if (s > 0) {
                const hit: DocsHit = {
                    type: "symbol",
                    name: symbol.name,
                    kind: symbol.kind,
                    signature: symbol.signature,
                    score: s + 5,
                };
                if (symbol.summary) hit.summary = symbol.summary;
                hits.push(hit);
            }
            for (const member of symbol.members ?? []) {
                const ms = score(member.name, `${member.signature} ${member.summary ?? ""}`);
                if (ms >= 12) {
                    const hit: DocsHit = {
                        type: "member",
                        name: `${symbol.name}.${member.name}`,
                        kind: member.kind,
                        signature: member.signature,
                        score: ms,
                    };
                    if (member.summary) hit.summary = member.summary;
                    hits.push(hit);
                }
            }
        }
        if (!kinds || kinds.length === 0 || kinds.includes("glossary")) {
            for (const entry of this.glossary()) {
                const s = score(`${entry.term} ${entry.code.join(" ")}`, entry.definition);
                if (s > 0) {
                    hits.push({
                        type: "glossary",
                        name: entry.term,
                        kind: "term",
                        summary: entry.definition,
                        score: s,
                    });
                }
            }
        }
        hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
        return hits.slice(0, limit);
    }
}
