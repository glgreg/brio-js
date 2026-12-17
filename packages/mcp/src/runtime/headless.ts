import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { format } from "node:util";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import type { BrioInputEvent, BrioIntrospection } from "@brio-js/core";
import { findEntry, ProjectError, type BrioProject } from "../project/project.js";
import { diffStates, type StateDiff } from "./diff.js";

/** The part of a `BrioGame` the runtime calls, checked at run time because the game comes from project code. */
export interface HeadlessGame {
    readonly headless: boolean;
    step(deltaTime: number): void;
    introspect(): BrioIntrospection;
    createCheckpoint(): object;
    restoreCheckpoint(checkpoint?: object): boolean;
    readonly input: { inject(event: BrioInputEvent): void };
    readonly state: {
        readonly names: string[];
        get(
            name: string,
        ): { getSnapshot(): object; set(key: string, value: unknown): void } | undefined;
    };
    ready(): Promise<void>;
    end(): void;
}

/** A line written to the console by game code while the runtime ran it. */
export interface ConsoleLine {
    frame: number;
    level: string;
    text: string;
}

interface Checkpoint {
    handle: object;
    state: BrioIntrospection;
    /** Values of every state store: engine checkpoints restore the world, not `game.state`. */
    stores: Map<string, Record<string, unknown>>;
    frame: number;
}

/** A running headless game. */
export interface GameSession {
    id: string;
    game: HeadlessGame;
    entry: string;
    seed: number;
    frame: number;
    checkpoints: Map<string, Checkpoint>;
    console: ConsoleLine[];
    lastUsed: number;
}

/** A runtime failure reported to the agent with a code it can act on. */
export class RuntimeError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
        super(message);
        this.code = code;
        this.name = "RuntimeError";
    }
}

const MAX_CONSOLE_LINES = 500;
const MAX_FRAMES_PER_CALL = 100_000;
const IDLE_MS = 30 * 60 * 1000;

function isHeadlessGame(value: unknown): value is HeadlessGame {
    if (typeof value !== "object" || value === null) return false;
    const methods = ["step", "introspect", "createCheckpoint", "restoreCheckpoint", "ready", "end"];
    return (
        methods.every((m) => m in value && typeof Reflect.get(value, m) === "function") &&
        typeof Reflect.get(value, "state") === "object" &&
        typeof Reflect.get(value, "input") === "object"
    );
}

/** Where console lines written by game code go, and the frame they are stamped with. */
interface ConsoleSink {
    console: ConsoleLine[];
    frame: number;
}

/** Sink of the game whose code is running now, so console output is attributed to it. */
let active: ConsoleSink | undefined;
let captureInstalled = false;

/**
 * Sends `console.log` / `info` / `debug` to stderr (stdout carries the protocol) and keeps the lines written while
 * a game runs in that game's buffer.
 */
export function installConsoleCapture(): void {
    if (captureInstalled) return;
    captureInstalled = true;
    for (const level of ["log", "info", "debug", "warn", "error"] as const) {
        console[level] = (...args: unknown[]): void => {
            const text = format(...args);
            if (active) {
                active.console.push({ frame: active.frame, level, text });
                if (active.console.length > MAX_CONSOLE_LINES) active.console.shift();
            }
            process.stderr.write(`${text}\n`);
        };
    }
}

async function withSession<T>(session: ConsoleSink, fn: () => T | Promise<T>): Promise<T> {
    const previous = active;
    active = session;
    try {
        return await fn();
    } finally {
        active = previous;
    }
}

/**
 * Runs games of one project headless, inside the server process, and keeps them by a server-minted `gameId`
 * (the protocol is stateless, so every call names its game).
 */
export class HeadlessRuntime {
    readonly #project: BrioProject;
    readonly #sessions = new Map<string, GameSession>();
    readonly #sweeper: NodeJS.Timeout;

    constructor(project: BrioProject) {
        this.#project = project;
        this.#sweeper = setInterval(() => this.#sweep(), 60_000);
        this.#sweeper.unref();
    }

