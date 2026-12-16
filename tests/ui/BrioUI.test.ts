import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioUI } from "../../src/ui/BrioUI";
import type { BrioInputRecording } from "../../src/input/BrioInputEvents";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";
import { argsOf } from "../helpers/spies";

let container: HTMLDivElement;

beforeEach(() => {
    container = document.createElement("div");
    stubCanvasContext(() => createRecordingContext().ctx);
});

afterEach(() => {
    vi.restoreAllMocks();
});

async function makeGame() {
    const game = new BrioGame({ width: 320, height: 240, container, seed: "ui-test" });
    await game.ready();
    return game;
}

describe("game.ui requests", () => {
    it("handles requests at the start of the next frame, in order, and never in the frame that sent them", async () => {
        const game = await makeGame();
        const log: string[] = [];
        game.ui.onRequest<{ slot: number }>("start", ({ slot }) => log.push(`start ${slot}`));
        game.ui.onRequest("again", () => log.push("again"));
        let frame = 0;
        game.update(() => {
            log.push(`update ${frame}`);
            if (frame === 0) game.ui.send("again");
            frame++;
        });

        const payload = { slot: 1 };
        game.ui.send("start", payload);
        game.ui.send("start", { slot: 2 });
        payload.slot = 99; // the payload was copied when sent
        expect(log).toEqual([]);
        expect(game.ui.pendingRequests).toBe(2);

        game.step(1 / 60);
        game.step(1 / 60);
        expect(log).toEqual(["start 1", "start 2", "update 0", "again", "update 1"]);
        expect(game.ui.pendingRequests).toBe(0);
        game.end();
    });

    it("warns once for a request without handler, and rejects payloads that are not data", async () => {
        const game = await makeGame();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        game.ui.send("nothing");
        game.ui.send("nothing");
        game.step(1 / 60);
        game.ui.send("nothing");
        game.step(1 / 60);
        expect(argsOf(warn).filter((m) => String(m).includes("'nothing'"))).toHaveLength(1);
        expect(() => game.ui.send("bad", { callback: () => 1 })).toThrow();
        expect(() => game.ui.send("bad", () => 1)).toThrow(TypeError);

        const off = game.ui.onRequest("once", () => {});
        expect(() => game.ui.onRequest("once", () => {})).toThrow(/already has a handler/);
        off();
        game.ui.onRequest("once", () => {});
        game.end();
    });

    it("runs the remaining requests when a handler throws, then rethrows the first error", () => {
        const ui = new BrioUI({ activeScene: () => undefined, recordRequest: () => {} });
        const done = vi.fn();
        ui.onRequest("fail", () => {
            throw new Error("boom");
        });
        ui.onRequest("ok", done);
        ui.send("fail");
        ui.send("ok");
        expect(() => ui.beginFrame()).toThrow("boom");
        expect(done).toHaveBeenCalledTimes(1);
    });

    it("prefers the active scene's handler and drops scene handlers with the scene", async () => {
        const game = await makeGame();
        const log: string[] = [];
        const menu = new BrioScene("menu");
        const level = new BrioScene("level");
        game.addScene(menu);
        game.addScene(level);
        game.ui.onRequest("confirm", () => log.push("game"));
        game.ui.onRequest("confirm", () => log.push("menu"), { scene: menu });
        game.ui.onRequest("confirm", () => log.push("level"), { scene: level });
        expect(() => game.ui.onRequest("confirm", () => {}, { scene: menu })).toThrow(
            /for this scene/,
        );

        game.ui.send("confirm");
        game.step(1 / 60);
        game.setScene("level");
        await game.ready();
        game.ui.send("confirm");
        game.step(1 / 60);
        // Destroying the menu scene removed its handler: back in the menu, the game's handler runs
        game.removeScene("menu");
        game.addScene(menu);
        game.setScene("menu");
        await game.ready();
        game.ui.send("confirm");
        game.step(1 / 60);
        expect(log).toEqual(["menu", "level", "game"]);
        game.end();
    });
});

