import { describe, expect, it } from "vitest";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioKeyboard } from "../../src/input/BrioKeyboard";
import { BrioMouse } from "../../src/input/BrioMouse";
import { BrioTouch } from "../../src/input/BrioTouch";
import { fake } from "../helpers/fake";

const makeKeyboard = (): BrioKeyboard => new BrioKeyboard(new Map(), new Map(), new BrioConsole());

describe("Input controllers: detach() is the counterpart of attach()", () => {
    it("detaches the keyboard listeners, idempotently, and attach() restores them", () => {
        const kb = makeKeyboard();
        expect(kb.isAttached).toBe(true);
        kb.detach();
        kb.detach();
        expect(kb.isAttached).toBe(false);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "q" }));
        expect(kb.isDown("q")).toBe(false);

        kb.attach();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "q" }));
        expect(kb.isDown("q")).toBe(true);
        window.dispatchEvent(new KeyboardEvent("keyup", { key: "q" }));
        kb.detach();
    });

    it("detaches the mouse listeners and rejects a pending pointer lock request", async () => {
        const canvas = document.createElement("canvas");
        fake<{ requestPointerLock: () => void }>(canvas).requestPointerLock = () => {};
        const mouse = new BrioMouse(canvas);
        const pending = mouse.requestPointerLock();
        mouse.detach();
        await expect(pending).rejects.toThrow("detached");
        expect(mouse.isAttached).toBe(false);
        canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
        expect(mouse.isDown("left")).toBe(false);
    });

    it("detaches the touch listeners", () => {
        const canvas = document.createElement("canvas");
        const touch = new BrioTouch(canvas);
        touch.detach();
        expect(touch.isAttached).toBe(false);
    });

    it("keeps removeListener() as a deprecated alias of detach()", () => {
        const kb = makeKeyboard();
        const canvas = document.createElement("canvas");
        const mouse = new BrioMouse(canvas);
        const touch = new BrioTouch(canvas);
        kb.removeListener();
        mouse.removeListener();
        touch.removeListener();
        expect(kb.isAttached).toBe(false);
        expect(mouse.isAttached).toBe(false);
        expect(touch.isAttached).toBe(false);
    });
});
