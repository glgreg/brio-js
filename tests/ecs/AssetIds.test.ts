import { describe, it, expect } from "vitest";
import { BrioAssetIdTable } from "../../src/ecs/BrioAssetIdTable";
import { ECSWorld } from "../../src/ecs/ECSWorld";
import {
    ComponentMask,
    DirtyFlag,
    VISUAL_ASSET_OFFSET,
    VISUAL_FLAGS_OFFSET,
    VISUAL_MATERIAL_OFFSET,
    VisualFlag,
} from "../../src/ecs/ComponentStorage";
import { BrioAssetMap } from "../../src/game/BrioAssetMap";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";

const ids = BrioAssetIdTable.shared;

function bind2D(world: ECSWorld, obj: BrioObject2D): number {
    const id = world.createEntity(ComponentMask.TRANSFORM_2D);
    obj.entityId = id;
    obj.transform.bindECS(world.storage, id);
    return world.storage.getVisualOffset(id);
}

function bind3D(world: ECSWorld, obj: BrioObject3D): number {
    const id = world.createEntity(ComponentMask.TRANSFORM_3D);
    obj.entityId = id;
    obj.transform.bindECS(world.storage, id);
    return world.storage.getVisualOffset(id);
}

describe("BrioAssetIdTable", () => {
    it("maps the empty name to 0 and gives every other name one stable id", () => {
        const table = new BrioAssetIdTable();
        expect(table.intern("")).toBe(0);
        const crate = table.intern("mesh_crate");
        const wood = table.intern("mat_wood");
        expect(crate).toBe(1);
        expect(wood).toBe(2);
        expect(table.intern("mesh_crate")).toBe(crate);
        expect(table.nameOf(wood)).toBe("mat_wood");
        expect(table.idOf("missing")).toBe(0);
        expect(table.nameOf(99)).toBe("");
        expect(table.size).toBe(3);
    });
});

describe("BrioAssetMap", () => {
    it("indexes assets by id and keeps the index in step with set, delete and clear", () => {
        const map = new BrioAssetMap<string>([["asset_map_a", "A"]]);
        map.set("asset_map_b", "B");
        expect(map.byId(ids.idOf("asset_map_a"))).toBe("A");
        expect(map.byId(ids.idOf("asset_map_b"))).toBe("B");
        expect(map.byId(0)).toBeUndefined();
        expect(map.get("asset_map_a")).toBe("A");

        map.delete("asset_map_a");
        expect(map.byId(ids.idOf("asset_map_a"))).toBeUndefined();
        map.clear();
        expect(map.byId(ids.idOf("asset_map_b"))).toBeUndefined();
        expect(map.size).toBe(0);
    });
});

describe("asset ids and flags in the visual buffer (WP-07)", () => {
    it("3D objects keep mesh id, material id and shadow flags in their slot", () => {
        const world = new ECSWorld(4);
        const obj = new BrioObject3D("obj", "mesh_wp07", "mat_wp07");
        obj.castShadow = false;
        const v = bind3D(world, obj);
        const visual = world.storage.visual;
        expect(visual[v + VISUAL_ASSET_OFFSET]).toBe(ids.idOf("mesh_wp07"));
        expect(visual[v + VISUAL_MATERIAL_OFFSET]).toBe(ids.idOf("mat_wp07"));
        expect(visual[v + VISUAL_FLAGS_OFFSET]).toBe(VisualFlag.RECEIVE_SHADOW);
        expect(obj.meshId).toBe(ids.idOf("mesh_wp07"));

        obj.mesh = "mesh_wp07_b";
        obj.material = "";
        obj.castShadow = true;
        obj.receiveShadow = false;
        expect(visual[v + VISUAL_ASSET_OFFSET]).toBe(ids.idOf("mesh_wp07_b"));
        expect(visual[v + VISUAL_MATERIAL_OFFSET]).toBe(0);
        expect(visual[v + VISUAL_FLAGS_OFFSET]).toBe(VisualFlag.CAST_SHADOW);

        obj.restoreState({ ...obj.captureState(), mesh: "mesh_wp07", material: "mat_wp07" });
        expect(visual[v + VISUAL_ASSET_OFFSET]).toBe(ids.idOf("mesh_wp07"));
        expect(visual[v + VISUAL_MATERIAL_OFFSET]).toBe(ids.idOf("mat_wp07"));
    });

    it("2D objects keep the sprite id and flip flags in their slot", () => {
        const world = new ECSWorld(4);
        const obj = new BrioObject2D("obj", "spr_wp07");
        obj.transform.flip = { x: true, y: false };
        const v = bind2D(world, obj);
        const visual = world.storage.visual;
        expect(visual[v + VISUAL_ASSET_OFFSET]).toBe(ids.idOf("spr_wp07"));
        expect(visual[v + VISUAL_FLAGS_OFFSET] & VisualFlag.FLIP_X).toBe(VisualFlag.FLIP_X);
        expect(visual[v + VISUAL_FLAGS_OFFSET] & VisualFlag.FLIP_Y).toBe(0);

        obj.sprite = "spr_wp07_run";
        expect(visual[v + VISUAL_ASSET_OFFSET]).toBe(ids.idOf("spr_wp07_run"));
        expect(obj.spriteId).toBe(ids.idOf("spr_wp07_run"));
    });

    it("a direct write to flip reaches the buffer and marks the transform dirty", () => {
        const world = new ECSWorld(4);
        const obj = new BrioObject2D("obj", "");
        const v = bind2D(world, obj);
        world.clearAllDirty();

        obj.transform.flip.y = true;
        expect(world.storage.visual[v + VISUAL_FLAGS_OFFSET] & VisualFlag.FLIP_Y).toBe(
            VisualFlag.FLIP_Y,
        );
        expect(world.storage.dirtyFlags[obj.entityId] & DirtyFlag.RENDER).toBe(DirtyFlag.RENDER);
        expect(obj.transform.flip).toEqual({ x: false, y: true });

        obj.transform.unbindECS();
        world.storage.visual[v + VISUAL_FLAGS_OFFSET] = 0;
        expect(obj.transform.flip).toEqual({ x: false, y: true });
    });
});
