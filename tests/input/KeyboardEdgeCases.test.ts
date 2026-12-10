import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioKeyboard, isEditableTarget } from "../../src/input/BrioKeyboard";
import { keyDown, keyUp, makeKeyboard } from "./inputTestUtils";

/** Appends `element` to the page and dispatches a bubbling key event from it. */
function keyFrom(element: HTMLElement, type: "keydown" | "keyup", key: string): KeyboardEvent {
    if (!element.isConnected) document.body.appendChild(element);
    const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event;
}

function input(type: string): HTMLInputElement {
    const el = document.createElement("input");
    el.type = type;
    return el;
}

describe("isEditableTarget", () => {
    it("is true for elements that take typed text", () => {
        for (const type of ["text", "search", "email", "password", "number"]) {
            expect(isEditableTarget(input(type))).toBe(true);
        }
        expect(isEditableTarget(document.createElement("textarea"))).toBe(true);
        expect(isEditableTarget(document.createElement("select"))).toBe(true);
    });

    it("is false for buttons, toggles, other elements and non-elements", () => {
        for (const type of ["button", "checkbox", "radio", "range", "submit", "color", "file"]) {
            expect(isEditableTarget(input(type))).toBe(false);
        }
        expect(isEditableTarget(document.createElement("div"))).toBe(false);
        expect(isEditableTarget(document.createElement("canvas"))).toBe(false);
        expect(isEditableTarget(null)).toBe(false);
        expect(isEditableTarget(window)).toBe(false);
    });
});

describe("BrioKeyboard edge cases", () => {
    let keyboard: BrioKeyboard | undefined;

    afterEach(() => {
        keyboard?.releaseAll();
        keyboard?.removeListener();
        keyboard = undefined;
        document.body.innerHTML = "";
    });

    it("ignores presses typed into a text field but lets a key held before focus be released", () => {
        keyboard = makeKeyboard();
        const field = input("text");
        keyFrom(field, "keydown", "a");
        expect(keyboard.isDown("a")).toBe(false);
        expect(keyboard.isPressed("a")).toBe(false);

        keyDown("ArrowLeft");
        keyboard.endFrame();
        // The player focuses the field while still holding the key, then releases it there
        keyFrom(field, "keyup", "ArrowLeft");
        expect(keyboard.isDown("ArrowLeft")).toBe(false);
        expect(keyboard.isUp("ArrowLeft")).toBe(true);
    });

    it("still reads keys pressed while a checkbox or button has focus", () => {
        keyboard = makeKeyboard();
        keyFrom(input("checkbox"), "keydown", " ");
        expect(keyboard.isDown(" ")).toBe(true);
    });

    it("prevents the browser default only for keys in preventDefaultKeys", () => {
        keyboard = makeKeyboard();
        const target = document.createElement("div");
        expect(keyFrom(target, "keydown", "ArrowDown").defaultPrevented).toBe(true);
        expect(keyFrom(target, "keyup", "ArrowDown").defaultPrevented).toBe(true);
        expect(keyFrom(target, "keydown", "a").defaultPrevented).toBe(false);

        keyboard.preventDefaultKeys.delete("ArrowDown");
        expect(keyFrom(target, "keydown", "ArrowDown").defaultPrevented).toBe(false);
        // Text fields keep their own behavior even for game keys
        expect(keyFrom(input("text"), "keydown", "Tab").defaultPrevented).toBe(false);
    });

    it("reports no release for a keyup that had no keydown", () => {
        keyboard = makeKeyboard();
        keyUp("q");
        expect(keyboard.isUp("q")).toBe(false);
        keyboard.endFrame();
        expect(keyboard.isUp("q")).toBe(false);
        expect(keyboard.isDown("q")).toBe(false);
    });

    it("releases the other letter case when Shift changes the key between down and up", () => {
        keyboard = makeKeyboard();
        keyDown("w");
        keyboard.endFrame();
        keyUp("W");
        expect(keyboard.isDown("w")).toBe(false);
        expect(keyboard.isUp("w")).toBe(true);
    });

    it("runs custom actions on every keydown, OS repeats included, but latches one press", () => {
        keyboard = makeKeyboard();
        const action = vi.fn();
        keyboard.customActions.set("Enter", action);
        keyDown("Enter");
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true }));
        expect(action).toHaveBeenCalledTimes(2);
        expect([...keyboard.pressedKeys]).toEqual(["Enter"]);
    });

    it("ignores DOM events once detached, while inject() still applies events", () => {
        keyboard = makeKeyboard();
        keyboard.removeListener();
        expect(keyboard.isAttached).toBe(false);
        keyDown("x");
        expect(keyboard.isDown("x")).toBe(false);

        keyboard.inject({ device: "keyboard", type: "down", key: "x" });
        expect(keyboard.isDown("x")).toBe(true);
        expect(keyboard.isPressed("x")).toBe(true);
        keyboard.inject({ device: "keyboard", type: "up", key: "x" });
        expect(keyboard.isDown("x")).toBe(false);

        // Attaching twice does not register the listeners twice
        keyboard.attach();
        keyboard.attach();
        const action = vi.fn();
        keyboard.customActions.set("y", action);
        keyDown("y");
        expect(keyboard.isDown("y")).toBe(true);
        expect(action).toHaveBeenCalledTimes(1);
    });
});
