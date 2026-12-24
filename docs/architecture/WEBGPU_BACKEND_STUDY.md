# WebGPU Backend Implementation Study

Status: **Study** (2026-12-24). It prepares track G of [`GAME_LIFECYCLE_PLAN.md`](../plans/GAME_LIFECYCLE_PLAN.md) (packages G-01 to G-05) and follows the confirmed decisions DL-01 and DL-02 and [ADR 0001](../adr/0001-zero-dependency-multi-backend-renderer.md). It extends sections 1 to 4 of [`RENDER_QUALITY_AND_WEBGPU_STUDY.md`](./RENDER_QUALITY_AND_WEBGPU_STUDY.md) and does not repeat them. No engine code changed. Section 10 lists the decisions that are still open.

## 1. Summary

- **It is feasible without changing the public API.** A prototype backend that implements today's `RenderBackend` contract v2 was plugged in with `BrioRenderer.registerBackend("webgpu", ...)` and drew 26 test scenes and the two 3D examples through the normal `BrioGame` API.
- **Parity is very close.** With antialiasing off, 23 of the 26 scenes are bit-identical to WebGL2. The other three differ in wireframe lines (47 pixels) and mipmapped textures (at most 30 pixels above 2/255) out of 43,200. With 4x MSAA, up to 2.0% of the pixels differ by more than 8/255, all of them on edges.
- **All built-in shaders were ported to WGSL.** 126 modules compile without a message, and the Lantern Courtyard water shader was ported by hand: 2 of 921,600 pixels differ with antialiasing off.
- **Compatibility mode comes almost for free.** The same prototype gives the same results on a compatibility-mode device, because it uses vertex buffers and small uniform buffers instead of storage buffers.
- **The other backends are protected by not touching their behavior.** The work starts with a test net around WebGL2 (section 8), before any code moves.
- **Three points of the current plan need a correction**, found by running it: the `"auto"` rule of DL-02 cannot be applied when the backend is created (section 6.2), an adapter does not prove that WebGPU can be displayed (section 5.1), and browser tests need their own Playwright project (section 8.5).

The main limit of this evidence: everything ran on SwiftShader, a CPU rasterizer, in one Chromium version (159.0.8154.112, Linux). Nothing here was run on a hardware GPU, in Firefox or in Safari.

## 2. Method

| Step | What was done |
| --- | --- |
| Inventory | Read `src/rendering/`, its stone, the contract, the tests, the CI workflows and the consumers in `brio-js/xr`, `playground`, `website` and `benchmark` |
| Prototype | About 570 lines of backend and 400 of WGSL and its preprocessor, **outside the repository**, against the built `dist/`. It is disposable: it allocates per draw and has no TSDoc or types |
| Parity | Each scene drawn by both backends through `BrioGame`, compared pixel by pixel on the visible canvas |
| Control for antialiasing | The same comparison with MSAA off on both sides, to separate sample-pattern differences from shading differences |
| Baseline | `npm run check` parts and `npm run test:e2e` on `develop`: 943 unit tests passed and 4 skipped, 52 browser tests passed |

"Inner" differences below are pixels whose 3x3 neighborhood spans at most 16/255, that is, pixels that are not on an edge.

### 2.1 Measured results

| Measure | Result |
| --- | --- |
| 26 scenes, antialiasing off | 23 identical; wireframe 47 px, texture 30 px, texture with clamp 27 px above 2/255 |
| 26 scenes, 4x MSAA | At most 2.0% of pixels above 8/255 (instanced scene); inner differences at most 45 px and 4/255 |
| Draw calls | Equal in every scene (automatic instancing, instanced meshes, shadows, split screen) |
| GPU validation errors | None |
| Orbit gallery (960x540) | Antialiasing off: identical. 4x: 0.24% above 2/255 |
| Lantern Courtyard (1280x720, WGSL water) | Antialiasing off: 2 px above 2/255. 4x: 0.25% above 2/255 |
| 2D sprites through the batcher, antialiasing off | At most 1/255 from WebGL2 (single view), identical (split view at pixel ratio 2) |
| Compatibility-mode device | Same numbers as core for all 26 scenes and every functional test |
| Device loss (`device.destroy()`) | The last frame stays on screen; the restored device draws the identical frame |
| 1 pass, 16 sprite runs and another pass presented in one task | Every composite correct |
| CPU time, 1,998 separate draws | WebGL2 1.6 to 1.8 ms, prototype 2.0 to 2.7 ms (three runs, noisy). With automatic instancing: 1.1 to 1.6 against 1.6 to 1.8 ms |
| Size, minified and gzipped | Prototype 15 KB, `WebGL2Backend.js` 17 KB, both without their shared imports |

