import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Profile } from "./server/server.js";

/** One client configuration file `brio-mcp init` writes or would write. */
export interface InitChange {
    file: string;
    action: "created" | "updated" | "skipped";
    reason?: string;
}

interface ClientFile {
    /** Path relative to the project root. */
    path: string;
    /** Key holding the servers (`mcpServers`, or `servers` for VS Code). */
    key: string;
    /** Written only when this folder exists (the client is in use), or always when undefined. */
    when?: string;
    entry: Record<string, unknown>;
}

function readObject(path: string): Record<string, unknown> {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`${path} is not a JSON object; fix or remove it, then run init again.`);
    }
    return { ...value };
}

/**
 * Writes the `brio` server entry into the MCP configuration of the agent clients found in the project: always the
 * generic `.mcp.json`, plus `.cursor/mcp.json` and `.vscode/mcp.json` when those folders exist. An existing `brio`
 * entry is kept unless `force` is set. Nothing else in the files changes.
 *
 * @param root Project root
 * @param profile Tool profile recorded in the entry
 * @param force Replace an existing `brio` entry
 * @returns What happened to each file
 */
export function initProject(root: string, profile: Profile, force: boolean = false): InitChange[] {
    const args = ["brio-mcp", "--profile", profile];
    const stdio = { command: "npx", args };
    const files: ClientFile[] = [
        { path: ".mcp.json", key: "mcpServers", entry: stdio },
        { path: ".cursor/mcp.json", key: "mcpServers", when: ".cursor", entry: stdio },
        {
            path: ".vscode/mcp.json",
            key: "servers",
            when: ".vscode",
            entry: { type: "stdio", ...stdio },
        },
    ];
    const changes: InitChange[] = [];
    for (const file of files) {
        if (file.when && !existsSync(join(root, file.when))) continue;
        const path = join(root, file.path);
        const exists = existsSync(path);
        const config = exists ? readObject(path) : {};
        const current = config[file.key];
        const servers: Record<string, unknown> =
            typeof current === "object" && current !== null && !Array.isArray(current)
                ? { ...current }
                : {};
        if ("brio" in servers && !force) {
            changes.push({
                file: relative(root, path),
                action: "skipped",
                reason: "a brio entry exists (use --force to replace it)",
            });
            continue;
        }
        servers.brio = file.entry;
        config[file.key] = servers;
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, `${JSON.stringify(config, null, 4)}\n`);
        changes.push({ file: relative(root, path), action: exists ? "updated" : "created" });
    }
    return changes;
}