    /** Running games, oldest first. */
    list(): GameSession[] {
        return [...this.#sessions.values()];
    }

    get(gameId: string): GameSession {
        const session = this.#sessions.get(gameId);
        if (!session) {
            throw new RuntimeError(
                "unknown_game",
                `No running game ${gameId}. It was stopped or the server restarted: call brio_game_run again.`,
            );
        }
        session.lastUsed = Date.now();
        return session;
    }

    async #loadEntry(entry: string): Promise<Record<string, unknown>> {
        const cacheDir = join(this.#project.root, "node_modules", ".cache", "brio-mcp");
        mkdirSync(cacheDir, { recursive: true });
        const hash = createHash("sha1")
            .update(entry)
            .update(String(statSync(entry).mtimeMs))
            .update(randomBytes(4))
            .digest("hex")
            .slice(0, 12);
        const outfile = join(cacheDir, `entry-${hash}.mjs`);
        try {
            await build({
                entryPoints: [entry],
                outfile,
                bundle: true,
                platform: "node",
                format: "esm",
                target: "node20",
                // The project's own copy of the engine, one instance for every module of the game
                external: ["@brio-js/core"],
                logLevel: "silent",
                absWorkingDir: this.#project.root,
            });
        } catch (error) {
            throw new RuntimeError(
                "build_failed",
                `The entry ${relative(this.#project.root, entry)} does not compile: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
        let mod: unknown;
        try {
            mod = await import(pathToFileURL(outfile).href);
        } finally {
            // Loaded modules stay in memory; the bundle file is only the way in
            rmSync(outfile, { force: true });
        }
        if (typeof mod !== "object" || mod === null) {
            throw new RuntimeError("bad_entry", "The entry module has no exports.");
        }
        return { ...mod };
    }

    /**
     * Loads the project's entry, calls its `createGame({ headless: true, seed })` factory and waits for the game's
     * lifecycle stages queued so far.
     */
    async run(options: {
        entry?: string;
        seed?: number;
        config?: Record<string, unknown>;
    }): Promise<GameSession> {
        if (!this.#project.core.hasAgentSurface) {
            throw new RuntimeError(
                "core_too_old",
                `@brio-js/core ${this.#project.core.version} has no headless mode or game.introspect(). Update @brio-js/core to a version with them.`,
            );
        }
        let entry: string;
        try {
            entry = findEntry(this.#project, options.entry);
        } catch (error) {
            if (error instanceof ProjectError) throw new RuntimeError("no_entry", error.message);
            throw error;
        }
        const mod = await this.#loadEntry(entry);
        const factory = mod.createGame ?? mod.default;
        if (typeof factory !== "function") {
            throw new RuntimeError(
                "bad_entry",
                `${relative(this.#project.root, entry)} must export \`createGame(options)\` (or a default function) that returns a BrioGame created with { ...options } so it can run headless.`,
            );
        }
        const seed = options.seed ?? 1;
        const id = `game-${randomBytes(4).toString("hex")}`;
        const sink: ConsoleSink = { console: [], frame: 0 };
        const game: unknown = await withSession(sink, (): unknown =>
            Reflect.apply(factory, undefined, [{ ...options.config, headless: true, seed }]),
        );
        if (!isHeadlessGame(game)) {
            throw new RuntimeError(
                "bad_entry",
                "createGame() did not return a BrioGame (or a promise of one).",
            );
        }
        if (!game.headless) {
            game.end();
            throw new RuntimeError(
                "not_headless",
                "The game was not created headless. Pass the options given to createGame(options) to new BrioGame({ ...options }), or at least `headless: options.headless`. Code that needs the DOM cannot run headless.",
            );
        }
        const session: GameSession = {
            id,
            game,
            entry: relative(this.#project.root, entry),
            seed,
            frame: 0,
            checkpoints: new Map(),
            console: sink.console,
            lastUsed: Date.now(),
        };
        try {
            await withSession(session, () => game.ready());
        } catch (error) {
            game.end();
            throw new RuntimeError(
                "lifecycle_failed",
                `The game failed while loading: ${error instanceof Error ? error.message : String(error)}. Assets the browser decodes (images, audio files) cannot load headless.`,
            );
        }
        this.#sessions.set(id, session);
        return session;
    }

    /**
     * Advances a game by `frames` steps of `deltaTime`, injecting each input event before the step of its frame.
     * Stops early and reports when a step throws.
     */
    async step(
        gameId: string,
        frames: number,
        deltaTime: number,
        inputs: Array<{ frame: number; event: BrioInputEvent }> = [],
    ): Promise<{ framesRun: number; error?: string }> {
        const session = this.get(gameId);
        const count = Math.max(0, Math.min(MAX_FRAMES_PER_CALL, Math.floor(frames)));
        const sorted = [...inputs].sort((a, b) => a.frame - b.frame);
        return withSession(session, () => {
            let next = 0;
            for (let i = 0; i < count; i++) {
                while (next < sorted.length && sorted[next].frame <= i) {
                    session.game.input.inject(sorted[next].event);
                    next++;
                }
                try {
                    session.game.step(deltaTime);
                } catch (error) {
                    return {
                        framesRun: i,
                        error: `Frame ${session.frame} threw: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
                    };
                }
                session.frame++;
            }
            while (next < sorted.length) session.game.input.inject(sorted[next++].event);
            return { framesRun: count };
        });
    }

    async inject(gameId: string, events: BrioInputEvent[]): Promise<void> {
        const session = this.get(gameId);
        await withSession(session, () => {
            for (const event of events) session.game.input.inject(event);
        });
    }

    inspect(gameId: string): BrioIntrospection {
        const session = this.get(gameId);
        return session.game.introspect();
    }

    checkpoint(gameId: string, name: string): { name: string; frame: number; time: number } {
        const session = this.get(gameId);
        const state = session.game.introspect();
        const stores = new Map<string, Record<string, unknown>>();
        for (const store of session.game.state.names) {
            const values = session.game.state.get(store)?.getSnapshot();
            if (values) stores.set(store, { ...values });
        }
        session.checkpoints.set(name, {
            handle: session.game.createCheckpoint(),
            state,
            stores,
            frame: session.frame,
        });
        return { name, frame: session.frame, time: state.game.time };
    }

    restore(gameId: string, name: string): { name: string; frame: number } {
        const session = this.get(gameId);
        const checkpoint = session.checkpoints.get(name);
        if (!checkpoint || !session.game.restoreCheckpoint(checkpoint.handle)) {
            throw new RuntimeError(
                "unknown_checkpoint",
                `No checkpoint '${name}' in ${gameId}. Known: ${[...session.checkpoints.keys()].join(", ") || "none"}.`,
            );
        }
        for (const [storeName, values] of checkpoint.stores) {
            const store = session.game.state.get(storeName);
            if (!store) continue;
            for (const [key, value] of Object.entries(values)) store.set(key, value);
        }
        session.frame = checkpoint.frame;
        return { name, frame: checkpoint.frame };
    }

    /** Differences from checkpoint `from` to checkpoint `to`, or to the current state when `to` is omitted. */
    diff(gameId: string, from: string, to?: string): StateDiff {
        const session = this.get(gameId);
        const a = session.checkpoints.get(from);
        if (!a)
            throw new RuntimeError("unknown_checkpoint", `No checkpoint '${from}' in ${gameId}.`);
        let b: BrioIntrospection;
        if (to === undefined) b = session.game.introspect();
        else {
            const found = session.checkpoints.get(to);
            if (!found)
                throw new RuntimeError("unknown_checkpoint", `No checkpoint '${to}' in ${gameId}.`);
            b = found.state;
        }
        return diffStates(a.state, b);
    }

    consoleLines(gameId: string, since: number = 0): ConsoleLine[] {
        return this.get(gameId).console.filter((line) => line.frame >= since);
    }

    async eval(gameId: string, code: string): Promise<unknown> {
        const session = this.get(gameId);
        // Opt-in code execution (profile "full" only): the agent's code runs in the server process
        const fn: unknown = new Function(
            "game",
            `"use strict"; return (async () => { ${code} })();`,
        );
        if (typeof fn !== "function")
            throw new RuntimeError("eval_failed", "Could not compile the code.");
        return withSession(session, (): unknown => Reflect.apply(fn, undefined, [session.game]));
    }

    stop(gameId: string): void {
        const session = this.get(gameId);
        this.#sessions.delete(gameId);
        session.game.end();
    }

    stopAll(): void {
        for (const id of [...this.#sessions.keys()]) this.stop(id);
        clearInterval(this.#sweeper);
    }

    #sweep(): void {
        const now = Date.now();
        for (const session of this.#sessions.values()) {
            if (now - session.lastUsed > IDLE_MS) {
                this.#sessions.delete(session.id);
                session.game.end();
            }
        }
    }
}