The CPU numbers say only that nothing in the design is inherently slow. An earlier version of the prototype that wrote a material block and set a bind group for every draw took 4.7 ms in one run, so **reusing the block and bind group of the previous draw is a requirement**, not an optimization for later. Real gains must be measured on hardware (F-03).

## 3. What exists today

`WebGL2Backend.ts` has 3,471 lines (the earlier study says about 1,700; it doubled with render targets, instancing and sprites), plus `WebGL2SpriteBatcher.ts` (361). What the second backend can use:

| Part | Where it is now | For WebGPU |
| --- | --- | --- |
| Contract v2, `RenderSubmission`, `BrioRenderTarget` | `contracts/`, `gpu/`, `BrioRenderTarget.ts` | Used as is |
| Render list, pooled items, packed sort keys | `gpu/RenderList.ts` | Used as is |
| Light reduction (`LightingEnvironment`) | `lighting.ts` | Used as is; the packing into 176 floats is inside `setLights()` and must move out |
| Feature key and rules (`#featuresOf`) | `WebGL2Backend.ts` | Move to `gpu/` |
| Pass block packing, tone-mapping codes | `WebGL2Backend.ts` | Move to `gpu/` |
| Shadow box fit and texel snapping | `#renderShadowMap` | Move the math to `gpu/`, with the depth range as a parameter |
| Run merging, 25-float instance packing, mirrored split, normal matrix | `#drawInstanced`, `#flushInstances`, `#computeNormalMatrix` | Move to `gpu/` |
| Wireframe index expansion, color parsing cache | `#wireVaoFor`, `#linearColor` | Move to `gpu/` |
| Sprite packing (12 floats), batching by image, ink rectangle | `WebGL2SpriteBatcher.ts` | Move to `gpu/` |
| Composite onto the 2D canvas, erase list | `#recordComposite`, `#composite` | Move to `gpu/` |
| Programs, VAOs, uploads, state cache, timer queries, presentation target | `WebGL2Backend.ts` | Stays; WebGPU has its own |

Until these pieces move, WebGPU would duplicate them, which is what DL-01 avoids. Each was duplicated in the prototype, so the list above is what a second backend really needed and not a guess.

## 4. Equivalences between WebGL2 and WebGPU

"Confirmed" means the prototype does it and the parity run covers it.

