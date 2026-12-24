# BrioJS Roadmap and Known Issues

This page tracks what is known to be broken or limited in the current release and what is planned next. The
current plan is [`docs/plans/GAME_LIFECYCLE_PLAN.md`](./plans/GAME_LIFECYCLE_PLAN.md) (adopted 2026-11-16): the work
needed for complete 2D and 3D games (render core, skeletal animation and rigging, level of detail, WebGPU, upscaling,
particles, interface in two tiers with a React package, positional audio, physics). Its evidence is in
[`GAME_LIFECYCLE_STUDY.md`](./architecture/GAME_LIFECYCLE_STUDY.md) and
[`RENDER_QUALITY_AND_WEBGPU_STUDY.md`](./architecture/RENDER_QUALITY_AND_WEBGPU_STUDY.md), and
[the plan in `brio-js/mcp`](https://github.com/brio-js/mcp/blob/main/docs/PLAN.md) covers the `@brio-js/mcp` package, and
[`XR_STUDY_PLAN.md`](./plans/XR_STUDY_PLAN.md) plans the study of WebXR as a separate `@brio-js/xr` package. The design of the earlier work
packages it cites is in [`docs/plans/ENGINE_COMPLETION_PLAN.md`](./plans/ENGINE_COMPLETION_PLAN.md), with its evidence in
[`ENGINE_COMPLETION_STUDY.md`](./architecture/ENGINE_COMPLETION_STUDY.md). The older
engineering checklist lives in [`TODO.md`](../TODO.md); architecture decisions are in
[`docs/adr/`](./adr/).

The "Planned next" and "Later" lists below predate the current plan; the plan's order of work replaces them until
the maintainers choose the scope of the next version. Items merged into `develop` after a release are listed under
"Done on `develop`".

Last updated: 2026-12-21 (v0.4.0).

## Known issues

| Area                 | Issue                                                                                                                                                                                                                                | Workaround                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Input                | Gamepad buttons pressed and released between two polls are missed (the Gamepad API has no button events); polls latch edges until the end of the frame.                                                                              | Use `isDown()` for gamepad actions that must not be missed.                                                                                 |
| Physics              | Rigid bodies (`object.body`) are separated by one pass per fixed step, not an iterative solver: stacks of bodies jitter and fast bodies can pass through thin colliders. Objects without a body are not separated.                   | Use a smaller `game.fixedTimestep` for fast bodies; for objects without a body, call `BrioCollision.resolveCollision()` in `fixedUpdate()`. |
| Save states          | `game.saves` restores a save after a reload by matching objects by name; objects created only at run time come back as plain `BrioObject2D` / `BrioObject3D`.                                                                        | Register such objects from `load()`, or recreate them from the `warnings` of `load()`.                                                      |
| Canvas2D 3D fallback | Triangles are depth-sorted by centroid (Painter's Algorithm, no z-buffer), so large triangles such as a 2-triangle ground plane can cover objects standing on them.                                                                  | Subdivide large surfaces: `BrioMesh.createPlane(name, w, d, segments)`. GPU backends are not affected.                                      |
| Canvas2D 3D fallback | No texture sampling: textured materials render with their base color.                                                                                                                                                                | Use the WebGL2 backend (the default where available).                                                                                       |
| Tile maps            | Flipped, rotated and animated tiles, isometric/hexagonal maps, infinite maps, compressed Tiled data and `.tmx` files are not supported; only the first tileset's `firstgid` is applied.                                              | Export orthogonal maps as JSON with CSV layers and a single tileset.                                                                        |
| Text                 | `BrioText` uses the fonts the page provides; a web font that has not loaded yet is measured with the fallback font.                                                                                                                  | Await `document.fonts.load()` before `game.load()`.                                                                                         |
| Scenes               | `game.setScene()` for a scene with `preload()` / `load()` completes asynchronously.                                                                                                                                                  | `await game.ready()` before touching the scene content.                                                                                     |
| Packaging            | ESM only: `require("@brio-js/core")` from CommonJS fails.                                                                                                                                                                            | Use `import` (or `await import("@brio-js/core")` from CommonJS).                                                                            |
| Bundle size          | The 3D backends and model loaders are split out, but `BrioGame` still references the 3D object, camera and math classes, so a 2D-only game bundles about 164 kB minified (48 kB gzip; the backends and loaders add 29 kB on demand). | None yet; see "Before 1.0".                                                                                                                 |
| glTF                 | Skinned meshes render in their bind pose; animations are ignored.                                                                                                                                                                    | Bake animations or use static meshes.                                                                                                       |

## Before 1.0

- **Public API surface review (open).** Everything exported from `src/index.ts` becomes a SemVer contract at 1.0.
  Today the package root also exports engine internals that games rarely need: `ECSWorld`, `ComponentStorage`,
  `ComponentMask`, `DirtyFlag`, `StorageLayoutFlag`, `Canvas2DBackend`, `WebGL2Backend`, the model loaders
  (`GLBLoader`, `GLTFLoader`, `OBJLoader`), `TextureRegistry`, `BrioUtils`, `PlatformAdapter`, the CSS helper types
  and the debug overlay types (`CanvasFPSPosition`). Before 1.0 each one is either kept as public API, marked
  `@experimental`, or moved to a subpath export (for example `@brio-js/core/internals`). The same review decides
  whether `BrioGame` gets typed asset and object names (generics) and whether 2D games can drop the remaining 3D
  classes from their bundle (a `@brio-js/core/3d` subpath or an injected 3D module).
- **Visual regression for every example in Firefox and WebKit in CI** (they run opt-in today).

## Planned next

- **WebGPU backend** with hand-written WGSL variants, `createRenderPipelineAsync` pipeline cache, and per-frequency
  bind groups, sharing a `GpuResourceCache` with WebGL2 (plan in
  [`RENDERING_STUDY_THREEJS.md`](./architecture/RENDERING_STUDY_THREEJS.md)).
- **UI widgets** on the `"ui"` layer (buttons, panels, bars) with keyboard/gamepad focus, built on `BrioText`.
- **Unified render stats** across backends (programs and GPU memory; 3D draw calls and triangles are in
  `game.renderStats` on `develop`).
- **Particles** (2D first).

## Later

- Image-based lighting, cascaded shadow maps and shadows from point and spot lights.
- glTF skinning and animation (`BrioAnimator3D`) and animation state machines.
- Mesh colliders and joints (P-04).
- Particles and scene transitions.
- Declarative scene documents (`BrioSceneDocument`) and the MCP server for agentic game authoring
  ([ADR-0006](./adr/0006-mcp-agentic-game-authoring.md)).
- Networking and PWA packaging.
- WebXR (virtual and mixed reality): under study, see [`XR_STUDY_PLAN.md`](./plans/XR_STUDY_PLAN.md).

## Done on `develop` (unreleased)

Nothing yet: the details of each change go under `[Unreleased]` in [`CHANGELOG.md`](../CHANGELOG.md).

## Done in v0.4.0

The details are under `[0.4.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- Render core: render contract v2 (`beginPass`, `submit`, `endPass`, `present`, `capabilities`, `stats`,
  `release`, `finish`), with one composite per source instead of one per pass, and render targets
  (`BrioRenderTarget`). Backends written against the first contract keep running as `LegacyRenderBackend`.
- 2D on the GPU: sprites of `"dynamic"` and `"ui"` layers draw as instanced quads on WebGL2 (`renderer2D`, `"auto"`
  by default).
- Scale: automatic instancing (`game.rendering.autoInstancing`, on by default), `BrioInstancedMesh` with per-instance
  tints and grid culling, and `BrioStaticBatch` for props placed once.
- Assets: glTF files compressed with meshoptimizer through the `@brio-js/core/meshopt` entry point.
- Hooks for immersive rendering: `game.frameDriver`, camera `views` with one shadow map per frame for all views, and
  `WebGL2Backend.setPresentationTarget()`, used by the `@brio-js/xr` package (not published yet).
- Fixes: culling of sheared objects, shadows of casters out of view, a second press before the next frame in
  `BrioInputMap`, and allocations of a moving camera and of the shadow pass.

## Done in v0.3.0

The details are under `[0.3.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- 3D look: point and spot lights, metallic-roughness (`"standard"`) shading with emissive materials, directional
  shadow maps, tone mapping, exposure and fog per camera, custom GLSL hooks (`BrioShader`), texture filter and wrap
  modes, and a visible error material for shaders that fail to compile.
- Animation and logic: `BrioTween` with `BrioEasing`, per-object sprite clips (`BrioSpriteAnimator`), systems with
  frame phases (`game.systems`), a command buffer for structural ECS changes, and an error boundary in the frame loop.
- Audio: positional 2D and 3D sound (`game.audio.playAt()` / `playOn()`), music with crossfades and loop regions
  (`game.music`), ducking, custom buses and a voice budget with virtual voices.
- Interface: state stores, requests and notices (`game.state`, `game.ui`), DOM roots over the canvas, touch controls
  (`BrioVirtualStick`, `BrioVirtualButton`), and a dialogue runner with text reveal (`BrioDialogue`,
  `BrioTextReveal`), shown by the new `2d-visual-novel` example.
- Storage v2: per-game namespaces, OPFS files, file export and import, batched IndexedDB access and quota handling.
- Tools: input injection, recording and replay, a profiler with a stats overlay, 3D wireframe and bounds views, frame
  capture on every backend, and scripted benchmarks (`npm run bench`).
- glTF: correct accessor decoding (signed, normalized, sparse), `KHR_mesh_quantization`, extension decoders
  through `BrioModel.registerExtension()`, and the scene tree (nodes and hierarchy) with load limits.
- Physics: rigid bodies simulated in the ECS fixed phase (`object.body`), queries (`game.physics` raycasts, overlaps
  and shape casts, `game.pick`) and character bodies (`BrioCharacterBody2D` / `BrioCharacterBody3D`).
- Cameras: orbit, first-person and third-person controllers, 3D follow and shake.
- Saves: `game.saves` with slots, migrators, `.briosave` files and restore after a reload.
- Rendering core: a shared render list with packed sort keys.
- Quality: `BrioConsole` diagnostics, prefixed public names with deprecated aliases, and a type gate that rejects
  `any` and checker bypasses in the engine, tests, end-to-end specs and showcase (now `brio-js/playground` and `brio-js/website`).

## Done in v0.2.0

- Engine-drawn text (`BrioText`), collision events, tile map rendering with Tiled import, `BrioInputMap`, Pointer
  Lock, high-DPI rendering, `resize()` and `useFullScreen("fit")`, load progress, asset unloading and scene removal
  with reference counting, per-object 3D frustum culling, generic `instantiate()`, complete checkpoints, snapshot
  format v3, on-demand 3D backends and model loaders, and a Playwright end-to-end suite (Chromium in CI, Firefox and
  WebKit opt-in) that also covers WebGL context loss.

## Recently fixed (v0.1.0)

- The renderer cascade now tries the next backend when one fails to initialize, instead of jumping to Canvas2D.
- `BrioMesh.createSphere` produced clockwise triangles, so spheres rendered inside-out under backface culling.
- The Canvas2D rasterizer now clips triangles against the near plane (vertices behind the camera no longer project
  mirrored across the screen).
- `BrioCamera2D.follow` smoothing no longer depends on the frame rate.
- Meshes and materials of different models no longer collide in the shared registries (names are namespaced as
  `"<model>/<name>"`).
- Child parts created by `BrioModel.instantiate` are registered in the ECS and covered by checkpoints.
- Model loaders reject hostile files (oversized buffers or images, out-of-bounds accessors, cyclic node graphs).
