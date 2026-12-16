import { expect, test } from "./fixtures";

// On-screen controls in a real browser (U-06): two fingers at once, one on a virtual stick and one on a virtual
// button, drive an axis and an action of the input map. Touches are sent through the DevTools protocol, so Chromium
// produces the same touch and pointer events a phone does.

test.use({ hasTouch: true, viewport: { width: 800, height: 600 } });

test("two simultaneous touches drive a stick and a button", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const layout = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        document.body.style.margin = "0";
        const game = new B.BrioGame({
            width: 400,
            height: 300,
            container: window.__must(
                document.getElementById("game"),
                'document.getElementById("game")',
            ),
            pauseWhenHidden: false,
        });
        await game.ready();
        game.useFullScreen("fit"); // 800 x 600 viewport: two client pixels per logical pixel
        game.input.bind("left", "ArrowLeft", {
            device: "virtual",
            control: "move",
            axis: 0,
            direction: -1,
        });
        game.input.bind("right", "ArrowRight", {
            device: "virtual",
            control: "move",
            axis: 0,
            direction: 1,
        });
        game.input.bind("jump", " ", { device: "virtual", control: "jump" });
        const root = game.ui.mount("controls");
        new B.BrioVirtualStick(game.input.virtual, root, {
            control: "move",
            x: 80,
            y: 220,
            radius: 50,
            deadzone: 0,
        });
        new B.BrioVirtualButton(game.input.virtual, root, {
            control: "jump",
            x: 340,
            y: 220,
            radius: 30,
        });
        window.probe = () => {
            const state = {
                axis: game.input.axis("left", "right"),
                jumpDown: game.input.isDown("jump"),
                jumpPressed: game.input.isPressed("jump"),
            };
            game.step(1 / 60);
            return state;
        };
        const center = (selector: string) => {
            const r = window
                .__must(document.querySelector(selector), "document.querySelector(selector)")
                .getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        };
        return {
            stick: center("[data-brio-control=move]"),
            button: center("[data-brio-control=jump]"),
        };
    });

    // The controls are shown on a touch device by default, at their logical places scaled by two
    expect(layout.stick.x).toBeCloseTo(160, 0);
    expect(layout.button.x).toBeCloseTo(680, 0);

    const cdp = await page.context().newCDPSession(page);
    const touch = (
        type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
        points: { x: number; y: number; id: number }[],
    ) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
    const stick = { ...layout.stick, id: 1 };
    const button = { ...layout.button, id: 2 };
    const probe = () => page.evaluate(() => window.__must(window.probe, "window.probe")());

    await touch("touchStart", [stick]);
    expect(await probe()).toMatchObject({ axis: 0, jumpDown: false });

    // Second finger on the button while the first pushes the stick right by 30 logical pixels (60 client pixels)
    await touch("touchStart", [stick, button]);
    await touch("touchMove", [{ ...stick, x: stick.x + 60 }, button]);
    const both = await probe();
    expect(both.jumpDown).toBe(true);
    expect(both.jumpPressed).toBe(true);
    expect(both.axis).toBeCloseTo(0.6, 1);

    // Lift the button finger (a touchEnd names the points it releases); the stick stays pushed
    await touch("touchEnd", [button]);
    const stickOnly = await probe();
    expect(stickOnly.jumpDown).toBe(false);
    expect(stickOnly.axis).toBeCloseTo(0.6, 1);

    await touch("touchEnd", []);
    expect(await probe()).toMatchObject({ axis: 0, jumpDown: false });
});