| # | WebGL2 today | WebGPU equivalent | State |
| --- | --- | --- | --- |
| 1 | Clears only the viewport (scissored `clear`) | `loadOp: "clear"` clears the whole attachment. Clear when the viewport covers it, otherwise load and draw a scissored triangle | Confirmed (split screen, half target) |
| 2 | Buffers rewritten between draws | `queue.writeBuffer()` is ordered against submits, not against draws inside a pass. Record the pass first, upload one uniform buffer and one instance buffer, then encode with dynamic offsets and `firstInstance` | Confirmed |
| 3 | Clip depth `[-1, 1]` | `[0, 1]`: fix the view-projection when it is packed (`z' = (z + w) / 2`) and use `Matrix4.orthographicZO` for the shadow camera. Cameras and culling do not change | Confirmed |
| 4 | Framebuffer Y up | Y down: `dpdy` changes sign (swap the operands of the flat-shading cross product); flip V when reading the shadow map | Confirmed |
| 5 | Render targets store row 0 at the bottom | Row 0 at the top: flip V when a material samples a render target, so both backends show the same picture | Confirmed, see 4.1 |
| 6 | Viewport past the edge is clipped | WebGPU rejects it and **the whole frame is lost**. Rounded halves of an odd width can pass the edge by one pixel: clamp the scissor, and the viewport when it exceeds the limits | Scissor confirmed at width 241. The rejection rule comes from MDN and from validation messages |
| 7 | State set per draw (blend, cull, winding, depth write) | Part of the pipeline, with topology, target formats, depth format and sample count. The cache key is wider (5.3) | Confirmed |
| 8 | A disabled attribute reads a constant | Every declared attribute needs a buffer: fill the missing normals with `(0, 1, 0)` and the missing UVs with zero | Built in the prototype; no scene has a mesh without them |
| 9 | Any buffer size | Sizes and writes are multiples of 4: pad odd `Uint16Array` indices | Built in the prototype; no scene has an odd index count |
| 10 | `antialias: true` | 4x color attachment with `resolveTarget`. Edges differ from WebGL2: GL draws bottom-up, so its sample pattern is mirrored relative to the final image | Confirmed: the differences vanish with MSAA off |
| 11 | `generateMipmap`, anisotropy 8 | One small render pass per level, same anisotropy | Confirmed, within the texture numbers above |
| 12 | `texImage2D` with color conversion off | `copyExternalImageToTexture`, whose destination also needs `RENDER_ATTACHMENT` usage. Images with an embedded color profile may convert differently | Copy confirmed; profiles not tested |
| 13 | `sampler2DShadow`, 3x3 filter | `textureSampleCompareLevel` (allowed after the early `return`), `depth32float`, `depthBias: 2`, `depthBiasSlopeScale: 1.5` | Confirmed: shadow scenes identical |
| 14 | Extra attachments of a target cleared, attachment 0 drawn | Clear the extras in a separate pass and bind only attachment 0 to draw. This also satisfies compatibility mode | Confirmed |
| 15 | Canvas blending on encoded sRGB values | Use `rgba8unorm`, not the `-srgb` view, and encode in the shader as GLSL does | Confirmed |
| 16 | `drawImage(glCanvas)` in `present()` and `endSprites()` | The same with a WebGPU canvas, in the same task as the submit | Confirmed |
| 17 | `finish()` blocks (`readPixels`) | WebGPU only has a promise, `onSubmittedWorkDone()`. Copying one pixel to a 2D canvas and reading it blocks | Confirmed |
| 18 | `webglcontextlost` and `restored` | `device.lost`. An adapter gives one device, so request a new adapter, recreate the device and upload again from CPU copies | Confirmed |
| 19 | Timer query extension | `timestamp-query` when the adapter has it, else `capabilities.gpuTimer` is `false` | Not prototyped |
| 20 | Failed program draws with the error material | An invalid pipeline drops every draw of the submit. Validate user shaders before use (5.4) | Confirmed both ways |
| 21 | `setPresentationTarget()` for WebXR | None. XR stays on WebGL2 (6.3) | Out of scope |

### 4.1 An existing inconsistency to keep, or to fix on purpose

On the front face of `BrioMesh.createBox`, an **image** texture appears upside down (image row 0 at the bottom), while a **render target** appears upright. Both backends were checked with two-color textures and agree, because the WGSL flips V for render targets only. The cause is that generated meshes put `v = 0` at the bottom while images are uploaded with row 0 first. It follows that a render target on a glTF mesh, whose UVs start at the top, would be upside down; that case was not tested.

This is a WebGL2 behavior from before this study. The WebGPU backend should reproduce it. Changing it is a visible break and a separate decision.

## 5. Proposed design

```text
BrioCompositor -> RenderBackend v2 (unchanged)
                     |
      +--------------+---------------+-------------------+
 WebGL2Backend   WebGPUBackend   Canvas2DBackend   LegacyBackendAdapter
      |               |
      +---- src/rendering/gpu/ ----+     list, feature key, block packing, instance runs,
                                         shadow fit, sprite packing, composite rectangle
```

**A refinement of G-01.** The plan describes an internal `GpuDevice` interface with buffers, textures, programs, passes and draws. The prototype did not need one, and points 2, 7 and 20 above explain why: the two APIs disagree about when data is uploaded and what a program is, so a low-level interface would be shaped by one API and emulated on the other. Share **data and rules** instead: pure functions and recorders that fill typed arrays, with no GPU type in them. Each backend keeps its own device code. This gives the same acceptance ("no sorting, light packing or cascade math" in `WebGL2Backend.ts`) with less risk for WebGL2.

### 5.1 Start-up, self-test and loss

