import { describe, it, expect } from "vitest";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioAssetMap } from "../../src/game/BrioAssetMap";
import { BrioSpriteRenderer } from "../../src/game/BrioSpriteRenderer";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake } from "../helpers/fake";
import { CanvasMatrix } from "../../src/rendering/CanvasMatrix";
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

/** Replays the relative transform calls of the save/restore path onto a matrix that starts at `base`. */
function replay(
    base: CanvasMatrix,
    calls: readonly { name: string; args: unknown[] }[],
): CanvasMatrix {
    const m = new CanvasMatrix().copy(base);
    for (const call of calls) {
        const [a, b, c, d, e, f] = call.args.map(Number);
        if (call.name === "translate") m.translate(a, b);
        else if (call.name === "scale") m.scale(a, b);
        else if (call.name === "rotate") m.rotate(a);
        else if (call.name === "transform") m.shear(b, c);
        else if (call.name === "setTransform") Object.assign(m, { a, b, c, d, e, f });
    }
    return m;
}

/** Canvas-space corners of the destination rectangle of the last `drawImage`, under the replayed transform. */
function placedCorners(
    base: CanvasMatrix,
    calls: readonly { name: string; args: unknown[] }[],
): number[] {
    const draw = calls.filter((c) => c.name === "drawImage").at(-1);
    if (!draw) return [];
    const m = replay(base, calls.slice(0, calls.indexOf(draw)));
    const [x, y, w, h] = draw.args.slice(-4).map(Number);
    const out: number[] = [];
    for (const [px, py] of [
        [x, y],
        [x + w, y],
        [x, y + h],
    ]) {
        out.push(m.a * px + m.c * py + m.e, m.b * px + m.d * py + m.f);
    }
    return out;
}

describe("BrioSpriteRenderer.renderObject with a layer matrix", () => {
    const cases: Array<[string, (obj: BrioObject2D) => void, boolean]> = [
        ["plain", () => {}, false],
        ["scaled", (obj) => (obj.transform.scale = { x: 2, y: 0.5 }), false],
        ["flipped", (obj) => (obj.transform.flip = { x: true, y: true }), true],
        [
            "rotated and skewed",
            (obj) => {
                obj.transform.rotation = 0.7;
                obj.transform.skew = { x: 0.2, y: -0.1 };
                obj.transform.pivot = { x: 0.25, y: 0.75 };
            },
            true,
        ],
        ["skewed only", (obj) => (obj.transform.skew = { x: 0, y: 0.3 }), true],
    ];

    for (const [name, configure, setsTransform] of cases) {
        it(`places a ${name} sprite exactly where the save/restore path does, without saving`, () => {
            const base = new CanvasMatrix()
                .setScale(2)
                .translate(30, 40)
                .rotate(-0.2)
                .scale(1.5, 1.5);
            for (const [scale, x, y] of [
                [1, 12, -7],
                [3, 12, -7],
                [1, 12.5, -7.25],
            ]) {
                const slow = setup(scale);
                const fast = setup(scale);
                const a = box(x, y);
                const b = box(x, y);
                configure(a);
                configure(b);
                a.transform.opacity = 0.6;
                b.transform.opacity = 0.6;
                slow.renderer.renderObject(a);
                fast.renderer.renderObject(b, fast.ctx, base);

                const want = placedCorners(base, slow.calls);
                const got = placedCorners(base, fast.calls);
                expect(got).toHaveLength(6);
                for (let i = 0; i < 6; i++) expect(got[i]).toBeCloseTo(want[i], 9);
                expect(fast.calls.some((c) => c.name === "save" || c.name === "restore")).toBe(
                    false,
                );
                // Fractional destinations always go through setTransform (drawImage would box them)
                const whole = Number.isInteger(x) && Number.isInteger(y);
                expect(fast.calls.filter((c) => c.name === "setTransform")).toHaveLength(
                    setsTransform || !whole ? 1 : 0,
                );
                expect(fast.ctx.globalAlpha).toBe(0.6);
            }
        });
    }

    it("puts the layer transform back after a sprite replaced it", () => {
        const { renderer, calls, ctx } = setup();
        const base = new CanvasMatrix().setScale(2);
        const turned = box(0, 0);
        turned.transform.rotation = 1;
        renderer.renderObject(turned, ctx, base);
        renderer.renderObject(box(3, 4), ctx, base);
        renderer.renderObject(box(5, 6), ctx, base);
        const sets = calls.filter((c) => c.name === "setTransform").map((c) => c.args);
        expect(sets).toHaveLength(2);
        expect(sets[1]).toEqual([2, 0, 0, 2, 0, 0]);
        expect(placedCorners(base, calls).slice(0, 2)).toEqual([10, 12]);
    });

    it("keeps the save/restore path for children, whose frame includes their parents", () => {
        const { renderer, calls, ctx } = setup();
        const parent = box(10, 10);
        const child = box(1, 2);
        child.transform.parent = parent.transform;
        renderer.renderObject(child, ctx, new CanvasMatrix());
        expect(calls[0].name).toBe("save");
        expect(calls[calls.length - 1].name).toBe("restore");
    });
});
describe("CanvasMatrix", () => {
    it("composes operations on the right, like the Canvas 2D transform", () => {
        const m = new CanvasMatrix()
            .setScale(2)
            .translate(3, 4)
            .rotate(Math.PI / 2)
            .scale(5, 1);
        // translate(3,4) in 2x space, then a quarter turn, then a 5x stretch of the rotated x axis
        expect(m.e).toBeCloseTo(6);
        expect(m.f).toBeCloseTo(8);
        expect(m.a).toBeCloseTo(0);
        expect(m.b).toBeCloseTo(10);
        expect(m.c).toBeCloseTo(-2);
        expect(m.d).toBeCloseTo(0);
        const sheared = new CanvasMatrix().shear(0.5, 0.25);
        expect([sheared.a, sheared.b, sheared.c, sheared.d]).toEqual([1, 0.5, 0.25, 1]);
    });
});
