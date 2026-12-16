import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioStorage } from "../../src/storage/BrioStorage";
import { BrioSaveFileError } from "../../src/storage/BrioSaveFile";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";

let namespaceCount = 0;

/** A fresh storage namespace per test, so slots never leak between tests. */
function storage() {
    return BrioStorage.namespace(`saves_test_${namespaceCount++}`);
}

/**
 * Builds the same game every time, as a page would after a reload: a hero, a crate and a HUD store.
 */
async function buildGame(target = storage()) {
    const game = new BrioGame({
        width: 64,
        height: 64,
        container: document.createElement("div"),
        dimension: "2d",
    });
    game.saves.configure({ storage: target });
    const hud = game.state.define("hud", { defaults: { score: 0, lives: 3 } });
    game.load(() => [new BrioObject2D("obj_hero", "spr_hero"), new BrioObject2D("obj_crate")]);
    await game.ready();
    return { game, hud, target };
}

const hero = (game: BrioGame) => must(game.gameObjects.get("obj_hero"));

describe("game.saves (C-05)", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
    });

    it("saves and loads within a session: transforms, stores, participants and destroyed objects", async () => {
        const { game, hud } = await buildGame();
        hero(game).transform.position.x = 12;
        hero(game).tag = "brave";
        hud.set("score", 50);
        let quest = { step: 2 };
        game.saves.register("quest", { save: () => quest, load: (v) => (quest = v as never) });

        const info = await game.saves.save("slot1", { label: "Forest", data: { chapter: 1 } });
        expect([info.slot, info.label, info.version, info.data]).toEqual([
            "slot1",
            "Forest",
            1,
            { chapter: 1 },
        ]);

        const crate = must(game.gameObjects.get("obj_crate"));
        hero(game).transform.position.x = 99;
        hero(game).tag = "";
        hud.set("score", 0);
        quest = { step: 9 };
        game.destroy(crate);

        const loaded = await game.saves.load("slot1");
        expect(loaded?.warnings).toEqual([]);
        expect(hero(game).transform.position.x).toBe(12);
        expect(hero(game).tag).toBe("brave");
        expect(hud.get("score")).toBe(50);
        expect(quest).toEqual({ step: 2 });
        // The destroyed crate comes back as the same object (this session still holds it)
        expect(game.gameObjects.get("obj_crate")).toBe(crate);
    });

    it("restores after a reload: objects are matched by name in a freshly built game", async () => {
        const first = await buildGame();
        hero(first.game).transform.position.x = 7;
        hero(first.game).transform.position.y = -3;
        first.hud.set("lives", 1);
        first.game.destroy(must(first.game.gameObjects.get("obj_crate")));
        first.game.addObject(new BrioObject2D("obj_coin", "spr_coin"));
        await first.game.saves.save("auto");
        const bytes = await first.game.saves.readBytes("auto");
        first.game.end();

        // A new page session: same game definition, same storage, nothing in memory
        const second = await buildGame(first.target);
        expect(await second.game.saves.has("auto")).toBe(true);
        const loaded = await second.game.saves.load("auto");

        expect(hero(second.game).transform.position.x).toBe(7);
        expect(hero(second.game).transform.position.y).toBe(-3);
        expect(second.hud.get("lives")).toBe(1);
        // Destroyed before the save: gone again
        expect(second.game.gameObjects.has("obj_crate")).toBe(false);
        // Spawned at run time: recreated as a plain object with its sprite, and reported
        const coin = must(second.game.gameObjects.get("obj_coin"));
        expect(coin.sprite).toBe("spr_coin");
        expect(must(loaded).warnings).toEqual([
            "Object 'obj_coin' no longer exists; recreated as a plain BrioObject2D.",
        ]);
        expect(Array.from(must(await second.game.saves.readBytes("auto")))).toEqual(
            Array.from(must(bytes)),
        );
    });

    it("migrates game data in order and refuses saves from a newer version", async () => {
        const first = await buildGame();
        await first.game.saves.save("old", { data: { coins: 3 } });
        first.game.end();

        const second = await buildGame(first.target);
        second.game.saves.configure({
            version: 3,
            migrate: {
                1: (save) => ({ ...save, data: { gold: (save.data as { coins: number }).coins } }),
                2: (save) => ({ ...save, data: { ...(save.data as object), gems: 0 } }),
            },
        });
        const loaded = await second.game.saves.load("old");
        expect(must(loaded).version).toBe(3);
        expect(must(loaded).data).toEqual({ gold: 3, gems: 0 });

        await second.game.saves.save("new");
        second.game.end();
        const third = await buildGame(first.target);
        await expect(third.game.saves.load("new")).rejects.toThrow(/save version 3/);
    });

    it("rejects a corrupted save before touching the world", async () => {
        const { game, target } = await buildGame();
        hero(game).transform.position.x = 5;
        await game.saves.save("slot1");
        const bytes = must(await game.saves.readBytes("slot1"));
        bytes[40] ^= 0xff;
        await target.opfs.write("save_slot1.briosave", bytes);

        hero(game).transform.position.x = 6;
        await expect(game.saves.load("slot1")).rejects.toThrow(BrioSaveFileError);
        expect(hero(game).transform.position.x).toBe(6);
        expect(game.gameObjects.has("obj_crate")).toBe(true);
    });

    it("rejects a save whose world does not fit this game, before touching it", async () => {
        const { game, target } = await buildGame();
        await game.saves.save("slot1");
        const bytes = must(await game.saves.readBytes("slot1"));

        const game3D = new BrioGame({
            width: 64,
            height: 64,
            container: document.createElement("div"),
            dimension: "3d",
        });
        game3D.saves.configure({ storage: target });
        await expect(game3D.saves.loadBytes(bytes)).rejects.toThrow(/layout/);
    });

    it("lists, imports, exports and deletes slots", async () => {
        const { game } = await buildGame();
        expect(await game.saves.load("empty")).toBeUndefined();
        await game.saves.save("a", { label: "A" });
        await new Promise((r) => setTimeout(r, 2));
        await game.saves.save("b", { label: "B" });
        expect((await game.saves.list()).map((s) => s.slot)).toEqual(["b", "a"]);

        const bytes = must(await game.saves.readBytes("a"));
        const imported = await game.saves.import(new Blob([bytes]), "copy");
        expect([must(imported).slot, must(imported).label]).toEqual(["copy", "A"]);
        await expect(game.saves.import(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(
            BrioSaveFileError,
        );

        const exportFile = vi.spyOn(BrioStorage.file, "exportFile").mockResolvedValue("download");
        expect(await game.saves.export("copy")).toBe("download");
        expect(exportFile.mock.calls[0][0]).toBe("copy.briosave");
        await expect(game.saves.export("none")).rejects.toThrow(/empty/);

        await game.saves.delete("a");
        expect(await game.saves.has("a")).toBe(false);
        await expect(game.saves.save("bad/slot")).rejects.toThrow(/Invalid save slot/);
    });

    it("activates the saved scene and restores its objects after a reload", async () => {
        const build = async (target = storage()) => {
            const game = new BrioGame({
                width: 64,
                height: 64,
                container: document.createElement("div"),
                dimension: "2d",
            });
            game.saves.configure({ storage: target });
            const menu = new BrioScene("menu");
            const level = new BrioScene("level").load(() => [new BrioObject2D("obj_enemy")]);
            game.addScene(menu);
            game.addScene(level);
            game.setScene("menu");
            await game.ready();
            return { game, level, target };
        };
        const first = await build();
        first.game.setScene("level");
        await first.game.ready();
        must(first.level.objects2D.get("obj_enemy")).transform.position.x = 40;
        await first.game.saves.save("slot1");
        first.game.end();

        const second = await build(first.target);
        expect(second.game.activeScene?.name).toBe("menu");
        await second.game.saves.load("slot1");
        expect(second.game.activeScene?.name).toBe("level");
        expect(must(second.level.objects2D.get("obj_enemy")).transform.position.x).toBe(40);
    });
});
