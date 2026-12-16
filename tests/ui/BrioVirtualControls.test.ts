import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioInputMap } from "../../src/input/BrioInputMap";
import { BrioVirtualInput } from "../../src/input/BrioVirtualInput";
import type { BrioInputEvent } from "../../src/input/BrioInputEvents";
import { BrioVirtualButton, BrioVirtualStick } from "../../src/ui/BrioVirtualControls";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";

let container: HTMLDivElement;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    stubCanvasContext(() => createRecordingContext().ctx);
});

afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
});

function pointer(target: Element, type: string, pointerId: number, clientX = 0, clientY = 0): void {
    target.dispatchEvent(
        new PointerEvent(type, { pointerId, clientX, clientY, bubbles: true, cancelable: true }),
    );
}

describe("BrioVirtualInput", () => {
    it("latches a tap shorter than a frame and reports stick positions", () => {
        const virtual = new BrioVirtualInput();
        virtual.inject({ device: "virtual", control: "jump", down: true });
        virtual.inject({ device: "virtual", control: "jump", down: false });
        expect(virtual.isDown("jump")).toBe(false);
        expect(virtual.isPressed("jump")).toBe(true);
        expect(virtual.isUp("jump")).toBe(true);
        virtual.endFrame();
        expect(virtual.isPressed("jump")).toBe(false);

        virtual.inject({ device: "virtual", control: "move", down: true, x: 2, y: -0.25 });
        expect(virtual.getAxis("move", 0)).toBe(1);
        expect(virtual.getAxis("move", 1)).toBe(-0.25);
        expect(virtual.controls).toEqual(["jump", "move"]);
        virtual.releaseAll();
        expect(virtual.isDown("move")).toBe(false);
        expect(virtual.getAxis("move", 0)).toBe(0);
    });
});

describe("virtual bindings", () => {
    it("drive actions, analog values and axes, and are validated", () => {
        const input = new BrioInputMap();
        input.bind("jump", { device: "virtual", control: "jump" });
        input.bind("left", { device: "virtual", control: "move", axis: 0, direction: -1 });
        input.bind("right", {
            device: "virtual",
            control: "move",
            axis: 0,
            direction: 1,
            threshold: 0.3,
        });

        input.inject({ device: "virtual", control: "move", down: true, x: 0.4, y: 0 });
        input.inject({ device: "virtual", control: "jump", down: true });
        expect(input.isPressed("jump")).toBe(true);
        expect(input.isDown("right")).toBe(true);
        expect(input.isDown("left")).toBe(false);
        expect(input.value("right")).toBeCloseTo(0.4);
        expect(input.axis("left", "right")).toBeCloseTo(0.4);
        input.endFrame();
        input.virtual.endFrame();
        expect(input.isPressed("jump")).toBe(false);
        expect(input.isDown("jump")).toBe(true);

        expect(input.getBindings("left")).toEqual([
            { device: "virtual", control: "move", axis: 0, direction: -1, threshold: 0.5 },
        ]);
        const json: unknown = JSON.parse(JSON.stringify(input.toJSON()));
        expect(BrioInputMap.fromJSON(json).getBindings("right")).toEqual(
            input.getBindings("right"),
        );
        expect(() => input.bind("bad", { device: "virtual", control: "" } as never)).toThrow(
            /control/,
        );
        expect(() =>
            input.bind("bad", { device: "virtual", control: "m", axis: 2, direction: 1 } as never),
        ).toThrow(/axis/);
    });

    it("are recorded and replayed with the rest of the input", async () => {
        const game = new BrioGame({ width: 320, height: 240, container, seed: "virtual" });
        await game.ready();
        game.input.bind("jump", { device: "virtual", control: "jump" });
        const jumps: number[] = [];
        let frame = 0;
        game.update(() => {
            if (game.input.isPressed("jump")) jumps.push(frame);
            frame++;
        });
        game.input.record();
        game.step(1 / 60);
        game.input.virtual.inject({ device: "virtual", control: "jump", down: true });
        game.input.virtual.inject({ device: "virtual", control: "jump", down: false });
        game.step(1 / 60);
        game.step(1 / 60);
        const recording = game.input.stopRecording();
        expect(jumps).toEqual([1]);
        expect(recording.events.map((e) => e.event as BrioInputEvent)).toEqual([
            { device: "virtual", control: "jump", down: true, x: 0, y: 0 },
            { device: "virtual", control: "jump", down: false, x: 0, y: 0 },
        ]);

        jumps.length = 0;
        frame = 0;
        game.input.replay(recording);
        for (const dt of recording.deltas) game.step(dt);
        expect(jumps).toEqual([1]);
        game.end();
    });
});

