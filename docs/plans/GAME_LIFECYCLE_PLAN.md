# Game Lifecycle Plan

Status: **Active. This is the current plan** (decision DL-08, confirmed by the maintainer on 2026-11-16). Start every session here. The TCC was presented on 2026-11-13 and its sprint plan, `TCC_FINAL_SPRINT.md`, is closed and kept on the `tcc` branch; its open items are absorbed below. Work follows `branch -> develop -> main`.

Goal: every tool a developer or an agent needs to take a 2D or 3D game from prototype to a shipped build, on the existing architecture: ECS core, object-oriented public API, zero runtime dependencies in `@brio-js/core`.

Evidence and reasons:

- [`GAME_LIFECYCLE_STUDY.md`](../architecture/GAME_LIFECYCLE_STUDY.md): state of the engine, target capability classes, engine and developer responsibility, decisions DL-01 to DL-11, third-party sources.
- [`RENDER_QUALITY_AND_WEBGPU_STUDY.md`](../architecture/RENDER_QUALITY_AND_WEBGPU_STUDY.md): WebGPU, shader languages, upscaling, optimization order, low-fidelity rendering.
- [`WEBGPU_BACKEND_STUDY.md`](../architecture/WEBGPU_BACKEND_STUDY.md): how to implement track G, from a prototype compared with WebGL2 pixel by pixel: equivalences, WGSL shaders, API compatibility, tests, slices and open decisions.
- [`docs/PLAN.md` of `brio-js/mcp`](https://github.com/brio-js/mcp/blob/main/docs/PLAN.md): the `@brio-js/mcp` package, track M.
- [`REPOSITORY_SPLIT_PLAN.md`](./REPOSITORY_SPLIT_PLAN.md): one repository per deliverable (ADR 0009), with the steps that are still open.
- [`XR_STUDY_PLAN.md`](./XR_STUDY_PLAN.md): the study of virtual and mixed reality through WebXR, track V (decision DL-11).
- [`ENGINE_COMPLETION_PLAN.md`](./ENGINE_COMPLETION_PLAN.md): the detailed design of the work packages WP-00 to WP-54. This plan **does not repeat those designs**. A package here that says "Design: WP-25" is implemented from that section, with the scope and changes written here.

## 1. How to run a session

Follow section 1 of `ENGINE_COMPLETION_PLAN.md` (protocol, stones, study base, tests, checks, changelog), with these additions:

1. Pick the first `[ ]` package in the order of section 4 whose dependencies are `[x]` and whose decision, if any, is **Confirmed** in the study, section 8. If the decision is Open, stop and tell the maintainer; do not choose for them.
2. Mark it `[~]` with the branch name. Branches: `feat/<id>-slug`, for example `feat/a-03-skinning`. One package per pull request. Large packages list their own slices; one slice per pull request is fine.
3. The study base in `temp/` is gitignored. If it is missing, recreate the clones (study section 1 of `ENGINE_COMPLETION_STUDY.md`) and **read the cited source before writing code**. Line references here are carried over from the earlier study and may have moved.
4. Before porting third-party code, apply ADR 0007 and section 9 of the lifecycle study: file header, notice, and for Godot a check of `COPYRIGHT.txt`. For AMD and `meshoptimizer` material, follow the update of 2026-11-16 in ADR 0007 (decision DL-05, confirmed): port FSR 1 only from its MIT repository, and never copy from the current FidelityFX SDK.
5. Never use material from a commercial game: no assets, extracted data, decompiled code, names or level layouts. Test and demo content is original or has a checked license recorded in the example folder.
6. Each package states its **tier** (core, opt-in module, recipe; study section 4). Do not promote a recipe to an API without a maintainer decision.
7. Definition of done: tests added and passing, `npm run check` green, `npm run test:e2e` green when rendering, input or examples change, `CHANGELOG.md`, `GLOSSARY.md` for new terms, affected stones updated, `keystone stone doctor` clean, capability matrix updated when a backend differs, and the package ticked here in the same pull request.

Rules that hold for every package (from the sprint, section 4): no allocation in the game loop, generational handles, snapshot readers for older versions, limits on everything read from a file, TSDoc on public symbols, no AI attribution, English in code and documents.

Status marks: `[ ]` pending, `[~]` in progress, `[x]` done, `[-]` cut by the maintainers.
Sizes: **S** one session, **M** one or two, **L** three or more.
Priority: **P1** needed by a target class of study section 3, **P2** improves it, **P3** later.

Identifiers: a letter and a number name a package of this plan (`R-01`). Two prefixes come from the earlier documents and keep their meaning: `WP-nn` is a work package of `ENGINE_COMPLETION_PLAN.md`, and `D-nn` is a defect listed in section 3 of `ENGINE_COMPLETION_STUDY.md`. `P-1` to `P-3` with a single digit are the items of `PERFORMANCE_FOLLOWUPS.md`; `DL-nn` is a decision of the lifecycle study.

## 2. Lifecycle coverage

What "a complete game lifecycle" means here, and which packages close each stage.

| Stage | A developer or agent needs | Today | Packages |
| --- | --- | --- | --- |
| Prototype | Scaffold a project, primitives, hot reload, run and see | Playground, examples, `BrioMesh` primitives, shader hot reload | M-01 to M-06, M-09 |
| Content | Import models with animation, sprites that animate independently, tile maps, text, audio | Static glTF, sprite clips, tile maps, text, bus mixer | A-01 to A-06, T-06, R-02, R-03, S-01 |
| Authoring | Build rigs, clips, particles, UI and scenes as data | None | A-07 to A-11, T-03, U-02 to U-05, C-06 |
| Systems | Physics that resolves, queries, controllers, scene flow, saves | Events and opt-in bodies; one scene; in-memory checkpoints | P-01 to P-05, C-01 to C-05 |
| Look | Materials, shadows, post-processing, 2D lights, quality settings | Scalar PBR, one shadow, no post | R-03 to R-07, R-13, T-04, Q-01 to Q-03 |
| Scale | Many objects, many sounds, large levels | Frustum culling | R-01, R-08 to R-12, S-02, C-07 |
| Test | Deterministic replays, golden frames, allocation and frame budgets | `game.step`, seeded random, Playwright goldens, heap test | F-02, F-03, X-01, X-05, M-07 |
| Ship | Build, compress assets, offline, desktop and mobile shells, versioned saves | npm package only | X-02, X-03, C-05 |
| Reach | Run on every device class | WebGPU, WebGL2 and Canvas2D | G-04, G-05 |

## 3. Status of the earlier plan

`ENGINE_COMPLETION_PLAN.md` says its status marks were not maintained during the sprint. This table is the reconciliation against the code at `995234a`. "Here" is the package of this plan that carries the remaining work.

| Earlier package | State at `995234a` | Here |
| --- | --- | --- |
| WP-00, WP-01 | Done (sprint S0) | None |
| WP-02 rig and benchmarks | Done (rig, 3D heap scenario, benchmark harness) | F-02, F-03 |
| WP-03, WP-05 | Done (D-01, D-04, D-06, D-12, D-14, D-18, D-19, D-20) | None |
| WP-04 glTF accessors | Done (D-02) | A-01 |
| WP-07, WP-08, WP-09 ECS groundwork | Done | F-04 |
| WP-10 snapshot with name table | Format v3 exists; restore after reload done through the save name table (C-05) | C-05 |
| WP-11 contract v2 | Open | R-01 |
| WP-12 culling | Sphere culling done; layer masks open | R-10 |
| WP-13 mesh and texture v2 | Only `filter` and `wrap` | R-02 |
| WP-14 instancing, LOD | Open | R-08, R-09 |
| WP-15 program cache | Failures no longer throw; no parallel compile, no warm-up, no fallback material | R-04 |
| WP-16 lights | Point and spot done, capacity 8, lights are not in the ECS | R-12 |
| WP-17 standard material | Scalar roughness and metalness, emissive | R-03 |
| WP-18 tone mapping | Operators done in the fragment shader; no HDR target, no MSAA control | R-06 |
| WP-19 environment | Fog done; no image-based lighting, no sky | R-05 |
| WP-20 shadows | One directional map with PCF | R-07 |
| WP-21, WP-22 shader API | `surface()` and `vertex()` hooks, `TIME`, parameters, hot reload | R-04 |
| WP-23 canvas domain, shader lab | Open | T-01, X-04 |
| WP-24 to WP-28 animation | Scene tree done (A-02); skinning, clips and state machines open | A-02 to A-06 |
| WP-29 tweens, sprite animator | Done (D-13); state machine with WP-27 | T-06 |
| WP-30 asset manager | `unloadAsset`, progress and reference counting on scene removal exist | C-01 |
| WP-31 to WP-34 scenes, storage, saves | Storage v2 (D-15, D-16), state stores (U-01) and saves (C-05) done; scenes open | C-02, C-03, C-05 |
| WP-35, WP-36 GPU 2D, 2D visuals | Open | T-01, T-02 |
| WP-37 text | `BrioText` done; `FontFace` loading and bitmap fonts open | T-02 |
| WP-38 tile maps | Chunks and Tiled import done; flips, animated tiles, several tilesets open (`ROADMAP.md`) | T-02 |
| WP-39, WP-40 2D lights, particles | Open | T-04, T-03 |
| WP-41 UI | Open | U-02 |
| WP-42 post-processing | Open | R-06 |
| WP-43 canvas scaling | DPR and `"fit"` done; integer scale and render scale open | Q-01 |
| WP-44 camera controllers | Pointer Lock done; controllers, follow, shake, render-target camera open | P-05 |
| WP-45 input | Input map, injection and virtual controls done | U-02 for canvas-widget controls |
| WP-46 physics | Bodies in the `rigidBody` buffer and the fixed-phase step done (P-01 slice 1); queries and `game.pick` done (P-02); colliders in the buffer, controller open | P-01 to P-04 |
| WP-47 spatial audio | Positional audio (S-01), music (S-03) and the voice budget with custom buses (S-02) done; effects open | S-04 |
| WP-48 profiler | Stats overlay, profiler, GPU timer, wireframe and bounds views and frame capture done (X-01); the other views come with their packages | X-01 |
| WP-49 to WP-51 demos | Lantern Courtyard and the showcase games exist; the three target demos do not | X-04 |
| WP-52 benchmark, WP-53 release | Benchmark done; release open | F-03, X-03 |

## 4. Order of work

```text
L0 Foundations      F-01 F-02 F-03 F-04 F-05
L1 Render core      R-01 R-02 R-04            (everything visual waits for R-01)
L2 Content          A-01 A-02 A-03 A-04 A-05  |  C-01 C-02 C-04 C-05  |  P-01 P-02 P-03   (three parallel lanes)
L3 Look             R-03 R-06 R-07 R-05 Q-01 Q-03 R-13
L4 2D on the GPU    T-01 T-02 T-06 T-03 T-05 T-07 T-04
L5 Interface, sound U-01 U-02 U-03 U-04 U-05 U-06  |  S-01 S-02 S-03 S-04
L6 Scale            R-08 R-09 R-10 R-12 R-11 Q-02
L7 Authoring        A-06 A-07 A-08 A-09 A-10 A-11 C-06
L8 WebGPU           G-01 G-02 G-03 G-04 G-05 Q-04
L9 Delivery         X-01 X-02 X-03 X-04 X-05 P-04 P-05 C-03 C-07 U-07
MCP                 M-01 to M-09, in parallel from L0 (see docs/PLAN.md of brio-js/mcp)
XR                  V-00 study, phases 0 to 3 in parallel from L0; V-01 onward after DL-11 (R-01 slice 2 went first, see R-01)
```

Notes on the order:

- L2 lanes do not share files and can run in parallel sessions. The animation lane needs R-02 for vertex attributes.
- V-00 needs no package of this plan for its first phases, and its findings change the contract of R-01 (external presentation target, per-view matrices). The plan ran it before R-01 slice 2 to avoid reworking that contract; on 2026-12-19 the maintainers chose to start slice 2 after phase 3 only, because phases 0 to 2 need a headset (see R-01).
- L5 is independent of the GPU work except U-02, which draws through T-01 when it exists and through Canvas2D before.
- L8 can start as soon as R-01 is merged, but each visual feature added after G-03 must then land on both backends. Starting it late is cheaper; starting it before the features stabilize is not recommended.
- The **shortest path to each target class** of study section 3:
  - Stylized 3D platformer: R-01, R-02, R-04, A-01 to A-05, P-01 to P-03, P-05, Q-01, R-06, R-13.
  - Dense 3D action: the path above, plus R-03, R-07, R-08, R-09, R-10, R-12, S-01, S-02, C-01, C-02.
  - Hand-animated 2D action: R-01, T-01, T-02, T-06, T-03, T-05, T-07, P-01 to P-03, U-01, U-02.
  - Touch games and visual novels: U-01, U-03, U-04, U-05, U-06, C-04, C-05, C-03.
- **Releases.** Which packages make each version is the maintainers' decision. The v0.3 list in `docs/ROADMAP.md` predates this plan and names a WebGPU backend, which this plan places after the shared layer (L8). A suggestion, to be confirmed: v0.3 as L0 and L1, the interface contract with DOM roots and the React package (U-01, U-03, U-04), and the first MCP release (M-01 to M-04).

### Where work stands (updated 2026-12-22)

Read this first in a new session; the package entries below hold the details.

The repository was split on 2026-12-22 (ADR 0009): `xr`, `mcp`, `playground`, `website` and `benchmark` are repositories
of the `brio-js` organization, and this one keeps `@brio-js/core`. M-01 is done in `brio-js/mcp`.

Released in `@brio-js/core` 0.4.0 (cut on `develop` on 2026-12-21, published when `develop` is merged into `main`;
`@brio-js/xr` stays private until its first beta, after this release):
- F-03 follow-up: the benchmark site (`brio-js/benchmark` since 2026-12-22, deployed at bm.briojs.gregorium.com, kept out of the npm
  package).
- R-01 slices 2 and 3: render contract v2 on WebGL2 and render targets.
- T-01 slice 1: the instanced sprite batcher (`renderer2D`).
- R-08 slices 1 to 3: automatic instancing, `BrioInstancedMesh` and `BrioStaticBatch` (DL-09 answered: 4096 kept,
  cost per slot documented on `maxEntities`). Slice 3 also fixed a per-frame rebuild and upload of every
  `BrioInstancedMesh`.
- R-08 slice 4 (#80): grid culling of instanced meshes and the acceptance scene `instances-10k-20`. R-08 is done.
- Fix: frustum and shadow culling of sheared objects (Frobenius bound under shear, `BrioCompositor.#worldSphere`).

Next steps, in this order (the performance track the maintainer asked for, most gain first):
1. **T-01 slice 2**: `"static"` layers into render targets, tile maps and text through the batcher, several textures
   per batch. Then slices 3 (`canvas` shader domain) and 4 (one GPU frame for 2D and 3D, WP-35 decision by measurement).
2. **R-09** level of detail and **R-10** visibility (distance, layers, sectors), which build on R-08's instance groups
   and grid cells (levels per cell).
3. **R-12** lights at scale.

Open beside that track: R-11 slices 3 and 4 (Draco, Basis Universal), P-01 slice 2 (colliders in the ECS buffer),
P-05 slice 2 (render-target cameras for minimaps, now unblocked by R-01 slice 3), and V-00 phases 0 to 2, which need
the maintainer's headset.

Measurement caveats for these packages:
- CI and cloud sessions render with SwiftShader, which rasterizes on the CPU: GPU-side gains (fewer draw calls,
  instancing) barely move the frame time at 1280x720. Show them with a small canvas (64x64), where rasterization is
  small, and with counters (`renderStats.drawCalls3D`, `instances3D`, entities); a hardware run
  (`node benchmarks/run.mjs --gpu` on the maintainer's machine) is still pending to confirm the gains on a real GPU.

## 5. Work packages

### Track F: foundations

#### F-01 Adopt the plan `[x]`

P1, S. No dependencies. Decision DL-08. Done on 2026-11-16, in the pull request that added this plan.

- Decisions DL-01 to DL-11 are Confirmed in study section 8 (DL-03, DL-09, DL-10 and DL-11 on 2026-12-15). DL-11 fixes the package shape; V-01 still waits for the report after phase 3 of the XR study.
- `CLAUDE.md`, `.keystone/identity.md`, `.keystone/standards.md` and `docs/ROADMAP.md` point to this plan; `TCC_FINAL_SPRINT.md` is closed (moved to the `tcc` branch by F-05).
- Records written: ADR 0008 (interface in two tiers, React in its own package, supersedes plan decision 16), and updates of 2026-11-16 in ADR 0001 (WebGPU order, GLSL and WGSL as separate variants), ADR 0006 (one MCP package, first-class) and ADR 0007 (AMD, NVIDIA Image Scaling, tooling dependencies).

#### F-05 Detach `develop` from the TCC `[x]`

P2, S. Depends on the last merge of `main` into the `tcc` branch, which freezes that branch. Maintainers decide each removal.

- List what on `develop` exists only for the TCC, and propose per item whether it is removed, archived or kept as history: `docs/plans/TCC_FINAL_SPRINT.md`, `docs/plans/PERFORMANCE_FOLLOWUPS.md` (after F-02 closes it), the TCC demo definitions and "must" priorities of `ENGINE_COMPLETION_PLAN.md` section 2, mentions of the presentation in the Key and in stones, the `docs/tcc/` entry of `.gitignore`, and `TODO.md` sections that the plans replaced.
- Do not delete anything that is the only record of a design the plans still cite. `ENGINE_COMPLETION_PLAN.md` and `ENGINE_COMPLETION_STUDY.md` stay, because this plan references their work packages and defects.

Accept: no document on `develop` describes TCC work as pending; every internal link still resolves; `keystone stone doctor` clean.

Done on 2026-12-15: `TCC_FINAL_SPRINT.md` is removed (kept on the `tcc` branch, which already holds `main`); section 2 of `ENGINE_COMPLETION_PLAN.md` no longer defines TCC demos; the Key, `CLAUDE.md`, the studies and `.gitignore` no longer describe TCC work; `PERFORMANCE_FOLLOWUPS.md` stays, because it is the only record of the V8 number-representation rules and of P-4. The showcase keeps its "where it comes from" section, which credits the project's origin.

#### F-02 Sprint leftovers `[x]`

P1, M. No dependencies. Stones: `rendering`, `objects`.

- P-1 of [`PERFORMANCE_FOLLOWUPS.md`](./PERFORMANCE_FOLLOWUPS.md): remove the per-object allocations of the 3D path, then delete the `test.fixme` of `boxes3d` in `e2e/heap.spec.ts`.
- P-3: regenerate and review the golden frames; enable the Lantern Courtyard golden.
- D-07 remainder: a visible error material instead of skipped draws.

Accept: `e2e/heap.spec.ts` passes for every scenario; all goldens enabled.

Done on 2026-12-08: the 3D path allocates nothing per object (causes and rule in `PERFORMANCE_FOLLOWUPS.md`, P-1), every golden is enabled, and a failed built-in program draws with a magenta error material.

#### F-03 Benchmark harness `[x]`

P1, M. Depends on F-02. Design: WP-02 (benchmark part) and WP-52.

- `benchmarks/` with scripted scenes driven by `game.step(1 / 60)`: 10,000 sprites; 4,000 static meshes; 2,000 instances of 20 meshes; 16 skinned characters (when A-03 exists); one post-processed scene.
- Output JSON: CPU frame time (median and spread over runs), draw calls, triangles, heap growth, bundle size per preset. Machines and browser versions recorded with each result.
- A comparison with three.js on matching scenes stays optional, as in WP-52.

Why: every budget in these documents is a proposal until this exists. Accept: a CI job stores the JSON; the budgets in the render study, section 6, are replaced by measured numbers.

Done on 2026-12-08: `npm run bench` (`benchmarks/run.mjs`) measures three scenes and the bundle size per preset, the CI job `benchmark` stores the JSON as an artifact (since 2026-12-20 in its own workflow, `benchmark.yml`, run by hand, on pull requests labelled `benchmark` and on pushes to `main`), and the render study, section 6, holds the first measured baseline. The skinned and post-processed scenes are declared and report `pending` until A-03 and R-06 exist; the three.js comparison is not done. Since 2026-12-18 `benchmarks/site` complements it: real-asset scenes measured in the browser with JSON reports, and a guide to rebuild each scene in other engines from the same asset packs.

#### F-04 ECS groundwork `[x]`

P1, L. Depends on F-03 (to measure). Design: WP-07, WP-08, WP-09. Stones: `ecs`, `objects`, `game`, `scenes`.

- Asset ids in the `visual` buffer, so render code stops looking names up in maps (WP-07).
- Parent indices and world matrices in arrays, updated in one ordered pass (WP-08).
- Ordered systems and deferred structural changes (WP-09). Animators, physics, particles and audio emitters of later tracks run as systems.
- One snapshot version bump for all three; older readers kept.

Why: skinning, instancing, physics and scene documents all read these buffers. Accept: as written in WP-07 to WP-09.

Progress on 2026-12-08: WP-07 done. Sprite, mesh and material ids, flip and shadow flags live in the `visual` slot; the render path reads `BrioAssetMap.byId`. Decision recorded here: one page-wide `BrioAssetIdTable.shared` instead of one table per game, because objects intern their names before they belong to any game or scene, and a single table keeps the ids of every world in agreement with the asset maps; snapshots that outlive the page carry names (WP-10). Measured with F-03 and a CPU microbenchmark of the compositor: no change outside the noise (the 3D compositor costs about 0.6 ms per frame for 3,500 objects with or without the change), so the value is the data layout for R-01 and WP-10, not speed.

WP-09 done the same day: `game.systems` with five phases and an explicit order (engine systems negative), `world.commands` played back after each phase and before drawing, and a dense query index per mask. Decision recorded here: `game.destroy()` stays immediate instead of going through the command buffer, because the object registries and the collision event pass already tolerate removal during their own iteration (tested in `CollisionEvents.test.ts`), and deferring it would keep destroyed objects visible for one frame. The engine systems named in WP-09 (animators, physics, particles) register when their packages exist; world matrices join with WP-08.

Done on 2026-12-10 (branch `feat/f-04-transform-hierarchy`): WP-08. `storage.parent3D` and `storage.worldMatrix3D` hold the parent links and world matrices of the bound 3D transforms, and `TransformHierarchy3D` keeps them in update order (parents first, rebuilt only when a link or a binding changes) and runs one pass before the 3D passes of every drawn frame. Measured with the new F-03 scene `meshes-4k-hierarchy` (500 chains of 8, every root turning) and a CPU microbenchmark of the world matrix work per frame, five runs of 300 frames each: 0.57 to 0.72 ms with the recursive getters, 0.42 to 0.49 ms with the pass; on `meshes-4k-static` 0.15 to 0.22 ms then 0.20 to 0.28 ms, a small fixed cost of the extra loop. The whole frame (about 42 ms under the software renderer of CI) does not move outside the noise. Decisions recorded here:

- The pass is not a registered system: it runs inside the compositor, right before the 3D passes of each source, so systems of every phase, interpolation and a manual `renderFrame()` are all seen, and a game cannot remove it.
- `transform.worldMatrix` stays lazy and exact between passes, so game code that moves an object and reads its world position in the same update keeps working; only the renderer reads the matrices of the pass without checks (`frameWorldMatrix`, internal, valid between `update()` and `close()` of the hierarchy).
- The 10-float compare that detects direct writes into a slot stays: removing it would save at most the 0.15 to 0.2 ms the flat scene costs in total, and the guarantee matters to physics and restores that write slots directly.
- No snapshot version bump for F-04: WP-07 used the existing `visual` stride, WP-09 adds no data, and the WP-08 buffers are derived from the object graph, rebuilt on every `bindECS`, including after a restore.

### Track R: render core, materials, scale

#### R-01 Render contract v2, render list, render targets `[x]`

P1, L. Depends on F-02. Design: WP-11. Stones: `rendering`, `scenes`, `game`.

- Replace per-object `renderMesh3D()` with `beginPass`, `submit(list)`, `endPass`, as in WP-11. Add `capabilities`, `createRenderTarget`, `release` and backend `stats`.
- `RenderList` with pooled items and packed sort keys lives outside the backend, in `src/rendering/gpu/` (render study section 2). Write it without `gl.*` calls so G-01 can reuse it unchanged.
- Render targets with color, depth and multiple color attachments. They are needed by R-06, R-07, Q-01, Q-04, T-01 and the minimap camera.
- Frame and pass data in one UBO, uploaded once per pass (D-10). One composite to the visible canvas per frame where the 2D order allows it (D-09).
- `Canvas2DBackend` implements the same contract and reports its capabilities.
- `capabilities` includes a documented way to wait for the GPU (for example `backend.finish()`), so tools that time frames without vsync stop reading the backend's GL context directly. Found by the benchmark site (2026-12-18), which syncs through `game.renderBackend.context` because `game.canvas` is the 2D canvas.

Slices: (1) list and keys behind the old contract; (2) new contract on WebGL2; (3) render targets; (4) Canvas2D.

Accept: examples unchanged in golden tests; draw calls and CPU time recorded before and after with F-03.

Done (slice 1, branch `feat/r-01-render-list`): `RenderList` and `packStateKey` in `src/rendering/gpu/RenderList.ts`,
without `gl.*` calls. `WebGL2Backend` queues its draws there behind the old `renderMesh3D()` contract. The state key
packs the feature bits and the material id (`features * 2^40 + material`), so the draw order is exactly the one of
the former comparator, and depth stays an exact float tie-breaker instead of being quantized into the key. Golden
tests unchanged. F-03 before and after (`--runs 3 --frames 200`, SwiftShader, same machine): `meshes-4k-static`
median 58.1 ms then 54.4 ms, `meshes-2k-20` 87.3 ms then 91.6 ms, with a spread of 3 to 6 ms between run medians, so
no measurable change; draw calls 4,000 and 2,000 in both. Slices 2 to 4 remain; slice 2 waits for V-00 phases 0 to 3
as section 4 notes.

Maintainer decision (2026-12-19): start slice 2 before V-00 phases 0 to 2, which need a Quest 3S. The contract takes
its XR input from the phase 3 hooks already merged (`setPresentationTarget()`, per-view passes, `reuseShadowMap`); if
the headset phases find a gap, it lands as an addition to the v2 contract.

Done (slice 2, branch `feat/r-01-contract-v2`):
- `RenderBackend` v2: `capabilities`, `beginPass(RenderPassDescriptor)`, `submit(RenderSubmission)`, `endPass()`,
  `present()`, `stats` and `release()`. The first contract stays as deprecated optional members. The frame-level call
  of WP-11 is named `present()` instead of `endFrame()`, because `endFrame()` keeps its per-pass meaning for code
  written against the first contract.
- `RenderSubmission` (`src/rendering/gpu/`, no `gl.*` calls): the compositor records each pass there and the backend
  turns it into its `RenderList`.
- `WebGL2Backend`: the view-projection lives in the `BrioPass` block (D-10), uploaded once per pass and skipped when
  unchanged; `present()` copies every pass of a source in one `drawImage()` (D-09), after erasing the rects of passes
  without an opaque clear color.
- `Canvas2DBackend` implements the v2 calls and reports its capabilities. This was slice 4; it moved here because a
  required contract cannot leave a built-in backend behind.
- Backends written against the first contract (`LegacyRenderBackend`) run through an internal adapter, applied by
  `BrioRenderer` and by `BrioCompositor.configure3D()`.
- F-03, interleaved runs against `develop` on the same machine (SwiftShader, `--runs 3`): new scene `meshes-1k-split4`
  (four quarter-screen cameras) 72.95 and 70.9 ms before, 45.25 and 39.85 ms after, pixel-identical frame;
  `meshes-4k-static` 42.9 and 42.9 ms before, 41.4 and 46.65 ms after; `meshes-2k-20` 76.85 and 71.5 ms before, 70
  and 78 ms after. The single-camera scenes stay within the noise of this machine (spreads up to 18 ms). Golden
  frames unchanged (`npm run test:e2e`, 44 passed).

Done (slice 3, branch `feat/r-01-render-targets`):
- `BrioRenderTarget` (color attachments `"srgba8"`, `"rgba8"`, `"rgba16f"`, optional depth) and
  `RenderPassDescriptor.target`. The `createRenderTarget` of WP-11 became the target's constructor: each backend
  allocates the GPU side on first use, so a target is not tied to one backend. `release(target)` frees it.
- `WebGL2Backend` writes linear color into targets and encodes sRGB only for the canvas; a pass never samples its own
  target; unsupported formats and incomplete framebuffers are reported once and skip the pass. `Canvas2DBackend` and
  legacy backends skip target passes.
- `RenderBackend.finish()` is the documented GPU wait (the bullet above); the benchmark site uses it.
- Tests: unit tests on the fake context and a browser test that draws into a target and samples it on a wall (exact
  red and mid-gray, so a double sRGB encoding fails it). F-03 against `develop` (interleaved, `--runs 3 --frames
  200`): `meshes-4k-static` 37.1 and 37.3 ms before, 37.2 and 39.1 ms after; `meshes-1k-split4` 36.75 and 40.0 ms
  before, 37.75 and 38.5 ms after, so no change outside the noise.

#### R-02 Mesh and texture v2 `[ ]`

P1, M. Depends on R-01. Design: WP-13. Stones: `assets`, `rendering`.

- `BrioMesh`: optional `tangents`, `colors`, `uvs2`, `joints`, `weights`, `morphTargets`; `boundingSphere`; mutable ranges with `markAttributeDirty`; `createCapsule`, `createTorus`.
- `BrioTexture`: `colorSpace`, per-axis wrap, min and mag filters, mipmap control, `fromData`.
- glTF: samplers, `TANGENT`, `COLOR_0`, `TEXCOORD_1`; data textures tagged linear.

Accept: as in WP-13.

#### R-03 Standard material maps and alpha blending `[ ]`

P1, L. Depends on R-02. Design: WP-17. Stones: `assets`, `rendering`.

- Normal, metallic-roughness, occlusion and emissive maps; tangent frame from `TANGENT` or derivatives; `COLOR_0` multiplies base color.
- `alphaMode: "opaque" | "mask" | "blend"` with a back-to-front transparent list.
- `"toon"` shading with a ramp.
- glTF: core material textures, `KHR_materials_unlit`, `KHR_materials_emissive_strength`, `KHR_texture_transform`.

Port: GGX and normal mapping chunks from three.js, with upstream credits kept (ADR 0007). Accept: goldens with Khronos sample assets, license checked per asset.

#### R-04 Shader API completion and program cache `[ ]`

P1, L. Depends on R-01. Design: WP-15, WP-21, WP-22. Decision DL-02 (confirmed) for the shader variants. Stones: new `shaders`, `rendering`, `assets`.

Remaining from the sprint, section S3, plus what this study adds:

- Built-in materials rewritten on the same hooks, so `material.inject()` works.
- `light()` hook; custom varyings; custom vertex attributes; `defines`; render state on the material; includes with `<brio/...>`; parameter discovery and annotations; `parameter()` handles; `shader.onCompile`; global parameters; per-object parameters.
- **New: a clip-space hook** (`void clip(inout vec4 position)`) that runs after projection, and the built-ins `RESOLUTION` (render target size in pixels) and `VIEWPORT`. Needed by vertex snapping (render study section 7).
- **New: texture access in hooks**: the material texture and its size as built-ins, and texture parameters on `BrioShader`, so a hook can sample with its own filter (three-point filtering, render study section 7).
- **New: named shader variants.** GLSL and WGSL are separate languages and are never mixed or translated in core (ADR 0001, update of 2026-11-16). Inline: `new BrioShader(name, { glsl: { fragment, vertex }, wgsl: { fragment, vertex } })`; files: a `.wgsl` file next to the `.glsl` one. The existing top-level `fragment` and `vertex` options keep meaning GLSL. Done on 2026-12-24, with "Shader Variant" in `GLOSSARY.md`.
- Parallel compile with `KHR_parallel_shader_compile`, deferred status checks, `game.compileShaders()` warm-up with progress, a visible error material, program reference counting.

Accept: as in WP-21, plus a test that a clip hook moves vertices and that a shadow pass honors `vertex()` and `clip()`.

#### R-05 Environment lighting and sky `[ ]`

P2, L. Depends on R-03, R-06. Design: WP-19.

- `BrioEnvironment` from an equirectangular HDR, prefiltered at load; a procedural default so no asset is required; sky background (solid, gradient, equirectangular).

Accept: as in WP-19.

#### R-06 HDR target, MSAA and effect chain `[ ]`

P1, L. Depends on R-01, R-04 (for the `screen` domain). Design: WP-18, WP-42. Stones: `rendering`, `shaders`.

- Scene renders into an RGBA16F target when the float color buffer extensions allow; tone mapping moves from each material's fragment shader to one pass. Keep the in-fragment path as the fallback and for Canvas2D parity notes.
- MSAA on the scene target through a multisample renderbuffer and blit; `antialias` in the game configuration.
- `camera.effects = [...]` over a pooled set of targets that resize with the canvas. Effects: bloom, vignette, color grading by lookup table, pixelate, and custom effects through a `screen` shader.
- The chain has two effect slots, before and after the upscale step of Q-02 (render study section 5.2).
- `invalidateFramebuffer` on discarded attachments.

Accept: one golden per effect and per tone mapping operator; a disabled chain allocates no target.

#### R-07 Shadows completion `[ ]`

P1, L. Depends on R-01. Design: WP-20.

- Shadow atlas; 1 to 4 cascades with the practical split; casters culled per cascade; spot shadows; point shadows with a limit; `autoUpdate` and `needsUpdate` for static scenes; optional PCSS; skinning and `vertex()` hooks in the shadow pass.

Accept: as in WP-20, and a static scene issues no shadow draw after its first frame.

#### R-08 Instancing and static batches `[x]` (slice 1: `feat/r-08-instancing`; slice 2: `feat/r-08-instanced-mesh`; slice 3: `feat/r-08-static-batches`; slice 4: `feat/r-08-grid-culling`)

P1, L. Depends on R-01, F-04. Design: WP-14, extended. Decision DL-09. Stones: `rendering`, `objects`, `ecs`.

```ts
// Explicit: one mesh, many transforms, no entity per instance.
const rocks = new BrioInstancedMesh("inst_rocks", "mesh_rock", "mat_rock", 2000);
rocks.setMatrixAt(i, matrix); rocks.setColorAt(i, "#8a8a8a"); rocks.count = 1200;
scene.add(rocks);

// Automatic: consecutive opaque items with the same mesh and material are merged by the render list.
game.rendering.autoInstancing = true; // default; threshold decided by benchmark
```

- `drawElementsInstanced` with per-instance matrix and color attributes. Instances are culled in groups: the batch keeps a grid of cells with bounds, and only visible cells upload.
- Automatic merging in the render list for ordinary objects that share mesh and material. Skinned meshes are excluded.
- **Static batches** answer DL-09: props placed once (`new BrioStaticBatch(name, template, placements)`) live in instance buffers, not in ECS slots, so thousands of them do not consume the 4096 capacity. They cannot move, be parented or receive collision events; state this in the documentation.
- Canvas2D: instances are expanded to single draws.

Engine: the mechanism and the grouping. Developer: deciding what is static. Accept: 10,000 instances of 20 meshes within the draw-call budget of F-03; `renderStats` reports instances and merged draws.

Slices: (1) automatic merging in the WebGL2 render list, color passes and shadow map, `game.rendering.autoInstancing`,
counters; (2) `BrioInstancedMesh` with per-instance color; (3) static batches (`BrioStaticBatch`) outside the ECS;
(4) grid culling of instance groups, and the 10,000-instance acceptance scene.

Done (slice 1, branch `feat/r-08-instancing`):
- The render list groups opaque items of one material by mesh (`RenderItem.meshKey`); runs of three or more items
  sharing program, material and mesh draw with `drawElementsInstanced` (2,048 per call, mirrored instances in a
  second call), with an instanced program variant and an instanced shadow depth program.
- Threshold by benchmark (SwiftShader, groups of k per mesh): pairs neutral, three and more faster, so 3.
- Browser test: identical pixels with the setting on and off (standard shading, mirrored transforms, a vertex hook,
  shadows, transparency), 12 draw calls against 126; golden frames unchanged.
- F-03 (SwiftShader, interleaved, `--runs 3`): `meshes-4k-static` 4,000 draw calls to 2, 36.55 / 39.3 ms to
  30.6 / 33.25 ms; `meshes-2k-20` 2,000 draw calls to 20, frame time unchanged (rasterization on the CPU dominates).

Done (slice 2, branch `feat/r-08-instanced-mesh`):
- `BrioInstancedMesh extends BrioObject3D`: `capacity`, `count`, `setMatrixAt()` / `getMatrixAt()` (local to the
  object), `setColorAt()` / `clearColors()`. It computes world and normal matrices of its instances on the CPU only
  when an instance, the object matrix or the mesh bounds change, mirrored instances last, and the sphere around all
  instances for culling (whole set drawn or skipped, shadow-only casting when culled).
- `SubmittedDraw.instances` carries that data to every backend. WebGL2 keeps a GPU buffer per instanced mesh (and a
  color buffer at attribute location 10), uploaded when the data version changes, with two vertex arrays (from
  instance 0 and from the first mirrored instance), freed by a `FinalizationRegistry` when the object is collected.
  Wireframe, a fragment hook that reads `uWorld`, or the error material draw instance by instance without tints.
  Canvas2D and the legacy adapter expand instances to single draws.
- Browser test: 40 tinted boxes (8 mirrored, under a moved and rotated object, casting shadows) as one instanced
  mesh and as 40 child objects with one material per tint: identical pixels (`maxDiff` 0), 80 instances in at most 6
  draw calls against 41 objects.
- Measured (SwiftShader): `meshes-4k-static` and `meshes-4k-instanced` 30.4 and 31 ms at 1280x720 (rasterization
  dominates); on a 64x64 canvas, where rasterization is small, `renderFrame()` takes 9.2 to 9.7 ms with 4,000 objects
  (automatic instancing, 2 draws) and 8.4 to 8.5 ms with one instanced mesh (1 draw), and the scene uses 1 entity
  instead of 4,000.

Done (slice 3, branch `feat/r-08-static-batches`):
- `BrioStaticBatch extends BrioObject3D`: built from a `BrioObject3D` template tree or a mesh and material, and a list
  of placements (matrix, or position, Euler rotation or quaternion, scale). The template's drawn nodes are grouped by
  mesh, material, shadow flags, opacity and depth into one `BrioInstancedMesh` child each (`parts`), instance =
  placement times the node's matrix relative to the root. One entity per group: 10,000 two-node trees take 3
  entities instead of 20,000. A class rather than `scene.addStatic()`: it is added like any object, cloned with its
  parts, and needs no new scene or game API.
- DL-09 cost per slot, measured from the buffers: 162 bytes in 2D, 306 with 3D transforms, plus 8 per query index
  (about 1.3 MB for 4096 in 3D), documented on `maxEntities` and in the `ecs` stone.
- Fixed on the way: `BrioInstancedMesh` kept its last mesh bounds in a `Float32Array`, so bounds that float32 cannot
  hold (most meshes) never matched and every frame rebuilt and re-uploaded the set. The slice 2 figures above were
  taken with that bug; `meshes-4k-instanced` now measures 29.6 ms (p95 32.2) against 31 ms.
- Browser test: 24 copies of a two-node template (rotation, uniform and non-uniform scale, mirrored copies, shadows)
  as a batch and as 24 clones: identical pixels (`maxDiff` 0), the floor and 2 parts against 49 objects.
- Measured (SwiftShader): on a 64x64 canvas, 10,000 two-box trees take 28.5 ms per `renderFrame()` as one batch
  against 40 to 43 ms as 20,000 objects, and are built in about 6 ms against about 70 ms. New scene
  `props-10k-static-batch`: about 84 ms at 1280x720, bound by CPU rasterization of 240,000 triangles.

Done (slice 4, branch `feat/r-08-grid-culling`):
- `BrioInstancedMesh` groups its world-space instances by position into grid cells (16 instances per cell, at most
  256 cells), sorted by cell with front-facing instances first, a sphere per cell and one around the set. The
  compositor tests the set, then each cell: cells in view are packed into the instance data and drawn and cast;
  cells out of view that reach the shadow light's box are packed into a second instance data and only cast. Packing
  and upload happen only when the choice of cells or the instances change; draw calls do not grow with the cells.
- Fixed on the way: grid centers kept in float32 could round below the box of the centers and drop an instance
  (found by the slice 2 browser test once its set split into cells); `Math.hypot` in the camera frustum planes and
  fractional radii passed per cell allocated every frame (now `Math.sqrt`, and spheres passed as a `Float64Array`
  with an offset); the mirrored vertex array is set up again only when some instance is mirrored.
- Browser test: a 40 x 40 field larger than the view (tall mirrored boxes casting long shadows from out of view) as
  one grid-culled set and as 1,600 objects: identical pixels (`maxDiff` 0), 1,472 instances drawn and cast against
  3,200 without culling. `e2e/heap.spec.ts` adds `instances3d`, a panning camera over one set: no garbage per
  instance.
- Accept: `instances-10k-20`, 10,000 instances of 20 meshes as 20 sets under a panning camera, draws in 20 calls
  (F-03 budget: under 500) and reports `instances` and `instancedDraws` in the result file. On SwiftShader at 64x64
  a frame takes 42 ms against 119 ms with whole sets (about 2,300 of 10,000 instances drawn), at 1280x720 107 ms
  against 200 ms. Scenes that see nearly every instance (`meshes-4k-instanced`, `props-10k-static-batch`) are
  unchanged.

#### R-09 Level of detail `[ ]`

P1, M. Depends on R-01, R-08 (instances select levels per cell). Tier: opt-in module, on by default when a `BrioLOD` is assigned. Stones: `rendering`, `assets`.

Design: study section 5, including the API sketch. In addition:

- Import: glTF `MSFT_lod` when present, and the node naming convention `name_LOD0`, `name_LOD1`. Both go through the loader limits (a maximum number of levels).
- Selection runs while building the render list, from the bounding sphere already used by culling. No per-frame allocation; a level change only swaps the mesh id of the item.
- `game.rendering.lod`: `enabled`, `bias`, `maxLevel`. Per object: `lod`, `cullDistance`, `lodBias`.
- Hysteresis of 10% of the threshold by default.
- Not in this package: crossfade, hierarchical LOD, runtime simplification. Generating levels is X-02.

Accept: a scene whose triangle count drops with distance in `renderStats`; no flicker when the camera oscillates around a threshold (test with `game.step`); turning `enabled` off restores level 0.

#### R-10 Visibility: distance, layers, sectors, spatial index `[ ]`

P1, M. Depends on R-01. Tier: core for distance and layers, opt-in for sectors. Stones: `rendering`, `cameras`, `scenes`.

- `object.cullDistance` and a per-layer default. `camera.cullingMask` and `object.renderLayers` (WP-12 remainder).
- **Sectors**: `scene.sectors.define("hall", { sees: ["corridor", "stairs"] })`, `object.sector = "hall"`. The camera's sector comes from a volume test (box or sphere per sector) or is set by game code. Objects in sectors the camera's sector does not see are skipped before culling. Objects without a sector are always considered.
- A uniform grid for static objects, built once, so culling stops visiting every object. Reuse the grid code of `SpatialOctree3D` after its rename (P-01).
- Occlusion culling is not in this package; decide it by measurement.

Engine: the test and the API. Developer: sector layout. Accept: a multi-room test scene draws only the visible rooms; `renderStats` reports objects skipped by distance, layer and sector.

#### R-11 Compressed assets `[~]`

P2, M. Depends on A-01. Plan decision 17 stays. Stones: `assets`.

- Core: `KHR_mesh_quantization`; a loader extension interface (`BrioModel.registerExtension(name, handler)`) with limits applied to handler output.
- Plugins loaded with `import()`, each in its own entry point: `KHR_texture_basisu`, `EXT_meshopt_compression`, `KHR_draco_mesh_compression`. Check each decoder's license and size before choosing it, and record it in `THIRD_PARTY_NOTICES.md`.
- Compressed GPU texture formats are selected from the formats the backend reports.

Accept: a compressed model renders identically within tolerance; a game that does not use a plugin does not download it.

Slices, recorded here because the package lists none: (1) core: `KHR_mesh_quantization` and the extension interface;
(2) `EXT_meshopt_compression`; (3) `KHR_draco_mesh_compression`; (4) `KHR_texture_basisu` with the backend formats.

Done (slice 1, branch `feat/r-11-compressed-assets`): `KHR_mesh_quantization` needed no new decoding, since A-01
already reads every component type and normalization into floats and node transforms are baked, so it is declared
built in. `BrioModel.registerExtension(name, handler)` registers a handler that rewrites the document into core
glTF before it is read (`BrioModelDocument`: JSON, buffers, `addBuffer()`); the normal reader then checks its output,
and a new limit, `maxDecodedBytes` (512 MiB), caps the bytes a handler adds per model. Handlers run for the names in
`extensionsUsed`, in order. A required extension that is neither built in nor registered fails the load with its
name; before, such a model failed later with an unrelated error or loaded broken geometry. `load()` awaits asynchronous handlers (decoders loaded with
`import()` or WebAssembly) and `parse()` rejects them, since it is synchronous.

Done (slice 2, branch `feat/r-11-meshopt`): `@brio-js/core/meshopt` exports `registerMeshoptDecoder()`, which
registers one synchronous handler for `EXT_meshopt_compression` and `KHR_meshopt_compression`. The decoder is a
TypeScript port of meshoptimizer 1.3 (MIT, notice recorded): vertex codec v0 and v1, index codecs, and the four
filters (`COLOR` only under the KHR name). It was chosen over the npm package's WebAssembly decoder so the plugin
works in `parse()`, needs no `wasm` MIME type or worker, and stays small (8.7 KB minified, 3.6 KB gzipped). The
`meshoptimizer` package is a devDependency: tests round-trip its encoder output, compare the filters with its
decoder, and re-encode the KayKit models of the showcase; an e2e test renders a compressed tree pixel-identical to
the original (and within tolerance with 8-bit octahedral normals). A test walks the imports of `src/index.ts` to
check that the core never reaches the plugin.

#### R-12 Lights at scale `[ ]`

P1, M. Depends on R-01, F-04. Design: WP-16 remainder. Stones: `objects`, `rendering`, `ecs`.

- Lights move into the ECS and can be parented to objects.
- The pass UBO holds up to 64 lights that survive frustum and range culling. Each draw receives up to 8 indices of the lights that reach its bounding sphere, cached while neither moved. The shader capacity stays fixed, so a change in light count compiles nothing. The earlier study records the same limits in Godot (32 renderable, 8 per object).
- Excess lights are dropped by distance and intensity, with one warning.
- glTF `KHR_lights_punctual` import.

Accept: 64 lights in a scene with no new program; a test that an object lit by nine lights keeps the eight strongest.

#### R-13 Low-fidelity rendering kit `[ ]`

P1, S. Depends on R-04, R-06, Q-01. Tier: opt-in module plus recipe. Design: render study section 7.

- `shading: "vertex"`: lights evaluated per vertex.
- `<brio/retro>` include: `brio_snap(position, gridSize)` for the clip hook, `brio_affine` helpers for texture coordinates and `brio_threePoint` texture filtering (uses the texture access of R-04).
- Effects `BrioDither` (ordered pattern, color depth) and `BrioPixelate`.
- `examples/3d-retro-room`: original low-polygon content, readable code.

Accept: one golden per technique; the example runs on WebGL2 and degrades on Canvas2D with one warning.

### Track A: animation, skinning, rigging

Bones are indices in a pose pool, never entities (plan decision 4). The loader, the authoring API and the binder all produce the same data structures.

State at `c4a8825` (review of 2026-12-08): a skinned glTF mesh loads and renders in its bind pose; skins, joints and animations are ignored (`src/assets/loaders/GLBLoader.ts`, `collectMeshWorldMatrices`). `BrioAnimation` is the sprite-frame clip only. The first skinned character on screen needs F-02, R-01, R-02, F-03, F-04, A-02 and A-03; A-01 has no dependency and can start at any time.

#### A-01 glTF accessor completeness `[x]`

P1, S. Design: WP-04. Fixes D-02. Stone: `assets`. Accept: as in WP-04.

Done on 2026-12-08: all six component types, `normalized`, `sparse` and matrix column padding decode as the spec defines; positions, normals and texture coordinates load through `extractGLTFAccessorAsFloat`. Acceptance is checked on the decoded vertices instead of a golden frame: a quantized triangle (short positions, normalized byte normals, normalized unsigned short texture coordinates) loads to exactly the float version's arrays, so the rendered frames cannot differ.

#### A-02 glTF scene tree `[x]`

P1, M. Depends on F-04. Design: WP-24. Fixes D-03. Accept: as in WP-24.

Done on 2026-12-10: `ParsedModelData.nodes` holds the tree (parents first, local `T * R * S`, meshes, skin, joint flag) and `BrioModel.instantiate` rebuilds it, sharing meshes between nodes; `bake: true` keeps the flat, baked layout with one copy per node. Both acceptance cases are tests (`tests/assets/GLTFSceneTree.test.ts`): a mesh drawn by two nodes yields two drawn objects in a real frame, and a mirrored node renders single-sided on Canvas2D, whose winding test now flips like WebGL2's. Decisions taken here:

- The dependency cache is by mesh index: each glTF mesh is decoded once and its `BrioMesh` objects are shared. An accessor cache is not needed until A-03 reads joint and weight accessors.
- The `channels` and `keyframes` limits move to A-04, which is the first package to read animations; `maxNodes`, `maxSkins` and `maxJoints` are in.
- A skinned mesh node becomes an identity root, and its children keep their place by carrying its local transform, so no synthetic node is added.
- A tree reduced to one identity root node is flattened into the root object, so simple models keep the one-object shape of before.

#### A-03 Skeleton and GPU skinning `[ ]`

P1, L. Depends on R-02, A-02. Design: WP-25. Stones: new `animation`, `rendering`, `assets`.

- `BrioSkeleton`, `BrioPosePool`, bone texture read with `texelFetch`, skinning in the shadow pass and in picking, padded bounds, CPU skinning on Canvas2D for small meshes.
- New loader limit: influences (joints per skin and skins per model came with A-02).
- Budget target from the study: 16 characters of 5,000 to 10,000 triangles and 60 bones. Measure with F-03.

Accept: as in WP-25, plus the budget scene recorded in the benchmark.

#### A-04 Clips and animator `[ ]`

P1, L. Depends on A-03. Design: WP-26. Accept: as in WP-26.

#### A-05 State machine, blend spaces, root motion, attachments, update rate `[ ]`

P1, M. Depends on A-04. Design: WP-27. The state machine also drives sprite clips (T-06). Accept: as in WP-27.

#### A-06 Morph targets `[ ]`

P2, M. Depends on A-04. Design: WP-28. Accept: as in WP-28.

#### A-07 Authoring skeletons and clips in code `[ ]`

P1, M. Depends on A-04. Tier: core data API. Stone: `animation`.

```ts
const skeleton = BrioSkeleton.create("skl_arm", [
    { name: "root" },
    { name: "upper", parent: "root", position: [0, 1, 0] },
    { name: "lower", parent: "upper", position: [0, 1, 0] },
]);

const wave = BrioAnimationClip.create("clip_wave", { duration: 1, loop: true })
    .rotation("upper", [0, 0.5, 1], [quatA, quatB, quatA], "linear")
    .position("root", [0, 1], [[0, 0, 0], [0, 0.1, 0]], "step");

animator.addClip(wave);
const pose = animator.capturePose();            // copy of the current pose
const bent = BrioAnimationClip.fromPoses("clip_bend", [pose, otherPose], [0, 0.4]);
```

- Builders validate at build time (unknown bone, unsorted times, wrong value count) and produce the typed arrays the loader produces. Nothing here runs in the frame.
- Clip utilities: `subclip(start, end)`, `reverse()`, `retarget(skeleton)` by bone name, `additiveFrom(referenceClip)`.
- Clips and skeletons serialize to plain JSON for scene documents (C-06) and to glTF (A-10).

Why: procedural creatures, tests without model files, teaching, and the MCP tools, which create content as data. Accept: a clip built in code plays identically to the same clip loaded from a generated GLB; builder errors name the bone and the key.

#### A-08 Skin binding `[ ]`

P2, M. Depends on A-03, A-07. Tier: opt-in module (loaded on demand). Stone: `animation`.

```ts
const skinned = BrioSkinBinder.bind(mesh, skeleton, { mode: "smooth", maxInfluences: 4, falloff: 2 });
BrioSkinBinder.normalize(skinned); BrioSkinBinder.mirror(skinned, "x");
```

- `"rigid"`: each vertex follows the nearest bone segment. `"smooth"`: weights from inverse distance to bone segments raised to `falloff`, the four largest kept and normalized.
- Runs at load or on demand, never per frame; reports its time; returns a new mesh with `joints` and `weights`.
- Weight inspection for tools: weights per bone as a vertex color mesh, for a debug view (X-01).
- State the limit in the documentation: distance weights bleed between nearby limbs. Production characters should arrive rigged; this serves simple and procedural shapes.

Engine: the binder and utilities. Developer or tool: judging the result. Accept: a cylinder bound to a three-bone chain bends without collapsing in a golden test; weights always sum to one.

#### A-09 Procedural animation: inverse kinematics and springs `[ ]`

P2, M. Depends on A-04. Tier: opt-in module. Design reference: Godot's two-bone IK and spring bone nodes, named in the earlier backlog; check `COPYRIGHT.txt` before porting.

- `animator.postPose(callback)`: edits the pose pool after clips are mixed and before skinning matrices are built. This is the single extension point.
- Solvers built on it: two-bone IK with a pole target (feet on slopes, hands on objects), look-at with limits, spring bones for hair and tails.
- `BrioSpring` in `math`: a damped spring for scalars and vectors, stepped with a fixed `dt`, deterministic. Also used by T-05 and P-05.

Accept: a foot-placement example; solver results are deterministic under `game.step`.

#### A-10 glTF writer `[ ]`

P2, M. Depends on A-07. Tier: opt-in module. Stone: `assets`.

- `BrioModel.toGLB(model)`: nodes, meshes, materials with their textures, skins and clips. Output passes the engine's own loader and limits.

Why: rigs and clips authored in the engine must be savable, and the MCP tools need an interchange format. Accept: load, write, load again gives equal data; the Khronos validator reports no error on a written file (run as a development check, not a dependency).

#### A-11 2D skeletal animation `[ ]`

P3, L. Depends on T-01, T-05, A-07. Design reference: Godot `skeleton_2d`.

- The same skeleton, pose pool, clips and animator with two-dimensional bone transforms; skinned mesh sprites; an importer for one open 2D rig format, chosen after a license check.

Accept: a jointed 2D character plays a blended clip with one draw call.

### Track T: 2D on the GPU

The letter T (two-dimensional) is used because `D-nn` already names the defects of the earlier study.

#### T-01 GPU 2D renderer `[~]` (slice 1: `feat/t-01-sprite-batcher`)

P1, L. Depends on R-01, F-04. Design: WP-35 and the `canvas` domain of WP-23. Stones: `rendering`, `objects`.

- Instanced sprite batcher on the GPU backends; batches break on texture, shader or blend change; `"static"` layers cache into a render target; Canvas2D stays as the fallback with the same image within tolerance.
- `canvas` shader domain with `vertex()` and `fragment()` hooks; `BrioObject2D.material`.
- One GPU frame in which 2D layers and 3D passes follow the layer order (T-07 uses this).

Accept: as in WP-35.

Slices: (1) instanced sprite batcher on WebGL2 for `"dynamic"` and `"ui"` layers, `renderer2D`, runs that end
before anything drawn on the 2D canvas; (2) `"static"` layers into render targets, tile maps and text through the
batcher, several textures per batch; (3) `canvas` shader domain and `BrioObject2D.material`; (4) one GPU frame with 2D
and 3D in layer order, and the direct-presentation decision of WP-35, by measurement.

Done (slice 1, branch `feat/t-01-sprite-batcher`):
- `WebGL2SpriteBatcher` (instanced quads, 16,384 per buffer, one draw per image run) behind
  `RenderBackend.beginSprites()` / `drawSprite()` / `endSprites()` and `capabilities.sprites2D`.
- `BrioGameConfig.renderer2D`, `"auto"` by default. A `"2d"` game starts a WebGL2 backend for sprites; text, tile
  maps, static caches and debug overlays stay on the 2D canvas, in layer order.
- `BrioSpriteRenderer` builds the frame of an object once for both paths (`Transform2DSink`), so the GPU path places
  sprites exactly where the 2D canvas does.
- Browser test: the same scene (rotation, flip, skew, scale, opacity, sheet cell, child of a rotated parent, text
  between sprites) differs on 0.5% of the painted pixels between the two paths; the golden frames of the examples are
  unchanged with the new default.
- F-03 (SwiftShader, interleaved, `--runs 3`): `sprites-10k` 64.55 / 55.6 ms against `sprites-10k-canvas2d` 59.45 /
  55.2 ms; `sprites-50k` 226.85 ms against `sprites-50k-canvas2d` 294.4 ms. SwiftShader rasterizes the GPU path on
  the CPU and that cost lands in the composite, so these runs cannot show the hardware gain; a CPU profile shows the
  main-thread work outside rasterization going from about 31 ms to about 5 ms at 10,000 sprites. A hardware run
  (`--gpu` or the benchmark site) is still to be recorded.
- Review follow-up: sprite textures with mipmaps, canvases uploaded once per run, textures freed with their image,
  oversized images and refused sprites drawn on the 2D canvas, at most 16 runs per frame (`spriteRuns2D`), composite
  limited to the sprites' bounding box, a run left open by an exception dropped, `end()` turns the path off; the
  browser test gained a pixel ratio 2, two-camera, parallax and ui variant.

#### T-02 2D visual set, fonts, tile map remainder `[ ]`

P1, M. Depends on T-01. Design: WP-36, WP-37 and WP-38 remainders.

- `tint`, `blendMode`, `ySort`; `BrioShape2D`; `BrioNineSlice`; repeated sprites.
- `BrioFont` through the `FontFace` interface in `preload()`; `BrioBitmapFont`.
- Tile maps: flipped and rotated tiles, animated tiles, several tilesets.

Accept: goldens on GPU and Canvas2D.

Recorded on 2026-12-18 from the benchmark site review, scope to confirm before this package starts (rows added to section 3.3 of the study):

- Affine and perspective layers through a `canvas` fragment shader (floors and maps seen at an angle, rotating and zooming backgrounds).
- Per-scanline parameter tables readable in `canvas` shaders (raster effects).
- Palette-indexed sprites with palette swaps and color cycling.
- Sprite scaling with nearest sampling that matches Canvas2D `"pixelated"` on the GPU path (T-01).

#### T-03 Particles `[ ]`

P1, M. Depends on T-01 for 2D, R-08 for 3D. Design: WP-40. Tier: opt-in module. Stone: new `particles`.

- `BrioParticleEmitter2D` and `BrioParticleEmitter3D`: SoA buffers, pooled, simulated on the CPU in a system, seeded by `game.random`.
- Settings: rate, bursts, lifetime, speed, direction and spread, gravity, drag, size, color and opacity over life, rotation, world or local space, blend mode, sprite-sheet frames over life, emission shapes (point, circle, box, cone).
- Emitters attach to objects and bones (`animator.attach`).
- Determinism: an emitter's state is its seed and time, so replays match; particles are not in snapshots by default.
- 3D billboards face the camera in the vertex shader, from the view matrix of the pass, never from orientations computed on the CPU per camera. This keeps one particle buffer valid for every camera of a frame, for both eyes in XR and for multiview (XR study plan, section 7).
- 3D particles with `"blend"` go through the back-to-front transparent list of R-03; additive particles need no sort. Soft particles (fading near opaque geometry) read the depth target of R-01 and are optional, off by default.
- Not in this package, recorded for later: trails and ribbons, sub-emitters, and collision of particles with the scene through P-02 queries.
- GPU simulation is a WebGPU extra (G-05).

Accept: 10,000 particles within the frame budget of F-03; no allocation once running; identical frames across two replays.

#### T-04 2D lights `[ ]`

P2, M. Depends on T-01. Design: WP-39. Accept: as in WP-39.

#### T-05 Deformable sprites and the interaction field `[ ]`

P1, M. Depends on T-01, R-04. Tier: opt-in module plus recipe. Stones: `rendering`, `objects`.

```ts
const bush = new BrioObject2D("obj_bush", "spr_bush");
bush.meshSprite = { columns: 2, rows: 6 };          // drawn as a grid, so a vertex() hook can bend it
bush.material = "mat_foliage";                       // canvas-domain shader that includes <brio/sway>

game.interaction.add(player, { radius: 48, strength: 1 });  // world-space influence, follows the object
game.shaderGlobals.set("uWind", 0.4);
```

- **Mesh sprites**: a sprite drawn as a subdivided quad. Costs vertices only where enabled.
- **Interaction field**: up to 16 influences per pass (position, radius, strength, velocity), uploaded once per frame in a UBO, readable from `canvas` and `surface` shaders as `BRIO_INFLUENCES`. Sorted by distance to the camera when there are more.
- `<brio/sway>` include: displacement from wind (a global parameter and noise) plus the push of nearby influences, weighted by the vertex height inside the sprite so the base stays planted.
- Stateful response (leaves that keep swinging after the player passes) uses a per-object shader parameter driven by `BrioSpring` in game code. This part is a recipe, in `examples/2d-meadow`, with original art.
- 3D grass and cloth-like props use the same field through `surface` shaders.
- Canvas2D: mesh sprites draw undeformed, with one warning.

Engine: mesh sprites, the field, the include. Developer: which objects react and how. Accept: golden of a bent sprite; the field upload is one buffer write per frame regardless of object count.

#### T-06 Sprite animator and tweens `[x]`

P1, S. Design: WP-29. Fixes D-13. Accept: as in WP-29.

Done on 2026-12-08: `BrioSpriteAnimator` (a `BrioSystem`), `BrioTween` on `BrioTimer` and `game.tween()`, and `BrioEasing` adapted from Godot with Penner's notice. `BrioAnimation` stays as the clip and keeps its single-object playback, documented as such, since dropping it gains nothing. The state machine of WP-27 that drives sprite clips is not part of this package; it arrives with the state machine package that depends on A-04 (WP-27).

#### T-07 Mixing 2D and 3D `[ ]`

P1, M. Depends on T-01. Stones: `rendering`, `scenes`, `objects`.

- Layer order decides composition for both dimensions: a 3D camera pass becomes an entry in the layer order instead of always drawing after 2D. Default order stays as today, so existing games do not change.
- `BrioSprite3D`: a sprite as a textured quad in 3D space with depth test, with `billboard: "none" | "spherical" | "cylindrical"`. Uses sprite-sheet frames and the sprite animator.
- A 3D object inside a 2D layer: an orthographic 3D pass whose units are pixels, for 3D props in 2D games.
- Render-target cameras (R-01) cover the remaining cases: a 3D scene shown as a texture in 2D, and a 2D scene on a 3D surface.

Accept: goldens of a billboard in a 3D scene, a 3D prop between two 2D layers, and unchanged goldens for every existing example.

### Track Q: resolution and image quality

#### Q-01 Render scale and presentation `[ ]`

P1, M. Depends on R-01. Design: WP-43 remainder and render study section 5.2. Stones: `game`, `rendering`, `cameras`.

- `camera.renderScale` (0.25 to 1) and `game.rendering.renderScale`: the 3D pass renders into a smaller target and is presented at full size with `"linear"`, `"nearest"` or, after Q-02, `"fsr1"`.
- 2D layers, text and UI compose at native resolution.
- Canvas scale mode `"integer"`, `ResizeObserver`, pixel snapping for sprites and 2D cameras (`camera.pixelSnap`).
- Optional dynamic resolution: the scale follows a frame-time target between two bounds. Off by default; excluded from deterministic replays.

Accept: goldens at scale 0.5 for each filter; text stays at native resolution; input coordinates unchanged.

#### Q-02 FSR 1 upscaling and sharpening `[ ]`

P2, M. Depends on Q-01, R-06, Q-03. Decision DL-05 (confirmed; ADR 0007, update of 2026-11-16). Tier: opt-in module, loaded on demand.

- Port EASU and RCAS from the MIT repository `GPUOpen-Effects/FidelityFX-FSR` (render study section 5). Header on the adapted files and AMD's notice in `THIRD_PARTY_NOTICES.md`. Do not read or copy from the current FidelityFX SDK, whose license is different.
- Presets `"ultraQuality"`, `"quality"`, `"balanced"`, `"performance"` with AMD's published ratios; `sharpness` parameter; texture mip bias applied while a preset is active (take the formula from the integration PDF in the repository).
- RCAS alone is available as a sharpening effect at scale 1.
- Canvas2D: ignored with one warning.

Accept: golden per preset; the effect costs nothing when off; measured gain recorded with F-03.

#### Q-03 Anti-aliasing `[ ]`

P1, S. Depends on R-06.

- `antialias: "none" | "msaa" | "fxaa"`. FXAA runs after tone mapping. Apply the note of ADR 0007 on the origin of the three.js FXAA port, or write the pass from NVIDIA's paper as original code.

Accept: golden per mode.

#### Q-04 Temporal anti-aliasing and temporal upscaling `[ ]`

P3, L. Depends on R-01, G-03. Original code from public literature; no vendor code.

- Sub-pixel jitter of the projection, a motion vector target (including skinned and instanced objects), history reprojection with neighborhood clamping, and upscaling inside the resolve.
- Start on WebGPU; bring to WebGL2 only if the measurements justify it.

Accept: a moving-camera golden sequence without ghosting on the test scene; a written comparison with Q-02.

### Track G: WebGPU

Decision DL-01 is confirmed (ADR 0001, update of 2026-11-16). Read render study sections 1 to 4 first, then [`WEBGPU_BACKEND_STUDY.md`](../architecture/WEBGPU_BACKEND_STUDY.md). G-01 to G-04 were built on 2026-12-24 at the maintainer's request; `"auto"` includes WebGPU, as ADR 0001 says (update of 2026-12-24).

#### G-01 Shared GPU layer `[x]`

P1, L. Depends on R-01 and on the visual features that exist at that point.

- Move out of `WebGL2Backend.ts` everything listed as backend-neutral in render study section 2 into `src/rendering/gpu/`. The WebGL2 backend becomes a device layer that implements a small internal interface (`GpuDevice`: buffers, textures, programs or pipelines, passes, draws).
- One uniform layout table that generates declarations for both shading languages.
- No behavior change: every golden must pass unchanged.

Accept: `WebGL2Backend.ts` contains no sorting, light packing or cascade math; goldens identical.

Done: `src/rendering/gpu/` holds feature keys, block packing, color cache, shadow box, instance and sprite packing, draw
queue and canvas composite as plain data and rules. There is no `GpuDevice` interface: the two APIs disagree on when
data is uploaded and what a program is (study, section 5). `tests/rendering/WebGL2Trace.test.ts` stores the ordered GL
calls and a hash of every GLSL source, recorded before the code moved; they and the goldens are identical. The block
layouts are written in both languages by hand and checked by the pixel comparison, not generated from one table.

#### G-02 Built-in shaders in WGSL `[x]`

P1, L. Depends on G-01. Decision DL-02 (confirmed).

- Hand-written WGSL for every built-in chunk, with the same chunk names and hook points as the GLSL set. Variant selection by the same feature key.
- An offline validation test, like `tests/rendering/ShaderSources.test.ts` does for GLSL, using a WGSL validator when one is installed on the machine. A development tool, never a dependency of the package.

Accept: every feature combination validates in both languages.

Done: `src/rendering/webgpu/WebGPUShaders.ts`. The browser compiles every combination in `e2e/webgpu/backend.spec.ts`,
which replaces the offline validator: nothing to install, and it is the real compiler.

#### G-03 WebGPU device layer `[x]`

P1, L. Depends on G-02.

- Spike: done on 2026-12-24, outside the repository. The findings are in `WEBGPU_BACKEND_STUDY.md` and in the rendering stone.
- Then: `WebGPUBackend` registered through `registerBackend("webgpu", ...)` in its own chunk; asynchronous pipeline creation with a cache; bind groups by update frequency; texture upload and mipmap generation; depth convention correction; MSAA resolve; shadow passes; render targets.
- `init()` resolves `false` when no adapter or device is available, so the cascade continues to WebGL2.
- Browser tests need a Chromium with WebGPU in CI: a separate Playwright project with the flags of `WEBGPU_BACKEND_STUDY.md` section 8.5, because those flags break the allocation budget of the WebGL2 suite. If the CI image cannot provide it, tell the maintainer; do not skip the tests silently.

Accept: every 3D example renders on WebGPU within tolerance of its WebGL2 golden; forced device loss recovers.

Done: `WebGPUBackend.ts` and `src/rendering/webgpu/`. Pipelines are created synchronously, not with
`createRenderPipelineAsync`, so `game.step()` stays deterministic; warm-up belongs to R-04. In Chromium 159 on
SwiftShader: 28 scenes without antialiasing match WebGL2 but for at most 0.11% of the pixels (lines and mipmapped
textures); with 4x MSAA only edges differ. The examples differ from their WebGL2 goldens on at most 0.34% of the pixels.
Open: hardware GPUs, Firefox and Safari, and the numbers of F-03 on hardware.

#### G-04 Parity and custom shaders `[ ]`

P1, M. Depends on G-03.

- Remaining features to parity with the capability matrix (render study section 8).
- Custom shaders through the WGSL variant of R-04, with the selection rule of render study section 4: under `"auto"`, a game with a GLSL-only shader stays on WebGL2 and logs once.
- `renderBackend` documentation and a `?backend=` switch in the examples.

Accept: the shader lab example shows both variants; the rule is covered by a test.

Done: parity with the capability matrix, WGSL variants, the selection rule (`tests/game/BackendCascade.test.ts` and the
browser tests), `?backend=` in both 3D examples, and `water.wgsl` in the Lantern Courtyard. Open: the shader lab example
does not exist yet, so the package is not ticked.

#### G-05 Compatibility mode and WebGPU extras `[ ]`

P3, L. Depends on G-04.

- The compatibility mode restrictions are in `WEBGPU_BACKEND_STUDY.md` section 5.5; the backend stays within them and requests `featureLevel: "compatibility"` as a second attempt before falling to WebGL2 (done with G-03, tested in the browser).
- Extras that use compute, each behind a capability and never required: GPU particle simulation, GPU culling of instances, clustered light assignment.

Accept: each extra has a measured gain in F-03 and a fallback path.

### Track U: interface

#### U-01 Interface contract: state stores, requests, notices `[x]`

P1, M. Depends on C-04 for persistence tiers. Design: WP-34 (state part) and ADR 0008. Tier: core. Stones: `storage`, `game`, new `ui`.

This is the only surface an interface uses, in either tier and in any framework (study section 10). There is no general event emitter for interfaces to subscribe to.

```ts
// Game side
const hud = game.state.define("hud", { defaults: { score: 0, hp: 100 } });
hud.set("score", 10);                                         // read by the interface as a snapshot

game.ui.onRequest("startGame", ({ slot }: { slot: number }) => game.saves.load(`slot${slot}`));
game.ui.notify("toast", { text: "Saved" });                   // transient, not state

// Interface side (any framework)
hud.subscribe(() => render(hud.getSnapshot()));
game.ui.send("startGame", { slot: 1 });                       // handled at the start of the next update()
game.ui.onNotice("toast", ({ text }) => showToast(text));
```

- **State store**: `game.state.define(name, { defaults, tier, version, migrate })` with `get`, `set`, `getSnapshot`, `subscribe(key, listener)` and `subscribe(listener)`. `getSnapshot()` returns an immutable object that keeps its identity until a value changes, and listeners are called at most once per frame, after `update()`. React's `useSyncExternalStore` requires exactly this ("repeated calls to getSnapshot must return the same value", "must be immutable").
- **Request** (interface to game): a named, typed message. The game declares it with `game.ui.onRequest(name, handler)`; the interface calls `game.ui.send(name, payload)`. Requests are queued and handled at the start of the next `update()`, in arrival order. A request with no handler warns once. Payloads are plain data and are copied.
- **Notice** (game to interface): `game.ui.notify(name, payload)` and `game.ui.onNotice(name, listener)`. Queued and delivered after `update()`, with the store notifications. A notice with no listener is dropped.
- Requests are recorded and replayed with input (X-05). Stores are part of saves (C-05) and visible to the MCP introspection (M-02).
- Values written every frame (a health bar while it drains) should not cause a component render each frame; the store offers `subscribeFrame(key, listener)` for direct style writes.
- `onRequest`, `onNotice` and `subscribe` return a function that removes the registration, and registrations made by a scene or a DOM root end with it.

Accept: no allocation on `set` when the value is unchanged; a listener count test for batching; a request sent during `update()` is handled in the next one, never the current; a replay that includes requests reproduces a run.

Done: `src/ui` (`BrioUI` as `game.ui`, `BrioStateRegistry` as `game.state`, `BrioStateStore`), stone `ui`, tests in `tests/ui`. Decisions taken while building it:

- **Paused games.** `pause()` cancels the animation loop, so there is no "next `update()`" for a pause menu's request. While paused, a request, a notice or a store change is handled in a microtask at the end of the current task, still never inside game code. A game driven only by `game.step()` (tests, tools) keeps waiting for the next step.
- **Scene ownership.** Scenes are paused, not destroyed, when another becomes active, so "ends with it" means: a handler registered with `{ scene }` runs only while that scene is active, before the game's own handler for the name, and is removed when the scene is destroyed (`game.removeScene()`), through the new `BrioScene.onDestroy()`. One handler per name and owner; a second one throws instead of depending on registration order. DOM roots get the same treatment in U-03.
- **Recording.** A request is recorded when it is handled, in that frame, as a `"request"` input event, so a replay handles it at the same point; injecting such an event queues the request.
- **`subscribeFrame` vs `subscribe`.** Both run at most once per frame. `subscribe` listeners take no argument and read a snapshot (the `useSyncExternalStore` shape); `subscribeFrame(key)` passes the value and makes no snapshot, for direct style writes.
- **Persistence.** Stored as `{ version, values }` under `state:<name>`; only `defaults` keys load, and a newer stored version is ignored with a report. Writes are debounced (`saveDelay`, 0.25 s) and flushed on `pagehide`, on hiding the page and in `game.end()`; Web Storage writes are synchronous so the `pagehide` flush completes. Stores in saves (C-05) and in MCP introspection (M-02) are left to those packages.
- Listener and notice errors are reported with `console.error` and do not stop the game; a throwing request handler is game code and stops the frame like an `update()` error, after the other queued requests ran.

#### U-02 Canvas widgets `[ ]`

P1, L. Depends on T-02; draws through Canvas2D until T-01 exists. Design: WP-41. Tier: opt-in module. Stone: new `ui`.

- `BrioUI` tree on `"ui"` layers: panel, label, image, button, progress bar, slider, nine-slice, containers, anchors and margins, a theme object.
- Pointer hit testing with consume rules, keyboard and gamepad focus navigation, layout only when dirty.
- Widgets bind to the state store: `new BrioUIProgressBar({ value: hp.bind("current"), max: hp.bind("max") })`.

Use it for: in-world UI, UI that must appear in captures, post-processing and golden tests, and games that must run inside a worker later. Accept: as in WP-41.

#### U-03 DOM roots `[x]`

P1, M. Depends on U-01. Decision DL-04 (confirmed; ADR 0008). Tier: opt-in module. Stone: `ui`.

```ts
const hud = game.ui.mount("hud", { order: 10 });   // creates <div data-brio-ui="hud"> over the canvas
hud.element.innerHTML = `<button id="pause">Pause</button><p id="score"></p>`;
score.subscribe("value", (v) => (hud.element.querySelector("#score")!.textContent = String(v)));
hud.visible = false;                                // also hidden by scene changes when bound to a scene
```

- A DOM root is where a React tree (U-04) or plain markup is mounted. It talks to the game only through the contract of U-01.
- `game.ui.mount(name, options)` creates a positioned root inside the game container, above the canvas, sized and scaled with the canvas so that one CSS pixel equals one logical game pixel in every scale mode, including `"fit"` and high-DPI. `mount(element)` adopts an existing element.
- **Input arbitration**: the root has `pointer-events: none`; interactive descendants opt in with `pointer-events: auto`. A pointer event that lands on such an element never reaches the game. While an editable element has focus, `game.keyboard` and the input map ignore key events. `game.ui.focusNavigation` maps input-map actions to DOM focus movement for gamepad and keyboard.
- Roots follow scene visibility, `game.pause()` (an attribute `data-brio-paused` for CSS), and are removed by `game.end()`.
- Styles: a small reset scoped to `[data-brio-ui]`; no global CSS. The developer's own CSS and any framework work unchanged.
- **Stated limits**, to go in the documentation and the capability matrix: a DOM root is always above the canvas and cannot sit between canvas layers; it is not in `captureFrame()`, post-processing, render targets or golden frames; its text depends on host fonts; it does not exist in headless runs or inside a worker.
- HTML-in-Canvas would remove most of these limits by letting the page draw live elements into a canvas, WebGL texture or WebGPU texture. It is an origin trial in Chrome ("through Chrome 160") whose interface is still being renamed, and this study found no commitment from other browsers. Do not build on it; revisit when it ships in two engines.

Engine: mounting, scaling, input arbitration, lifetime. Developer: markup, style, components. Accept: browser tests for scaling across DPR 1 and 2 and `"fit"`; a click on a DOM button does not register as a game click; typing in an input does not move the player.

Done: `src/ui/BrioDOMRoot.ts` and `game.ui.mount()`, tests in `tests/ui/BrioDOMRoot.test.ts` and `e2e/dom-roots.spec.ts` (scaling at DPR 1 and 2 and in `"fit"`, a window resize, clicks and typing kept from the game, spatial focus navigation). Decisions taken while building it:

- A root is the logical size with `transform: scale(displayScale)`, not the displayed size, so markup is written in game pixels and stays put when the window changes. Its position comes from bounding rectangles: Chromium centers a `"fit"` canvas at fractional offsets that `offsetLeft` rounds.
- Key presses into text fields are ignored everywhere on the page, not only inside roots, and without `preventDefault()`: a game embedded next to a search box had the same problem. Releases always apply.
- Interactive descendants opt in through a zero-specificity reset (`:where`) that covers links, buttons, form fields, `[tabindex]`, editable elements and `[data-brio-interactive]`, so common markup works without CSS and the page's styles still win.
- An adopted element is moved into the game container and removed by `game.end()`, like a created one.
- `focusNavigation` scores candidates by distance along the direction plus twice the sideways offset, the usual spatial navigation heuristic; `accept` clicks, so it should be a gamepad binding (Enter and Space already activate a focused button).

#### U-04 React binding: `@brio-js/react` `[ ]`

P1, S. Depends on U-03, M-01 (package folder pattern: `packages/react`). Decision DL-04 (confirmed; ADR 0008). A separate package with `react` 18 or newer as a peer dependency. Core gains nothing React-specific.

React is the primary way to write a DOM root: menus, heads-up displays and touch layouts in the documentation and examples are written with it first.

```tsx
function Hud() {
    const score = useBrioState(hudStore, "score");            // useSyncExternalStore over the U-01 contract
    const startGame = useBrioRequest<{ slot: number }>("startGame");
    useBrioNotice("toast", ({ text }) => toast(text));
    return <button onClick={() => startGame({ slot: 1 })}>Score {score}</button>;
}
createBrioRoot(game.ui.mount("hud")).render(<Hud />);
```

- Hooks: `useBrioState`, `useBrioRequest` (a stable function), `useBrioNotice`, `useBrioGame`. Components: `createBrioRoot`, and `<BrioCanvas>` to host a game inside an existing React application with correct mount and unmount, including React's development double mount.
- The package only adapts the contract of U-01. It does not reach engine objects, and it adds no second way to exchange data.
- Works with the usual web toolchain (a Vite React project). An example project and a playground template use it.
- Plain JavaScript and Web Components use the same contract directly and need no package; one short guide shows it.

Accept: a store change renders a component once per frame; unmounting `<BrioCanvas>` ends the game and frees the canvas; the package builds against the lowest and the current supported React versions in its CI job.

#### U-05 Dialogue and text reveal `[x]`

P1, M. Depends on U-01; renders through U-02 or U-03. Tier: opt-in module plus recipe. Stone: `ui`.

```ts
const talk = new BrioDialogue(script);                 // plain data: nodes, lines, choices, conditions
talk.on("line", ({ speaker, text }) => box.show(speaker, text));
talk.on("choices", (options) => box.ask(options));
talk.start("intro"); talk.advance(); talk.choose(1);
```

- The runner publishes the current line and choices to a state store and accepts `advance` and `choose` as requests (U-01), so a canvas widget or a React component can present it without holding the runner.
- `BrioDialogue` is a runner with no rendering: nodes with speaker, text key, next node, choices with conditions over a state store, and events. Its position is state, so it is saved and restored.
- `BrioTextReveal`: reveals text over game time (characters per second, pauses on punctuation, skip), deterministic under `game.step`. Works on `BrioText`, on a canvas label and on a DOM element.
- Minimal inline markup for color, emphasis and pauses, parsed once when the line starts.
- Text comes from keys in a locale table, so localization does not need a redesign later.
- Recipe, in `examples/2d-visual-novel` with original content: backgrounds and portraits as layers, a backlog, auto-advance, save and load.

Engine: the runner, the reveal, persistence. Developer: script format beyond the node model, presentation, pacing. Accept: a script with a branch and a condition replays identically; save in the middle of a line and restore.

Done: `src/ui/BrioDialogue.ts`, `BrioTextReveal.ts` and `BrioTextMarkup.ts`; tests in `tests/ui/BrioDialogue.test.ts` (including a recorded run whose replay publishes the same states) and `e2e/visual-novel.spec.ts` (a branch, then a save mid-line restored after a reload). Decisions taken while building it:

- The runner holds no timer: it moves only on calls, so determinism comes from the request recording of U-01, and the reveal is the only time-driven part, advanced by the game's `dt`.
- The published `choose` request takes the position in the store's offered texts, not the script index, so a presenter never needs the runner or the script. `choose(index)` on the runner keeps the script index, which is stable across conditions.
- The store keeps the last line's speaker and text while its choices are offered, since a visual novel shows the question with its answers.
- `load()` shows the saved line or choices again without writing its flags: flags are restored with their own store, and writing them twice would double counters.
- Markup is four tags (`color`, `b`, `i`, `pause`) with `[[` as an escape; unknown tags stay visible as text rather than vanish, so a typo shows. A `BrioText` target gets plain text only until canvas widgets (U-02) can style runs.
- A reveal's save is its `elapsed` time and `seek()`; the dialogue's save is `{ status, node, line }`. The example stores both with the flags and the backlog in `BrioStorage.local`; C-05 will give games a save format.
- The example reaches the dialogue only through its store and requests, and its text is in English with keys in a locale table, so a translation is a second table.

#### U-06 Touch controls `[x]`

P1, S. Depends on U-02 or U-03. Design: WP-45, touch part.

- `BrioVirtualStick` and `BrioVirtualButton`, available as canvas widgets and as DOM elements, that feed the input map as an axis and as actions. Multi-touch, dead zone, dynamic origin option.
- Touch edges shorter than a frame are latched (known issue in `ROADMAP.md`).
- Shown only when a touch device is detected, by default.

Accept: a browser test with two simultaneous touches driving a stick and a button.

Done: `src/input/BrioVirtualInput.ts` (`game.input.virtual`), `src/ui/BrioVirtualControls.ts`, touch edges in `BrioTouch`; tests in `tests/ui/BrioVirtualControls.test.ts` and `e2e/touch-controls.spec.ts` (two fingers through the DevTools protocol in Chromium). Decisions taken while building it:

- Controls feed the input map through a new binding device, `"virtual"`, over named controls, rather than calling actions directly: actions stay rebindable and saved in JSON, a stick works with `axis()` and `value()` like a gamepad stick, and the controls are part of recordings and replays as `"virtual"` input events.
- The DOM controls use pointer events with pointer capture instead of touch events, so each finger stays with the control it pressed, multi-touch needs no identifier bookkeeping, and a mouse can test them on a desktop (`show: "always"`).
- A stick follows its first finger only; more fingers on it keep it held but do not steer.
- Only the DOM versions are built here, since U-03 is merged and U-02 is not: the canvas-widget versions will report to the same `game.input.virtual` when U-02 lands.

#### U-07 React renderer for canvas widgets `[ ]`

P3, M. Depends on U-02, U-04. A later option recorded in ADR 0008; not planned before the widget set is stable.

- A custom React renderer inside `@brio-js/react` that creates canvas widgets instead of DOM elements, so one component tree can drive either tier. This is the shape native platforms use with React: React's core over a non-DOM renderer.
- Decide after U-02 and U-04 are in use, from real demand.

Accept: decided when picked.

### Track S: sound

#### S-01 Positional audio `[x]`

P1, M. Design: WP-47, extended. Stones: `audio`, `assets`, `objects`.

```ts
const growl = enemy.audio.play("aud_growl", { loop: true, refDistance: 2, maxDistance: 30, rolloff: 1 });
game.audio.playAt("aud_shot", position, { bus: "sfx" });
scene.audio.listener = camera;       // default: the first active camera of the scene
```

- An emitter per playing voice follows its object's world position each frame. 3D uses `PannerNode`; 2D uses `StereoPannerNode` for pan from the horizontal offset to the camera, and gain from distance.
- Options map to the node's properties: `panningModel` (`"equalpower"` by default, `"HRTF"` optional), `distanceModel` (`"inverse"` by default, `"linear"`, `"exponential"`), `refDistance` (1), `maxDistance` (10000), `rolloffFactor` (1), cone angles (360) and outer gain (0). Defaults in parentheses are the platform's.
- **Directional emitters**: the panner's orientation (`orientationX`, `orientationY`, `orientationZ`) follows the emitting object's world forward axis every frame, so the cone options (`coneInnerAngle`, `coneOuterAngle`, `coneOuterGain`) shape the sound around a speaker, an engine or a turret. With the default 360 degree cones, orientation costs nothing audible and is not written.
- The listener reads a pose (position, forward, up). A camera is the default source; XR sets it from the head pose (XR study plan, section 7). Feature-detect its parameters: MDN notes that the deprecated `setPosition()` and `setOrientation()` "are currently the only way to set the orientation and position in Firefox" (bug 1283029), so use `positionX` and its siblings when present and the methods otherwise.
- Updates write `AudioParam` values without allocating. Emitter state (sound, time, loop) is restorable from checkpoints.
- `HTMLAudioElement` fallback: distance attenuation by volume only, no panning.
- No Doppler shift: the Web Audio API offers none (check the current specification when starting). A game that wants it changes `playbackRate` from the relative velocity; this is a recipe, not part of S-01.

Engine: emitters, listener, update. Developer: ranges and which sounds are positional. Accept: fake Web Audio tests for both listener paths; a browser test that a source moving left to right changes the panner position.

Done: `src/audio/BrioSpatialAudio.ts` (`game.audio`, `BrioAudioEmitter`), tests in `tests/audio/BrioSpatialAudio.test.ts` (both listener and panner paths, 2D, cones, fallback) and `e2e/spatial-audio.spec.ts` (real `PannerNode` and `StereoPannerNode` in Chromium). Decisions taken while building it:

- The attachment is `game.audio.playOn(object, audio, options)` rather than an `object.audio` property, so objects need no reference to the game. The listener is per game (`game.audio.listener`), since a page has one `AudioContext` listener; its default reads the active scene's cameras first.
- In 2D, distances are world pixels, so `refDistance` defaults to 100 there; with the platform's 1, a sound 100 pixels away would be nearly silent. 3D keeps the platform defaults.
- The forward axis of an emitter is the object's local -Z (the camera convention), overridable with the `forward` option.
- Emitters play on the audio's own bus; a per-call bus waits for the custom buses of S-02.
- Not done here: emitter state in checkpoints. Checkpoints hold no audio state at all today, and S-02 tracks voice time for virtual voices, so it is moved to S-02.

#### S-02 Voice budget and buses `[x]`

P1, M. Depends on S-01. Stones: `audio`.

- A global budget of real voices (default 32). Each voice has a `priority` and an audibility (gain after distance and bus volume). When the budget is exceeded, the least audible, lowest-priority voices become **virtual**: tracked in time but not played, and resumed when they become audible again. This is common practice in audio middleware; the implementation is original.
- Custom buses: `BrioAudioMixer.addBus("ambience", { parent: "sfx" })`. `AudioBusName` widens from the three fixed names; the three stay as defaults.
- `renderStats`-style counters: real and virtual voices, per bus.

- Emitter state (sound, time, loop) restorable from checkpoints, moved here from S-01.

Accept: 200 looping emitters with a budget of 32 produce at most 32 source nodes; a virtual voice resumes at the right offset.

Done:

- Every Web Audio voice of a `BrioAudio` is under the budget, not only emitters: `play()` bursts are what exhaust sources in practice. HTMLAudioElement fallback voices are not (no source nodes to save).
- Ranking is priority, then audibility (audio volume, effective bus volume, and the emitter's volume times distance gain). Cones are left out of audibility: the panner applies them, and a cone estimate per emitter per frame was not worth its cost. Music voices take priority `max(audio.priority, 1000)`, so effects never take the music's source unless a game asks for it.
- Hysteresis of 10%: a newcomer or a virtual voice of the same priority must be 10% louder to take a source, so equal voices do not churn. A new emitter is measured against the listener before its voice starts, so it is ranked by its real distance.
- Ranking runs in `updateVoices()` each frame, after `game.audio.update()`; it does nothing while every voice is real and within budget, and sorts by insertion (voices change place little between frames). Admission when a voice starts is immediate, so the budget holds between frames too.
- Virtual voices keep counting for ducking: they are playing, only without a source, and ducking should not flap with the budget.
- Custom buses keep the defaults first, cannot be removed, and an unknown bus name warns once and plays through `master` instead of throwing, as a typo in a name should not stop a game.
- Checkpoints hold positional sounds only (audio, target, position, options, time). Music and `play()` voices are not world state; a game that wants music in a save stores the track name in its own state.

#### S-03 Music `[x]`

P2, S. Design: WP-47, music part.

- Crossfade between tracks, loop regions with an intro, ducking of one bus by another through gain automation, pause in the `HTMLAudioElement` fallback (known issue in `ROADMAP.md`).

Accept: fake Web Audio tests of the gain ramps.

Done: `src/audio/BrioMusicPlayer.ts` (`game.music`), `BrioAudioMixer.duck()`, and element tracking in the mixer for the fallback pause; tests in `tests/audio/BrioMusic.test.ts`. Decisions taken while building it:

- One music player per game (`game.music`), one track at a time. A track is a `BrioAudio` (or its name) on its own bus, `bgm` by default as for any audio; the player adds a gain per voice for the fade, between the source and the audio's gain, through `startRoutedVoice()`.
- The intro-then-loop shape uses `loopStart`/`loopEnd` of the buffer source: playback starts at 0 and loops the region, so no second asset or seam scheduling is needed.
- The outgoing track is stopped with `source.stop(now + fade)` on the audio clock rather than a JS timer, so a fade finishes on time while the game is paused or the tab is hidden.
- Ducking is a rule on the mixer (`duck(target, { by, amount, attack, release })`), counted per bus from voice start and end. While several rules apply to one bus the lowest amount wins, and bus volume changes keep the duck factor.
- In the `HTMLAudioElement` fallback, crossfades and ducking are skipped: tracks switch at once, and the loop region is followed from `timeupdate`, which fires only a few times per second, so the loop point is approximate. `suspend()` pauses the elements that were playing and `resume()` restarts only those.

#### S-04 Environment effects `[ ]`

P3, M. Depends on S-02, P-02.

- Reverb zones with a `ConvolverNode` whose impulse response is generated in code (decaying noise), so no asset is required. A send bus per zone; emitters inside blend in.
- Occlusion: a low-pass `BiquadFilterNode` per emitter driven by a raycast from the listener, at a reduced rate.

Accept: entering a zone ramps the send; an occluder between listener and emitter lowers the cutoff.

### Track P: physics, queries, controllers

#### P-01 Physics in the ECS `[~]`

P1, L. Depends on F-04. Design: WP-46, first half. Fixes D-21.

- Colliders and bodies in the `collider` and `rigidBody` buffers with facades as views; a physics system in the fixed phase; solid pairs resolved; trigger and collision events from a persistent pair set; numeric broad-phase keys; rename `SpatialOctree3D` with a deprecated alias.

Accept: as in WP-46; determinism through snapshots.

Slice 1 done: `object.body` (opt-in `BrioRigidBody`) is a view of the `rigidBody` slot, bound through the transforms' `bindSlot` / `unbindSlot` owner hooks; the game runs one physics step per fixed step after the game's fixed code (integrate, solid pairs through a sort-and-sweep along X over the ECS slots without allocating, checked by the `physics` scenario of `e2e/heap.spec.ts`; a static obstacle takes no push, two dynamic bodies share the push by inverse mass and exchange an impulse); `computeMTV3D` / `resolveCollision3D` for boxes and spheres; `SpatialHash3D` with `SpatialOctree3D` as a deprecated alias; checkpoints and saves carry bodies (determinism test through checkpoints). Collision events with a persistent pair set and numeric broad-phase keys were already in place. Decisions taken:

- The stride stays at 10 floats, as the study planned: gravity is a setting of the body, kept in the facade and in `captureState()` / the save document, not simulated state in the slot.
- One pass of pairwise separation per step, in sweep order (stable for equal edges), without iterations: it is deterministic and cheap, and stacking is not a target class need. A solver stays out of scope (study, WP-46).
- The step runs over registered roots only (not 3D child parts), with local positions, like `resolveCollision`.
- `ComponentStorage.boundBodies` decides whether the step runs, so games without bodies pay nothing.

Slice 2 (open): colliders as views of the `collider` buffer, so snapshots carry them and the step reads one buffer; bodies setting `ComponentMask.RIGIDBODY` through the world so systems can query them; the step driven from `world.query` instead of the object lists.

#### P-02 Queries `[x]`

P1, M. Depends on P-01.

- `game.physics.raycast2D` and `raycast3D` (first hit and all hits, with a layer mask), overlap tests for box, circle, sphere and capsule, and shape casts (a shape swept along a segment). Results are written into caller-provided or pooled records.
- `game.pick(x, y)` for 3D objects: ray against bounds, then triangles by option.

Why: controllers, shooting, selection, camera arms, audio occlusion and AI all start from a query. Accept: tests against analytic cases; no allocation per query after warm-up.

Done: `game.physics` (`BrioPhysics`) with the raycasts, overlaps and shape casts above and `game.pick`; analytic tests in `tests/physics/BrioPhysicsQueries.test.ts`; five queries per frame in the `physics` scenario of `e2e/heap.spec.ts`, under the per-object budget. Decisions taken:

- The layer mask is `collision.groups` (bit flags, `1` when omitted) against the query's `groups` option (all bits by default), so existing colliders answer every query; "layer" stays the name of render layers.
- Queries scan the colliders once each, with no broad phase: the target games have hundreds of colliders, and a persistent index would need colliders in the ECS buffer (P-01 slice 2).
- Results go into reused records unless the caller passes its own, as the collision events and math helpers do.
- `pick` tests mesh bounds in local space and triangles only on request, so selection stays cheap by default.

#### P-03 Character controller `[x]`

P1, M. Depends on P-02. Design: WP-46, controller part; Godot's `CharacterBody` as the reference shape.

```ts
const body = new BrioCharacterBody3D(player, { radius: 0.4, height: 1.8, maxSlope: 45, stepHeight: 0.3 });
body.velocity.y -= 20 * dt;
body.moveAndSlide(dt);                       // in fixedUpdate
if (body.isOnWall && game.input.isPressed("jump")) jumpAwayFrom(body.wallNormal); // the game's own rule
```

- 2D and 3D versions: move, collide, slide, with slope and step limits, moving platform velocity, and one-way platforms in 2D.
- Reports `isOnFloor`, `isOnWall`, `isOnCeiling`, their normals, and the list of contacts of the last move.
- **Not in the engine**: wall jumps, slides, dashes, coyote time, jump buffering. They are short rules over the reported contacts and belong in `examples/` as recipes, with the reasons written in the code.

Accept: the 2D platformer example runs without game-side collision resolution; no tunneling through thin walls at the tested speeds.

Done: `BrioCharacterBody2D` and `BrioCharacterBody3D` (`src/physics/BrioCharacterBody.ts`) with `velocity`, `moveAndSlide(dt)`, `maxSlope`, `stepHeight`, `floorSnap`, `margin`, `maxSlides`, `groups` and `up`; the reported state above plus `floorObject`, `platformVelocity`, `contactTotal` / `contactAt`; `collision.oneWay` on 2D colliders; analytic tests in `tests/physics/BrioCharacterBody.test.ts` (landing, walls, ceilings, sliding, a curved surface on both sides of `maxSlope`, steps, floor snapping, one-way platforms, a moving platform, depenetration, a thin wall at 1 000 000 px/s); the tile platformer moves its hero with it and keeps coyote time and jump buffering as recipes in its own code; a walking, jumping character in the `physics` scenario of `e2e/heap.spec.ts`. Decisions taken:

- The body takes the object's own collider (2D rectangle, square or circle; 3D box or sphere) rather than a radius and height of its own, so the shape is declared once. A 3D capsule waits for the capsule collider of P-04.
- Collision is a sequence of shape casts (`game.physics`), so speed never tunnels; each move first pushes the character out of what it overlaps (`computeMTV`), keeps `margin` along the surface normal, and slides up to `maxSlides` times.
- A one-way platform is a flag on the collider, and the body applies it through the new `filter` option of the queries: it blocks casts that go down onto its top and is never pushed out of.
- A moving floor carries the character by the floor's displacement since the last move, read from its position, so platforms need no velocity of their own.
- The body writes positions into the ECS slot, as the physics step does, and passes numbers between its parts through fields: a move allocates nothing once warm. It runs once per frame, so the JIT optimizes it later than per-object code; the heap scenario warms it up for 2400 frames.

#### P-04 Static mesh colliders `[ ]`

P2, L. Depends on P-02.

- Triangle mesh colliders for level geometry with a bounding volume hierarchy built at load; capsule and oriented boxes; queries and the character controller work against them.

Accept: a character walks on an imported level mesh.

#### P-05 Camera controllers `[~]`

P1, M. Depends on R-01; the third-person arm uses P-02. Design: WP-44.

- `BrioOrbitControls`, `BrioFirstPersonControls`, `BrioThirdPersonControls` (an arm that shortens when a shape cast hits geometry, smoothed with `BrioSpring`); `BrioCamera3D.follow` and `shake`; render-target cameras for minimaps.

Accept: as in WP-44.

Slice 1 done: the three controls in `src/cameras/BrioCameraControls.ts`, `BrioCamera3D.follow` / `shake` / `update` (the game and the active scene update 3D cameras and give them `game.random`), tests in `tests/cameras/BrioCameraControls.test.ts` (orbit input and inertia, pointer-locked look, the arm against a wall and back, a reproducible shake through `game.step`), and the orbit gallery on `BrioOrbitControls` with unchanged golden frames. Decisions taken:

- The controls are written for BrioJS rather than adapted from three.js: they keep yaw, pitch and distance and rebuild the camera from them, so no third-party header is needed.
- Controls are plain objects updated by the game in `game.update`, once per frame, because they read that frame's mouse movement; replays stay deterministic through `game.step`.
- The arm returns with exponential smoothing; `BrioSpring` comes with A-09 and can replace it.
- The shake moves the eye and the target together inside the view matrix, so code reading `camera.position` never sees it.

Slice 2 (open): render-target cameras for minimaps, after render targets (R-01 slice 3).

### Track C: content flow

#### C-01 Asset manager v2 `[ ]`

P1, M. Depends on R-01. Design: WP-30. Fixes D-05 fully. Accept: as in WP-30.

#### C-02 Scene manager `[ ]`

P1, M. Depends on C-01. Design: WP-31. Accept: as in WP-31.

#### C-03 Transitions `[ ]`

P2, S. Depends on C-02, R-06. Design: WP-32. Accept: as in WP-32.

#### C-04 Storage v2 `[x]`

P1, M. Design: WP-33. Fixes D-15, D-16. Accept: as in WP-33.

Done: `src/storage/BrioStorage.ts`, `BrioStorageErrors.ts`, `BrioOPFSStorage.ts` and `BrioFileStorage.ts`. Fake IndexedDB tests in `tests/storage/BrioStorageV2.test.ts` cover commit timing, quota at commit and at `put`, batches, `versionchange` and namespaces. `e2e/storage.spec.ts` runs each adapter in Chromium: a real Web Storage quota failure, IndexedDB across a reload, OPFS with a simulated full disk (the previous file survives), download and file chooser, and `estimate()`. Decisions taken while building it:

- The quota policy is global (`BrioStorage.quotaPolicy`, `"report"` by default), and every `set` returns `{ ok }`, so the default never throws into game code. Errors other than the quota still throw.
- Namespaces use `brio@name:` for Web Storage keys, `brio_game_db@name` for the database and `brio@name` for the OPFS folder. The `@` keeps them out of the default tiers' `"brio:"` prefix, so `BrioStorage.local.clear()` leaves namespaces alone. Only the default tiers read keys written before prefixes existed.
- OPFS writes use `createWritable()`, whose swap file replaces the target only on `close()`; that is the temp-file-and-rename behavior without a second file. Where the page cannot create writables (some Safari versions allow them only in workers), `opfs` uses the namespace's `db`.
- Requests that hit `blocked` keep waiting; engine connections close on `versionchange`, so engine tabs do not block each other.

#### C-05 Saves `[x]`

P1, M. Depends on C-04, F-04, U-01. Design: WP-34 and WP-10. Fixes D-17.

- `game.saves` with versioned slots, migrators, the `.briosave` container, export and import, and restore after a page reload through the snapshot name table.
- State stores, animator state, dialogue position and emitter state are included.

Accept: as in WP-34 and WP-10.

Done on 2026-12-10: `game.saves` (slots, `configure({ version, migrate, storage })`, `register()` participants, `list`, `has`, `delete`, `export`, `import`, `readBytes`, `loadBytes`) over the `.briosave` container (`src/storage/BrioSaveFile.ts`, CRC32). Acceptance: `tests/game/BrioSaves.test.ts` covers the round trip, a reload into a freshly built game, migration, a corrupted file and a world that does not fit; `e2e/saves.spec.ts` saves in Chromium, reloads the page and gets the same frame back, through OPFS. Decisions taken here:

- The name table lives in the save document, not in snapshot format v3: objects, parents, layers, parts and tile maps are named there (`src/core/BrioPersistedState.ts`), and the snapshot keeps its format, so checkpoints pay nothing for it. A later format version can still embed it if snapshots need to travel alone.
- Objects that a reloaded game does not create again are recreated as plain `BrioObject2D` / `BrioObject3D` with their saved assets and reported in `warnings`; subclass state is saved only when it is plain JSON data.
- Migrators rewrite only the game-owned part (`data`, `stores`, `participants`); world data is versioned by the engine.
- The dialogue position is saved through `game.saves.register("dialogue", { save: () => dialogue.save(), load })`, not automatically, because a game may run several dialogues. Animator state joins with A-04, which creates the animator. Autosave rotation is left to game code (`list()` gives the slots by date).

#### C-06 Scene documents `[ ]`

P2, L. Depends on F-04, A-07. Decision DL-10. Tier: opt-in module. Stones: `scenes`, `assets`.

- `BrioSceneDocument`: a JSON description of a scene (assets, layers, cameras, lights, objects with transforms and components, prefabs, sectors, UI roots), with a JSON Schema 2020-12 published in the package.
- `scene.toDocument()` and `BrioScene.fromDocument(doc)`; loading validates against limits like the model loaders do.
- Code stays first-class: a document describes content, and behavior stays in code that finds objects by name.
- Hot reload: applying a changed document patches the running scene where it can and reports what needed a restart.

Why: agents edit data more reliably than imperative code (MCP study), and documents make scenes diffable in version control. Accept: round trip equality; an invalid document is rejected before anything changes.

#### C-07 World streaming `[ ]`

P3, L. Depends on C-02, R-10.

- Additive scenes loaded and unloaded by distance to streaming sources, on a grid or by sector links, with a budget per frame for activation work.

Accept: a camera crosses a world of 16 cells with flat memory in `renderStats`.

### Track X: tooling and delivery

#### X-01 Debug views, profiler, frame capture `[x]`

P1, M. Design: WP-48. Also a prerequisite of the MCP package.

- `game.captureFrame(options): Promise<Blob>` on every backend, with the option to include DOM roots left out explicitly and documented.
- Stats overlay with per-system time; views for wireframe, bounds, skeletons, skin weights, LOD level, sectors, the shadow atlas and the interaction field; GPU timer when available.

Accept: zero overhead when off; a captured frame equals the golden of the same step.

Done: `game.captureFrame({ type, quality })` encodes the canvas, which already holds the composited 3D passes, so it
works with every backend; DOM roots are separate elements and are left out, as its documentation says. It does not
render again: it captures the frame the last step drew. The orbit gallery e2e compares the captured PNG with the
`scene-webgl2.png` screenshot golden of the same step, at the same tolerances.

Done: the statistics overlay (`game.debugging.stats`) and its profiler (`game.debugging.profile`, `BrioProfiler`)
time the parts of the step, each system (summed over the fixed steps of a frame) and the GPU, smoothed with an
exponential average and sorted slowest first. While off, the step reads one flag and the scheduler one field per
phase, so nothing is timed and nothing is allocated. Times are wall-clock milliseconds from `performance.now()`.

Done: GPU time comes from `EXT_disjoint_timer_query_webgl2` through optional `RenderBackend` members
(`beginGpuTimer`, `endGpuTimer`, `gpuTime`): one query per timed frame around `renderFrame()`, at most four in flight,
read only when available so the CPU never waits, and dropped on a disjoint event. Without the extension (SwiftShader,
Canvas2D, Firefox without the flag) the overlay shows `n/a`.

Done: the views that exist now are `render.wireframe3D` (one unlit wireframe material replaces every 3D material)
and `render.showBounds3D` (each drawn mesh's local box, projected and stroked over the composited pass).
`renderStats` gains `drawCalls3D` and `triangles3D`. Skeletons wait for A-03, skin weights for A-08, LOD level
for R-09, sectors for R-10, the shadow atlas for R-07 and the interaction field for T-05: each of those packages adds
its view to `game.debugging.render`.

#### X-02 Asset tooling `[ ]`

P2, M. Depends on M-01 (package folder pattern). Decision DL-05 (confirmed). A Node tool, exposed as a command of the tooling package and as MCP tools; never part of core.

- `brio lod <model>`: generates levels with `meshoptimizer` (MIT, its JavaScript simplifier) and writes them into the model with the naming convention of R-09.
- `brio compress <model>`: mesh quantization and compression, texture conversion.
- `brio inspect <model>`: triangles, draw calls, bones, clips, texture memory, against budgets.

Accept: generated levels load through R-09; the tool refuses to overwrite its input without a flag.

#### X-03 Packaging and release `[ ]`

P2, M. Design: WP-53, extended.

- Bundle budgets per preset enforced in CI; the public API surface review of `ROADMAP.md` ("Before 1.0").
- A documented path for an offline-capable web build, and for desktop and mobile shells through the existing `PlatformAdapter` targets.
- A quality settings model (`game.rendering.quality = "low" | "medium" | "high" | custom`) that groups render scale, shadows, effects and LOD bias, stored through the state store.

Accept: a new user follows the guide from an empty folder to an installable build.

#### X-04 Reference examples `[ ]`

P1, L. Depends on the shortest paths of section 4. Replaces WP-49 to WP-51.

Four examples, each with original or license-checked content recorded in its folder, readable code, a golden test and a replay test. They exercise the capability classes of study section 3 and copy nothing from the games that inspired the classes:

- `3d-platformer`: skinned character, state machine, character controller with the movement recipes, third-person camera, low-fidelity kit.
- `3d-dense-level`: sectors, instancing, LOD, many lights, positional audio with a voice budget, additive scene loading.
- `2d-action`: GPU 2D, mesh sprites reacting to the player, particles, 2D lights, a 3D prop between layers.
- `2d-visual-novel`: DOM interface, dialogue, saves, touch.

Plus the shader lab of WP-23.

#### X-05 Input injection and replay `[x]`

P1, S. Design: WP-45, injection part. Also a prerequisite of the MCP package.

- `game.input.inject(event)` for keyboard, mouse, touch and gamepad, routed through the input classes without DOM events.
- `game.input.record()` and `replay(recording)`: timestamped by fixed step, so a replay with the same seed reproduces a run.

Accept: a recorded run replays to an identical snapshot.

Done: `inject()` on `game.input` and on each controller, `record()`, `stopRecording()`, `replay()` and `stopReplay()`; `tests/input/BrioInputReplay.test.ts` replays a run with keyboard, mouse and gamepad input and gets the same trace, random state and snapshot. A recording stores the time of each frame rather than fixed steps: fixed steps follow from frame times, so this also covers games without a fixed step. Live input still applies during a replay. The MCP package can now drive input through `game.input.inject()`.

### Track V: virtual and mixed reality

Decision DL-11 is Confirmed (2026-12-15): XR is the separate package `@brio-js/xr`. Only the study runs until its phase 3 report sets the core hooks.

#### V-00 XR study `[~]`

P2, M. No dependencies; needs a headset (the maintainer's Meta Quest 3S). Plan: [`XR_STUDY_PLAN.md`](./XR_STUDY_PLAN.md).

- Phases 0 to 3 first: development loop on the device, capability probe, raw WebGL2 budget spike, engine spike on a throwaway branch. Report to the maintainers with the proposed core hooks and review notes on R-01.
- Then the remaining phases, as the packages they depend on exist.

Accept: `docs/architecture/XR_STUDY.md` with measured capabilities and budgets of the device, an ADR for the core hooks proposed, and track V filled with packages that replace the draft of the study plan, section 6.

Progress (2026-12-16, on the maintainer's request to build the module before the device phases): phase 3 and phase 9 were done against an emulated WebXR runtime, not on the Quest 3S. Since 2026-12-18 the capability probe of phase 1 has first results on the device (`/xr-check/`, XR study plan, phase 1): frame rates, `OVR_multiview2`, and frame times of the engine at three loads. Phase 0 is written up in `CONTRIBUTING.md` ("Running on a headset"); phase 2 (the raw WebGL2 budget spike) is still open.

- Core hooks, general-purpose and proposed for maintainer review as the phase 3 output: `game.frameDriver` (`BrioFrameDriver`), `BrioCamera3D.views` with `useView()` and `eyePosition` (`BrioCameraView`), and `WebGL2Backend.setPresentationTarget()` with the `context` getter (`WebGL2PresentationTarget`). Contracts are in the game, cameras and rendering stones.
- `packages/xr` (`@brio-js/xr`, `private: true`, peer `@brio-js/core`): `BrioXR` with `enterVR()` / `exit()`, reference-space fallback, `origin` / `worldScale` rig, `head` pose and session events. Stone: `packages/xr/.stone.xr.md`.
- Tests: unit tests with a fake session (`packages/xr/tests`), the core hooks (`tests/game/XRHooks.test.ts`) and `e2e/xr.spec.ts`, which installs a small hand-written WebXR emulation (`e2e/tools/fakeXR.ts`, no dependency) and checks the stereo image: eye disparity, head rotation, origin movement and exit back to the page.
- R-01 review notes: each view is a full compositor pass, so culling, the render list sort and the shadow map run once per eye. Slice 2 should let views of one camera share the shadow map and the culled list (union frustum), and multiview stays a later option.
- Not done: controllers and hands (phase 4), interface in the world, audio listener from the head pose (S-04 hook exists in the plan), mixed reality and WebGPU.
- Since 2026-12-22 XR is developed and released in `brio-js/xr` (ADR 0009), with its own CI and version check. The next item describes the earlier setup in this repository, which no longer exists.
- Publishing (2026-12-21, on the maintainer's request): `packages/xr` is no longer private and is set up for a first beta, `0.1.0-beta.0` on the npm dist-tag `next`, with its own `CHANGELOG.md`, license and metadata. The `xr` job of `release.yml` publishes it after core, with the tag `xr-v<version>`, and only once a released core satisfies its peer range (`>=0.4.0 <0.5.0`), so core 0.4.0 goes first. `scripts/check-release-version.mjs` accepts a merge into `main` that releases core, XR or both. `enterVR()` fails with one message naming both packages when the installed core lacks the hooks. The package has no dependencies, so it keeps the root lockfile and CI instead of the separate ones DL-07 describes for `packages/mcp`. For the merge that releases core 0.4.0 the manifest is held `"private": true` (maintainer's choice on 2026-12-21: core first, in its own merge); the beta ships with the next merge into `main` that removes the flag and cuts `packages/xr/CHANGELOG.md`.

## 6. Stones and glossary

Create stones when the first package touches the area: `animation` (`src/animation`), `shaders` (`src/shaders`), `ui` (`src/ui`), `particles` (`src/particles`), and `gpu` if `src/rendering/gpu` grows its own invariants.

Glossary terms to add with their packages, in addition to section 8 of the earlier plan: Request, Notice, Canvas Widget, Shader Variant, Level of Detail, Sector, Static Batch, Instanced Mesh, Render Scale, Upscaler, Mesh Sprite, Interaction Field, Influence, Skin Binder, Pose, Emitter (audio), Listener, Virtual Voice, Character Body, Query, State Store, DOM Root, Dialogue, Text Reveal, Scene Document, Recipe.

## 7. Capabilities outside this plan

Found missing in the review of 2026-12-08. None is planned; each needs a maintainer decision before it becomes a package.

| Capability | Target class that would need it | Note |
| --- | --- | --- |
| Navigation meshes and path finding | Dense 3D action; any game with enemies that move through a level | Builds on P-04 geometry and P-02 queries. Usually an opt-in module |
| Decals | Dense 3D action (impacts, marks) | Needs the depth target of R-01 or projected geometry |
| Particle trails and ribbons | Both action classes | Listed under T-03 as later work |
| Terrain (height maps, splat materials) | Open-world 3D | Overlaps with R-09 and C-07 |
| Networked play | Not a target class today | `TODO.md` section 9.7; ECS snapshots are the natural basis |

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| About sixty packages | The shortest paths in section 4 reach each target class with a subset. P3 packages wait for evidence |
| R-01 changes every visual path | Goldens first (F-02); slices behind the old contract; no feature work on the old contract after slice 2 |
| Two GPU backends drift apart | Shared layer before the second backend; one layout table; goldens run on both |
| GLSL-only custom shaders on WebGPU | The selection rule keeps such games on WebGL2 and says why (DL-02) |
| DOM UI gives a different result from canvas UI in captures and tests | Limits are stated in the capability matrix; examples that need captures use canvas widgets |
| Runtime weight grows with opt-in modules | Each opt-in module has its own entry point and a bundle budget (X-03) |
| Port from a source whose license changed | Section 9 of the lifecycle study names the exact repository and copy allowed per source |
| Budgets are guesses | F-03 replaces them; a package that claims a performance result cites a benchmark file |
| The study base is missing on the machine | Session rule 3: recreate the clones and read before writing |
