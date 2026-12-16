import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import {
    BrioDialogue,
    type BrioDialogueScript,
    type BrioDialogueLineEvent,
} from "../../src/ui/BrioDialogue";
import { BrioTextReveal } from "../../src/ui/BrioTextReveal";
import { parseTextMarkup } from "../../src/ui/BrioTextMarkup";
import type { BrioInputRecording } from "../../src/input/BrioInputEvents";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";

const script: BrioDialogueScript = {
    start: "gate",
    nodes: {
        gate: {
            speaker: "Warden",
            lines: [
                "gate.halt",
                { text: "gate.again", if: { key: "visits", min: 1 } },
                { speaker: "You", text: "gate.reply", set: { visits: 1 } },
            ],
            choices: [
                {
                    text: "choice.bribe",
                    next: "bribe",
                    if: { key: "coins", min: 5 },
                    set: { coins: 0 },
                },
                { text: "choice.plead", next: "plead" },
                { text: "choice.leave" },
            ],
            next: "away",
        },
        bribe: { speaker: "Warden", lines: ["bribe.ok"], next: "inside" },
        plead: { speaker: "Warden", lines: ["plead.no"] },
        inside: { lines: [{ speaker: "", text: "inside.done" }] },
        away: { lines: ["away.done"] },
    },
};

const texts: Record<string, string> = {
    "gate.halt": "Halt.[pause=0.5] Who goes there?",
    "gate.reply": "A [color=#e33]friend[/color].",
    "choice.bribe": "Offer five coins",
    "choice.plead": "Plead",
};

function transcript(talk: BrioDialogue): string[] {
    const log: string[] = [];
    talk.on("node", ({ node }) => log.push(`node ${node}`));
    talk.on("line", ({ speaker, key }) => log.push(`${speaker}: ${key}`));
    talk.on("choices", (options) => log.push(`choices ${options.map((o) => o.index).join(",")}`));
    talk.on("end", ({ node }) => log.push(`end ${node}`));
    return log;
}

