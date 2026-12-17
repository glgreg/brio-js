import { describe, expect, it, afterAll } from "vitest";
import { join } from "node:path";
import { HeadlessRuntime, openProject } from "../src/index.js";

const FIXTURE = join(__dirname, "fixtures", "coin-run");
const project = openProject(FIXTURE);
const runtime = new HeadlessRuntime(project);
const holdRight = [
    { frame: 0, event: { device: "keyboard" as const, type: "down" as const, key: "ArrowRight" } },
];

afterAll(() => runtime.stopAll());

describe("HeadlessRuntime", () => {
    it("runs the fixture's createGame() headless and steps it", async () => {
        const session = await runtime.run({ seed: 7 });
        expect(session.entry).toBe(join("src", "game.ts"));
        const before = runtime.inspect(session.id);
        expect(before.game.headless).toBe(true);
        expect(before.objects2D.map((o) => o.name)).toContain("slime");
        const result = await runtime.step(session.id, 180, 1 / 60, holdRight);
        expect(result).toEqual({ framesRun: 180 });
        const after = runtime.inspect(session.id);
        const player = after.objects2D.find((o) => o.name === "player");
        expect(player?.position.x).toBeGreaterThan(40);
        expect(after.game.time).toBeCloseTo(3, 6);
    });

    it("gives identical states for the same seed and inputs", async () => {
        const a = await runtime.run({ seed: 11 });
        const b = await runtime.run({ seed: 11 });
        await runtime.step(a.id, 400, 1 / 60, holdRight);
        await runtime.step(b.id, 400, 1 / 60, holdRight);
        const sa = runtime.inspect(a.id);
        const sb = runtime.inspect(b.id);
        expect(sa.objects2D).toEqual(sb.objects2D);
        expect(sa.state).toEqual(sb.state);
    });

    it("creates, diffs and restores checkpoints", async () => {
        const s = await runtime.run({ seed: 3 });
        runtime.checkpoint(s.id, "start");
        await runtime.step(s.id, 60, 1 / 60);
        const diff = runtime.diff(s.id, "start");
        const slime = diff.changed.find((c) => c.object === "game/slime");
        expect(slime?.changes.find((c) => c.field === "position.x")?.to).toBeCloseTo(390, 2);
        expect(diff.timeTo).toBeCloseTo(1, 6);
        runtime.restore(s.id, "start");
        const restored = runtime.inspect(s.id).objects2D.find((o) => o.name === "slime");
        expect(restored?.position.x).toBe(320);
        expect(runtime.get(s.id).frame).toBe(0);
    });

    it("reports unknown games and checkpoints with codes", async () => {
        expect(() => runtime.inspect("game-nope")).toThrow(/brio_game_run/);
        const s = await runtime.run({});
        expect(() => runtime.restore(s.id, "missing")).toThrow(/No checkpoint/);
    });
});