describe("game.ui notices and stores", () => {
    it("delivers notices and store changes once the frame is complete", async () => {
        const game = await makeGame();
        const hud = game.state.define("hud", { defaults: { score: 0 } });
        expect(game.ui.state).toBe(game.state);
        const order: string[] = [];
        game.update(() => {
            hud.set("score", hud.get("score") + 1);
            hud.set("score", hud.get("score") + 1);
            game.ui.notify("toast", { text: "hit" });
            order.push("update");
        });
        hud.subscribe(() => order.push(`score ${hud.getSnapshot().score}`));
        const off = game.ui.onNotice<{ text: string }>("toast", ({ text }) =>
            order.push(`toast ${text}`),
        );
        game.ui.notify("ignored-without-listener");

        game.step(1 / 60);
        expect(order).toEqual(["update", "score 2", "toast hit"]);
        off();
        game.step(1 / 60);
        expect(order).toEqual(["update", "score 2", "toast hit", "update", "score 4"]);
        game.end();
        expect(game.state.names).toEqual([]);
    });

    it("handles messages in a microtask while paused, so a pause menu works", async () => {
        const ui = new BrioUI({ activeScene: () => undefined, recordRequest: () => {} });
        const store = ui.state.define("menu", { defaults: { open: false } });
        const shown = vi.fn();
        store.subscribe(shown);
        ui.onRequest("toggle", () => {
            store.set("open", !store.get("open"));
            ui.notify("closed");
        });
        const closed = vi.fn();
        ui.onNotice("closed", closed);

        // Running: waits for a frame
        ui.send("toggle");
        await Promise.resolve();
        expect(store.get("open")).toBe(false);

        ui.idle = true;
        await Promise.resolve();
        expect(store.get("open")).toBe(true);
        expect(shown).toHaveBeenCalledTimes(1);
        expect(closed).toHaveBeenCalledTimes(1);

        ui.send("toggle");
        expect(store.get("open")).toBe(true);
        await Promise.resolve();
        expect(store.get("open")).toBe(false);
        expect(shown).toHaveBeenCalledTimes(2);

        // A store listener that writes its own store does not spin
        let writes = 0;
        store.subscribe(() => {
            writes++;
            store.set("open", !store.get("open"));
        });
        ui.send("toggle");
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(writes).toBe(1);
    });

    it("pauses with game.pause(): a request sent from a menu runs before resume()", async () => {
        vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
        vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
        const game = await makeGame();
        game.update(() => {});
        await game.ready();
        const resumed = vi.fn(() => game.resume());
        game.ui.onRequest("resume", resumed);
        game.pause();
        expect(game.isRunning).toBe(false);
        game.ui.send("resume");
        await Promise.resolve();
        expect(resumed).toHaveBeenCalledTimes(1);
        expect(game.isRunning).toBe(true);
        game.end();
    });
});

describe("requests in input recordings", () => {
    async function run(replayOf?: BrioInputRecording) {
        const game = await makeGame();
        const hits: number[] = [];
        let frame = 0;
        game.ui.onRequest<{ n: number }>("add", ({ n }) => hits.push(frame * 100 + n));
        game.update(() => {
            frame++;
        });
        if (replayOf) {
            game.input.replay(replayOf);
            for (const dt of replayOf.deltas) game.step(dt);
            game.end();
            return { hits };
        }
        game.input.record();
        game.ui.send("add", { n: 1 });
        game.step(1 / 60);
        game.step(1 / 60);
        game.ui.send("add", { n: 2 });
        game.ui.send("add", { n: 3 });
        game.step(1 / 30);
        game.step(1 / 60);
        const recording = game.input.stopRecording();
        game.end();
        return { hits, recording };
    }

    it("records requests in the frame that handled them, and a replay reproduces the run", async () => {
        const live = await run();
        expect(live.hits).toEqual([1, 202, 203]);
        expect(must(live.recording).events).toEqual([
            { frame: 0, event: { device: "request", name: "add", payload: { n: 1 } } },
            { frame: 2, event: { device: "request", name: "add", payload: { n: 2 } } },
            { frame: 2, event: { device: "request", name: "add", payload: { n: 3 } } },
        ]);
        const json = JSON.parse(JSON.stringify(live.recording)) as BrioInputRecording;
        const replayed = await run(json);
        expect(replayed.hits).toEqual(live.hits);
    });
});
