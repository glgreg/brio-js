import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioUI } from "../../src/ui/BrioUI";
import { isEditableTarget } from "../../src/input/BrioKeyboard";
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

async function makeGame() {
    const game = new BrioGame({ width: 320, height: 180, container });
    await game.ready();
    return game;
}

function key(target: EventTarget, type: "keydown" | "keyup", k: string): void {
    target.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));
}

describe("game.ui.mount", () => {
    it("creates a root over the canvas, one CSS pixel per logical pixel", async () => {
        const game = await makeGame();
        const hud = game.ui.mount("hud", { order: 10 });
        const el = hud.element;
        expect(el.parentElement).toBe(container);
        expect(el.getAttribute("data-brio-ui")).toBe("hud");
        expect(container.style.position).toBe("relative");
        expect(el.style).toMatchObject({
            position: "absolute",
            pointerEvents: "none",
            zIndex: "10",
            width: "320px",
            height: "180px",
            transform: "",
        });
        expect(document.querySelectorAll("#brio-ui-reset")).toHaveLength(1);
        expect(game.ui.getRoot("hud")).toBe(hud);
        expect(() => game.ui.mount("hud")).toThrow(/already mounted/);

        // "fit" scales the canvas, and the root with it; a resize changes the root's logical size
        game.useFullScreen("fit");
        const scale = Math.min(window.innerWidth / 320, window.innerHeight / 180);
        expect(el.style.transform).toBe(`scale(${scale})`);
        game.resize(400, 300);
        expect(el.style.width).toBe("400px");
        expect(el.style.height).toBe("300px");

        hud.order = 3;
        expect(el.style.zIndex).toBe("3");
        hud.visible = false;
        expect(el.style.display).toBe("none");
        hud.visible = true;
        expect(el.style.display).toBe("");

        game.end();
        expect(el.isConnected).toBe(false);
        expect(hud.isRemoved).toBe(true);
        expect(game.ui.roots).toEqual([]);
    });

    it("adopts an element and keeps a container that is already positioned", async () => {
        container.style.position = "absolute";
        const game = await makeGame();
        const menu = document.createElement("nav");
        menu.id = "main-menu";
        document.body.appendChild(menu);
        const root = game.ui.mount(menu);
        expect(root.name).toBe("main-menu");
        expect(root.element).toBe(menu);
        expect(menu.parentElement).toBe(container);
        expect(container.style.position).toBe("absolute");
        expect(game.ui.mount(document.createElement("div"), { name: "named" }).name).toBe("named");
        expect(game.ui.mount(document.createElement("div")).name).toBe("root1");
        root.remove();
        expect(game.ui.getRoot("main-menu")).toBeUndefined();
        game.end();
    });

    it("shows a scene's root only while the scene is active and removes it with the scene", async () => {
        const game = await makeGame();
        const title = new BrioScene("title");
        const level = new BrioScene("level");
        game.addScene(title);
        game.addScene(level);
        const menu = game.ui.mount("menu", { scene: title });
        const hud = game.ui.mount("hud", { scene: level });
        const always = game.ui.mount("always");
        expect(menu.element.style.display).toBe("");
        expect(hud.element.style.display).toBe("none");

        game.setScene("level");
        await game.ready();
        expect(menu.element.style.display).toBe("none");
        expect(hud.element.style.display).toBe("");
        expect(always.element.style.display).toBe("");

        game.removeScene("title");
        expect(menu.isRemoved).toBe(true);
        expect(game.ui.roots.map((r) => r.name)).toEqual(["hud", "always"]);
        game.end();
    });

    it("marks roots while paused and throws without a canvas", () => {
        const ui = new BrioUI({ activeScene: () => undefined, recordRequest: () => {} });
        expect(() => ui.mount("hud")).toThrow(/need a document/);
        const canvas = document.createElement("canvas");
        container.appendChild(canvas);
        ui.attachView({
            container,
            canvas,
            width: () => 100,
            height: () => 50,
            displayScale: () => 1,
            isPressed: () => false,
        });
        const hud = ui.mount("hud");
        ui.idle = true;
        expect(hud.element.hasAttribute("data-brio-paused")).toBe(true);
        expect(ui.mount("late").element.hasAttribute("data-brio-paused")).toBe(true);
        ui.idle = false;
        expect(hud.element.hasAttribute("data-brio-paused")).toBe(false);
    });
});

describe("input arbitration", () => {
    it("ignores key presses into text fields but still applies releases", async () => {
        const game = await makeGame();
        game.useKeyboard();
        const hud = game.ui.mount("hud");
        hud.element.innerHTML = `<input id="name"><input id="check" type="checkbox"><textarea></textarea>`;
        const field = must(hud.element.querySelector<HTMLInputElement>("#name"));
        const check = must(hud.element.querySelector<HTMLInputElement>("#check"));
        expect(isEditableTarget(field)).toBe(true);
        expect(isEditableTarget(hud.element.querySelector("textarea"))).toBe(true);
        expect(isEditableTarget(check)).toBe(false);
        expect(isEditableTarget(window)).toBe(false);

        key(field, "keydown", "d");
        expect(game.keyboard.isDown("d")).toBe(false);
        key(check, "keydown", "d");
        expect(game.keyboard.isDown("d")).toBe(true);

        // A key held before the field took focus is released by a keyup typed into the field
        key(field, "keyup", "d");
        expect(game.keyboard.isDown("d")).toBe(false);
        game.end();
    });

    it("moves focus into the roots and clicks the focused element with focus navigation", async () => {
        const game = await makeGame();
        game.useKeyboard();
        game.input.bind("ui_down", "ArrowDown");
        game.input.bind("ui_accept", "Enter");
        game.ui.focusNavigation = { down: "ui_down", accept: "ui_accept" };
        const menu = game.ui.mount("menu");
        menu.element.innerHTML = `<button id="a" disabled>A</button><button id="b">B</button>`;
        const b = must(menu.element.querySelector<HTMLButtonElement>("#b"));
        const clicked = vi.fn();
        b.addEventListener("click", clicked);

        key(window, "keydown", "ArrowDown");
        game.step(1 / 60);
        key(window, "keyup", "ArrowDown");
        expect(document.activeElement).toBe(b); // the disabled button is skipped

        key(window, "keydown", "Enter");
        game.step(1 / 60);
        expect(clicked).toHaveBeenCalledTimes(1);
        game.end();
    });
});
