# Performance follow-ups

Status: **closed on 2026-12-08.** P-1 and P-3 by package F-02 of `GAME_LIFECYCLE_PLAN.md`, P-2 by the benchmark
harness of package F-03. Originally: open, to run on a desktop machine. Created 2026-11-05 during S1/S2 of
[`TCC_FINAL_SPRINT.md`](./TCC_FINAL_SPRINT.md).

The maintainer's notebook (5.6 GB RAM) crashes while Playwright runs several SwiftShader Chromium instances, so the
measurements below were cut short. This page lists what was measured, what was fixed without measuring again, and the
exact steps to finish on a machine that can run the browser suite. CI (`e2e` job) also runs the suite on every pull
request.

## How to run

All commands from the repository root, after `npm ci`.

```bash
npm run build                                          # e2e tests load dist/
npx playwright test e2e/heap.spec.ts --workers=1        # allocation budget, about 1-2 minutes
node e2e/tools/profile-allocations.mjs boxes3d 60 500   # allocation sites of the 3D path
node e2e/tools/profile-allocations.mjs sprites2d 200 500
npm run test:e2e                                        # the whole browser suite (golden screenshots)
```

- `e2e/heap.spec.ts` builds minimal games with the public API, warms them up, records every allocation made by
  engine code (`dist/`) with the DevTools sampling heap profiler (collected garbage included) and checks, per
  scenario, the bytes per frame with few and with many objects:
    - `FIXED_BUDGET` (512 B/frame): what any frame may allocate;
    - `PER_OBJECT_BUDGET` (4 B per added object per frame): any object, array or closure created per object is
      larger, so it fails.
- `e2e/tools/profile-allocations.mjs` prints the top allocation sites (`function file:line <- caller`) per object
  per frame. Line numbers refer to `dist/*.js`; the sampling profiler reports the line where the function starts.
- On machines with little memory, keep `--workers=1` and run one spec at a time.

## Measurements so far

Chromium 1.64 (SwiftShader), notebook, 2026-11-05, engine code only:

| Scenario                                           | Few objects | Many objects | Per added object | Status                     |
| -------------------------------------------------- | ----------- | ------------ | ---------------- | -------------------------- |
| `sprites2d` (dynamic layer, moving)                | 138 B (10)  | 129 B (200)  | -0.05 B          | Passes                     |
| `collisions` (200 triggers with `onCollisionStay`) | 141 B (10)  | 134 B (200)  | -0.04 B          | Passes                     |
| `text` (`BrioText` with outline)                   | 127 B (5)   | 131 B (100)  | 0.04 B           | Passes                     |
| `tilemap` (one 4x4 map per object)                 | 124 B (2)   | 166 B (40)   | 1.12 B           | Passes with the 4 B budget |
| `boxes3d` (WebGL2, rotating cubes)                 | 1400 B (5)  | 6410 B (100) | **52.7 B**       | **Fails: P-1**             |
| `physics` (falling solid bodies on a floor, P-01)  | 433 B (10)  | 171 B (200)  | -1.38 B          | Passes (2026-12-10)        |

The fixed cost of roughly 130 B per frame is V8 boxing floating-point values that cross into the Canvas and
WebGL APIs (`translate`, `drawImage`, `uniform*`). It does not grow with the scene, so it is accepted and capped.

## Open items

### P-1: 3D path allocates per object per frame

**Closed on 2026-12-08.** `boxes3d` measures about 0 B per added object per frame (136 B per frame with 60 cubes,
Chromium build 1243, SwiftShader). Causes found, beyond the table below: numeric private fields declared without an
initializer (`#x: number;`) start as `undefined`, so V8 keeps them in the generic representation and boxes every
floating-point write; floating-point arguments and return values of calls that are not inlined are boxed (the
vector listeners, `fromEuler`, `#computeNormalMatrix`); scratch object literals share a hidden class with every
`{ x, y, z }` of the program; and the WebGL2 draw lists were emptied with `length = 0`, which drops their storage.
The rule is now in `.keystone/standards.md` (Code Conventions, "Numbers in hot paths"). The `test.fixme` is removed.

