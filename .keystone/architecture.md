# Architecture

## 1. System Overview

BrioJS is a single-package library with two strictly separated layers:

- **Public surface (ergonomics and teaching)**: concrete object-oriented classes (`BrioGame`, `BrioScene`,
  `BrioObject2D`, `BrioObject3D`, `BrioCamera2D`, `BrioCamera3D`, `BrioLight`, assets) plus pure, tree-shakeable
  utility functions (`vec2`, `vec3`, `mat4`, `quat`, `BrioMath`, `BrioCollision`).
- **Internal core (performance)**: a data-oriented ECS (`ECSWorld`, `ComponentStorage`) that stores state as
  Structure of Arrays in contiguous `TypedArray`s. Public objects are thin handles over ECS slots.

Everything runs on the main thread today. Web Workers with `OffscreenCanvas` (ADR 0003) are part of the target
architecture, not of the current implementation. `docs/architecture/TARGET_ARCHITECTURE.md` describes the target;
`README.md` (Status) and `docs/ROADMAP.md` describe what exists now.

## 2. Technology Stack

- **Language**: TypeScript with `strict: true` plus `noImplicitOverride`, `noImplicitReturns`,
  `noFallthroughCasesInSwitch`, `noUnusedLocals` and `noUnusedParameters`, compiled by `tsc` to ESNext ES modules
  (`dist/`), `.js` extensions added by `ts-add-js-extension`. ESM only, `sideEffects: false`.
- **Runtime dependencies**: none.
- **Rendering**: backend cascade through `RenderBackend` contracts; implemented: WebGL2 (UBO for lights) and a Canvas2D
  rasterizer with a software 3D projector, both loaded on demand with `import()` (code-split by bundlers). WebGPU is
  planned (layer L8 of the lifecycle plan) and plugs in through `registerBackend()`, whose factories may be asynchronous.
- **Audio**: Web Audio (`BrioAudioMixer` with master/bgm/sfx buses, unlock on first gesture), `HTMLAudioElement`
  fallback.
- **Persistence**: `BrioSerializer` (binary ECS snapshots in `ArrayBuffer`, format v3 with per-section strides, every
  earlier version readable, optional JSON translation) and
  `BrioStorage` (memory, sessionStorage, localStorage, IndexedDB, OPFS, file export and import, per-game namespaces).
- **Tooling**: Vitest 5 + jsdom 30 (Node 22+), Playwright (`e2e/`, real browsers against `examples/`), TypeDoc,
  Prettier (4 spaces, width 100), esbuild (bundle size measurement in `benchmarks/` only). CI on GitHub Actions
  (Node 22 and 24: typecheck, tests, build, package content check; separate jobs run the Playwright suite and the
  benchmarks in Chromium, the latter keeping its JSON as an artifact); every push to `main` publishes the
  `package.json` version to npm with provenance and creates its `v<version>` tag and GitHub release, once
  (`.github/workflows/release.yml`); its `xr` job does the same afterwards for `packages/xr` (`@brio-js/xr`, tag
  `xr-v<version>`).

## 3. Structure and Patterns

