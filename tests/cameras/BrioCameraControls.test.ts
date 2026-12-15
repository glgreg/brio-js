import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import {
    BrioOrbitControls,
    BrioFirstPersonControls,
    BrioThirdPersonControls,
} from "../../src/cameras/BrioCameraControls";
import type { BrioMouse } from "../../src/input/BrioMouse";
import { createRecordingContext } from "../helpers/recordingContext";
import { fake } from "../helpers/fake";

let container: HTMLDivElement;
const DT = 1 / 60;

/** A mouse whose frame input the test sets. */
function fakeMouse() {
    const state = {
        delta: { x: 0, y: 0 },
        wheelDelta: 0,
        down: new Set<string>(),
        isPointerLocked: false,
        isDown: (button: string = "left") => state.down.has(button),
        requestPointerLock: vi.fn(() => Promise.resolve()),
    };
    return { state, mouse: fake<BrioMouse>(state) };
}

function box(name: string, x: number, y: number, z: number, sx: number, sy: number, sz: number) {
    const object = new BrioObject3D(name);
    object.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: sx, y: sy, z: sz });
    object.transform.position = { x, y, z };
    return object;
}

describe("camera controls (P-05)", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        container = document.createElement("div");
    });

    it("orbits from the camera's start, turns, zooms, pans and clamps the pitch", () => {
        const camera = new BrioCamera3D("cam", { position: { x: 0, y: 0, z: 10 } });
        const orbit = new BrioOrbitControls(camera, undefined, { maxPitch: 1 });
        expect([orbit.yaw, orbit.pitch, orbit.distance]).toEqual([0, 0, 10]);

        orbit.rotate(Math.PI / 2, 0);
        orbit.update(DT);
        expect(camera.position.x).toBeCloseTo(10, 5);
        expect(camera.position.z).toBeCloseTo(0, 5);

        orbit.zoom(0.5);
        orbit.rotate(0, 5);
        orbit.update(DT);
        expect(orbit.distance).toBeCloseTo(5, 10);
        expect(orbit.pitch).toBe(1);

        orbit.pan(0, 2);
        orbit.update(DT);
        expect(camera.target.y).toBeCloseTo(2 * Math.cos(1), 5);
        // Panning keeps the offset from the target
        expect(
            Math.hypot(
                camera.position.x - camera.target.x,
                camera.position.y - camera.target.y,
                camera.position.z - camera.target.z,
            ),
        ).toBeCloseTo(5, 4);
    });

    it("reads drags and the wheel, and glides with smoothing", () => {
        const camera = new BrioCamera3D("cam", { position: { x: 0, y: 0, z: 10 } });
        const { state, mouse } = fakeMouse();
        const orbit = new BrioOrbitControls(camera, mouse, { rotateSpeed: 0.01, smoothing: 0.5 });
        state.down.add("left");
        state.delta.x = 100;
        orbit.update(DT);
        expect(orbit.yaw).toBeCloseTo(-0.5, 10);
        state.delta.x = 0;
        orbit.update(DT);
        expect(orbit.yaw).toBeCloseTo(-0.75, 10);

        state.down.clear();
        state.wheelDelta = 1000 * Math.log(2);
        orbit.enabled = true;
        for (let i = 0; i < 60; i++) {
            orbit.update(DT);
            state.wheelDelta = 0;
        }
        expect(orbit.distance).toBeCloseTo(20, 3);
    });

    it("turns a first-person view only while the pointer is locked and rides an object", () => {
        const camera = new BrioCamera3D("cam", {
            position: { x: 0, y: 0, z: 0 },
            target: { x: 0, y: 0, z: -1 },
        });
        const { state, mouse } = fakeMouse();
        const player = new BrioObject3D("obj_player");
        player.transform.position = { x: 3, y: 0, z: 2 };
        const look = new BrioFirstPersonControls(camera, mouse, {
            object: player,
            sensitivity: 0.01,
        });
        expect(look.forward.z).toBeCloseTo(-1, 10);
        expect(look.right.x).toBeCloseTo(1, 10);

        state.delta.x = 50;
        look.update(DT);
        expect(look.yaw).toBeCloseTo(Math.PI, 10);
        expect(camera.position).toEqual({ x: 3, y: 1.6, z: 2 });
        expect(camera.target.z).toBeCloseTo(1, 10);

        state.isPointerLocked = true;
        state.delta.x = 0;
        state.delta.y = -100;
        look.update(DT);
        expect(look.pitch).toBeCloseTo(1, 10);
        state.delta.y = -1000;
        look.update(DT);
        expect(look.pitch).toBe(1.55);
        void look.lock();
        expect(state.requestPointerLock).toHaveBeenCalled();
    });

    it("keeps a third-person camera in front of a wall and lets the arm grow back", () => {
        const game = new BrioGame({ width: 200, height: 200, container, dimension: "3d" });
        const camera = new BrioCamera3D("cam");
        const player = game.addObject(box("obj_player", -0.5, 0, -0.5, 1, 2, 1));
        const wall = game.addObject(box("obj_wall", -5, 0, 3, 10, 5, 1));
        const arm = new BrioThirdPersonControls(camera, player, undefined, {
            physics: game.physics,
            distance: 6,
            pitch: 0,
            pivotOffset: { x: 0, y: 1.5, z: 0 },
            probeRadius: 0.25,
        });
        arm.update(DT);
        // The pivot is 1.5 above the player's position (-0.5, 0, -0.5); the wall's near face is at z = 3 and the
        // probe sphere stops 0.25 before it
        expect(arm.armLength).toBeCloseTo(3.25, 3);
        expect(camera.position.z).toBeCloseTo(2.75, 3);
        expect(camera.target).toEqual({ x: -0.5, y: 1.5, z: -0.5 });
        expect(arm.forward.z).toBeCloseTo(-1, 10);

        game.removeObject(wall);
        arm.update(DT);
        expect(arm.armLength).toBeGreaterThan(3.25);
        expect(arm.armLength).toBeLessThan(6);
        for (let i = 0; i < 300; i++) arm.update(DT);
        expect(arm.armLength).toBeCloseTo(6, 3);

        arm.rotate(Math.PI / 2, 0);
        arm.update(DT);
        expect(camera.position.x).toBeCloseTo(5.5, 3);
    });

    it("follows a 3D object and shakes the view without moving the camera, with game.random", () => {
        const run = () => {
            const game = new BrioGame({
                width: 200,
                height: 200,
                container,
                dimension: "3d",
                seed: 7,
            });
            const camera = new BrioCamera3D("cam");
            game.addCamera(camera);
            const target = game.addObject(new BrioObject3D("obj_target"));
            target.transform.position = { x: 5, y: 0, z: 0 };
            camera.follow(target, { offset: { x: 0, y: 2, z: 6 } });
            game.step(DT);
            expect(camera.position).toEqual({ x: 5, y: 2, z: 6 });
            expect(camera.target).toEqual({ x: 5, y: 0, z: 0 });
            const still = Array.from(camera.viewMatrix);
            camera.shake(0.5, 0.2);
            game.step(DT);
            const shaken = Array.from(camera.viewMatrix);
            expect(camera.position).toEqual({ x: 5, y: 2, z: 6 });
            for (let i = 0; i < 20; i++) game.step(DT);
            expect(Array.from(camera.viewMatrix)).toEqual(still);
            return { still, shaken };
        };
        const first = run();
        expect(first.shaken).not.toEqual(first.still);
        expect(run().shaken).toEqual(first.shaken);
    });

    it("smooths following with lerp and stops when the target is cleared", () => {
        const camera = new BrioCamera3D("cam", { position: { x: 0, y: 0, z: 0 } });
        const target = new BrioObject3D("obj_target");
        target.transform.position = { x: 10, y: 0, z: 0 };
        camera.follow(target, { offset: { x: 0, y: 0, z: 0 }, lookOffset: null, lerp: 0.5 });
        camera.update(DT);
        expect(camera.position.x).toBeCloseTo(5, 10);
        expect(camera.target).toEqual({ x: 0, y: 0, z: 0 });
        camera.follow(undefined);
        camera.update(DT);
        expect(camera.position.x).toBeCloseTo(5, 10);
        expect(camera.followTarget).toBeUndefined();
    });
});
