import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioAnimation } from "../../src/assets/BrioAnimation";
import { BrioSpriteAnimator } from "../../src/animation/BrioSpriteAnimator";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioGame } from "../../src/game/BrioGame";
import { createRecordingContext } from "../helpers/recordingContext";

const FRAME = 1 / 8;

function walk(
    options: Partial<ConstructorParameters<typeof BrioAnimation>[0]> = {},
): BrioAnimation {
    return new BrioAnimation({
        name: "walk",
        frames: ["w0", "w1", "w2", "w3"],
        fps: 8,
        ...options,
    });
}

describe("BrioSpriteAnimator (T-06, D-13)", () => {
    it("lets two objects play one clip independently", () => {
        const clip = walk();
        const a = new BrioObject2D("a");
        const b = new BrioObject2D("b");
        const animA = new BrioSpriteAnimator(a).play(clip);
        const animB = new BrioSpriteAnimator(b);

        animA.update(FRAME * 2);
        expect(a.sprite).toBe("w2");
        animB.play(clip);
        expect(b.sprite).toBe("w0");
        animB.update(FRAME);
        animA.update(FRAME);
        expect(a.sprite).toBe("w3");
        expect(b.sprite).toBe("w1");
        expect(clip.currentIndex).toBe(0);
    });

    it("stops a one-shot clip on its last frame and reports completion once", () => {
        const obj = new BrioObject2D("o");
        const animator = new BrioSpriteAnimator(obj).play(walk({ loop: false }));
        const completed = vi.fn();
        animator.onComplete = completed;
        animator.update(FRAME * 10);
        expect(obj.sprite).toBe("w3");
        expect(animator.isPlaying).toBe(false);
        animator.update(FRAME);
        expect(completed).toHaveBeenCalledTimes(1);
    });

    it("keeps playing when play() repeats the same clip, restarts on request, and honors speed and pause", () => {
        const obj = new BrioObject2D("o");
        const clip = walk();
        const animator = new BrioSpriteAnimator(obj).play(clip);
        animator.update(FRAME);
        animator.play(clip);
        expect(animator.currentIndex).toBe(1);
        animator.play(clip, { restart: true });
        expect(animator.currentIndex).toBe(0);

        animator.speed = 2;
        animator.update(FRAME);
        expect(obj.sprite).toBe("w2");
        animator.pause();
        animator.update(FRAME * 3);
        expect(obj.sprite).toBe("w2");
        animator.resume();
        animator.stop();
        expect(obj.sprite).toBe("w0");
        expect(animator.isPlaying).toBe(false);
    });

    it("ping-pongs like the clip does on its own", () => {
        const obj = new BrioObject2D("o");
        const animator = new BrioSpriteAnimator(obj).play(walk({ pingPong: true }));
        const seen: string[] = [];
        for (let i = 0; i < 7; i++) {
            animator.update(FRAME);
            seen.push(obj.sprite);
        }
        expect(seen).toEqual(["w1", "w2", "w3", "w2", "w1", "w0", "w1"]);
    });
});

describe("animators and tweens in a game", () => {
    beforeEach(() => {
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as any,
        );
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("advances registered animators each step and tweens only while the game steps", async () => {
        const game = new BrioGame(160, 120, document.createElement("div"));
        await game.ready();
        const hero = game.addObject(new BrioObject2D("hero"));
        // Steps below the default maxDeltaTime (0.1 s), so the game does not clamp them
        const step = 1 / 16;
        game.systems.add(new BrioSpriteAnimator(hero).play(walk({ fps: 16 })));
        const box = { x: 0 };
        const tween = game.tween(box, { x: 1 }, 0.5);

        game.step(step);
        expect(hero.sprite).toBe("w1");
        expect(box.x).toBeCloseTo(step / 0.5);
        tween.pause();
        game.step(step);
        expect(box.x).toBeCloseTo(step / 0.5);
        tween.resume();
        for (let i = 0; i < 8; i++) game.step(step);
        expect(box.x).toBe(1);
    });
});
