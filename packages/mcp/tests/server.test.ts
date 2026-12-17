// End-to-end: the built `brio-mcp` command over stdio, driven by the SDK's own client on the 2026-07-28 era.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const CLI = join(__dirname, "..", "dist", "cli.js");
const FIXTURE = join(__dirname, "fixtures", "coin-run");

async function connect(profile: string, project: string = FIXTURE): Promise<Client> {
    const client = new Client(
        { name: "brio-mcp-tests", version: "0.0.0" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(
        new StdioClientTransport({
            command: process.execPath,
            args: [CLI, "--project", project, "--profile", profile],
            stderr: "pipe",
        }),
    );
    return client;
}

type Result = Awaited<ReturnType<Client["callTool"]>>;

function data(result: Result): Record<string, unknown> {
    expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
    const content = result.structuredContent;
    if (typeof content !== "object" || content === null) throw new Error("no structured content");
    return { ...content };
}

/** Reads a dotted path of a tool result, for assertions. */
function field(value: unknown, path: string): unknown {
    let current: unknown = value;
    for (const key of path.split(".")) {
        current =
            typeof current === "object" && current !== null ? Reflect.get(current, key) : undefined;
    }
    return current;
}

function names(value: unknown): unknown[] {
    return Array.isArray(value) ? value.map((item: unknown) => field(item, "name")) : [];
}

describe("brio-mcp over stdio", () => {
    let play: Client;

    beforeAll(async () => {
        if (!existsSync(CLI)) throw new Error("Build the package first (npm run build).");
        play = await connect("play");
    });

    afterAll(async () => {
        await play?.close();
    });

    it("lists a deterministic catalog per profile, within its budget", async () => {
        const budgets: Record<string, { max: number; bytes: number }> = {
            read: { max: 12, bytes: 12_000 },
            play: { max: 30, bytes: 24_000 },
            full: { max: 30, bytes: 26_000 },
        };
        const counts: Record<string, number> = {};
        for (const profile of ["read", "play", "full"]) {
            const client = profile === "play" ? play : await connect(profile);
            const first = await client.listTools();
            const second = await client.listTools();
            expect(first.tools.map((t) => t.name)).toEqual(second.tools.map((t) => t.name));
            const size = JSON.stringify(first.tools).length;
            counts[profile] = first.tools.length;
            expect(first.tools.length).toBeLessThanOrEqual(budgets[profile].max);
            expect(size, `${profile} catalog size`).toBeLessThanOrEqual(budgets[profile].bytes);
            for (const tool of first.tools) {
                expect(tool.name).toMatch(/^brio_[a-z]+_[a-z]+$/);
                expect(tool.outputSchema, tool.name).toBeDefined();
                expect(tool.annotations?.readOnlyHint, tool.name).toBeTypeOf("boolean");
            }
            if (profile !== "play") await client.close();
        }
        expect(counts.read).toBeLessThan(counts.play);
        expect(counts.play).toBeLessThan(counts.full);
    });

    it("reports the project and its installed core", async () => {
        const info = data(await play.callTool({ name: "brio_project_info", arguments: {} }));
        expect(field(info, "root")).toBe(FIXTURE);
        const pkg: unknown = JSON.parse(
            readFileSync(join(__dirname, "..", "..", "..", "package.json"), "utf8"),
        );
        expect(field(info, "core.version")).toBe(field(pkg, "version"));
        expect(field(info, "core.headlessRuntime")).toBe(true);
    });

    it("answers API questions from the installed version", async () => {
        const search = data(
            await play.callTool({
                name: "brio_docs_search",
                arguments: { query: "material options" },
            }),
        );
        expect(names(field(search, "hits"))).toContain("BrioMaterialOptions");
        const symbol = data(
            await play.callTool({
                name: "brio_docs_symbol",
                arguments: { name: "BrioMaterialOptions" },
            }),
        );
        const members = field(symbol, "symbol.members");
        const list: unknown[] = Array.isArray(members) ? members : [];
        const shading = list.find((m) => field(m, "name") === "shading");
        expect(field(shading, "summary")).toMatch(/lambert/);
        const missing = await play.callTool({
            name: "brio_docs_symbol",
            arguments: { name: "BrioMateral" },
        });
        expect(missing.isError).toBe(true);
        // The index keeps @returns and @throws: agents that cannot read the source depend on them.
        const game = data(
            await play.callTool({
                name: "brio_docs_symbol",
                arguments: { name: "BrioGame", member: "Checkpoint" },
            }),
        );
        const gameMembers = field(game, "symbol.members");
        const checkpointMembers: unknown[] = Array.isArray(gameMembers) ? gameMembers : [];
        const restore = checkpointMembers.find((m) => field(m, "name") === "restoreCheckpoint");
        expect(field(restore, "returns")).toMatch(/false/);
        const mouse = data(
            await play.callTool({
                name: "brio_docs_symbol",
                arguments: { name: "BrioGame", member: "useMouse" },
            }),
        );
        expect(JSON.stringify(field(mouse, "symbol.members"))).toMatch(/headless/);
        const glossary = data(
            await play.callTool({ name: "brio_docs_glossary", arguments: { term: "Layer" } }),
        );
        expect(field(glossary, "entries.length")).toBeGreaterThan(0);
    });

    it("serves the glossary and API symbols as resources", async () => {
        const glossary = await play.readResource({ uri: "brio://docs/glossary" });
        const text = glossary.contents[0];
        expect("text" in text ? text.text : "").toContain("BrioGame");
        const symbol = await play.readResource({ uri: "brio://docs/api/BrioGame" });
        const json = symbol.contents[0];
        expect("text" in json ? json.text : "").toContain('"kind":"class"');
    });

    it("runs, steps, inspects and diffs a headless game", async () => {
        const run = data(await play.callTool({ name: "brio_game_run", arguments: { seed: 7 } }));
        const id = String(field(run, "gameId"));
        expect(field(run, "inputActions")).toEqual(["left", "right", "jump"]);
        data(
            await play.callTool({
                name: "brio_checkpoint_create",
                arguments: { gameId: id, name: "start" },
            }),
        );
        const step = data(
            await play.callTool({
                name: "brio_game_step",
                arguments: {
                    gameId: id,
                    frames: 240,
                    inputs: [
                        {
                            frame: 0,
                            event: { device: "keyboard", type: "down", key: "ArrowRight" },
                        },
                    ],
                },
            }),
        );
        expect(step.framesRun).toBe(240);
        const inspect = data(
            await play.callTool({
                name: "brio_game_inspect",
                arguments: { gameId: id, sections: ["state"] },
            }),
        );
        expect(field(inspect, "state.hud")).toEqual({ score: 130, coins: 7, lives: 2, hits: 1 });
        const player = data(
            await play.callTool({
                name: "brio_entity_inspect",
                arguments: { gameId: id, name: "player" },
            }),
        );
        expect(field(player, "object.position.x")).toBe(610);
        const diff = data(
            await play.callTool({
                name: "brio_checkpoint_diff",
                arguments: { gameId: id, from: "start" },
            }),
        );
        expect(field(diff, "removed")).toHaveLength(7);
        data(
            await play.callTool({
                name: "brio_checkpoint_restore",
                arguments: { gameId: id, name: "start" },
            }),
        );
        const back = data(
            await play.callTool({
                name: "brio_game_inspect",
                arguments: { gameId: id, sections: ["state"] },
            }),
        );
        expect(field(back, "state.hud")).toEqual({ score: 0, coins: 0, lives: 3, hits: 0 });
        data(await play.callTool({ name: "brio_game_stop", arguments: { gameId: id } }));
        const gone = await play.callTool({ name: "brio_game_inspect", arguments: { gameId: id } });
        expect(gone.isError).toBe(true);
    });

    it("refuses paths outside the project", async () => {
        const outside = await play.callTool({
            name: "brio_asset_list",
            arguments: { folder: "../../.." },
        });
        expect(outside.isError).toBe(true);
    });
});

describe("brio-mcp startup and init", () => {
    let dir: string;

    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), "brio-mcp-"));
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("exits with one message naming the versions when core is out of range", () => {
        const project = join(dir, "old");
        mkdirSync(join(project, "node_modules", "@brio-js", "core"), { recursive: true });
        writeFileSync(join(project, "package.json"), JSON.stringify({ name: "old-game" }));
        writeFileSync(
            join(project, "node_modules", "@brio-js", "core", "package.json"),
            JSON.stringify({
                name: "@brio-js/core",
                version: "0.2.0",
                exports: { "./package.json": "./package.json" },
            }),
        );
        const result = spawnSync(process.execPath, [CLI, "--project", project], {
            encoding: "utf8",
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("0.2.0");
        expect(result.stderr).toContain(">=0.3.0 <1.0.0");
        expect(result.stderr).toContain("npm install @brio-js/core");
    });

    it("exits when core is missing", () => {
        const project = join(dir, "bare");
        mkdirSync(project, { recursive: true });
        writeFileSync(join(project, "package.json"), JSON.stringify({ name: "bare" }));
        const result = spawnSync(process.execPath, [CLI, "--project", project], {
            encoding: "utf8",
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("not installed");
    });

    it("init writes the client entries it finds, and keeps an existing one without --force", () => {
        const project = join(dir, "init");
        mkdirSync(join(project, ".vscode"), { recursive: true });
        writeFileSync(join(project, "package.json"), JSON.stringify({ name: "init" }));
        writeFileSync(
            join(project, ".mcp.json"),
            JSON.stringify({ mcpServers: { other: { command: "x" } } }),
        );
        const first = spawnSync(process.execPath, [CLI, "init", "--project", project], {
            encoding: "utf8",
        });
        expect(first.status).toBe(0);
        expect(first.stdout).toContain("updated .mcp.json");
        expect(first.stdout).toContain("created .vscode/mcp.json");
        const config: unknown = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8"));
        expect(config).toEqual({
            mcpServers: {
                other: { command: "x" },
                brio: { command: "npx", args: ["brio-mcp", "--profile", "play"] },
            },
        });
        const vscode: unknown = JSON.parse(
            readFileSync(join(project, ".vscode", "mcp.json"), "utf8"),
        );
        expect(vscode).toEqual({
            servers: {
                brio: { type: "stdio", command: "npx", args: ["brio-mcp", "--profile", "play"] },
            },
        });
        const second = spawnSync(process.execPath, [CLI, "init", "--project", project], {
            encoding: "utf8",
        });
        expect(second.stdout).toContain("skipped .mcp.json");
        expect(existsSync(join(project, ".cursor"))).toBe(false);
    });

    it("guards against links that lead outside the project", async () => {
        const project = join(dir, "linked");
        mkdirSync(join(project, "node_modules", "@brio-js"), { recursive: true });
        writeFileSync(join(project, "package.json"), JSON.stringify({ name: "linked" }));
        symlinkSync(
            join(__dirname, "..", "..", ".."),
            join(project, "node_modules", "@brio-js", "core"),
        );
        symlinkSync(tmpdir(), join(project, "escape"));
        const client = await connect("read", project);
        const result = await client.callTool({
            name: "brio_asset_list",
            arguments: { folder: "escape" },
        });
        expect(result.isError).toBe(true);
        await client.close();
    });
});
