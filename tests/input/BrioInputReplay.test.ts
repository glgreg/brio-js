import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioGamepad } from "../../src/input/BrioGamepad";
import { BrioInputMap } from "../../src/input/BrioInputMap";
import { BrioMouse } from "../../src/input/BrioMouse";
import { BrioTouch } from "../../src/input/BrioTouch";
import type { BrioInputEvent, BrioInputRecording } from "../../src/input/BrioInputEvents";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { createRecordingContext } from "../helpers/recordingContext";
import {
    createFakePad,
    installFakeGamepads,
    keyDown,
    keyUp,
    makeKeyboard,
    setButton,
} from "./inputTestUtils";
import { fake } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";
import { jsonObject } from "../helpers/json";

describe("controller inject()", () => {
    it("applies keyboard, mouse and touch events through the DOM path", () => {
        const keyboard = makeKeyboard();
        keyboard.inject({ device: "keyboard", type: "down", key: "a" });
        expect(keyboard.isDown("a")).toBe(true);
        expect(keyboard.isPressed("a")).toBe(true);
        keyboard.endFrame();
        keyboard.inject({ device: "keyboard", type: "up", key: "a" });
        expect(keyboard.isUp("a")).toBe(true);
        keyboard.removeListener();

        const canvas = document.createElement("canvas");
        const mouse = new BrioMouse(canvas);
        mouse.inject({ device: "mouse", type: "move", x: 10, y: 20 });
        mouse.inject({ device: "mouse", type: "move", x: 15, y: 18 });
        mouse.inject({ device: "mouse", type: "down", button: 2 });
        mouse.inject({ device: "mouse", type: "wheel", deltaY: 3 });
        expect(mouse.position).toEqual({ x: 15, y: 18 });
        expect(mouse.isPressed("right")).toBe(true);
        expect(mouse.wheelDelta).toBe(3);
        mouse.removeListener();

        const touch = new BrioTouch(canvas);
        touch.inject({ device: "touch", type: "start", id: 4, x: 1, y: 2 });
        touch.inject({ device: "touch", type: "move", id: 4, x: 5, y: 6 });
        expect(touch.touches).toEqual([{ id: 4, x: 5, y: 6, startX: 1, startY: 2 }]);
        touch.inject({ device: "touch", type: "end", id: 4, x: 5, y: 6 });
        expect(touch.isTouching).toBe(false);
        touch.removeListener();
    });

    it("lets an injected gamepad state replace the browser's pad until clearInjected()", () => {
        const real = createFakePad(0);
        setButton(real, 1, true);
        const restore = installFakeGamepads([real]);
        try {
            const gamepad = new BrioGamepad(0);
            gamepad.inject({
                device: "gamepad",
                index: 0,
                connected: true,
                buttons: [0.6, 0, 0, 0, 0, 0, 0.3],
                pressed: [true, false, false, false, false, false, true],
                axes: [0.5, -1],
            });
            gamepad.inject({
                device: "gamepad",
                index: 2,
                connected: true,
                buttons: [0.7],
                axes: [],
            });
            gamepad.poll();
            expect(gamepad.isDown("south", 0)).toBe(true);
            expect(gamepad.isDown("east", 0)).toBe(false);
            expect(gamepad.isDown("l2", 0)).toBe(true);
            expect(gamepad.getButtonValue("l2", 0)).toBeCloseTo(0.3);
            expect(gamepad.getAxis(1, 0)).toBe(-1);
            // Without `pressed`, a button counts as pressed from 0.5
            expect(gamepad.isDown("south", 2)).toBe(true);

            gamepad.clearInjected();
            gamepad.poll();
            expect(gamepad.isDown("south", 0)).toBe(false);
            expect(gamepad.isDown("east", 0)).toBe(true);
            expect(gamepad.isConnected(2)).toBe(false);
            expect(() =>
                gamepad.inject({
                    device: "gamepad",
                    index: 8,
                    connected: true,
                    buttons: [],
                    axes: [],
                }),
            ).toThrow(RangeError);
        } finally {
            restore();
        }
    });
});