Measurements before the fix:

Sites reported by the profiler with 60 rotating cubes (bytes per object per frame, before the fixes in the next
section):

| B/object/frame | Site                                                                                                                      | Notes                                                                                                                                                                                                                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 35.5           | `BrioTransform3D` rotation callback (`src/objects/BrioTransform3D.ts`, the `BrioVec3` callback that syncs the quaternion) | The module scratch objects (`SYNC_EULER`, `SYNC_QUAT`) already removed the object literals; what remains is probably boxed arguments `(rx, ry, rz)` passed to the closure and `quaternion.set()`. Try reading the components inside the callback instead of receiving them, or syncing lazily (mark dirty, rebuild the quaternion when `localMatrix` is read). |
| 18.4           | `mat4.multiply` from `BrioCamera3D.viewProjectionMatrix`                                                                  | **Fixed, not re-measured**: the product is now cached and recomputed only after the view or projection changes.                                                                                                                                                                                                                                                |
| 16.6           | `Array.prototype.sort` in `WebGL2Backend.endFrame`                                                                        | **Fixed, not re-measured**: replaced by `sortInPlace` (`src/tools/sort.ts`, stable merge sort with a reused buffer).                                                                                                                                                                                                                                           |
| 13.5           | `WebGL2Backend.#computeNormalMatrix`                                                                                      | Writes into a preallocated `Float32Array`; the allocation is likely boxing while the function runs in a lower tier. Check after a longer warm-up, or compute the normal matrix in the vertex shader (`inverse(transpose(mat3(uWorld)))`) or once per object when its world matrix changes.                                                                     |
| 8.3            | `BrioCompositor.#renderObject3D`                                                                                          | Recursion with a `parentOpacity` argument; look for boxed doubles (opacity, culling center).                                                                                                                                                                                                                                                                   |
| 5.5            | `WebGL2Backend.#geometryFor`                                                                                              | Should only allocate on the first draw of a mesh; check that the `WeakMap` lookup is the only per-frame work.                                                                                                                                                                                                                                                  |
| 2.0            | `BrioCompositor.#isMeshVisible`                                                                                           | Boxed values written to `#cullCenter`.                                                                                                                                                                                                                                                                                                                         |
| 12.5 / 24.4    | `BrioVec3` getter, test harness                                                                                           | `rotation.y += 0.01` in the test itself; not engine work.                                                                                                                                                                                                                                                                                                      |

Done when `boxes3d` passes `e2e/heap.spec.ts`: remove its `test.fixme` line.

### P-4: fractional positions boxed by bound vector accessors

**Found on 2026-12-10** with the `physics` scenario, the first one whose positions are fractional (the others move
by whole pixels, which V8 keeps as small integers). Before the fixes it measured 314 B per added object per frame:

- The own accessors of a bound `BrioVec2` / `BrioVec3` (`x`, `y`, `z`, defined per instance so spreading and deep
  equality see the components) are not inlined by V8, so every fractional value they read from the ECS buffer is
  boxed. Prototype getters are inlined, but would change what `{ ...v }` and `toEqual` see. Fixed in the per-object
  loops instead: `BrioTransform2D.copyPosition` (internal) and `getWorldPosition` read the slot, and culling, the
  collision event sweep, sprite drawing and `BrioCollision` use them; the physics step reads and writes the slots.
- Module scratch objects written as `{ x: 0, y: 0 }` (culling, collision sweep, spatial audio) had tagged fields,
  so each store of a fractional value allocated; they are now `ScratchVec2` instances.
- `Array.prototype.fill(undefined, 0, n)` on a pooled list made the stores of the next frame allocate; cleared with
  a loop now.
- Sort comparators returning a fractional difference were boxed through the shared `sortInPlace`.
- Physics queries (P-02): numbers passed to and returned from the per-collider helpers were boxed; they now travel in
  the fields of small classes. One more case found there: in `BrioPhysics.#sweep`, the numeric fields of a box
  received as a parameter were loaded generically and allocated a number per collider, while the same loads through
  `this.#box` did not, so the method reads the field.
