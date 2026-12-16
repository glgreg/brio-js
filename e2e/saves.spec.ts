import { expect, test } from "./fixtures";

// Saves (C-05) in a real browser: a save written to the page's storage restores the same frame after a reload,
// with objects matched by name, a destroyed object kept away and a spawned one recreated.

/** Builds the same small game on every page load and exposes it as `window.brioGame`. */
async function buildGame(page: import("@playwright/test").Page): Promise<void> {
    await page.evaluate(async () => {
        const { BrioGame, BrioObject2D, BrioSprite, BrioStorage } = (await import(
            "/dist/index.js" as string
        )) as typeof import("../src/index");
        const pixel = (color: string): string => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 16;
            const ctx = window.__must(canvas.getContext("2d"), 'canvas.getContext("2d")');
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 16, 8);
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 8, 16, 8);
            return canvas.toDataURL();
        };
        const container = document.createElement("div");
        document.body.appendChild(container);
        const game = new BrioGame({ width: 160, height: 120, container, dimension: "2d" });
        game.saves.configure({ storage: BrioStorage.namespace("e2e_saves") });
        game.preload(() => [
            new BrioSprite("spr_red", pixel("#e11d48")),
            new BrioSprite("spr_blue", pixel("#2563eb")),
        ]).load(() => [
            new BrioObject2D("obj_a", "spr_red"),
            new BrioObject2D("obj_b", "spr_blue"),
            new BrioObject2D("obj_c", "spr_red"),
        ]);
        await game.ready();
        game.pause();
        window.brioGame = game;
    });
}

/** Renders one frame and returns the canvas pixels as a PNG. */
async function frame(page: import("@playwright/test").Page): Promise<Buffer> {
    await page.evaluate(() => window.brioGame?.renderFrame());
    return page.locator("canvas").screenshot();
}

test("a save restores the same frame after a page reload", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    await buildGame(page);
    const initial = await frame(page);

    await page.evaluate(async () => {
        const { BrioObject2D } = (await import(
            "/dist/index.js" as string
        )) as typeof import("../src/index");
        const game = window.brioGame;
        if (!game) throw new Error("The page has no game.");
        const object = (name: string) => {
            const found = game.gameObjects.get(name);
            if (!found) throw new Error(`The game has no '${name}'.`);
            return found;
        };
        const a = object("obj_a");
        a.transform.position.x = 40;
        a.transform.position.y = 30;
        a.transform.flip = { x: true, y: false };
        object("obj_b").transform.position.x = 100;
        game.destroy(object("obj_c"));
        const spawned = game.addObject(new BrioObject2D("obj_spawned", "spr_blue"));
        spawned.transform.position.y = 80;
        await game.saves.save("slot1", { label: "e2e" });
    });
    const saved = await frame(page);
    expect(saved.equals(initial)).toBe(false);

    await page.reload();
    await buildGame(page);
    expect((await frame(page)).equals(initial)).toBe(true);

    const warnings = await page.evaluate(async () => {
        const game = window.brioGame;
        if (!game) throw new Error("The page has no game.");
        const loaded = await game.saves.load("slot1");
        if (!loaded) throw new Error("slot1 did not load.");
        const slots = await game.saves.list();
        await game.saves.delete("slot1");
        return { warnings: loaded.warnings, slots: slots.map((s: { label: string }) => s.label) };
    });
    expect(warnings).toEqual({
        warnings: ["Object 'obj_spawned' no longer exists; recreated as a plain BrioObject2D."],
        slots: ["e2e"],
    });
    expect((await frame(page)).equals(saved)).toBe(true);
});
