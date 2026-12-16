// VR Gallery: a 3D BrioJS scene that can be entered with a WebXR headset.
// Shows: @brio-js/xr (BrioXR, enterVR from a click, exit), the player origin moved by the left thumbstick and turned
// in 30 degree snaps by the right one, the head pose, and the same scene on the page with arrow keys when no headset
// is present. WebXR needs a secure context: http://localhost, or HTTPS.
import {
    BrioGame,
    BrioMesh,
    BrioMaterial,
    BrioObject3D,
    BrioCamera3D,
    BrioLight,
} from "@brio-js/core";
import { BrioXR } from "../../packages/xr/dist/index.js";

const game = new BrioGame({
    width: 960,
    height: 540,
    container: document.getElementById("game"),
    dimension: "3d",
    renderBackend: "webgl2",
    seed: 2026,
});
game.useKeyboard();
const hud = document.getElementById("hud");
const button = /** @type {HTMLButtonElement} */ (document.getElementById("enter"));

const COLORS = ["#f97316", "#22d3ee", "#a3e635", "#e879f9", "#facc15", "#60a5fa"];

game.preload(() => [
    BrioMesh.createPlane("mesh_floor", 30, 30, 6),
    BrioMesh.createBox("mesh_box", 0.5, 0.5, 0.5),
    BrioMesh.createCylinder("mesh_plinth", 0.35, 0.4, 1, 24),
    new BrioMaterial("mat_floor", { color: "#334155" }),
    new BrioMaterial("mat_plinth", { color: "#e2e8f0" }),
    ...COLORS.map((color, i) => new BrioMaterial(`mat_${i}`, { color })),
]);

const camera = new BrioCamera3D("cam", {
    position: { x: 0, y: 1.6, z: 2 },
    target: { x: 0, y: 1.2, z: -2 },
    clearColor: "#0f172a",
    near: 0.05,
    far: 100,
});

/** @type {BrioObject3D[]} */
const boxes = [];

game.load(() => {
    const objects = [
        camera,
        new BrioLight("sun", "directional", {
            intensity: 2,
            direction: { x: -0.4, y: -1, z: -0.6 },
        }),
        new BrioLight("sky", "hemisphere", {
            color: "#cfe0ff",
            groundColor: "#3a3026",
            intensity: 0.7,
        }),
        new BrioObject3D("floor", "mesh_floor", "mat_floor"),
    ];
    // Six plinths in a ring around the player, each with a spinning box
    COLORS.forEach((_, i) => {
        const angle = (i / COLORS.length) * Math.PI * 2;
        const x = Math.sin(angle) * 2.5;
        const z = -Math.cos(angle) * 2.5;
        const plinth = new BrioObject3D(`plinth_${i}`, "mesh_plinth", "mat_plinth");
        plinth.transform.position = { x, y: 0.5, z };
        const box = new BrioObject3D(`box_${i}`, "mesh_box", `mat_${i}`);
        box.transform.position = { x, y: 1.3, z };
        boxes.push(box);
        objects.push(plinth, box);
    });
    return objects;
});

const xr = new BrioXR(game, camera);
let elapsed = 0;
let snapReady = true;

game.update((_updater, dt) => {
    elapsed += dt;
    for (let i = 0; i < boxes.length; i++) {
        const rotation = boxes[i].transform.rotation;
        rotation.x = elapsed * 0.4;
        rotation.y = elapsed * (0.6 + i * 0.1);
    }
    if (xr.isPresenting) moveWithThumbsticks(dt);
    else moveWithKeys(dt);
});

/** Left stick walks relative to where the head looks; right stick turns the origin in snaps. */
/** @param {number} dt */
function moveWithThumbsticks(dt) {
    // Input sources are not wrapped by @brio-js/xr yet, so the example reads them from the WebXR session
    /** @type {{ inputSources?: Iterable<{ handedness: string, gamepad?: { axes: readonly number[] } | null }> } | undefined} */
    const session = xr.session;
    for (const source of session?.inputSources ?? []) {
        const axes = source.gamepad?.axes;
        if (!axes || axes.length < 4) continue;
        const x = axes[2];
        const y = axes[3];
        if (source.handedness === "left") {
            const q = xr.head.orientation;
            // Forward of the head on the floor plane (-z rotated by the head quaternion)
            const fx = -2 * (q.x * q.z + q.w * q.y);
            const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
            const length = Math.hypot(fx, fz) || 1;
            const speed = 1.5 * dt;
            xr.origin.position.x += ((fx / length) * -y + (-fz / length) * x) * speed;
            xr.origin.position.z += ((fz / length) * -y + (fx / length) * x) * speed;
        } else if (source.handedness === "right") {
            if (snapReady && Math.abs(x) > 0.7) {
                xr.origin.yaw -= Math.sign(x) * (Math.PI / 6);
                snapReady = false;
            } else if (Math.abs(x) < 0.3) {
                snapReady = true;
            }
        }
    }
}

/** Arrow keys orbit the page camera, so the scene can be checked without a headset. */
/** @param {number} dt */
function moveWithKeys(dt) {
    const keys = game.keyboard;
    const turn = (keys.isDown("ArrowLeft") ? 1 : 0) - (keys.isDown("ArrowRight") ? 1 : 0);
    if (turn === 0) return;
    const p = camera.position;
    const angle = Math.atan2(p.x, p.z) - turn * dt;
    const radius = Math.hypot(p.x, p.z);
    camera.position = { x: Math.sin(angle) * radius, y: p.y, z: Math.cos(angle) * radius };
}

xr.onSessionStart(() => {
    button.textContent = "Exit VR";
    hud.textContent = "In VR: left stick walks, right stick turns.";
});
xr.onSessionEnd(() => {
    button.textContent = "Enter VR";
    hud.textContent = "Back on the page. Arrow keys orbit.";
});

button.addEventListener("click", () => {
    if (xr.isPresenting) {
        void xr.exit();
        return;
    }
    // enterVR must run inside the click, which is the user gesture WebXR asks for
    xr.enterVR().catch((error) => {
        hud.textContent = `Could not enter VR: ${error instanceof Error ? error.message : String(error)}`;
    });
});

window.brioGame = game;
window.brioXR = xr;
await game.ready();
if (await xr.isSupported()) {
    button.disabled = false;
    hud.textContent = "Put on the headset and press Enter VR. Arrow keys orbit on the page.";
} else {
    hud.textContent = "WebXR immersive-vr is not available in this browser. Arrow keys orbit.";
}
