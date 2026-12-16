# @brio-js/xr

Immersive virtual reality for BrioJS games through WebXR. Private while the measurements on a headset (phases 0 to 2
of `docs/plans/XR_STUDY_PLAN.md`) are pending; it is built with the repository (`npm run build`) into
`packages/xr/dist`.

```ts
import { BrioGame, BrioCamera3D } from "@brio-js/core";
import { BrioXR } from "@brio-js/xr";

const game = new BrioGame({ dimension: "3d", renderBackend: "webgl2" });
const camera = new BrioCamera3D("cam", { position: { x: 0, y: 1.6, z: 2 }, target: { x: 0, y: 1.6, z: 0 } });
// ... preload, load and update as usual

const xr = new BrioXR(game, camera);
if (await xr.isSupported()) {
    button.onclick = () => xr.enterVR(); // must run inside a user gesture
}
xr.onSessionEnd(() => console.log("back on the page"));
```

- `enterVR()` starts an `immersive-vr` session, renders `camera` once per eye into the headset and hands the game loop
  to the session. `exit()` ends it; the game goes back to the page with its state intact.
- `origin` (`position`, `yaw`) is where the player stands in the world: move it for locomotion and snap turns. When a
  session starts it is placed at the camera, facing the camera target.
- `worldScale` (option) sets how many world units one real meter covers.
- `head` is the head pose in world space, updated before every game step.
- `referenceSpaces` (option, default `["local-floor", "local"]`) lists the tracking spaces to try, in order.
- Needs the `"webgl2"` backend. 2D layers and `ui` layers stay on the page.

Not covered yet: controllers and hands (read `xr.session.inputSources` meanwhile), layers other than the base layer,
mixed reality. See `examples/3d-vr-gallery` for a scene with thumbstick locomotion.

WebXR needs a secure context. To try a local build on a Quest, connect it over USB and run
`adb reverse tcp:8080 tcp:8080`, then open `http://localhost:8080/examples/3d-vr-gallery/` in the headset browser.
