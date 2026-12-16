import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioStateRegistry } from "../../src/ui/BrioStateRegistry";
import { BrioStorage } from "../../src/storage/BrioStorage";
import { FakeIndexedDB } from "../helpers/fakeIndexedDB";
import { must } from "../helpers/fake";
import { jsonObject } from "../helpers/json";

function registry() {
    const changes = vi.fn();
    const errors: string[] = [];
    const state = new BrioStateRegistry(changes, (_error, where) => errors.push(where));
    return { state, changes, errors };
}

describe("BrioStateStore", () => {
    it("keeps the snapshot identity until a value changes, and freezes it", () => {
        const { state } = registry();
        const hud = state.define("hud", { defaults: { score: 0, hp: 100, name: "Ada" } });
        const first = hud.getSnapshot();
        expect(first).toEqual({ score: 0, hp: 100, name: "Ada" });
        expect(Object.isFrozen(first)).toBe(true);
        expect(hud.getSnapshot()).toBe(first);

        hud.set("score", 0); // unchanged
        expect(hud.getSnapshot()).toBe(first);
        hud.set("score", 10);
        const second = hud.getSnapshot();
        expect(second).not.toBe(first);
        expect(second.score).toBe(10);
        expect(first.score).toBe(0);
        expect(hud.get("score")).toBe(10);
        expect(() => hud.set("lives" as "score", 3)).toThrow(/unknown key 'lives'/);
        expect(() => state.define("hud", { defaults: {} })).toThrow(/already defined/);
        expect(state.get("hud")).toBe(hud);
        expect(state.names).toEqual(["hud"]);
    });

    it("notifies each listener at most once per delivery, with the final value", () => {
        const { state, changes } = registry();
        const hud = state.define("hud", { defaults: { score: 0, hp: 100 } });
        const all = vi.fn();
        const score = vi.fn();
        const hp = vi.fn();
        const frameHp = vi.fn();
        hud.subscribe(all);
        hud.subscribe("score", score);
        const offHp = hud.subscribe("hp", hp);
        hud.subscribeFrame("hp", frameHp);

        hud.set("hp", 90);
        hud.set("hp", 80);
        hud.set("hp", 70);
        hud.set("score", 0); // unchanged: no notification for score
        expect(changes).toHaveBeenCalledTimes(1);
        expect(all).not.toHaveBeenCalled();

        state.deliver();
        expect(all).toHaveBeenCalledTimes(1);
        expect(hp).toHaveBeenCalledTimes(1);
        expect(frameHp).toHaveBeenCalledExactlyOnceWith(70);
        expect(score).not.toHaveBeenCalled();

        // Nothing changed: nothing is called
        state.deliver();
        hud.set("hp", 70);
        state.deliver();
        expect(all).toHaveBeenCalledTimes(1);
        expect(changes).toHaveBeenCalledTimes(1);

        offHp();
        hud.set("hp", 60);
        hud.set("score", 5);
        state.deliver();
        expect(hp).toHaveBeenCalledTimes(1);
        expect(score).toHaveBeenCalledTimes(1);
        expect(frameHp).toHaveBeenLastCalledWith(60);
        expect(all).toHaveBeenCalledTimes(2);
    });

    it("reports a failing listener and still calls the others", () => {
        const { state, errors } = registry();
        const hud = state.define("hud", { defaults: { hp: 100 } });
        const after = vi.fn();
        hud.subscribe(() => {
            throw new Error("broken widget");
        });
        hud.subscribe(after);
        hud.set("hp", 1);
        state.deliver();
        expect(errors).toEqual(["a listener of state store 'hud'"]);
        expect(after).toHaveBeenCalledTimes(1);
    });

    it("delivers a change made by a listener with the next delivery", () => {
        const { state, changes } = registry();
        const a = state.define("a", { defaults: { n: 0 } });
        const b = state.define("b", { defaults: { n: 0 } });
        const seen = vi.fn();
        b.subscribe(seen);
        a.subscribe(() => b.set("n", a.get("n") * 2));
        a.set("n", 2);
        state.deliver();
        expect(b.get("n")).toBe(4);
        expect(seen).not.toHaveBeenCalled();
        expect(changes).toHaveBeenCalledTimes(2); // asked again for the change made during delivery
        state.deliver();
        expect(seen).toHaveBeenCalledTimes(1);
    });

    it("keeps the pending queue in order across deliveries and removals", () => {
        const { state, changes } = registry();
        const stores = ["a", "b", "c", "d"].map((name) =>
            state.define(name, { defaults: { n: 0 } }),
        );
        const order: string[] = [];
        for (const store of stores) store.subscribe(() => order.push(store.name));
        // c and d change while a and b are delivered: they wait for the next delivery, in order
        stores[0].subscribe(() => stores[2].set("n", stores[0].get("n")));
        stores[1].subscribe(() => stores[3].set("n", 1));
        stores[1].set("n", 1);
        stores[0].set("n", 1);
        expect(state.hasPending).toBe(true);
        state.deliver();
        expect(order).toEqual(["b", "a"]);
        expect(state.hasPending).toBe(true);
        state.deliver();
        expect(order).toEqual(["b", "a", "d", "c"]);
        expect(state.hasPending).toBe(false);

        // A removed store leaves the queue without disturbing the others
        changes.mockClear();
        stores[0].set("n", 2);
        stores[1].set("n", 2);
        stores[3].set("n", 2);
        expect(changes).toHaveBeenCalledTimes(1);
        state.remove("b");
        order.length = 0;
        state.deliver();
        expect(order).toEqual(["a", "d"]);
        // a's listener changed c again, delivered next
        state.deliver();
        expect(order).toEqual(["a", "d", "c"]);
        state.deliver();
        expect(order).toEqual(["a", "d", "c"]);
        expect(state.hasPending).toBe(false);
    });
});

