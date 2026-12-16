import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioCollision } from "../../src/math/BrioCollision";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { createRecordingContext } from "../helpers/recordingContext";
import { must } from "../helpers/fake";

let container: HTMLDivElement;

function game2D() {
    return new BrioGame({ width: 200, height: 200, container, dimension: "2d" });
}

function rect(
    name: string,
    x: number,
    y: number,
    w: number,
    h: number,
    type: "solid" | "trigger" = "solid",
) {
    const object = new BrioObject2D(name);
    BrioCollision.addRectangle({
        object,
        colliderType: type,
        pos: { x: 0, y: 0 },
        size: { x: w, y: h },
    });
    object.transform.position = { x, y };
    return object;
}

function circle(name: string, cx: number, cy: number, r: number) {
    const object = new BrioObject2D(name);
    BrioCollision.addCircle({ object, colliderType: "solid", pos: { x: 0, y: 0 }, size: r * 2 });
    object.transform.position = { x: cx - r, y: cy - r };
    return object;
}

function box3D(name: string, x: number, y: number, z: number, size = 1) {
    const object = new BrioObject3D(name);
    object.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: size, y: size, z: size });
    object.transform.position = { x, y, z };
    return object;
}

function sphere3D(name: string, cx: number, cy: number, cz: number, r: number) {
    const object = new BrioObject3D(name);
    object.addCollider3D("sphere", "solid", { x: 0, y: 0, z: 0 }, { x: 2 * r, y: 2 * r, z: 2 * r });
    object.transform.position = { x: cx - r, y: cy - r, z: cz - r };
    return object;
}

