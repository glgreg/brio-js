import { describe, it, expect } from "vitest";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioAssetMap } from "../../src/game/BrioAssetMap";
import { BrioSpriteRenderer } from "../../src/game/BrioSpriteRenderer";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake } from "../helpers/fake";
import type { BrioGame } from "../../src/game/BrioGame";
import type { BrioAssetManager } from "../../src/game/BrioAssetManager";

function setup(scale = 1): {
    renderer: BrioSpriteRenderer;
    calls: ReturnType<typeof createRecordingContext>["calls"];
    ctx: CanvasRenderingContext2D;
} {
    const { ctx, calls } = createRecordingContext();
    const sprite = new BrioSprite("spr", "./spr.png");
    const game = { scale, rendering: { mode: "smooth", smoothness: "high" } };
    const renderer = new BrioSpriteRenderer(
        fake<BrioGame>(game),
        fake<BrioAssetManager>({ sprites: new BrioAssetMap(new Map([[sprite.name, sprite]])) }),
        ctx,
        scale,
        640,
        480,
        60,
    );
    return { renderer, calls, ctx };
}

function box(x: number, y: number): BrioObject2D {
    const obj = new BrioObject2D("obj", "spr");
    obj.transform.position = { x, y };
    obj.transform.size = { x: 20, y: 10 };
    return obj;
}

describe("BrioSpriteRenderer.renderObject", () => {
    it("draws an unflipped sprite at game scale 1 without an identity scale call", () => {
        const { renderer, calls } = setup();
        renderer.renderObject(box(5, 7));
        expect(calls.map((c) => [c.name, ...c.args.filter((a) => typeof a === "number")])).toEqual([
            ["save"],
            ["translate", 5, 7],
            ["drawImage", 0, 0, 20, 10],
            ["restore"],
        ]);
    });

    it("still scales for a flip or a game scale", () => {
        const flipped = setup();
        const obj = box(5, 7);
        obj.transform.flip = { x: true, y: false };
        flipped.renderer.renderObject(obj);
        expect(
            flipped.calls.filter((c) => c.name !== "drawImage").map((c) => [c.name, ...c.args]),
        ).toEqual([["save"], ["translate", 25, 7], ["scale", -1, 1], ["restore"]]);

        const scaled = setup(2);
        scaled.renderer.renderObject(box(5, 7));
        expect(
            scaled.calls.filter((c) => c.name !== "drawImage").map((c) => [c.name, ...c.args]),
        ).toEqual([["save"], ["translate", 10, 14], ["scale", 2, 2], ["restore"]]);
    });

    it("rotates and skews around the pivot and applies the opacity", () => {
        const { renderer, calls, ctx } = setup();
        const obj = box(0, 0);
        obj.transform.rotation = 0.5;
        obj.transform.skew = { x: 0.25, y: 0 };
        obj.transform.pivot = { x: 0.5, y: 0.5 };
        obj.transform.opacity = 0.4;
        let alpha = -1;
        Object.assign(ctx, {
            drawImage: (...args: unknown[]) => {
                alpha = ctx.globalAlpha;
                calls.push({ name: "drawImage", args });
            },
        });
        renderer.renderObject(obj);
        expect(calls.map((c) => [c.name, ...c.args.filter((a) => typeof a === "number")])).toEqual([
            ["save"],
            ["translate", 0, 0],
            ["translate", 10, 5],
            ["rotate", 0.5],
            ["transform", 1, Math.tan(0.25), 0, 1, 0, 0],
            ["drawImage", -10, -5, 20, 10],
            ["restore"],
        ]);
        expect(alpha).toBe(0.4);
    });

    it("skips hidden and fully transparent objects", () => {
        const { renderer, calls } = setup();
        const hidden = box(0, 0);
        hidden.transform.visibility = false;
        const clear = box(0, 0);
        clear.transform.opacity = 0;
        renderer.renderObject(hidden);
        renderer.renderObject(clear);
        expect(calls).toHaveLength(0);
    });
});

describe("BrioSpriteRenderer debugging grid", () => {
    it("skips the grid and the axis rulers without a 2D context (WebGL2 games)", () => {
        const game = {
            scale: 1,
            width: 640,
            height: 480,
            rendering: { mode: "smooth", smoothness: "high" },
        };
        const renderer = new BrioSpriteRenderer(
            fake<BrioGame>(game),
            fake<BrioAssetManager>({ sprites: new BrioAssetMap(new Map()) }),
            null,
            1,
            640,
            480,
            60,
        );
        expect(() => renderer.renderGrid(32, 32)).not.toThrow();
        expect(() => renderer.renderAxisRulers()).not.toThrow();
    });
});