describe("touch edges", () => {
    it("reports a touch shorter than one frame as pressed and released", async () => {
        const game = new BrioGame({ width: 320, height: 240, container });
        game.useTouch();
        await game.ready();
        game.input.bind("tap", { device: "touch" });
        const seen: string[] = [];
        game.update(() => {
            if (game.input.isPressed("tap")) seen.push("pressed");
            if (game.input.isUp("tap")) seen.push("up");
        });
        game.input.inject({ device: "touch", type: "start", id: 1, x: 10, y: 10 });
        game.input.inject({ device: "touch", type: "end", id: 1, x: 10, y: 10 });
        expect(game.touch.isPressed).toBe(true);
        expect(game.touch.isReleased).toBe(true);
        game.step(1 / 60);
        game.step(1 / 60);
        expect(seen).toEqual(["pressed", "up"]);
        expect(game.touch.isPressed).toBe(false);
        game.end();
    });
});

describe("DOM virtual controls", () => {
    it("a button holds its control while any pointer is on it, and hides without a touch screen", async () => {
        const game = new BrioGame({ width: 320, height: 240, container });
        await game.ready();
        const root = game.ui.mount("controls");
        const hidden = new BrioVirtualButton(game.input.virtual, root, {
            control: "fire",
            x: 10,
            y: 10,
        });
        expect(hidden.visible).toBe(false); // jsdom has no touch screen
        const jump = new BrioVirtualButton(game.input.virtual, root, {
            control: "jump",
            x: 280,
            y: 200,
            radius: 20,
            label: "A",
            show: "always",
        });
        const el = must(root.element.querySelector<HTMLElement>("[data-brio-control=jump]"));
        expect(jump.visible).toBe(true);
        expect(el.textContent).toBe("A");
        expect(el.style.left).toBe("260px");
        expect(el.hasAttribute("data-brio-interactive")).toBe(true);

        pointer(el, "pointerdown", 1);
        pointer(el, "pointerdown", 2);
        expect(game.input.virtual.isDown("jump")).toBe(true);
        expect(jump.pointerCount).toBe(2);
        pointer(el, "pointerup", 1);
        expect(game.input.virtual.isDown("jump")).toBe(true);
        pointer(el, "pointercancel", 2);
        expect(game.input.virtual.isDown("jump")).toBe(false);

        pointer(el, "pointerdown", 3);
        jump.remove();
        expect(el.isConnected).toBe(false);
        expect(game.input.virtual.isDown("jump")).toBe(false);
        game.end();
    });

    it("a stick reports its deflection past the dead zone and follows only its first finger", async () => {
        const game = new BrioGame({ width: 320, height: 240, container });
        await game.ready();
        game.input.bind("right", { device: "virtual", control: "move", axis: 0, direction: 1 });
        const root = game.ui.mount("controls");
        const stick = new BrioVirtualStick(game.input.virtual, root, {
            control: "move",
            x: 60,
            y: 180,
            radius: 40,
            deadzone: 0.2,
            show: "always",
        });
        const area = must(root.element.querySelector<HTMLElement>("[data-brio-control=move]"));
        // jsdom has no layout: the stick's center reads as client (0, 0) and one client pixel per logical pixel
        pointer(area, "pointerdown", 7, 0, 0);
        expect(game.input.virtual.isDown("move")).toBe(true);
        expect(stick.value).toEqual({ x: 0, y: 0 });
        pointer(area, "pointermove", 7, 24, 0); // 0.6 of the radius: (0.6 - 0.2) / 0.8 = 0.5
        expect(stick.value.x).toBeCloseTo(0.5);
        expect(game.input.value("right")).toBeCloseTo(0.5);
        pointer(area, "pointermove", 7, 0, 400); // clamped to the rim, straight down
        expect(stick.value.x).toBeCloseTo(0);
        expect(stick.value.y).toBeCloseTo(1);

        pointer(area, "pointerdown", 8, 0, 0);
        pointer(area, "pointermove", 8, -40, 0); // a second finger does not steer
        expect(stick.value.y).toBeCloseTo(1);
        pointer(area, "pointerup", 7);
        pointer(area, "pointerup", 8);
        expect(stick.value).toEqual({ x: 0, y: 0 });
        expect(game.input.virtual.isDown("move")).toBe(false);
        game.end();
    });
});