describe("game.physics queries (P-02)", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        container = document.createElement("div");
    });

    it("raycasts 2D rectangles and circles: closest hit, point, normal and distance", () => {
        const game = game2D();
        const near = game.addObject(rect("obj_near", 50, -10, 10, 20));
        game.addObject(rect("obj_far", 80, -10, 10, 20));
        const ball = game.addObject(circle("obj_ball", 30, 100, 10));

        const hit = must(game.physics.raycast2D({ x: 0, y: 0 }, { x: 2, y: 0 }));
        expect(hit.object).toBe(near);
        expect(hit.distance).toBe(50);
        expect(hit.point).toEqual({ x: 50, y: 0 });
        expect(hit.normal).toEqual({ x: -1, y: 0 });

        const down = must(game.physics.raycast2D({ x: 30, y: 0 }, { x: 0, y: 1 }));
        expect(down.object).toBe(ball);
        expect(down.distance).toBeCloseTo(90);
        expect(down.normal.y).toBeCloseTo(-1);

        expect(game.physics.raycast2D({ x: 0, y: 0 }, { x: 1, y: 0 }, 40)).toBeNull();
        expect(game.physics.raycast2D({ x: 0, y: 0 }, { x: 0, y: 0 })).toBeNull();
        // Starting inside reports the collider at distance 0
        const inside = must(game.physics.raycast2D({ x: 55, y: 0 }, { x: 1, y: 0 }));
        expect([inside.object, inside.distance, inside.normal.x]).toEqual([near, 0, -1]);
    });

    it("lists every 2D hit closest first and reuses its records", () => {
        const game = game2D();
        game.addObject(rect("obj_b", 80, -10, 10, 20));
        game.addObject(rect("obj_a", 50, -10, 10, 20));
        const hits = game.physics.raycastAll2D({ x: 0, y: 0 }, { x: 1, y: 0 });
        expect(hits.map((h) => [h.object.name, h.distance])).toEqual([
            ["obj_a", 50],
            ["obj_b", 80],
        ]);
        const first = hits[0];
        const again = game.physics.raycastAll2D({ x: 0, y: 0 }, { x: 1, y: 0 }, 60);
        expect(again).toBe(hits);
        expect(again).toHaveLength(1);
        expect(again[0]).toBe(first);
    });

    it("filters by groups, triggers, exclusion and disabled colliders", () => {
        const game = game2D();
        const shooter = game.addObject(rect("obj_shooter", -5, -5, 10, 10));
        const zone = game.addObject(rect("obj_zone", 20, -10, 10, 20, "trigger"));
        const wall = game.addObject(rect("obj_wall", 40, -10, 10, 20));
        must(wall.collision).groups = 0b10;
        const off = game.addObject(rect("obj_off", 30, -10, 5, 20));
        must(off.collision).enabled = false;
        const ray = (options: object) =>
            game.physics.raycast2D({ x: 0, y: 0 }, { x: 1, y: 0 }, Infinity, options)?.object.name;

        expect(ray({})).toBe("obj_shooter");
        expect(ray({ exclude: shooter })).toBe("obj_zone");
        expect(ray({ exclude: shooter, triggers: false })).toBe("obj_wall");
        expect(ray({ exclude: shooter, groups: 0b10 })).toBe("obj_wall");
        expect(ray({ exclude: shooter, groups: 0b100 })).toBeUndefined();
        expect(must(zone.collision).groups).toBeUndefined(); // default group 1
        expect(ray({ exclude: shooter, groups: 1 })).toBe("obj_zone");
        const notZone = (object: BrioObject2D) => object !== zone;
        expect(ray({ exclude: shooter, filter: notZone })).toBe("obj_wall");
    });

    it("reads 2D colliders at their world position", () => {
        const game = game2D();
        const parent = game.addObject(new BrioObject2D("obj_parent"));
        parent.transform.position = { x: 100, y: 0 };
        const child = game.addObject(rect("obj_child", 10, -5, 10, 10));
        child.transform.parent = parent.transform;
        const hit = must(game.physics.raycast2D({ x: 0, y: 0 }, { x: 1, y: 0 }));
        expect(hit.object).toBe(child);
        expect(hit.distance).toBeCloseTo(110);
    });

    it("overlaps rectangles and circles in 2D, counting touching shapes", () => {
        const game = game2D();
        game.addObject(rect("obj_r", 0, 0, 10, 10));
        game.addObject(circle("obj_c", 30, 5, 5));
        const names = (list: BrioObject2D[]) => list.map((o) => o.name);
        expect(names(game.physics.overlapRect2D({ x: 10, y: 0 }, { x: 15, y: 5 }))).toEqual([
            "obj_r",
            "obj_c",
        ]);
        expect(names(game.physics.overlapRect2D({ x: 11, y: 0 }, { x: 13, y: 5 }))).toEqual([]);
        expect(names(game.physics.overlapCircle2D({ x: 20, y: 5 }, 5))).toEqual(["obj_c"]);
        expect(names(game.physics.overlapCircle2D({ x: 13, y: 13 }, 4.3))).toEqual(["obj_r"]);
        expect(names(game.physics.overlapCircle2D({ x: 13, y: 13 }, 4.2))).toEqual([]);
    });

    it("sweeps circles and rectangles in 2D, including a corner contact", () => {
        const game = game2D();
        const target = game.addObject(rect("obj_target", 50, 0, 10, 10));
        const face = must(game.physics.circleCast2D({ x: 0, y: 5 }, 5, { x: 1, y: 0 }));
        expect(face.object).toBe(target);
        expect(face.distance).toBeCloseTo(45, 6);
        expect(face.normal.x).toBeCloseTo(-1);
        expect(face.point.x).toBeCloseTo(50);

        // The circle passes 3 px above the top edge, so it meets the corner (50, 0) at x = 46
        const corner = must(game.physics.circleCast2D({ x: 0, y: -3 }, 5, { x: 1, y: 0 }));
        expect(corner.distance).toBeCloseTo(46, 5);
        expect(corner.normal.x).toBeCloseTo(-0.8, 4);
        expect(corner.normal.y).toBeCloseTo(-0.6, 4);
        expect(game.physics.circleCast2D({ x: 0, y: -6 }, 5, { x: 1, y: 0 })).toBeNull();

        const box = must(
            game.physics.rectCast2D({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 1, y: 0 }, 100),
        );
        expect(box.distance).toBeCloseTo(40);
        expect(box.normal).toEqual({ x: -1, y: 0 });

        game.addObject(circle("obj_round", 0, 100, 5));
        const round = must(game.physics.circleCast2D({ x: 0, y: 70 }, 5, { x: 0, y: 1 }));
        expect([round.object.name, round.distance]).toEqual(["obj_round", 20]);
        expect(round.point.y).toBeCloseTo(95);
    });

    it("raycasts 3D boxes and spheres, all hits sorted", () => {
        const game = new BrioGame({ width: 200, height: 200, container, dimension: "3d" });
        game.addObject(box3D("obj_box", 4, -0.5, -0.5));
        game.addObject(sphere3D("obj_sphere", 10, 0, 0, 1));
        const hit = must(game.physics.raycast3D({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }));
        expect([hit.object.name, hit.distance]).toEqual(["obj_box", 4]);
        expect(hit.normal).toEqual({ x: -1, y: 0, z: 0 });
        const all = game.physics.raycastAll3D({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
        expect(all.map((h) => [h.object.name, h.distance])).toEqual([
            ["obj_box", 4],
            ["obj_sphere", 9],
        ]);
        const diagonal = must(game.physics.raycast3D({ x: 10, y: 5, z: 0 }, { x: 0, y: -1, z: 0 }));
        expect(diagonal.object.name).toBe("obj_sphere");
        expect(diagonal.normal.y).toBeCloseTo(1);
    });

    it("overlaps boxes, spheres and capsules in 3D", () => {
        const game = new BrioGame({ width: 200, height: 200, container, dimension: "3d" });
        game.addObject(box3D("obj_close", 5, 0.5, -0.5)); // 0.5 from the capsule axis
        game.addObject(box3D("obj_away", 5, 3, -0.5));
        game.addObject(sphere3D("obj_ball", 12, 0, 0, 1.5));
        game.addObject(sphere3D("obj_small", 12, 0, 5, 0.5));
        const names = (list: BrioObject3D[]) => list.map((o) => o.name).sort();
        const a = { x: 0, y: 0, z: 0 };
        const b = { x: 10, y: 0, z: 0 };
        expect(names(game.physics.overlapCapsule3D(a, b, 1))).toEqual(["obj_ball", "obj_close"]);
        expect(names(game.physics.overlapCapsule3D(a, b, 0.4))).toEqual([]);
        expect(names(game.physics.overlapSphere3D({ x: 12, y: 0, z: 3 }, 1.5))).toEqual([
            "obj_ball",
            "obj_small",
        ]);
        expect(
            names(game.physics.overlapBox3D({ x: 4, y: 0, z: -1 }, { x: 2, y: 4, z: 2 })),
        ).toEqual(["obj_away", "obj_close"]);
    });

    it("sweeps spheres and boxes in 3D", () => {
        const game = new BrioGame({ width: 200, height: 200, container, dimension: "3d" });
        game.addObject(box3D("obj_box", 5, -0.5, -0.5));
        const hit = must(game.physics.sphereCast3D({ x: 0, y: 0, z: 0 }, 1, { x: 1, y: 0, z: 0 }));
        expect(hit.distance).toBeCloseTo(4, 6);
        expect(hit.normal.x).toBeCloseTo(-1);
        expect(hit.point.x).toBeCloseTo(5);

        game.addObject(sphere3D("obj_ball", 0, 10, 0, 1));
        const boxHit = must(
            game.physics.boxCast3D(
                { x: -1, y: -1, z: -1 },
                { x: 2, y: 2, z: 2 },
                { x: 0, y: 1, z: 0 },
            ),
        );
        expect(boxHit.object.name).toBe("obj_ball");
        expect(boxHit.distance).toBeCloseTo(8, 6);
        expect(boxHit.normal.y).toBeCloseTo(-1);
        expect(boxHit.point.y).toBeCloseTo(9);
        expect(
            game.physics.sphereCast3D({ x: 0, y: 3, z: 0 }, 1, { x: 1, y: 0, z: 0 }, 100),
        ).toBeNull();
    });

    it("picks the closest visible mesh under a canvas point, by bounds or by triangles", async () => {
        const game = new BrioGame({ width: 200, height: 200, container, dimension: "3d" });
        game.preload(() => [
            BrioMesh.createBox("mesh_box"),
            BrioMesh.createSphere("mesh_ball", 1, 16),
        ]);
        game.load(() => {
            const front = new BrioObject3D("obj_front", "mesh_box");
            front.transform.position = { x: 0, y: 0, z: 2 };
            const back = new BrioObject3D("obj_back", "mesh_box");
            const ball = new BrioObject3D("obj_ball", "mesh_ball");
            ball.transform.position = { x: 3, y: 0, z: 0 };
            return [
                new BrioCamera3D("cam", {
                    position: { x: 0, y: 0, z: 10 },
                    target: { x: 0, y: 0, z: 0 },
                }),
                front,
                back,
                ball,
            ];
        });
        await game.ready();
        const camera = must(game.cameras3D.get("cam"));

        const hit = must(game.pick(100, 100));
        expect(hit.object.name).toBe("obj_front");
        expect(hit.point.z).toBeCloseTo(2.5, 4);
        expect(hit.normal.z).toBeCloseTo(1, 4);
        expect(hit.triangle).toBe(-1);

        const front = must(game.gameObjects3D.get("obj_front"));
        front.transform.visibility = false;
        expect(must(game.pick(100, 100)).object.name).toBe("obj_back");
        expect(game.pick(100, 100, { filter: (o) => o.name !== "obj_back" })).toBeNull();

        const triangle = must(game.pick(100, 100, { triangles: true }));
        expect(triangle.object.name).toBe("obj_back");
        expect(triangle.triangle).toBeGreaterThanOrEqual(0);
        expect(triangle.point.z).toBeCloseTo(0.5, 4);

        // A point inside the sphere's box but outside the sphere: a hit by bounds, a miss by triangles
        const ndc = camera.projectToNDC({ x: 3.9, y: 0.9, z: 1 });
        const sx = ((ndc.x + 1) / 2) * 200;
        const sy = ((1 - ndc.y) / 2) * 200;
        expect(game.pick(sx, sy)?.object.name).toBe("obj_ball");
        expect(game.pick(sx, sy, { triangles: true })).toBeNull();

        // Rotation and scale count: a box scaled 4x along x reaches the ray at x = 1.5
        const back = must(game.gameObjects3D.get("obj_back"));
        back.transform.scale = { x: 4, y: 1, z: 1 };
        const wide = camera.projectToNDC({ x: 1.5, y: 0, z: 0.5 });
        expect(game.pick(((wide.x + 1) / 2) * 200, ((1 - wide.y) / 2) * 200)?.object.name).toBe(
            "obj_back",
        );
    });

    it("returns null from pick without a 3D camera", () => {
        const game = new BrioGame({ width: 200, height: 200, container, dimension: "3d" });
        expect(game.pick(10, 10)).toBeNull();
    });
});