describe("BrioStateStore persistence", () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("writes once per saveDelay and reloads, keeping defaults for missing keys", async () => {
        vi.useFakeTimers();
        const { state } = registry();
        const settings = state.define("settings", {
            tier: "local",
            defaults: { music: 0.8, sfx: 1, lang: "en" },
            saveDelay: 0.1,
        });
        const write = vi.spyOn(BrioStorage.local, "set");
        settings.set("music", 0.5);
        settings.set("music", 0.4);
        settings.set("sfx", 0.2);
        expect(write).not.toHaveBeenCalled();
        vi.advanceTimersByTime(100);
        await settings.flush();
        expect(write).toHaveBeenCalledTimes(1);
        expect(BrioStorage.local.get("state:settings")).toEqual({
            version: 1,
            values: { music: 0.4, sfx: 0.2, lang: "en" },
        });

        // An unchanged value schedules nothing
        settings.set("music", 0.4);
        vi.advanceTimersByTime(1000);
        expect(write).toHaveBeenCalledTimes(1);

        // The stored values win over the defaults; unknown stored keys are ignored, new keys keep their defaults
        BrioStorage.local.set("state:settings", { version: 1, values: { music: 0.1, old: true } });
        const reloaded = registry().state.define("settings", {
            tier: "local",
            defaults: { music: 0.8, sfx: 1, lang: "en" },
        });
        expect(reloaded.getSnapshot()).toEqual({ music: 0.1, sfx: 1, lang: "en" });
    });

    it("migrates stored values in order and refuses a newer version", () => {
        BrioStorage.session.set("state:profile", { version: 1, values: { name: "Ada" } });
        const { state, errors } = registry();
        const profile = state.define("profile", {
            tier: "session",
            version: 3,
            defaults: { name: "", title: "", level: 1 },
            migrate: {
                1: (v) => ({ ...v, title: `Sir ${v.name}` }),
                2: (v) => ({ ...v, level: 5 }),
            },
        });
        expect(profile.getSnapshot()).toEqual({ name: "Ada", title: "Sir Ada", level: 5 });
        expect(errors).toEqual([]);

        BrioStorage.session.set("state:future", { version: 9, values: { level: 99 } });
        BrioStorage.session.set("state:broken", "not a store");
        const future = state.define("future", { tier: "session", defaults: { level: 1 } });
        const broken = state.define("broken", { tier: "session", defaults: { level: 1 } });
        expect(future.get("level")).toBe(1);
        expect(broken.get("level")).toBe(1);
        expect(errors).toEqual(["loading state store 'future'", "loading state store 'broken'"]);
    });

    it("loads the db tier asynchronously; values set before the load win", async () => {
        vi.stubGlobal("indexedDB", new FakeIndexedDB());
        const storage = BrioStorage.namespace("u01_state_db");
        await storage.db.set("state:progress", { version: 1, values: { level: 7, coins: 30 } });

        const { state, changes } = registry();
        const progress = state.define("progress", {
            tier: "db",
            storage,
            defaults: { level: 1, coins: 0 },
        });
        expect(progress.get("level")).toBe(1);
        progress.set("coins", 5);
        await progress.ready;
        expect(progress.getSnapshot()).toEqual({ level: 7, coins: 5 });
        const listener = vi.fn();
        progress.subscribe("level", listener);
        expect(changes).toHaveBeenCalled();
        state.deliver();
        expect(listener).toHaveBeenCalledTimes(1);

        await progress.flush();
        expect(await storage.db.get("state:progress")).toEqual({
            version: 1,
            values: { level: 7, coins: 5 },
        });

        // The opfs tier falls back to the namespace database here, as a JSON file
        const opfsStore = state.define("journal", {
            tier: "opfs",
            storage,
            defaults: { pages: 0 },
        });
        await opfsStore.ready;
        opfsStore.set("pages", 3);
        await state.flush();
        expect(jsonObject(must(await storage.opfs.readText("state-journal.json")))).toEqual({
            version: 1,
            values: { pages: 3 },
        });
        const again = registry().state.define("journal", {
            tier: "opfs",
            storage,
            defaults: { pages: 0 },
        });
        await again.ready;
        expect(again.get("pages")).toBe(3);
    });

    it("writes pending changes when the page is hidden and when the registry is disposed", async () => {
        const { state } = registry();
        const settings = state.define("settings", {
            tier: "local",
            defaults: { music: 1 },
            saveDelay: 60,
        });
        settings.set("music", 0.3);
        expect(BrioStorage.local.get("state:settings")).toBeUndefined();
        window.dispatchEvent(new Event("pagehide"));
        await Promise.resolve();
        expect(BrioStorage.local.get("state:settings")).toEqual({
            version: 1,
            values: { music: 0.3 },
        });

        settings.set("music", 0.6);
        await state.dispose();
        expect(BrioStorage.local.get("state:settings")).toEqual({
            version: 1,
            values: { music: 0.6 },
        });
        expect(state.names).toEqual([]);
    });
});