1. `requestAdapter()`, and a second attempt with `featureLevel: "compatibility"`.
2. `requestDevice()`, then configure a private canvas as `rgba8unorm`, premultiplied.
3. **Self-test**: clear the canvas, copy one pixel to a 2D canvas and read it. If it is wrong, resolve `false`.

Step 3 is new. In Chromium with a software adapter but without the Vulkan flags, the adapter and the device are created, and the first `drawImage` of the WebGPU canvas ends the GPU process. The cascade had already chosen WebGPU, so the game stayed blank. With the self-test (4 ms here) `init()` returned `false`, but the game then landed on Canvas2D, because WebGL2 could not start while the GPU process was restarting; waiting 100 ms before returning `false` put it on WebGL2. This was seen only in a test configuration. The self-test is cheap insurance, and the wait happens only after a failure.

After a loss: drop every GPU object, request a new adapter, recreate. If that fails, hand over to WebGL2 on the same canvas. That works because the visible canvas is a 2D canvas, and the prototype did it after disposing the WebGPU device.

### 5.2 One pass

`endPass()` sorts, records every draw into pooled records (pipeline, buffers, offsets, counts), uploads each arena once, and encodes one command buffer: shadow pass, then color pass. Every draw is instanced, also a single object (its matrices are one 100-byte instance), so there is no separate per-object path. One submit per pass is required, not a choice: a `BrioInstancedMesh` packs its instances again into the same array for each view, and an upload is ordered against submits only.

| Bind group | Content | Changes |
| --- | --- | --- |
| 0 | Pass block, lights block, shadow map, comparison sampler | Per pass |
| 1 | Material block, texture, sampler, custom parameters (vertex and fragment) | Per material, with dynamic offsets |

A frame creates some objects that the API does not let anyone reuse (canvas texture, views, encoders, command buffer). The heap test needs its own measured budget for WebGPU; the rule of no allocation **per object** stays.

### 5.3 Pipelines

- Key: feature key, shader identity and version, mirrored winding, culling, blending, topology, target signature (formats, depth, samples).
- Built-in pipelines are created synchronously on first use, so `game.step()` and golden frames stay deterministic. `createRenderPipelineAsync` serves warm-up (`game.compileShaders()` of R-04) and custom shaders.
- `stats.programs` reports the number of pipelines, as the contract already allows.

### 5.4 Shaders

Built-in WGSL lives in its own module, loaded only with the WebGPU backend. The names, order and formulas follow the GLSL. WGSL has no preprocessor, so a line-based one (`#ifdef`, `#ifndef`, `#else`, `#endif`, about 15 lines) selects variants from the same feature key.

Traps found while porting: matrix constructors take columns in both languages, but GLSL `a ? b : c` becomes `select(c, b, a)` with the arguments reversed; `textureSample` is not allowed where control flow depends on the pixel; `@interpolate(flat)` must be `@interpolate(flat, either)` in compatibility mode.

Custom shaders use the WGSL variant of DL-02, with the same hook and built-in names (`surface`, `vertex`, `TIME`, `CAMERA_POSITION`):

```wgsl
struct BrioParameters { uDeepColor: vec3f, uLevel: f32 };

fn surface(s: ptr<function, BrioSurface>) {
    let facing = clamp(dot(normalize(CAMERA_POSITION - (*s).worldPosition), (*s).normal), 0.0, 1.0);
    (*s).baseColor = mix((*s).baseColor, parameters.uDeepColor, facing);
}
```

- **Parameters** are the one real difference. GLSL has loose uniforms; WGSL needs a struct. The author declares `BrioParameters` in each hook that reads parameters, and the engine reads only its field names and types (`f32`, `vec2f`, `vec3f`, `vec4f`) to compute offsets. `material.parameters` does not change. An unknown type is an error that names the field.
- **A broken WGSL variant must never reach a frame.** With a naive implementation, one unknown identifier in a hook made the whole frame disappear, not only that object. The prototype validates each custom shader with `createRenderPipelineAsync`, draws the built-in material meanwhile, and reports the line number from `getCompilationInfo()`. The error scope must open before `createShaderModule`, or the browser also logs an uncaptured error.
- The error material of WebGL2 stays the visible result of a failed shader, for the same behavior on both.

### 5.5 Compatibility mode

