import { describe, it, expect } from "vitest";
import { BrioTimer } from "../../src/core/BrioTimer";
import { BrioTween, type BrioTweenEase } from "../../src/animation/BrioTween";
import { invalid } from "../helpers/fake";
import { BrioEasing } from "../../src/animation/BrioEasing";
import { BrioVec3 } from "../../src/math/vec3";

// Steps of 1/64 s add up exactly in binary, so step boundaries in the tests are not off by rounding
function run(timer: BrioTimer, seconds: number, step = 1 / 64): void {
    for (let t = 0; t < seconds - 1e-9; t += step) timer.update(step);
}

describe("BrioEasing", () => {
    it("starts at 0 and ends at 1 for every curve", () => {
        for (const [name, ease] of Object.entries(BrioEasing)) {
            // Penner's expo curves are off by 0.001 at their asymptotic end; tweens set the end value exactly
            const digits = name.startsWith("expo") ? 2 : 6;
            expect(ease(0), name).toBeCloseTo(0, digits);
            expect(ease(1), name).toBeCloseTo(1, digits);
        }
    });

    it("matches Penner's values at the midpoint", () => {
        expect(BrioEasing.quadIn(0.5)).toBeCloseTo(0.25);
        expect(BrioEasing.quadOut(0.5)).toBeCloseTo(0.75);
        expect(BrioEasing.cubicOut(0.5)).toBeCloseTo(0.875);
        expect(BrioEasing.quartInOut(0.5)).toBeCloseTo(0.5);
        expect(BrioEasing.sineInOut(0.25)).toBeCloseTo((1 - Math.cos(Math.PI / 4)) / 2);
        expect(BrioEasing.bounceOut(0.5)).toBeCloseTo(0.765625);
        expect(BrioEasing.backIn(0.5)).toBeLessThan(0);
        expect(BrioEasing.elasticOut(0.15)).toBeGreaterThan(1);
    });
});

describe("BrioTween", () => {
    it("animates numeric properties and vectors to exact end values", () => {
        const timer = new BrioTimer();
        const position = new BrioVec3(0, 0, 0);
        const state = { opacity: 1 };
        let done = 0;
        new BrioTween(timer)
            .to(position, { x: 10, y: -4 }, 0.5, "quadOut")
            .and(state, { opacity: 0 }, 0.25)
            .onComplete(() => done++)
            .start();

        run(timer, 0.25);
        expect(state.opacity).toBe(0);
        expect(position.x).toBeGreaterThan(5);
        run(timer, 0.3);
        expect(position.x).toBe(10);
        expect(position.y).toBe(-4);
        expect(done).toBe(1);
    });

    it("chains steps from the values the previous step left", () => {
        const timer = new BrioTimer();
        const box = { x: 0 };
        const calls: number[] = [];
        const tween = new BrioTween(timer)
            .to(box, { x: 10 }, 0.25)
            .call(() => calls.push(box.x))
            .wait(0.125)
            .to(box, { x: 0 }, 0.25)
            .start();
        run(timer, 0.25);
        expect(calls).toEqual([10]);
        run(timer, 0.125);
        expect(box.x).toBe(10);
        run(timer, 0.125);
        expect(box.x).toBeCloseTo(5, 5);
        run(timer, 0.125);
        expect(box.x).toBe(0);
        expect(tween.isFinished).toBe(true);
    });

    it("holds while paused, on its own or with the timer, and stops on cancel", () => {
        const timer = new BrioTimer();
        const box = { x: 0 };
        const tween = new BrioTween(timer).to(box, { x: 1 }, 1).start();
        run(timer, 0.5);
        const half = box.x;
        tween.pause();
        run(timer, 0.5);
        expect(box.x).toBe(half);
        expect(tween.isPlaying).toBe(false);
        tween.resume();
        timer.pause();
        run(timer, 0.5);
        expect(box.x).toBe(half);
        timer.resume();
        run(timer, 0.25);
        tween.cancel();
        const frozen = box.x;
        run(timer, 1);
        expect(box.x).toBe(frozen);
        expect(tween.isFinished).toBe(false);
    });

    it("rejects properties that are not numbers and unknown easing names", () => {
        const timer = new BrioTimer();
        expect(() => new BrioTween(timer).to({ name: "a" }, { name: 1 }, 1).start()).toThrow(
            /not a number/,
        );
        expect(() =>
            new BrioTween(timer).to({ x: 0 }, { x: 1 }, 1, invalid<BrioTweenEase>("wobble")),
        ).toThrow(/unknown easing/);
    });
});
