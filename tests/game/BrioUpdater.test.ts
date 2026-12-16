import { describe, expect, it, vi } from "vitest";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioAssetManager } from "../../src/game/BrioAssetManager";
import type { BrioSpriteRenderer } from "../../src/game/BrioSpriteRenderer";
import { BrioUpdater } from "../../src/game/BrioUpdater";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { fake } from "../helpers/fake";

function setup() {
    const assets = new BrioAssetManager();
    const console = new BrioConsole();
    const out = vi.spyOn(console, "out").mockImplementation(() => {});
    const updater = new BrioUpdater(assets, fake<BrioSpriteRenderer>(undefined), console);
    return { assets, out, updater };
}

describe("BrioUpdater lookups", () => {
    it("returns loaded assets without reporting anything", () => {
        const { assets, out, updater } = setup();
        const sprite = new BrioSprite("spr_player", "data:,");
        assets.sprites.set("spr_player", sprite);
        const player = new BrioObject2D("obj_player", "spr_player", 1);
        assets.objects.set("obj_player", player);

        for (let frame = 0; frame < 3; frame++) {
            expect(updater.getSprite("spr_player")).toBe(sprite);
            expect(updater.getObject("obj_player")).toBe(player);
        }
        expect(out).not.toHaveBeenCalled();
    });

    it("reports each missing name once, with the wording of its kind, and returns the fallbacks", () => {
        const { out, updater } = setup();
        for (let frame = 0; frame < 3; frame++) {
            expect(updater.getSprite("spr_none")).toBe(BrioSprite.getEmptyInstance());
            expect(updater.getObject("obj_none")).toBe(BrioObject2D.getEmptyInstance());
            expect(updater.getAtlas("atl_none")).toBeUndefined();
            expect(updater.getTileMap("map_none")).toBeUndefined();
        }
        expect(out.mock.calls).toEqual([
            [
                "error",
                "Named sprite asset 'spr_none' was not found in the preloaded resources, check if you preloaded it correctly and gave it the right name.",
            ],
            [
                "error",
                "Named game object 'obj_none' was not found in the loaded resources, check if you loaded it correctly and gave it the right name.",
            ],
            [
                "error",
                "Named atlas asset 'atl_none' was not found in the preloaded resources, check if you preloaded it correctly and gave it the right name.",
            ],
            [
                "error",
                "Named tile map 'map_none' was not found in the loaded resources, check if you loaded it correctly and gave it the right name.",
            ],
        ]);
    });
});
