import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { must } from "../tests/helpers/fake";

// DOM roots in a real browser (U-03): a root covers the canvas exactly, so a point at logical (x, y) inside the root
// is drawn over the canvas pixel of the same logical point, at device pixel ratios 1 and 2 and in "fit" mode. Pointer
// and keyboard input aimed at the root's controls does not reach the game.

interface Layout {
    canvas: { left: number; top: number; width: number; height: number };
    root: { left: number; top: number; width: number; height: number };
    marker: { left: number; top: number };
    pixelRatio: number;
}

async function mountRoot(page: Page, fit: boolean): Promise<Layout> {
    await page.goto("/e2e/pages/blank.html");
    return page.evaluate(async (fit) => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const container = window.__must(
            document.getElementById("game"),
            'document.getElementById("game")',
        );
        container.style.cssText =
            "display:grid;place-items:center;width:100vw;height:100vh;margin:0";
        document.body.style.margin = "0";
        const game = new B.BrioGame({ width: 320, height: 180, container, pauseWhenHidden: false });
        await game.ready();
        if (fit) game.useFullScreen("fit");
        const root = game.ui.mount("hud");
        root.element.innerHTML = `<i id="marker" style="position:absolute;left:100px;top:50px;width:1px;height:1px"></i>`;
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const rect = (el: Element) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, width: r.width, height: r.height };
        };
        const marker = rect(
            window.__must(document.getElementById("marker"), 'document.getElementById("marker")'),
        );
        window.brioGame = game;
        return {
            canvas: rect(game.canvas),
            root: rect(root.element),
            marker: { left: marker.left, top: marker.top },
            pixelRatio: game.pixelRatio,
        };
    }, fit);
}

function expectOverCanvas(layout: Layout): void {
    const { canvas, root, marker } = layout;
    for (const key of ["left", "top", "width", "height"] as const) {
        expect(root[key]).toBeCloseTo(canvas[key], 1);
    }
    // Logical (100, 50) inside the root lands on logical (100, 50) of the canvas
    const scale = canvas.width / 320;
    expect(marker.left).toBeCloseTo(canvas.left + 100 * scale, 1);
    expect(marker.top).toBeCloseTo(canvas.top + 50 * scale, 1);
}

test.describe("at device pixel ratio 1", () => {
    test.use({ deviceScaleFactor: 1, viewport: { width: 1000, height: 700 } });

    test("the root covers the canvas, unscaled and in fit mode", async ({ page }) => {
        const plain = await mountRoot(page, false);
        expect(plain.canvas.width).toBe(320);
        expectOverCanvas(plain);

        const fit = await mountRoot(page, true);
        expect(fit.canvas.width).toBeCloseTo(1000, 0);
        expectOverCanvas(fit);
    });
});

test.describe("at device pixel ratio 2", () => {
    test.use({ deviceScaleFactor: 2, viewport: { width: 900, height: 600 } });

    test("the root covers the canvas, unscaled and in fit mode", async ({ page }) => {
        const plain = await mountRoot(page, false);
        expect(plain.pixelRatio).toBe(2);
        expectOverCanvas(plain);
        const fit = await mountRoot(page, true);
        expectOverCanvas(fit);

        // The window grows: the root follows the canvas
        await page.setViewportSize({ width: 600, height: 600 });
        const after = await page.evaluate(async () => {
            await new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            const c = window.__game().canvas.getBoundingClientRect();
            const r = window
                .__must(
                    document.querySelector("[data-brio-ui=hud]"),
                    'document.querySelector("[data-brio-ui=hud]")',
                )
                .getBoundingClientRect();
            return { c: [c.left, c.top, c.width], r: [r.left, r.top, r.width] };
        });
        expect(after.c[2]).toBeCloseTo(600, 0);
        for (let i = 0; i < 3; i++) expect(after.r[i]).toBeCloseTo(after.c[i], 1);
    });
});