describe("BrioInputMap injection and recording", () => {
    it("routes inject() to the controller of the device and names a missing one", () => {
        const keyboard = makeKeyboard();
        const input = new BrioInputMap<"jump">({ keyboard });
        input.bind("jump", " ");
        input.inject({ device: "keyboard", type: "down", key: " " });
        expect(input.isPressed("jump")).toBe(true);
        expect(() => input.inject({ device: "mouse", type: "wheel", deltaY: 1 })).toThrow(
            /no mouse controller \(call game\.useMouse\(\) first\)/,
        );
        keyboard.removeListener();
    });

    it("tags DOM events with the frame they precede and records gamepads from their full state", () => {
        const pad = createFakePad(0);
        setButton(pad, 0, true);
        const restore = installFakeGamepads([pad]);
        const keyboard = makeKeyboard();
        const gamepad = new BrioGamepad();
        const input = new BrioInputMap({ keyboard, gamepad });
        try {
            keyDown("x"); // before recording: not captured
            input.record();
            expect(input.isRecording).toBe(true);
            keyDown("a");
            input.beginFrame(0.016);
            gamepad.poll(); // first poll after record(): full state of every connected pad
            gamepad.poll(); // unchanged: nothing
            input.endFrame();
            keyUp("a");
            input.beginFrame(0.017);
            pad.axes[0] = 0.25;
            gamepad.poll();
            input.endFrame();
            const recording = input.stopRecording();
            keyDown("b"); // after recording: not captured

            expect(recording.deltas).toEqual([0.016, 0.017]);
            const summary = recording.events.map(({ frame, event }) => [frame, summarize(event)]);
            expect(summary).toEqual([
                [0, "keyboard down a"],
                [0, "gamepad 0 south"],
                [1, "keyboard up a"],
                [1, "gamepad 0 south axis0=0.25"],
            ]);
            expect(input.isRecording).toBe(false);
            expect(() => input.stopRecording()).toThrow(/not recording/);
        } finally {
            keyboard.removeListener();
            restore();
            keyUp("x");
            keyUp("b");
        }
    });

    it("keeps recording across controller swaps and rejects overlapping record() and replay()", () => {
        const first = makeKeyboard();
        const second = makeKeyboard();
        const input = new BrioInputMap({ keyboard: first });
        input.record();
        expect(() => input.record()).toThrow(/already recording/);
        expect(() => input.replay({ version: 1, deltas: [], events: [] })).toThrow(
            /recording is running/,
        );
        input.keyboard = second;
        first.inject({ device: "keyboard", type: "down", key: "q" });
        second.inject({ device: "keyboard", type: "down", key: "w" });
        const recording = input.stopRecording();
        expect(recording.events.map((e) => summarize(e.event))).toEqual(["keyboard down w"]);

        expect(() => input.replay(fake<BrioInputRecording>({ version: 2 }))).toThrow(
            /not a version 1 input recording/,
        );
        input.replay({ version: 1, deltas: [0.1], events: [] });
        expect(() => input.record()).toThrow(/replay is running/);
        input.stopReplay();
        first.removeListener();
        second.removeListener();
    });
});

describe("replay() validation", () => {
    it("rejects malformed events up front instead of throwing on every later frame", () => {
        const keyboard = makeKeyboard();
        const input = new BrioInputMap({ keyboard });
        const malformed: unknown[] = [
            { frame: 0 },
            { frame: 0, event: null },
            { frame: 0, event: { device: "joystick" } },
            { frame: -1, event: { device: "keyboard", type: "down", key: "a" } },
            { frame: 0.5, event: { device: "keyboard", type: "down", key: "a" } },
            null,
        ];
        for (const entry of malformed) {
            const recording = { version: 1, deltas: [0.1, 0.1], events: [entry] };
            expect(() => input.replay(fake<BrioInputRecording>(recording))).toThrow(/event 0/);
            expect(input.isReplaying).toBe(false);
            // No replay was started, so frames run normally
            expect(() => input.beginFrame(0.1)).not.toThrow();
            input.endFrame();
        }

        input.replay({
            version: 1,
            deltas: [0.1],
            events: [{ frame: 0, event: { device: "keyboard", type: "down", key: "a" } }],
        });
        input.beginFrame(0.1);
        expect(keyboard.isDown("a")).toBe(true);
        input.endFrame();
        keyboard.removeListener();
    });
});