The restrictions, which the earlier study could not read, are in the [compatibility mode lesson](https://webgpufundamentals.org/webgpu/lessons/webgpu-compatibility-mode.html) and the [proposal](https://github.com/gpuweb/gpuweb/blob/main/proposals/compatibility-mode.md). Those that shape this design or later packages:

| Restriction | Effect |
| --- | --- |
| About 45% of the target devices have no storage buffers in the vertex stage | Instances stay in vertex buffers; skinning (A-03) needs a bone texture path |
| `rgba16float` cannot be multisampled | R-06 cannot combine an HDR target with MSAA there |
| No linear (non-perspective) or per-sample interpolation | The retro affine texture idea (R-13) must compute it by hand |
| One blend state and write mask for all targets of a pipeline | Extra attachments are cleared in their own pass (row 14) |
| No `textureLoad` on depth textures, no `cube-array` | Affects depth-based effects and point-light shadows |
| 4 color attachments, 2D textures up to 4096, uniform bindings up to 16 KB | Read from `device.limits`, never assumed |

So rendering in compatibility mode belongs in G-03, as a second attempt in `init()`. Only the compute extras stay in G-05.

## 6. API compatibility

### 6.1 What does not change

The `RenderBackend` members, `BrioGameConfig.renderBackend`, `registerBackend()`, `BrioShader`'s `fragment` and `vertex` (still GLSL), `material.parameters`, cameras, matrices, `game.renderStats` and `captureFrame()`. A backend a game registers for `"webgpu"` still replaces the built-in one.

Additions: the WGSL variant on `BrioShader` (designed in R-04) and the built-in `"webgpu"` factory. No WebGPU type may appear in the published `.d.ts`: TypeScript 5.8.3 has none in `lib.dom`, so a leak would break consumers. Private `#` members are not emitted, and a test should enforce it (8.2).

### 6.2 Enabling it: explicit first, `"auto"` later

`"webgpu"` is first in the cascade, so the day a factory is registered every `"auto"` game changes backend. That is not neutral:

- `BrioXR` throws unless the backend is `"webgl2"`, so an XR game that leaves `renderBackend` out would stop entering VR.
- Games with GLSL shaders would lose them.
- Code that reads `game.renderBackend.context` or tests `backendType === "webgl2"` would break.

**DL-02's rule for `"auto"` cannot be applied where the backend is chosen.** The rule keeps a game on WebGL2 when it registers a shader without a WGSL variant. `BrioGame` initializes the backend from its constructor's lifecycle chain, **before** `preload()` runs, so no shader is known then, and one can also arrive later with a scene.

| Option | How | Cost |
| --- | --- | --- |
| A. Swap when needed (recommended) | Under `"auto"`, start on WebGPU; when the first GLSL-only shader registers, log once and move to WebGL2 on the same canvas | `game.renderBackend` can change during loading. Resources upload lazily, so little is lost |
| B. Decide after loading | Initialize the backend after `load()` | Changes when `game.renderBackend` exists; later scenes still need A |
| C. Declare it | The game states that its shaders have WGSL | Honest and simple, but not automatic |

Recommended rollout: **phase 1**, only an explicit `renderBackend: "webgpu"` uses it and `"auto"` behaves as today; **phase 2**, `"auto"` includes it after a release with real use, hardware measurements and option A in place. An explicit `"webgpu"` that cannot start falls to WebGL2, as the cascade does now.

### 6.3 Things to adjust along the way

- 2D games ask for `"webgl2"` by name in `BrioGame` and the messages say "needs WebGL2". Keep that in phase 1; the batcher works on both.
- An explicit `"webgl2"` that fails would try WebGPU next if both are registered. In phase 1 it must not.
- `@brio-js/xr` stays WebGL2-only. Its error message already says so.
- `WebGL2Backend` is exported from `src/index.ts`. Do not export `WebGPUBackend` there: it would enter every bundle that cannot drop it.
- The plan and the earlier studies say `preferredBackend`; the option is `renderBackend`.

## 7. Capability matrix of the first version

| Capability | WebGL2 | WebGPU | Compatibility device |
| --- | --- | --- | --- |
| Materials, lights, fog, tone mapping, shadows, shadow reuse | Yes | Yes | Yes |
| Automatic instancing, `BrioInstancedMesh`, static batches | Yes | Yes | Yes |
| Render targets, `rgba16f` | Yes | Yes | Yes, 4 attachments at most |
| 2D sprites | Yes | Yes | Yes |
| Custom shaders | GLSL variant | WGSL variant | WGSL variant |
| GPU timer | With the extension | With `timestamp-query` | With `timestamp-query` |
| WebXR | Yes | No | No |

## 8. Tests that protect the other backends

The rule for every slice: **no golden image and no existing test expectation of WebGL2 or Canvas2D changes.** A slice that needs one is not a refactor and stops for review.

### 8.1 Before moving code (WebGL2 only)

| Test | What it catches |
| --- | --- |
| GL call trace: record the ordered calls and uploaded data of `fakeWebGL2` for a fixed set of scenes, and compare with a stored trace | Any behavior change of the G-01 refactor, without a browser, in milliseconds |
| GLSL snapshot: a hash of the generated source of each feature combination | An accidental shader edit |
| GLSL compiled by the browser for every combination | Replaces a hole: `ShaderSources.test.ts` is **skipped when `glslangValidator` is missing**, as it was here |

### 8.2 Contract suite for every backend

One parameterized suite run on `Canvas2DBackend`, `WebGL2Backend`, the legacy adapter and `WebGPUBackend`: call order, empty passes, repeated `submit()`, `present()` without passes, `release()` of unknown resources, use after `dispose()`, sprite runs left open. Plus a check that the built declarations contain no `GPU*` type and that the default import does not load the WebGPU chunk.

### 8.3 Cascade

Unit tests with a fake `navigator.gpu`: missing, null adapter, `requestDevice` rejecting, self-test failing, loss during `init()`. For each requested value (`"auto"`, `"webgpu"`, `"webgl2"`, `"canvas2d"`), assert the backend chosen. In the browser, the current suite flags already give `navigator.gpu` with a **null adapter**, a free test of the fallback to WebGL2.

### 8.4 Parity in the browser

- The 26 scenes and both examples on both backends, in two modes. **Antialiasing off**: identical, with a listed exception for wireframe and mipmaps. **4x**: no inner difference above 8/255 in the test scenes and at most 3% of edge pixels above 8/255. The off mode is what makes the test strict, and it needs an internal switch for the sample count.
- The existing goldens: by the measured differences, both 3D examples fit the current 2% tolerance, so WebGPU can be checked against the **same** files.
- Failure cases: device loss, a broken WGSL variant next to healthy objects, an odd-width split screen, 16 sprite runs per frame.
- Every WGSL variant through `getCompilationInfo()` (0.2 s for 126 modules). This is better than the offline validator of G-02: no tool to install, and it is the real compiler.

### 8.5 CI

WebGPU needs a **separate Playwright project** with its own flags:

```text
--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader   (added to today's flags)
```

| Flags | Existing suite | WebGPU |
| --- | --- | --- |
| Today's | 52 of 52 | Null adapter |
| `--enable-unsafe-webgpu` only | 52 of 52 | Adapter exists, but showing the canvas ends the GPU process |
| All three | 51 of 52 | Works |

The one failure is `heap.spec.ts` (`boxes3d`): 523 to 719 B per frame against a budget of 512, in three runs of three, against 459 and 467 with the other flags. The goldens pass. So the WebGL2 project keeps its flags, and the WebGPU project must **fail** when there is no adapter, never skip. This was checked in the development container; the GitHub runner installs its own Chromium and still has to be confirmed.

Downstream: `xr` and `mcp` block a merge today; `playground`, `website` and `benchmark` only report. Read those three before merging any slice that touches the cascade.

## 9. Work proposed

Sizes use the scale of the plan: **S** one session, **M** one or two, **L** three or more. Each slice is one pull request and leaves `develop` releasable.

| Slice | Content | Size | Accept |
| --- | --- | --- | --- |
| G-01.1 | Test net of 8.1 and the contract suite of 8.2 for today's backends | M | Runs on unchanged `src/` |
| G-01.2 | Move feature key, block packing, colors and shadow fit to `gpu/` | M | Trace and goldens identical |
| G-01.3 | Move instance runs, sprite packing and composite rectangle | M | Same, and the heap test |
| R-04 (part) | WGSL variant storage on `BrioShader`, `.wgsl` files, "Shader Variant" in the glossary | S | GLSL-only shaders unchanged |
| G-02 | WGSL modules, preprocessor, block layouts checked against the GLSL ones | M | Every variant compiles in the browser |
| G-03.1 | `init()`, self-test, passes, pipelines, unlit and lit materials, `present()`, CI project; explicit `"webgpu"` only | L | Basic scenes at parity |
| G-03.2 | Textures, mipmaps, shadows, instancing, instanced meshes | M | Their scenes at parity |
| G-03.3 | Render targets, sprites, loss and recovery, compatibility attempt, `finish()`, timer | M | All 26 scenes, core and compatibility |
| G-04.1 | Custom shaders, validation, error material, `water.wgsl`, `?backend=` in the examples | M | Courtyard at parity; a broken hook costs one object |
| G-04.2 | Hardware measurements and `"auto"` with the swap of 6.2 | M | Maintainer decision, numbers from F-03 |
| G-05 | Compute extras | L | As in the plan |

G-01 is worth doing even if WebGPU waits: it only improves WebGL2. After G-03, every new visual feature costs two shader variants and two device paths, so features under active change (R-03, R-06, R-07) are cheaper to settle first. That is the trade-off behind the plan placing track G late.

### Risks

| Risk | Mitigation |
| --- | --- |
| The refactor changes WebGL2 | Slice G-01.1 comes first; one concern per pull request |
| GLSL and WGSL drift apart | Same names and order, one feature key, strict parity mode |
| Drivers behave differently from SwiftShader | Explicit opt-in phase; hardware run on Windows, macOS, Android and Safari before `"auto"` |
| The first use of a pipeline stalls a frame | Warm-up through `game.compileShaders()` |
| A validation error drops a frame | User code validated apart; the browser project asserts zero GPU errors |

## 10. Open decisions

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Is WebGPU explicit-only at first? | Yes (6.2) |
| 2 | How does `"auto"` treat GLSL-only shaders, given that they are unknown when the backend starts? | Option A, swap to WebGL2 (6.2) |
| 3 | Shared data and rules instead of a `GpuDevice` interface in G-01? | Yes (5) |
| 4 | Types: `@webgpu/types` as a development dependency, or a small internal declaration file? | The package, after the license check of ADR 0007; it never ships |
| 5 | Does track G start now, or after T-01 slice 2, R-09, R-10 and R-12? | G-01 now, because it helps both backends; the maintainers choose when G-03 starts |
| 6 | Keep the texture orientation of 4.1? | Keep it here; decide a fix on its own |

## 11. Not verified

- Hardware GPUs, Firefox, Safari, Android, and Chromium other than 159 on Linux.
- WebGPU inside the GitHub runner.
- The GPU timer, images with color profiles, a mesh without normals or UVs, an odd index count, and allocation per frame of a WebGPU backend.
- The cause of the small mipmap differences: level generation and anisotropic filtering were not separated.
- The rules for command buffer errors and canvas texture lifetime were confirmed by behavior in Chromium and in MDN, not read in the specification.

## 12. Sources

- [WebGPU specification](https://www.w3.org/TR/webgpu/) (one device per adapter), [WGSL](https://www.w3.org/TR/WGSL/)
- MDN: [`copyExternalImageToTexture`](https://developer.mozilla.org/en-US/docs/Web/API/GPUQueue/copyExternalImageToTexture), [`writeBuffer`](https://developer.mozilla.org/en-US/docs/Web/API/GPUQueue/writeBuffer), [`setScissorRect`](https://developer.mozilla.org/en-US/docs/Web/API/GPURenderPassEncoder/setScissorRect), [`setViewport`](https://developer.mozilla.org/en-US/docs/Web/API/GPURenderPassEncoder/setViewport), [`GPUDevice.lost`](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/lost)
- [Compatibility mode lesson](https://webgpufundamentals.org/webgpu/lessons/webgpu-compatibility-mode.html), [compatibility mode proposal](https://github.com/gpuweb/gpuweb/blob/main/proposals/compatibility-mode.md)
- [Implementation status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status) (last edited 2026-10-02): unchanged since the earlier study, so its section 1 still holds