- **Directory layout** (`src/`, single entry `src/index.ts`):
  - `ecs/`: `ECSWorld`, `ComponentStorage` (SoA buffers, pooling, generational handles), `ECSCommandBuffer`,
    `BrioAssetIdTable` (interned asset ids).
  - `game/`: `BrioGame` (entry point, loop, presets), `BrioSystems` (`game.systems` phases), `BrioUpdater`,
    `BrioAssetManager` with `BrioAssetMap`, `BrioCanvasBackground`, legacy sprite renderer.
  - `core/`: `BrioScene`, `BrioLayer`, `BrioViewport`, `BrioRegistry`, `BrioTimer`.
  - `objects/`: `BrioObject2D/3D`, `BrioText` (a `BrioObject2D` drawn with Canvas2D text), `BrioTransform2D/3D`,
    `BrioLight` (facades over the ECS).
  - `cameras/`: `BrioCamera2D`, `BrioCamera3D` (`screenToRay`, `ndcToRay`, follow, shake).
  - `rendering/`: `BrioRenderer` (backend cascade), `BrioCompositor`, `WebGL2Backend`, `Canvas2DBackend`,
    `BrioTileMapRenderer` (chunked tile map drawing), `contracts/RenderBackend.ts`, `gpu/RenderList.ts` (draw
    lists shared by GPU backends), lighting and color helpers.
  - `assets/`: textures, sprites, atlases, meshes, materials, models, audio, tile maps; `assets/loaders/` (GLB, glTF,
    OBJ, `ModelLoaderLimits`).
  - `animation/`: `BrioSpriteAnimator`, `BrioTween`, `BrioEasing`.
  - `audio/`: `BrioAudioMixer` (buses, ducking, voice budget), `BrioSpatialAudio` (`game.audio`), `BrioMusicPlayer`
    (`game.music`).
  - `ui/`: the interface contract of ADR 0008 (`game.ui`, `game.state`): state stores, requests and notices, DOM
    roots, virtual controls, `BrioDialogue`, `BrioTextReveal`.
  - `input/` (keyboard, mouse, touch, gamepad, virtual controls, `BrioInputMap` actions, injection and replay),
    `physics/` (`BrioRigidBody`, `SpatialHash2D`, `SpatialOctree3D`, the collision event tracker), `math/`,
    `storage/`, `debugging/` (`game.debugging`: console, overlays, profiler), `tools/` (platform adapter, shared
    sort, CSS and key types).
  - `tests/` mirrors `src/`; `e2e/` runs the examples in browsers; `benchmarks/` holds scripted performance scenes
    and their runner (`npm run bench`); `examples/` holds runnable 2D and 3D projects with
    procedural assets.
  - `showcase/`: the public website (landing page, demo games, playground IDE), a separate Vite package that bundles
    the engine from `src/` and deploys to Vercel; see its stone. It is not part of the npm package.
- **Design patterns**:
  - `BrioGame` is the single entry point and accepts the presets `"2d"`, `"3d"`, `"hybrid"` or a `BrioGameConfig`. The
    `"2d"` preset allocates no 3D transform buffer and rejects `BrioObject3D`.
  - 2D and 3D are separate concrete classes (ADR 0004) so 2D games do not pay for 3D memory.
  - Objects hold an `(entityId, entityGeneration)` handle; getters, setters and the atomic vectors (`BrioVec2`,
    `BrioVec3`, `BrioQuat`) read and write the ECS `TypedArray`s directly with dirty flags (ADR 0002).
    `destroyEntity`/`clear` bump the generation and `destroy()` unbinds the transform, so stale handles never write
    into recycled slots; snapshot restores rebind handles with `bindECS(storage, id, adopt = true)`.
  - `instantiate()`/`destroy()` recycle entities in O(1); sprite sheets and atlases share decoded images through `TextureRegistry` (`BrioSprite` still loads its own `Image`).
  - Lifecycle: `preload()` (async assets), `load()` (initial content), `update()` per frame, `fixedUpdate()` at
    `fixedTimestep` with optional interpolation; `game.step(dt)` advances manually; `game.random` is a seeded
    `BrioRandom` (xoshiro128**) saved in checkpoints.
- **Data flow per frame**: input frame start and gamepad poll -> interface requests (`game.ui`) -> timers ->
  `"preFixed"` systems -> fixed steps (`fixedUpdate()`, scene `onFixedUpdate()`, `"fixed"` systems) -> `update()` ->
  active scene step -> `"update"` systems -> collision events (2D, then 3D) -> `"postUpdate"` systems -> cameras ->
  `"preRender"` systems -> ECS command playback -> positional audio and voice ranking -> `BrioCompositor` composes the game content, then the active scene:
  2D passes per `BrioCamera2D` viewport (tile maps, then objects, per layer) -> 3D passes per `BrioCamera3D`
  (frustum-culled per object); finally the `ui` layers of every source -> input frame end (`game.input`, then the
  controllers) -> state store changes and notices delivered to the interface. Layers are `static` (offscreen cache per camera), `parallax`, `dynamic` (culled) or `ui` (screen
  space). Everything is drawn in logical pixels on a canvas whose backing store is `game.pixelRatio` times larger.
  Hot loops iterate dense arrays (`BrioRegistry`) with module-level comparators.

