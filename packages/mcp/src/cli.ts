#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { initProject } from "./init.js";
import {
    findProjectRoot,
    openProject,
    ProjectError,
    SUPPORTED_CORE_RANGE,
    type BrioProject,
} from "./project/project.js";
import { installConsoleCapture } from "./runtime/headless.js";
import {
    buildServer,
    createContext,
    MCP_PACKAGE_VERSION,
    PROFILES,
    type Profile,
} from "./server/server.js";

const HELP = `brio-mcp ${MCP_PACKAGE_VERSION}: MCP server for BrioJS projects

Usage:
  brio-mcp [--project <folder>] [--profile read|play|full]   Serve MCP over stdio (default profile: read)
  brio-mcp init [--project <folder>] [--profile <p>] [--force] Write the server entry for the agent clients found
                                                               (.mcp.json; .cursor/ and .vscode/ when present).
                                                               Default profile: play
  brio-mcp doctor [--project <folder>]                        Check Node, the project and its @brio-js/core

Profiles: read (documentation and inspection), play (read + run, step, input, checkpoints),
full (play + brio_game_eval, which executes code). Supported @brio-js/core: ${SUPPORTED_CORE_RANGE}.`;

interface Args {
    command: "serve" | "init" | "doctor" | "help" | "version";
    project: string;
    profile?: Profile;
    force: boolean;
}

function parse(argv: string[]): Args {
    const args: Args = { command: "serve", project: process.cwd(), force: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "init" || a === "doctor" || a === "serve") args.command = a;
        else if (a === "--help" || a === "-h" || a === "help") args.command = "help";
        else if (a === "--version" || a === "-v") args.command = "version";
        else if (a === "--force") args.force = true;
        else if (a === "--project") args.project = argv[++i] ?? args.project;
        else if (a === "--profile") {
            const value = argv[++i];
            if (!PROFILES.some((p) => p === value))
                throw new ProjectError(
                    `Unknown profile ${value}. Use one of: ${PROFILES.join(", ")}.`,
                );
            args.profile = PROFILES.find((p) => p === value);
        } else throw new ProjectError(`Unknown argument ${a}. Run brio-mcp --help.`);
    }
    return args;
}

function doctor(project: string): number {
    const lines: string[] = [];
    let ok = true;
    const major = Number(process.versions.node.split(".")[0]);
    lines.push(`${major >= 20 ? "ok " : "ERR"} Node ${process.versions.node} (needs 20 or newer)`);
    if (major < 20) ok = false;
    try {
        const p = openProject(project);
        lines.push(`ok  project ${p.root}${p.name ? ` (${p.name})` : ""}`);
        lines.push(
            `ok  @brio-js/core ${p.core.version} at ${p.core.dir} (supported: ${SUPPORTED_CORE_RANGE})`,
        );
        lines.push(
            `${p.core.apiPath ? "ok " : "WARN"} API index dist/meta/api.json${p.core.apiPath ? "" : " missing: documentation tools will not work (update @brio-js/core)"}`,
        );
        lines.push(
            `${p.core.hasAgentSurface ? "ok " : "WARN"} headless runtime${p.core.hasAgentSurface ? "" : " missing: game tools will not work (update @brio-js/core)"}`,
        );
    } catch (error) {
        ok = false;
        lines.push(`ERR ${error instanceof Error ? error.message : String(error)}`);
    }
    process.stdout.write(`${lines.join("\n")}\n`);
    return ok ? 0 : 1;
}

function main(): number | undefined {
    let args: Args;
    try {
        args = parse(process.argv.slice(2));
    } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        return 2;
    }
    switch (args.command) {
        case "help":
            process.stdout.write(`${HELP}\n`);
            return 0;
        case "version":
            process.stdout.write(`${MCP_PACKAGE_VERSION}\n`);
            return 0;
        case "doctor":
            return doctor(args.project);
        case "init": {
            try {
                const root = findProjectRoot(args.project);
                const changes = initProject(root, args.profile ?? "play", args.force);
                for (const c of changes) {
                    process.stdout.write(
                        `${c.action} ${c.file}${c.reason ? `: ${c.reason}` : ""}\n`,
                    );
                }
                process.stdout.write("Restart your agent client to load the brio server.\n");
                return 0;
            } catch (error) {
                process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
                return 1;
            }
        }
        case "serve": {
            let project: BrioProject;
            try {
                project = openProject(args.project);
            } catch (error) {
                process.stderr.write(
                    `brio-mcp: ${error instanceof Error ? error.message : String(error)}\n`,
                );
                return 1;
            }
            // stdout carries the protocol: game and engine logs go to stderr
            installConsoleCapture();
            const ctx = createContext(project, args.profile ?? "read");
            const handle = serveStdio(() => buildServer(ctx), {
                onerror: (error) => process.stderr.write(`brio-mcp: ${error.message}\n`),
            });
            const shutdown = (): void => {
                ctx.runtime.stopAll();
                void handle.close().finally(() => process.exit(0));
            };
            process.on("SIGINT", shutdown);
            process.on("SIGTERM", shutdown);
            process.stdin.on("end", () => ctx.runtime.stopAll());
            return undefined;
        }
    }
}

const code = main();
if (code !== undefined) process.exitCode = code;