describe("BrioDialogue", () => {
    it("walks lines, conditions, choices and effects, and looks texts up in the locale table", () => {
        const talk = new BrioDialogue(script, { texts });
        const log = transcript(talk);
        let last: BrioDialogueLineEvent | undefined;
        talk.on("line", (event) => (last = event));

        talk.start();
        expect(last).toMatchObject({
            speaker: "Warden",
            key: "gate.halt",
            text: texts["gate.halt"],
        });
        expect(must(last).parsed.text).toBe("Halt. Who goes there?");
        expect(talk.advance()).toBe(true);
        // "gate.again" needs visits >= 1: skipped
        expect(last).toMatchObject({ speaker: "You", key: "gate.reply" });
        expect(talk.flags.get("visits")).toBe(1);
        expect(talk.advance()).toBe(true);
        // No coins: the bribe is not offered
        expect(talk.status).toBe("choices");
        expect(talk.options.map((o) => [o.index, o.text])).toEqual([
            [1, "Plead"],
            [2, "choice.leave"],
        ]);
        expect(talk.advance()).toBe(false);
        expect(talk.choose(0)).toBe(false);
        expect(talk.choose(1)).toBe(true);
        expect(talk.advance()).toBe(true);
        expect(talk.status).toBe("ended");
        expect(talk.advance()).toBe(false);

        // Second visit with coins: the extra line and the bribe show up
        talk.flags.set("coins", 5);
        talk.start("gate");
        talk.advance();
        talk.advance();
        talk.advance();
        talk.choose(0);
        expect(talk.flags.get("coins")).toBe(0);
        talk.advance();
        talk.advance();
        expect(log).toEqual([
            "node gate",
            "Warden: gate.halt",
            "You: gate.reply",
            "choices 1,2",
            "node plead",
            "Warden: plead.no",
            "end plead",
            "node gate",
            "Warden: gate.halt",
            "Warden: gate.again",
            "You: gate.reply",
            "choices 0,1,2",
            "node bribe",
            "Warden: bribe.ok",
            "node inside",
            ": inside.done",
            "end inside",
        ]);
    });

    it("takes the node's next for a choice without one, and checks the script", () => {
        const talk = new BrioDialogue(script);
        const log = transcript(talk);
        talk.start();
        talk.advance();
        talk.advance();
        talk.choose(2);
        talk.advance();
        expect(log.slice(-3)).toEqual(["node away", ": away.done", "end away"]);
        expect(talk.node).toBe("away");
        expect(() => new BrioDialogue({ nodes: {} })).toThrow(/no nodes/);
        expect(() => new BrioDialogue({ start: "x", nodes: { a: {} } })).toThrow(
            /'x' does not exist/,
        );
        const loop = new BrioDialogue({ nodes: { a: { next: "b" }, b: { next: "a" } } });
        expect(() => loop.start()).toThrow(/loop/);
        expect(() => talk.start("missing")).toThrow(/does not exist/);
    });

    it("saves and loads its position without writing flags again", () => {
        const talk = new BrioDialogue(script, { texts });
        talk.start();
        talk.advance();
        const atReply = talk.save();
        expect(atReply).toEqual({ status: "line", node: "gate", line: 2 });
        talk.advance();
        const atChoices = talk.save();

        const other = new BrioDialogue(script, { texts });
        const set = vi.spyOn(other.flags, "set");
        const log = transcript(other);
        other.load(atReply);
        expect(log).toEqual(["You: gate.reply"]);
        expect(set).not.toHaveBeenCalled();
        other.load(atChoices);
        expect(log.at(-1)).toBe("choices 1,2");
        other.choose(1);
        expect(other.node).toBe("plead");
    });

    it("uses a state store as flags and a function as condition", async () => {
        const container = document.createElement("div");
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        const game = new BrioGame({ width: 320, height: 240, container });
        await game.ready();
        const story = game.state.define("story", { defaults: { trust: 0 } });
        const talk = new BrioDialogue(
            {
                nodes: {
                    a: {
                        lines: [
                            { text: "low", if: (flags) => (flags.get("trust") as number) < 2 },
                            {
                                text: "high",
                                if: [
                                    { key: "trust", min: 2 },
                                    { key: "trust", not: 3 },
                                ],
                            },
                        ],
                    },
                },
            },
            { flags: story },
        );
        const log = transcript(talk);
        talk.start();
        story.set("trust", 2);
        talk.start();
        expect(log.filter((l) => l.startsWith(":"))).toEqual([": low", ": high"]);
        game.end();
        vi.restoreAllMocks();
    });
});

describe("Published dialogue", () => {
    let container: HTMLDivElement;
    beforeEach(() => {
        container = document.createElement("div");
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
    });
    afterEach(() => vi.restoreAllMocks());

    async function run(replayOf?: BrioInputRecording) {
        const game = new BrioGame({ width: 320, height: 240, container, seed: "talk" });
        await game.ready();
        const flags = game.state.define("flags", { defaults: { visits: 0, coins: 5 } });
        const talk = new BrioDialogue(script, { texts, flags, publish: { game } });
        const store = must(talk.store);
        const seen: string[] = [];
        store.subscribe(() => {
            const s = store.getSnapshot();
            seen.push(`${s.status} ${s.node}:${s.line} ${s.speaker} [${s.choices.join("|")}]`);
        });
        talk.start();
        if (replayOf) {
            game.input.replay(replayOf);
            for (const dt of replayOf.deltas) game.step(dt);
        } else {
            game.input.record();
            game.step(1 / 60);
            game.ui.send("dialogue.advance");
            game.step(1 / 60);
            game.ui.send("dialogue.advance");
            game.step(1 / 60);
            game.ui.send("dialogue.choose", 0);
            game.step(1 / 60);
            game.ui.send("dialogue.advance");
            game.step(1 / 60);
        }
        const recording = replayOf ? undefined : game.input.stopRecording();
        talk.dispose();
        expect(game.state.has("dialogue")).toBe(false);
        game.end();
        return { seen, recording };
    }

    it("publishes the line and options to a store, takes requests, and a replay reproduces the branch", async () => {
        const live = await run();
        expect(live.seen).toEqual([
            "line gate:0 Warden []",
            "line gate:2 You []",
            "choices gate:2 You [Offer five coins|Plead|choice.leave]",
            "line bribe:0 Warden []",
            "line inside:0  []",
        ]);
        const replayed = await run(
            JSON.parse(JSON.stringify(live.recording)) as BrioInputRecording,
        );
        expect(replayed.seen).toEqual(live.seen);
    });
});

