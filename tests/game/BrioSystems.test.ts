import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioSystemScheduler, type BrioSystem } from "../../src/game/BrioSystems";
import { ComponentMask } from "../../src/ecs/ComponentStorage";
import { createRecordingContext } from "../helpers/recordingContext";

describe("BrioSystemScheduler", () => {
    it("runs the systems of a phase by order, then by registration", () => {
        const scheduler = new BrioSystemScheduler();
        const calls: string[] = [];
        const make = (name: string, order?: number): BrioSystem => ({
            name,
            phase: "update",
            order,
            update: () => calls.push(name),
        });
        scheduler.add(make("b"));
        scheduler.add(make("engine", -10));
        scheduler.add(make("c"));
        const late = make("a", 5);
        const remove = scheduler.add(late);
        scheduler.add(late);
        scheduler.add({ phase: "preRender", update: () => calls.push("render") });

        expect(scheduler.run("update", 1 / 60)).toBe(true);
        expect(calls).toEqual(["engine", "b", "c", "a"]);
        expect(scheduler.has("fixed")).toBe(false);

        calls.length = 0;
        remove();
        scheduler.list[0].enabled = false;
        scheduler.run("update", 1 / 60);
        expect(calls).toEqual(["engine", "c"]);
    });

    it("applies additions made during a phase from the next run", () => {
        const scheduler = new BrioSystemScheduler();
        const calls: string[] = [];
        scheduler.add({
            phase: "update",
            update: () => {
                calls.push("first");
                scheduler.add({ phase: "update", update: () => calls.push("added") });
            },
        });
        scheduler.run("update", 0);
        expect(calls).toEqual(["first"]);
    });
});

describe("game.systems in the frame", () => {
    let container: HTMLDivElement;

    beforeEach(() => {
        container = document.createElement("div");
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as any,
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("runs each phase at its point of game.step and plays back queued commands", async () => {
        const game = new BrioGame(320, 240, container);
        await game.ready();
        const order: string[] = [];
        game.update(() => order.push("update callback"));
        for (const phase of ["preFixed", "fixed", "update", "postUpdate", "preRender"] as const) {
            game.systems.add({ phase, update: () => order.push(phase) });
        }
        const id = game.ecsWorld.createEntity(ComponentMask.RIGIDBODY);
        game.systems.add({
            phase: "update",
            update: () => game.ecsWorld.commands.destroy(id),
        });

        game.step(1 / 60);
        expect(order).toEqual([
            "preFixed",
            "fixed",
            "update callback",
            "update",
            "postUpdate",
            "preRender",
        ]);
        expect(game.ecsWorld.isAlive(id)).toBe(false);
        expect(game.fixedTimestep).toBeCloseTo(1 / 60);
    });
});