## 4. Integration Points

- **Browser APIs**: WebGL2, Canvas2D, Web Audio, Gamepad, Pointer/Touch, Web Storage, IndexedDB.
- **Asset formats**: glTF 2.0 / GLB, OBJ/MTL, PNG/JPEG/GIF/WebP; loaded asset names are namespaced as
  `"<model>/<name>"`; loaders enforce `ModelLoaderLimits` against malformed or hostile files.
- **Distribution**: npm (`@brio-js/core`, `files` whitelist: `dist`, README, LICENSE, GLOSSARY, CHANGELOG, THIRD_PARTY_NOTICES) and CDNs
  such as jsDelivr.
- **Planned**: MCP server for agentic game authoring (ADR 0006, `docs/architecture/MCP_GAME_AUTHORING.md`).

## 5. Constraints

- Zero runtime dependencies (ADR 0001).
- No allocation in the game loop: no `Array.from`, unconditional `.sort()`, `JSON.stringify` or per-frame closures.
- Tree-shaking: modular exports without import side effects. Known gap: `BrioGame` still references the 3D object,
  camera and math classes (the backends and loaders are already split out), so 2D games bundle them.
- The public surface exported by `src/index.ts` is reviewed before 1.0 (`docs/ROADMAP.md`, "Before 1.0"); until then
  internals such as `ECSWorld` or `WebGL2Backend` are exported but not part of the stability promise.
- Strict ubiquitous language from `GLOSSARY.md`: one name per concept, aliases only for configuration presets.
- Tests require Node 22+; the published package declares `node >= 18` for tooling consumers.

## 6. Stone Index

Generated by `keystone stone create` and `keystone stone doctor --fix`. Do not edit between the markers.