describe("parseTextMarkup", () => {
    it("parses colors, emphasis and pauses, nests tags and keeps unknown tags as text", () => {
        const line = parseTextMarkup(
            "A [b]bold [color=#e33]red[/color][/b] [[x] [u]u[/u].[pause=0.4] [i]end",
        );
        expect(line.text).toBe("A bold red [x] [u]u[/u]. end");
        expect(line.spans).toEqual([
            { start: 0, end: 2 },
            { start: 2, end: 7, bold: true },
            { start: 7, end: 10, bold: true, color: "#e33" },
            { start: 10, end: 25 },
            { start: 25, end: 28, italic: true },
        ]);
        expect(line.pauses).toEqual([{ at: 24, seconds: 0.4 }]);
        expect(parseTextMarkup("[pause=x]").text).toBe("[pause=x]");
    });
});

describe("BrioTextReveal", () => {
    it("reveals over game time with punctuation and markup pauses, deterministically", () => {
        const label = { text: "" as string | number };
        let completed = 0;
        const reveal = new BrioTextReveal("Hi. Yo[pause=1]u", {
            speed: 10,
            target: label,
            onComplete: () => completed++,
        });
        // Each character 0.1 s; "." followed by a space adds 0.3 s; the markup adds 1 s before "u"
        expect(reveal.duration).toBeCloseTo(0.1 * 7 + 0.3 + 1);
        reveal.update(0.1);
        expect(label.text).toBe("H");
        reveal.update(0.25);
        expect(label.text).toBe("Hi.");
        reveal.update(0.3);
        expect(label.text).toBe("Hi.");
        reveal.update(0.05);
        expect(label.text).toBe("Hi. ");
        reveal.update(0.2);
        expect(label.text).toBe("Hi. Yo");
        expect(reveal.isFinished).toBe(false);
        reveal.update(1.1);
        expect(label.text).toBe("Hi. You");
        expect(reveal.isFinished).toBe(true);
        expect(completed).toBe(1);
        reveal.update(1);
        expect(completed).toBe(1);

        // The same steps give the same text, whatever the frame split
        const a = new BrioTextReveal("Steady, now.", { speed: 20 });
        const b = new BrioTextReveal("Steady, now.", { speed: 20 });
        for (let i = 0; i < 30; i++) a.update(1 / 60);
        for (let i = 0; i < 15; i++) b.update(1 / 30);
        expect(a.visibleText).toBe(b.visibleText);
        expect(() => (a.speed = 0)).toThrow(RangeError);
    });

    it("skips, seeks to a saved time and writes styled runs into a DOM element", () => {
        const box = document.createElement("p");
        let completed = 0;
        const reveal = new BrioTextReveal("A [color=#e33]red[/color] [b]word[/b]", {
            speed: 10,
            target: box,
            onComplete: () => completed++,
        });
        reveal.update(0.3);
        expect(box.textContent).toBe("A r");
        const runs = box.querySelectorAll("span");
        expect(runs).toHaveLength(4);
        expect(runs[1].style.color).toBe("rgb(238, 51, 51)");
        expect(runs[3].style.fontWeight).toBe("bold");

        // Save in the middle of the line, restore into a fresh reveal
        const saved = reveal.elapsed;
        const other = document.createElement("p");
        const restored = new BrioTextReveal("A [color=#e33]red[/color] [b]word[/b]", {
            speed: 10,
            target: other,
        });
        restored.seek(saved);
        expect(other.textContent).toBe("A r");
        restored.update(10);
        expect(other.textContent).toBe("A red word");

        reveal.skip();
        expect(box.textContent).toBe("A red word");
        expect(completed).toBe(1);
        reveal.skip();
        expect(completed).toBe(1);

        reveal.start("😀ok");
        reveal.update(0.1);
        expect(reveal.visibleText).toBe("😀");
        reveal.start("");
        reveal.update(0);
        expect(completed).toBe(2);
    });
});