- Character bodies (P-03): about 1 KB per frame for one walking character until warm. Calls from the large
  `moveAndSlide` and `#step` to small helpers taking numbers were not inlined, so they now write into scratch fields
  at the call site; `depenetrate` emptied its overlap list with `length = 0` and refilled it, so the internal
  `overlapShape*` entries return a count and leave the length alone; positions go straight into the ECS slot. What
  remained was the JIT: code that runs once per frame reaches the optimizing tier after a few hundred frames more
  than per-object code, so the `physics` scenario warms up for 2400 frames (294 B per frame with 200 bodies, under
  the 512 B budget).

Still open: the remaining reads through bound accessors in per-object code (`renderSize` / `size` in
`BrioCamera2D.isVisible`, `colliderExtent3D`, the 3D compositor), and any game code that reads `position.x` of many
objects per frame. Done when a 3D physics scenario and a fractional-size 2D scenario pass `e2e/heap.spec.ts`.

### P-2: frame time not measured

**Closed on 2026-12-08 by package F-03**: `npm run bench` measures frame time, draw calls, heap growth and bundle size
per preset (`benchmarks/README.md`), and CI keeps the results. Numbers on a GPU still need a desktop run with
`--gpu`.

No frame-time numbers exist yet for the TCC text (S13 asks for frame time per machine and bundle size per preset).
Measure on the presentation machine, with the browser's own GPU (not SwiftShader), for example by stepping
`game.step(1 / 60)` 1000 times per scenario and recording `performance.now()` per step, plus `game.renderStats`.

### P-3: golden screenshots after visual changes

**Closed on 2026-12-08.** Every golden matches on Chromium build 1243 with SwiftShader; the Lantern Courtyard was
opened, checked (lantern glow, spot sweep, moon shadows under the crates and pillars, water waves and foam, fog) and
its golden generated, so its `test.fixme` is removed.

The 3D work changes pixels in some cases. Regenerate the goldens on the desktop machine with
`npm run test:e2e:update`, review the new images in the pull request, and check that CI (Ubuntu image) agrees.

- `feat/3d-lighting`: WebGL2 output is unchanged with the defaults (no tone mapping, exposure 1, no fog, no emissive),
  so the WebGL2 goldens should still match. The **Canvas2D** golden of `e2e/orbit-gallery.spec.ts` can change: the
  fallback now lights triangles with world-space normals (rotated objects used to keep the lighting of their rest
  pose).
- `feat/3d-shadows`: no existing example casts shadows, so goldens are unchanged. Check the shadow look on the 3D
  demo: acne (stripes on lit faces: raise `bias` / `normalBias`), peter-panning (shadows detached from their
  casters: lower them), and the shadow box `size` against the camera distance. Defaults: `bias` 0.0008,
  `normalBias` 0.04, `size` 15, `resolution` 2048. Also measure the cost of the extra depth pass (P-2).
- `feat/3d-shader-demo`: `examples/3d-lantern-courtyard` was written without opening it in a browser (the notebook
  limit). On the desktop machine: open it (`node e2e/serve.mjs 8080`, then
  `http://localhost:8080/examples/3d-lantern-courtyard/`), check that it looks right (lantern glow, spot sweep, moon
  shadows under the crates and pillars, water waves and foam, fog), tune values in `main.js` if needed, then remove the
  `test.fixme` line of "matches the courtyard golden frame" in `e2e/lantern-courtyard.spec.ts` and run
  `npm run test:e2e:update`. Its two smoke tests run in CI already.

## Fixed without a new measurement

- `BrioCamera3D.viewProjectionMatrix` caches the product (`#viewProjDirty`).
- `WebGL2Backend` sorts draw items with `sortInPlace` instead of `Array.prototype.sort`.
- `CollisionEventSystem` sorts sweep candidates with `sortInPlace`: candidates are added in registration order
  every frame, so the previous insertion sort was quadratic in the worst case.
- `BrioTransform3D` syncs Euler angles and the quaternion through module scratch objects (no object literals).
- Render interpolation (D-19) reads and writes rotations through pooled records and scratch objects.
- Lighting builds its environment only when a light changes and reports a numeric `version` (D-04).