<!-- keystone:index:start -->
| Stone | Type | Location | Summary |
| --- | --- | --- | --- |
| `benchmark-site` | integration | [benchmarks/site](../benchmarks/site/.stone.benchmark-site.md) | The benchmark website (bm.briojs.gregorium.com): real-asset scenes stepped at a fixed 1/60 s by a runner that records frame times, pacing, CPU and GPU cost, on the development build and every published release, exported as versioned JSON reports and compared side by side. |
| `xr` | module | [packages/xr](../packages/xr/.stone.xr.md) | Separate @brio-js/xr package: WebXR immersive-vr sessions driving BrioGame through the frame driver, camera views and the WebGL2 presentation target. |
| `showcase` | integration | [showcase](../showcase/.stone.showcase.md) | The public website: landing page, demo games and the in-browser playground IDE, built on the engine of this repository and deployed to Vercel. |
| `animation` | module | [src/animation](../src/animation/.stone.animation.md) | Per-object sprite animators, tweens over BrioTimer and Penner easing curves. |
| `assets` | module | [src/assets](../src/assets/.stone.assets.md) | Asset definitions, chunk-rendered tile maps with Tiled/CSV import, and GLB/glTF/OBJ loaders with namespaced names, ModelLoaderLimits, registered glTF extension handlers and the meshopt decoder plugin. |
| `audio` | module | [src/audio](../src/audio/.stone.audio.md) | Web Audio mixer with master/bgm/sfx and custom buses, ducking, a real-voice budget with virtual voices, gesture unlock and HTMLAudioElement fallback, positional 2D/3D sound (emitters, listener, directional cones, checkpoint state) as game.audio, and music with crossfades and intro loops as game.music. |
| `cameras` | module | [src/cameras](../src/cameras/.stone.cameras.md) | BrioCamera2D (follow, deadzone, bounds, shake, culling, compositor-exact screen/world conversion) BrioCamera3D (lazy matrices, six-plane sphere culling, screen-to-ray picking, follow, shake), and the 3D camera controls BrioOrbitControls, BrioFirstPersonControls and BrioThirdPersonControls (an arm kept out of walls by a sphere cast). |
| `scenes` | module | [src/core](../src/core/.stone.scenes.md) | BrioScene lifecycle and checkpoints, BrioLayer planes (objects and tile maps), BrioViewport regions, dense BrioRegistry collections and BrioTimer tasks. |
| `debugging` | module | [src/debugging](../src/debugging/.stone.debugging.md) | game.debugging: the engine console with once-per-session error catalog, grid, FPS and bounds overlays, 3D debug views, and the frame profiler with its statistics overlay. |
| `ecs` | module | [src/ecs](../src/ecs/.stone.ecs.md) | Data-oriented ECS: SoA TypedArray storage, O(1) entity pooling, generational handles and interned asset ids. |
| `game` | module | [src/game](../src/game/.stone.game.md) | BrioGame entry point: presets, main loop with fixed step and interpolation, collision events, input map, pixel ratio and window fitting, asset lifetime, scenes and checkpoints, a frame profiler and frame capture. |
| `input` | module | [src/input](../src/input/.stone.input.md) | Event-driven keyboard, mouse and touch state with latched per-frame edges, a polled gamepad with latched edges, pointer lock, logical (HiDPI) pointer space, BrioInputMap action bindings with runtime rebinding and JSON persistence, and input injection, recording and replay. |
| `math` | module | [src/math](../src/math/.stone.math.md) | Pure, tree-shakeable math: vec2/vec3/mat4/quat, BrioMath, BrioCollision and seeded BrioRandom. |
| `objects` | module | [src/objects](../src/objects/.stone.objects.md) | OOP facades (BrioObject2D/3D, BrioText, transforms, BrioLight) that read and write ECS slots through handles, with tags, collision listeners and facade state captured by checkpoints. |
| `physics` | module | [src/physics](../src/physics/.stone.physics.md) | Collision events (enter/stay/exit with sort-and-sweep), rigid bodies (BrioRigidBody) attached as object.body and stepped by the game in the fixed phase over their ECS slots without allocating (integration, sort-and-sweep separation of solid colliders, impulses between dynamic bodies), queries through game.physics (raycasts, overlaps, shape casts) and game.pick, kinematic character bodies (BrioCharacterBody2D / 3D: move and slide with slopes, steps, floor snapping, one-way and moving platforms), and uniform-grid spatial hashes (SpatialHash2D, SpatialHash3D); no iterative contact solver. |
| `rendering` | module | [src/rendering](../src/rendering/.stone.rendering.md) | Backend cascade (WebGL2, Canvas2D, loaded on demand) behind the RenderBackend contract v2 (passes of submitted draws into the canvas or a BrioRenderTarget, one present per source), the per-frame BrioCompositor (pixel ratio, tile map chunks, ui on top, 3D frustum culling) and the chunked tile map renderer. |
| `storage` | module | [src/storage](../src/storage/.stone.storage.md) | Versioned binary ECS snapshots (BrioSerializer, format v3 with per-section strides and a read-every-earlier-version contract) and persistence tiers (BrioStorage: memory, Web Storage, IndexedDB committed on complete, OPFS, file export and import) with per-game namespaces and a quota policy. |
| `tools` | module | [src/tools](../src/tools/.stone.tools.md) | Shared leaf utilities: PlatformAdapter (host and capability detection, native file hooks), the allocation-free stable sortInPlace, CSS and KeyboardKey types, and the legacy BrioUtils helpers. |
| `ui` | module | [src/ui](../src/ui/.stone.ui.md) | The interface contract of ADR 0008 as game.ui and game.state: state stores (immutable snapshots, per-frame batched listeners, persistence tiers with migrations), requests handled at the start of a frame, notices delivered after it, DOM roots mounted over the canvas with input arbitration and focus navigation, virtual controls, and the dialogue runner with text reveal and inline markup. |
<!-- keystone:index:end -->