test("a click on a DOM button and typing in a field do not reach the game", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const container = window.__must(
            document.getElementById("game"),
            'document.getElementById("game")',
        );
        const game = new B.BrioGame({ width: 320, height: 180, container, pauseWhenHidden: false });
        game.useKeyboard();
        game.useMouse();
        await game.ready();
        game.input.bind("right", "d");
        const log: string[] = [];
        game.ui.onRequest("pause", () => log.push("pause request"));
        const menu = game.ui.mount("menu");
        menu.element.innerHTML = `<button id="pause" style="position:absolute;left:10px;top:10px;width:80px;height:30px">Pause</button>
            <input id="name" style="position:absolute;left:10px;top:60px;width:120px">`;
        window
            .__must(menu.element.querySelector("#pause"), 'menu.element .querySelector("#pause")')
            .addEventListener("click", () => game.ui.send("pause"));
        window.brioGame = game;
        window.uiLog = log;
        window.probe = () => {
            const state = {
                gameClick: game.mouse.isDown("left") || game.mouse.isPressed("left"),
                right: game.input.isDown("right"),
            };
            game.step(1 / 60);
            return state;
        };
    });

    const box = must(await page.locator("canvas").boundingBox());
    // A click on the canvas outside the controls reaches the game
    await page.mouse.move(box.x + 250, box.y + 150);
    await page.mouse.down();
    expect(await page.evaluate(() => window.__must(window.probe, "window.probe")())).toMatchObject({
        gameClick: true,
    });
    await page.mouse.up();
    await page.evaluate(() => window.__must(window.probe, "window.probe")());

    // A click on the DOM button runs its handler (a request) and never reaches the game
    await page.mouse.move(box.x + 40, box.y + 20);
    await page.mouse.down();
    expect(await page.evaluate(() => window.__must(window.probe, "window.probe")())).toMatchObject({
        gameClick: false,
    });
    await page.mouse.up();
    await page.evaluate(() => window.__must(window.probe, "window.probe")());
    expect(await page.evaluate(() => window.__must(window.uiLog, "window.uiLog"))).toEqual([
        "pause request",
    ]);

    // Typing "d" in the field fills it without pressing the game's "right" action
    await page.locator("#name").click();
    await page.keyboard.down("d");
    expect(await page.evaluate(() => window.__must(window.probe, "window.probe")())).toMatchObject({
        right: false,
    });
    await page.keyboard.up("d");
    expect(await page.locator("#name").inputValue()).toBe("d");

    // Outside the field the same key moves the player
    await page.locator("#name").blur();
    await page.keyboard.down("d");
    expect(await page.evaluate(() => window.__must(window.probe, "window.probe")())).toMatchObject({
        right: true,
    });
    await page.keyboard.up("d");
});

test("focus navigation moves to the nearest control in the pressed direction", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const visited = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const game = new B.BrioGame({
            width: 320,
            height: 180,
            container: window.__must(
                document.getElementById("game"),
                'document.getElementById("game")',
            ),
            pauseWhenHidden: false,
        });
        game.useKeyboard();
        await game.ready();
        const keys: [string, "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight"][] = [
            ["ui_up", "ArrowUp"],
            ["ui_down", "ArrowDown"],
            ["ui_left", "ArrowLeft"],
            ["ui_right", "ArrowRight"],
        ];
        for (const [action, key] of keys) {
            game.input.bind(action, key);
        }
        game.ui.focusNavigation = {
            up: "ui_up",
            down: "ui_down",
            left: "ui_left",
            right: "ui_right",
        };
        const menu = game.ui.mount("menu");
        const at = (id: string, x: number, y: number) =>
            `<button id="${id}" style="position:absolute;left:${x}px;top:${y}px;width:60px;height:30px">${id}</button>`;
        // a b
        // c   d (d slightly lower: right of c is d, not b)
        menu.element.innerHTML =
            at("a", 10, 10) + at("b", 100, 10) + at("c", 10, 80) + at("d", 120, 90);
        const press = (key: string) => {
            window.dispatchEvent(new KeyboardEvent("keydown", { key }));
            game.step(1 / 60);
            window.dispatchEvent(new KeyboardEvent("keyup", { key }));
            game.step(1 / 60);
            return document.activeElement?.id ?? "";
        };
        return ["ArrowDown", "ArrowRight", "ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].map(
            press,
        );
    });
    // first press focuses the first control; then a -> b, b -> d (below), d stays (nothing right), d -> b, b -> a
    expect(visited).toEqual(["a", "b", "d", "d", "b", "a"]);
});
