# XR Study Plan: `@brio-js/xr`

Status: **Proposed** (2026-12-08). A plan for a study, not a plan of work: it lists the questions, the method and the outputs that let the maintainers decide whether and how BrioJS supports virtual and mixed reality through WebXR. Decision DL-11 of [`GAME_LIFECYCLE_STUDY.md`](../architecture/GAME_LIFECYCLE_STUDY.md) is **Open** until the study reports. Track V of [`GAME_LIFECYCLE_PLAN.md`](./GAME_LIFECYCLE_PLAN.md) holds only the study package, V-00, until then; the session rules of that plan apply.

> **Update (2026-12-22)**: the package lives in its own repository, [`brio-js/xr`](https://github.com/brio-js/xr) (ADR 0009). Paths below that start with `packages/xr` are paths of that repository.

## 1. Requirement

The maintainer's request, restated:

- Find out what BrioJS can do in virtual reality, with a Meta Quest 3S as the test device.
- Consider shipping XR as a separate module, as the MCP server is (`packages/mcp`, decision DL-07).

What the study must answer, in this order:

1. What the Quest 3S browser offers today (session modes, features, frame rates, rendering extensions), measured on the device.
2. What the engine must change to render, drive its loop, read input and play audio inside an immersive session, and which of those changes belong in core.
3. Whether a separate package is the right shape, and what it contains.
4. What frame budget a BrioJS scene can hold on the device, and which planned render features must behave differently in XR.
5. Which work packages, in which order, and which existing packages must change their design before they are written.

## 2. The engine today, against an immersive session

The evidence below is from the code at `c4a8825`. Each line is a point where an immersive session needs something the engine does not offer.

| Area | Today | What an immersive session needs |
| --- | --- | --- |
| Presentation | The visible canvas has a `2d` context (`src/game/BrioGame.ts:635-643`). The WebGL2 backend draws into its own surface and the compositor copies it with `drawImage` (`src/rendering/BrioCompositor.ts`). | Frames go to the session's framebuffer (`XRWebGLLayer` or a projection layer), from a WebGL2 context created with `xrCompatible` or made compatible with `makeXRCompatible()`. The page canvas is not shown during the session, so the 2D composite path does not apply. |
| Frame loop | `window.requestAnimationFrame` (`src/game/BrioGame.ts:1621`); `game.step(dt)` advances manually. | `XRSession.requestAnimationFrame`, whose callback receives the `XRFrame` with the poses. The window callback does not run at the headset's rate during a session. |
| Camera | `BrioCamera3D` derives its matrices from `position`, `target`, `up`, `fov` and `aspect` (`src/cameras/BrioCamera3D.ts:139-182`). | One pass per view (two eyes, sometimes more) with the projection matrix and the view transform the platform gives. Projections are asymmetric and are never derived from a field of view. |
| Render contract | `init(surface)`, then `beginFrame(viewport)` per camera and `renderMesh3D()` per object (`src/rendering/contracts/RenderBackend.ts`). | A pass that targets an external framebuffer with several viewports, or one layered target with multiview. R-01 defines the new contract; it is not frozen yet. |
| 2D layers, `ui` layers, DOM roots (U-03) | Composed on the page canvas, in screen space. | No screen space inside a headset. Interface becomes panels in the world, drawn from a texture. DOM roots do not exist in an immersive session (to verify: the DOM Overlay module targets handheld AR). |
| Units | Unitless. | WebXR poses are in meters. A game needs a declared world scale. |
| Input | Keyboard, mouse, touch, gamepad, `BrioInputMap` (`src/input/`). | Input sources: tracked controllers (with a `gamepad` in the `xr-standard` mapping), hands (25 joints each), `select` and `squeeze` events, haptic pulses. |
| Audio | No positional audio yet (S-01 is planned; listener follows a camera). | The listener follows the head pose every frame; HRTF panning becomes the expected default. |
| Testing | Playwright goldens in Chromium with SwiftShader. | No headset in CI. Sessions must be emulated, and poses must be scripted to keep runs deterministic. |

## 3. Platform facts and hypotheses

Facts gathered for this plan come from secondary sources and must be confirmed on the device in phase 1. They are written as hypotheses for that reason.

| ID | Hypothesis | Source | Verified by |
| --- | --- | --- | --- |
| H-01 | Meta Quest Browser is Chromium-based and supports `immersive-vr` and `immersive-ar` (passthrough) sessions | Meta's mixed reality page; Wikipedia version history | Phase 1 probe |
| H-02 | Hand tracking is enabled by default (since browser version 15.1) | Wikipedia version history | Phase 1 probe |
| H-03 | Depth sensing and plane detection sit behind one "Spatial" permission (since version 36.2) | Wikipedia version history | Phase 1 probe |
| H-04 | Passthrough pixels are not readable by the page; the page composes over them with transparent pixels | Meta's mixed reality page (older; written for Quest 2 and Pro) | Phase 7 |
| H-05 | The WebXR/WebGPU binding (`XRGPUBinding`) is an editor's draft, behind flags in Chrome, and experimental in Quest Browser | Babylon.js forum; xrblocks documentation; a news article citing Quest Browser 146 | Phase 8, at the time it runs |
| H-06 | A multiview extension (`OCULUS_multiview` or `OVR_multiview2`) is available on the Quest's WebGL2 and supports MSAA | Not checked for this plan | Phase 1 probe |
| H-07 | `XRWebGLLayer` exposes `fixedFoveation` on Quest, and the session reports `supportedFrameRates` | Not checked for this plan | Phase 1 probe |
| H-08 | The WebXR Layers module (projection, quad and cylinder layers) is available on Quest Browser | Not found by this plan's search | Phase 1 probe |

Consequence of H-05: the study and every first package target **WebGL2**. WebGPU in XR is revisited after G-03, from the status at that time.

## 4. Module shape: options

| Option | What it is | For | Against |
| --- | --- | --- | --- |
| A. Entry point of core (`@brio-js/core/xr`) | XR code inside the core package, behind its own export | One version; no peer dependency | Grows the core package for every user; XR moves at the speed of browser features, which are still drafts |
| **B. Separate package `@brio-js/xr` in `packages/xr`** | Same pattern as `packages/mcp` (DL-07): own `package.json`, lockfile, CI job and release; core as a peer dependency | Matches the maintainer's request; core keeps only small hooks; XR can release on its own cadence | One more version pair to keep compatible |
| C. Recipes only | Examples that drive WebXR directly against public engine surface | No new package | Every game repeats session, input and comfort code; the core hooks are still needed |

Recommendation: **B**, with these differences from the MCP package, which the study confirms or corrects:

- `@brio-js/xr` is a **runtime** package: game code imports it and it ships in game bundles. It therefore keeps the rules of core: **zero runtime dependencies**, no import side effects, no allocation in the frame, TSDoc on public symbols. DL-06 allowed dependencies for tooling only; it does not cover this package.
- Core gains only hooks that are useful without XR, the principle the MCP package follows with its devtools hook (MCP plan section 4.2). Candidates, to be validated by the spikes of phases 2 and 3:
  - **Frame driver**: a way to hand the loop to another scheduler (the XR session), which also serves the headless mode of M-02 and tests.
  - **External views**: a 3D camera that accepts view and projection matrices from outside, per view, which also serves custom rigs and render-target cameras.
  - **External presentation target**: a 3D pass rendered into a framebuffer the backend did not create, with several viewports or layers. This belongs in the R-01 contract.
  - **Input sources**: a public way for a package to feed `BrioInputMap` with new devices, which also serves X-05 (injection) and U-06 (touch controls).
  - **Listener pose**: S-01 reads the listener from a pose, not only from a camera.
- Peer dependency on the first core version that has the hooks. An incompatible pair fails at session start with one message that names both versions, as MCP plan acceptance criterion 4 asks.

## 5. Study phases

Each phase lists its questions, method and output. Spike code lives on throwaway branches (`spike/xr-*`) that are never merged; only the findings land, in the study document. Phases 0 to 3 do not depend on any package of the lifecycle plan and **should run before the contract of R-01 is fixed**, because their findings change it.

### Phase 0: device and development loop

- Questions: how a developer runs a local build on the headset, debugs it and reads its console.
- Method: developer mode on the Quest 3S; `adb reverse tcp:<port> tcp:<port>` so the headset reaches the development server as `localhost` (WebXR requires a secure context); remote inspection from a desktop Chromium (`chrome://inspect`); an emulator on the desktop (Meta's Immersive Web Emulator extension) for iterations without the headset.
- Output: a section for `CONTRIBUTING.md` ("Running on a headset"); the Quest Browser version used for every later measurement.

### Phase 1: capability probe

- Questions: H-01 to H-08; supported frame rates; recommended framebuffer size per eye; WebGL2 extensions; reference spaces (`local`, `local-floor`, `bounded-floor`, `unbounded`).
- Method: one standalone page with no engine, which calls `isSessionSupported`, requests each optional feature in turn, and prints a JSON report. Kept as a tool in `packages/xr/tools/` once the package exists, so the probe can be rerun on later browser versions and on other headsets.
- Output: the capability table of the study, with device, browser version and date.

Tool (2026-12-17; in `brio-js/playground` since 2026-12-22): `public/xr-check/` (`/xr-check/` on the playground, HTTPS, so it opens in the headset browser without a local server) reports the device side of this phase (WebXR modes, GPU renderer, multiview and timer extensions) and, after a run, the session side (frame rates, framebuffer size, native scale, features) with frame intervals and the CPU time of the engine step. Its box count, shadow, resolution scale and frame rate settings give a first version of the phase 2 budget table with the engine instead of a raw renderer.

First results (2026-12-18, Meta Quest 3S, Quest Browser 158 / Chrome 158, Adreno 740, 3 cores). Supported frame rates are 72, 80, 90 and 120 Hz. `immersive-vr` and `immersive-ar` are both offered, `OVR_multiview2` is present, and there is no GPU timer query. Entering VR from the headset's own browser worked first time. The runs, with `@brio-js/xr` and one draw call per box:

| Boxes | Shadows | Scale | Target | fps | Interval p50 / p95 / max (ms) | Engine step p50 (ms) | Draw calls (both eyes) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 6 | off | 1 | 90 Hz | 90 | 11.1 / 11.7 / 12.6 | 0.4 | 4 |
| 800 | on | 1.25 | 120 Hz | 62 | 13.9 / 27.1 / 31.2 | 3.2 | 2325 |
| 1500 | on | 1.25 | 120 Hz | 43 | 19.6 / 40.2 / 268.1 | 5.1 | 4051 |

The heavy runs are bound by the GPU, not by the engine step. The likely costs are the 1.56x pixels of scale 1.25, the 3x3 shadow filter, one shadow map per eye, and thousands of draw calls. Instancing and multiview are the large levers still missing. Two findings were fixed right after: shadows vanished near the edge of each eye because culled casters never reached the shadow map, and the shadow pass allocated about 10 bytes per caster per frame. The eyes now share one shadow map per frame. The single 268 ms frame was one of the freezes seen in the headset. The page now lists every gap over 50 ms, with the engine step that ran in it, the browser's long tasks and the heap before and after, so the next run can tell the engine, garbage collection and the browser apart. The framebuffer size and fixed foveation level of the layer are now also recorded: the first report missed them because the layer applies one frame after the session starts.

### Phase 2: raw WebGL2 rendering spike

- Questions: cost of two viewport passes against multiview; MSAA cost on the tiled GPU; effect of fixed foveation and of `framebufferScaleFactor`; how many draw calls and triangles fit in a frame at 72 and 90 Hz; cost of one full-screen pass (the shape of R-06's effect chain and tone mapping pass).
- Method: a minimal WebGL2 renderer of instanced cubes in a session, with each variable switched at runtime; timings from the frame callback and from Meta's on-device performance overlay.
- Output: a budget table (draw calls, triangles, full-screen passes per frame) for the Quest 3S, which replaces guesses in the design of track V. When F-03 exists, the scenes move into its harness.

### Phase 3: engine spike

- Questions: every place where the engine assumes a page canvas, a window frame callback or a camera built from `lookAt`; how a BrioJS 3D example looks and performs in the headset.
- Method: on `spike/xr-engine`, render one existing 3D example into the session by bypassing the compositor: the WebGL2 backend draws straight into the layer's framebuffer, once per view, with the view's matrices. Measure it against the phase 2 budget.
- Output: the list of breaks with file references, and the proposed core hooks of section 4 with their signatures. These go to the maintainer as review notes on R-01 before its slice 2.

Status (2026-12-16): done without a device, on the maintainer's request. The engine was changed on `feat/xr-module` instead of a throwaway spike branch: the three hooks of section 4 became general core APIs (frame driver, camera views, presentation target) and `packages/xr` drives them. The breaks found were the ones listed in section 2: the loop scheduled only by `requestAnimationFrame`, the 3D camera built only from `position`/`target` with the aspect forced by the compositor, and the WebGL2 backend always compositing its private canvas onto the 2D canvas. The measurement against the phase 2 budget waits for the Quest 3S.

### Phase 4: input and comfort

- Questions: how controllers and hands map onto `BrioInputMap` actions and axes; how to expose poses (grip, aim, joints) without allocation; haptics; which locomotion forms the package provides as API and which stay recipes.
- Method: a spike scene with teleport, snap turn and smooth movement with a comfort vignette; a short written comfort protocol (session length, symptoms) applied by the maintainer.
- Output: the input design, and the engine and developer split in the form of section 4 of the lifecycle study. Locomotion rules (teleport arcs, snap angles) are recipes unless the maintainers decide otherwise.

### Phase 5: interface in the world

- Questions: how canvas widgets (U-02) become panels in the world through a render target (R-01, T-07); pointing with a controller ray (P-02 queries); text legibility at the headset's resolution; whether DOM Overlay or quad layers help on this device.
- Output: the interface design for XR and the limits to add to the capability matrix.

### Phase 6: audio

- Questions: the cost of HRTF panning per voice on the device; whether S-02's voice budget needs a lower default in XR; the latency between head motion and the listener update.
- Method: the S-01 design with a listener driven by the head pose; a scene of looping emitters around the player.
- Output: defaults for XR (panning model, voice budget) and changes to S-01 and S-02, if any.

### Phase 7: mixed reality

- Questions: what passthrough allows (H-04); hit testing, anchors, planes, meshes and depth on the Quest 3S; whether an occlusion mask from depth fits in the frame budget.
- Output: a capability list and a proposal for later packages. Expected priority: P3, after virtual reality works.

### Phase 8: WebGPU and XR

- Questions: the status of H-05 when the phase runs; what G-01 to G-03 need to present into an XR layer.
- Output: a note for track G. Runs only after G-03.

### Phase 9: testing

- Questions: how to run XR scenes in CI without a headset; how to script poses so a run is deterministic; whether stereo frames can have goldens.
- Method: evaluate a WebXR emulation runtime that installs a `navigator.xr` polyfill in Playwright (Meta's Immersive Web Emulation Runtime; check its license under ADR 0007 before use, as a development dependency of `packages/xr` only), with pose recordings in the style of X-05.
- Output: the test strategy for track V.

Status (2026-12-16): a hand-written emulation (`e2e/tools/fakeXR.ts`, an init script) replaced the Immersive Web Emulation Runtime, so no dependency or license review was needed. It provides `navigator.xr`, `XRWebGLLayer` and `makeXRCompatible`, two 480 x 480 eyes side by side (IPD 64 mm, 90 degree field of view) and a scripted head pose. `e2e/xr.spec.ts` reads the layer image and checks measurable properties instead of goldens: per-eye coverage, horizontal disparity that falls with distance, the scene moving right when the head turns left, objects shrinking when the origin moves back, and the page canvas taking over after `exit()`.

### Phase 10: write-up

- `docs/architecture/XR_STUDY.md`: findings of phases 0 to 9, with sources.
- An ADR for the core hooks (the layout is in ADR 0009, one repository per deliverable). DL-11 confirmed the separate package on 2026-12-15.
- Track V in `GAME_LIFECYCLE_PLAN.md` with confirmed packages, replacing the draft of section 6.
- A stone `xr` in `packages/xr` when code exists; glossary terms (XR Session, View, Reference Space, Input Source, Locomotion).

## 6. Draft work packages (replaced by the study)

Listed to show the expected size and dependencies. None of them starts before the phase 3 report sets the core hooks.

| Package | Content | Depends on |
| --- | --- | --- |
| V-01 Core hooks | Frame driver, external views, external presentation target, input source registration, listener pose, `xrCompatible` context option | R-01, S-01 (listener), X-05 (input) |
| V-02 Package skeleton | `packages/xr`, CI job, release workflow, version check against core, the probe tool | M-01 (pattern), V-01 |
| V-03 Immersive VR session | Session lifecycle, reference spaces, world scale, stereo rendering with one pass per view, frame rate selection, foveation and resolution settings | V-02 |
| V-04 Multiview | One pass for both eyes when the extension exists; fallback to V-03 | V-03, measurement of phase 2 |
| V-05 Input | Controllers, hands, haptics, poses, mapping to `BrioInputMap` | V-03 |
| V-06 Locomotion and comfort | Teleport, snap turn, vignette as API or recipes, per phase 4 | V-05, P-02 |
| V-07 Interface in the world | Panels from canvas widgets, ray pointing | V-05, U-02, T-07 |
| V-08 Mixed reality | Passthrough sessions, hit test, anchors, planes | V-03, phase 7 |
| V-09 Example | `examples/xr-room`: original content, controllers and hands, a world panel, positional audio | V-03 to V-07 |

## 7. Effects on packages already in the plan

These are design requirements for existing packages, raised now so that they are not built in a way XR must undo. Each one is cheap if taken into account when the package is written.

| Package | Requirement from XR |
| --- | --- |
| R-01 | A pass can target a framebuffer the backend did not create, with several viewports or array layers, and view and projection matrices given per view. |
| R-06 | Full-screen passes are expensive on the headset's tiled GPU (measured in phase 2). Keep the in-fragment tone mapping path that R-06 already keeps as a fallback, and let a game run with an empty effect chain at no cost. |
| Q-01 | Render scale in XR is the layer's `framebufferScaleFactor`; the setting should map onto it rather than add a second target. |
| T-03 | 3D particle billboards face the camera in the vertex shader, from the view matrix of the pass, so each eye sees them correctly and multiview works. |
| T-07 | `BrioSprite3D` billboards follow the same rule as T-03. |
| S-01 | The listener reads a pose (position, forward, up); a camera is one source of it. |
| X-05 | Recordings can hold XR poses and input source events, so XR replays are deterministic. |
| A-05 | `animator.attach()` covers objects held in a hand: a hand joint or controller pose as the parent. |

## 8. Size and order

| Phase | Size | Needs |
| --- | --- | --- |
| 0, 1 | S | The headset |
| 2 | M | Phase 1 |
| 3 | M | Phase 2 |
| 4, 5, 6 | M each | Phase 3; phases 5 and 6 can wait for U-02 and S-01 |
| 7 | S to M | Phase 3 |
| 8 | S | G-03 |
| 9 | S | Phase 3 |
| 10 | S | The phases that ran |

The first report to the maintainers comes after phase 3: device capabilities, budgets, the list of breaks and the proposed core hooks. That is enough to decide DL-11 and to review the contract of R-01. Phases 4 to 9 refine the packages after the decision.

## 9. Risks

| Risk | Mitigation |
| --- | --- |
| XR features are drafts that change between browser versions | Feature detection for every optional feature; the probe tool reruns per browser version; the package releases on its own cadence |
| The frame budget on a mobile headset is far below a desktop GPU | Budgets measured in phase 2 before any design; the low-fidelity kit (R-13) and LOD (R-09) as the expected path for XR content |
| Core grows XR-specific code | Only hooks that serve another use land in core (section 4) |
| Simulator sickness during testing | Short sessions, the comfort protocol of phase 4, stable frame rate before any content work |
| No headset in CI | Emulation runtime and scripted poses (phase 9); device runs are manual and recorded with the browser version |

## 10. Sources

Read for this plan on 2026-12-08. Secondary sources are marked; phase 1 confirms them on the device.

- Meta, [Mixed Reality Support in Browser](https://developers.meta.com/horizon/documentation/web/webxr-mixed-reality/) (older page; written for Quest 2 and Quest Pro).
- Wikipedia, [Meta Quest Browser](https://en.wikipedia.org/wiki/Meta_Quest_Browser) (version history; secondary).
- Babylon.js forum, [WebXR/WebGPU Binding](https://forum.babylonjs.com/t/webxr-webgpu-binding/63712) (secondary).
- xrblocks documentation, [WebGPU](https://xrblocks.github.io/docs/manual/WebGPU/) (secondary).
- Mainstay Digital, [WebGPU Ships in Every Major Browser Engine, Giving WebXR a GPU-Native Rendering Path](https://mainstaydigital.com/newsroom/webgpu-baseline-2026-webxr-unified/) (secondary).
- To read in phase 1: the WebXR Device API, WebXR Layers, Hand Input, Hit Test, Anchors and the WebXR/WebGPU Binding specifications at the Immersive Web Working Group, and Meta's Quest Browser release notes.