describe("game input replay", () => {
    let container: HTMLDivElement;

    beforeEach(() => {
        container = document.createElement("div");
        stubCanvasContext(() => createRecordingContext().ctx);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    /** A small game whose state depends on keyboard, mouse, gamepad, timing and `game.random`. */
    const makeGame = async () => {
        const game = new BrioGame({ width: 320, height: 240, container, seed: "replay-test" });
        game.useKeyboard();
        game.useMouse();
        game.useGamepad();
        await game.ready();
        game.input.bind("left", "ArrowLeft", { device: "gamepad", axis: 0, direction: -1 });
        game.input.bind("right", "ArrowRight", { device: "gamepad", axis: 0, direction: 1 });
        game.input.bind("jump", " ", { device: "gamepad", button: "south" });
        const player = game.addObject(new BrioObject2D("player", "", 1));
        const trace: number[] = [];
        game.update((_updater, dt) => {
            const p = player.transform.position;
            p.x += game.input.axis("left", "right") * 100 * dt;
            if (game.input.isPressed("jump")) p.y -= 10 + game.random.int(0, 5);
            if (game.mouse.isPressed("left")) p.x = game.mouse.position.x;
            p.y += game.mouse.wheelDelta;
            trace.push(p.x, p.y);
        });
        return { game, player, trace };
    };

    it("reproduces a recorded run: same trace, same random state, same snapshot", async () => {
        const pad = createFakePad(0);
        const restore = installFakeGamepads([pad]);
        const deltas = [1 / 60, 1 / 30, 0.02, 1 / 60, 0.25, 1 / 60, 1 / 60, 0.01];
        let recording: unknown;
        let expected: { trace: number[]; snapshot: Uint8Array; random: number };
        try {
            const { game, trace } = await makeGame();
            game.input.record();
            for (let i = 0; i < deltas.length; i++) {
                if (i === 1) keyDown("ArrowRight");
                if (i === 2) setButton(pad, 0, true);
                if (i === 3) {
                    setButton(pad, 0, false);
                    pad.axes[0] = -0.8;
                }
                if (i === 4) {
                    keyUp("ArrowRight");
                    game.input.inject({ device: "mouse", type: "move", x: 42, y: 7 });
                    game.input.inject({ device: "mouse", type: "down", button: 0 });
                }
                if (i === 5) {
                    game.input.inject({ device: "mouse", type: "up", button: 0 });
                    game.input.inject({ device: "mouse", type: "wheel", deltaY: 2 });
                    keyDown(" ");
                }
                if (i === 6) {
                    keyUp(" ");
                    pad.connected = false;
                }
                game.step(deltas[i]);
            }
            recording = jsonObject(JSON.stringify(game.input.stopRecording()));
            expected = {
                trace: trace.slice(),
                snapshot: game.createSnapshot(),
                random: game.random.next(),
            };
            game.end();
        } finally {
            restore();
        }
        expect(recording).toMatchObject({ version: 1, deltas });
        expect(expected.trace.some((v) => v !== 0)).toBe(true);

        // No browser pad at all during the replay: the recorded states stand in for it
        const restoreEmpty = installFakeGamepads([]);
        try {
            const { game, trace } = await makeGame();
            game.input.replay(recording);
            expect(game.input.isReplaying).toBe(true);
            for (const dt of deltas) game.step(dt);
            expect(game.input.isReplaying).toBe(false);
            expect(trace).toEqual(expected.trace);
            expect(game.createSnapshot()).toEqual(expected.snapshot);
            expect(game.random.next()).toBe(expected.random);
            // The replay released its injected pad
            game.step(1 / 60);
            expect(game.gamepad.isConnected(0)).toBe(false);
            game.end();
        } finally {
            restoreEmpty();
        }
    });
});

/** Compact description of an event for readable assertions. */
function summarize(event: BrioInputEvent): string {
    switch (event.device) {
        case "keyboard":
            return `keyboard ${event.type} ${event.key}`;
        case "gamepad": {
            const names =
                event.pressed?.map((p, i) => (p ? (["south", "east"][i] ?? `b${i}`) : "")) ?? [];
            const axes = event.axes.map((v, i) => (v !== 0 ? ` axis${i}=${v}` : "")).join("");
            return `gamepad ${event.index} ${names.filter(Boolean).join(" ")}${axes}`;
        }
        case "virtual":
            return `virtual ${event.control} ${event.down ? "down" : "up"}`;
        case "request":
            return `request ${event.name}`;
        default:
            return `${event.device} ${event.type}`;
    }
}
