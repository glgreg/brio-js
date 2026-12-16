import { expect, test } from "./fixtures";
import { must } from "../tests/helpers/fake";

// The visual novel example (U-05): lines reveal over game time, a choice sets a flag through the published
// dialogue requests, and a save made in the middle of a line restores that line, its reveal and the flags after a
// reload.

const PAGE = "/examples/2d-visual-novel/";

test("plays a branch, saves in the middle of a line and restores it after a reload", async ({
    page,
}) => {
    await page.goto(PAGE);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    const text = page.locator(".vn-text");
    const speaker = page.locator(".vn-speaker");

    const revealDone = () =>
        page.waitForFunction(
            () => window.__must(window.brioReveal, "window.brioReveal").isFinished,
        );
    /** Waits for the line to be shown whole, then moves on. */
    const next = async () => {
        await revealDone();
        await page.keyboard.press(" ");
    };

    // The first line reveals by itself; Space while it reveals shows it whole
    await expect(speaker).toHaveText("Keeper");
    await page.waitForFunction(() => {
        const reveal = window.__must(window.brioReveal, "window.brioReveal");
        return reveal.visibleCount > 0 && !reveal.isFinished;
    });
    await page.keyboard.press(" ");
    await expect(text).toHaveText(
        "The storm came early tonight. It always does when the lamp is low.",
    );
    await next();
    await expect(speaker).toHaveText("Traveler");
    await revealDone();
    await expect(text).toHaveText("Is there room by the fire? My boat is gone. Just... gone.");
    await next();
    await expect(speaker).toHaveText("Keeper");
    await revealDone();
    await expect(text).toHaveText(/last can is at the top of the tower\.$/);
    await next();

    const choices = page.locator(".vn-choices button");
    await expect(choices).toHaveText(["Carry the oil up the tower", "Rest by the fire"]);
    await choices.first().click();
    await expect(speaker).toHaveText("Traveler");
    const full = "Then let me carry it. I owe the sea a favour.";
    // Save while the line is still revealing
    await page.waitForFunction(() => {
        const reveal = window.__must(window.brioReveal, "window.brioReveal");
        return reveal.visibleCount >= 5;
    });
    await page.keyboard.press("s");
    // Keys are read by the next frame
    await page.waitForFunction(
        () => localStorage.getItem("brio:brio-example-visual-novel-save") !== null,
    );
    const saved = await page.evaluate(() => {
        const raw = window.__must(
            localStorage.getItem("brio:brio-example-visual-novel-save"),
            "the visual novel save",
        );
        const value: unknown = JSON.parse(raw);
        return value;
    });
    expect(saved).toMatchObject({
        dialogue: { status: "line", node: "help", line: 0 },
        flags: { helped: true },
    });
    const elapsed =
        typeof saved === "object" && saved !== null && "elapsed" in saved ? saved.elapsed : -1;
    expect(elapsed).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(1);

    await page.reload();
    await expect(speaker).toHaveText("Keeper");
    await page.keyboard.press("o");
    await expect(speaker).toHaveText("Traveler");
    // Restored mid-line: a prefix of the line that keeps revealing
    const restored = await text.textContent();
    expect(full.startsWith(must(restored))).toBe(true);
    await expect(text).toHaveText(full);

    await next();
    await expect(speaker).toHaveText("Keeper");
    await revealDone();
    await expect(text).toHaveText(/ninth step/);
    await next();
    // The flag restored with the save picks the dawn line
    await expect(text).toHaveText("The light held all night. Two boats came home by it.");
    await expect(page.locator(".vn-text span[style*='color']")).toHaveText("Two");

    // The backlog lists the lines read since the save
    await page.keyboard.press("l");
    await expect(page.locator(".vn-log")).toContainText("Traveler: Then let me carry it.");
});
