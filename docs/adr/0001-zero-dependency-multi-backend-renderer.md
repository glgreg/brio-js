# Zero-Dependency Multi-Backend Renderer Over Three.js

BrioJS implements its own zero-dependency rendering pipeline behind a strict hardware abstraction contract (`RenderBackend`, in `src/rendering/contracts/RenderBackend.ts`) with an automatic fallback cascade of `WebGPU -> WebGL2 -> WebGL1 -> Canvas2D`, supporting both 2D and 3D scenes, rather than adopting Three.js as its base graphics engine.

## Considered Options

- **Three.js as the base rendering engine**: Provides mature 3D capabilities and a `WebGPURenderer` with `WebGL2` fallback, but adds over 150 KB (minified and gzipped), breaks the zero-dependency principle, forces an object-heavy scene graph (`Object3D`) that conflicts with a Data-Oriented ECS backend, and lacks fallbacks for `WebGL1` (removed in r163) and `Canvas2D` (deprecated).
- **Custom zero-dependency `RenderBackend` (`WebGPU -> WebGL2 -> WebGL1 -> Canvas2D`)**: Keeps the engine lightweight and tree-shakeable, streams contiguous `TypedArrays` directly from the internal ECS to GPU instanced/batched buffers, and guarantees execution on legacy school laboratory hardware where hardware acceleration or WebGL2 is unavailable.

## Consequences

- Every rendering backend (target: `WebGPUBackend`, `WebGL2Backend`, `WebGL1Backend`, `Canvas2DBackend`) implements the single `RenderBackend` contract, so the same compositor calls drive every API. Output is equivalent in geometry, camera, and draw order, not pixel-identical: each backend documents the features it does not support (see "Implementation status").
- For 3D scenes running on environments that fall back all the way to `Canvas2D`, `Canvas2DBackend` includes a lightweight software 3D projector and rasterizer (matrix projection plus Painter's Algorithm sorting) for low-poly and wireframe educational meshes.

## Implementation status (2026-10-28)

- **Implemented backends**: `WebGL2Backend` (`src/rendering/WebGL2Backend.ts`) and `Canvas2DBackend` (`src/rendering/BrioRenderer.ts`). `WebGPUBackend` and `WebGL1Backend` do not exist yet; `BrioRenderer.registerBackend()` lets one be plugged in.
- **Cascade**: `BrioRenderer.selectBestBackendType()` only picks backends that are both supported by the runtime and implemented. `BrioRenderer.initBackend()` walks the cascade at runtime: a backend whose `init()` resolves `false` or throws is disposed and the **next** candidate is tried.
- **Scope of the backends**: the backend renders only the 3D passes (`BrioCamera3D`). 2D layers and `"ui"` layers are always drawn by the Canvas 2D context of the game canvas (`BrioSpriteRenderer` through `BrioCompositor`). `WebGL2Backend` renders into an internal WebGL2 canvas and copies each viewport onto that 2D canvas.
- **Feature differences** (the contract does not guarantee visual parity):
    - `Canvas2DBackend` has no texture sampling (materials render with their base color), no per-pixel lighting (one shade per triangle from the luminance of the lights), and no z-buffer: triangles are sorted back-to-front per pass (Painter's Algorithm), so intersecting or cyclically overlapping triangles can be drawn in the wrong order.
    - `WebGL2Backend` uses a depth buffer, sRGB textures with mipmaps, per-pixel Lambert and hemisphere lighting, and a program cache keyed by material features.
- **Data path**: the 3D passes read each object's `transform.worldMatrix` and draw one mesh per call; instanced or batched uploads straight from ECS buffers are not implemented yet (see `docs/architecture/RENDERING_STUDY_THREEJS.md`).

## Update (v0.2, 2026-11-04): backends loaded on demand

The built-in backend factories of `BrioRenderer` import `WebGL2Backend` and `Canvas2DBackend` with `import()`, so
bundlers emit them as separate chunks and 2D games, which never initialize a 3D backend, do not download them; the
glTF / GLB / OBJ loaders are loaded the same way by `BrioModel.load()`. Factories registered with
`registerBackend()` may be asynchronous for the same reason (a WebGPU backend can live in its own chunk), and
`createBackend()` returns a promise. A factory that fails to load its module counts as a backend that failed to
initialize, so the cascade continues.

## Update (2026-11-16): WebGPU order and shader languages

Confirmed by the maintainer (decisions DL-01 and DL-02 of [`GAME_LIFECYCLE_STUDY.md`](../architecture/GAME_LIFECYCLE_STUDY.md); evidence in [`RENDER_QUALITY_AND_WEBGPU_STUDY.md`](../architecture/RENDER_QUALITY_AND_WEBGPU_STUDY.md)).

- **WebGPU is built as a second GPU backend, after a shared layer exists.** The order is: render contract v2 with a submitted render list and render targets, then a backend-neutral layer (`src/rendering/gpu/`: render list, sort keys, material feature keys, light packing, shadow math, uniform layout), then the WebGPU device layer. WebGL2 stays a first-class backend, because WebGPU is still missing or behind a flag on part of Linux, Android and older Apple systems.
- **GLSL and WGSL are separate languages and stay separate, named variants of a shader.** Core does not translate one into the other. Built-in shaders are written by hand in both languages over one uniform layout table and the same hook names. A custom `BrioShader` is GLSL ES 3.00 (plan decision 8) and may carry a WGSL variant. Under `preferredBackend: "auto"`, a game with a custom shader that has no WGSL variant runs on WebGL2 and logs once which shader kept it there; under an explicit `"webgpu"`, that shader uses the material's `fallback` and warns once.
- The zero-dependency rule of this ADR applies to `@brio-js/core`. Tooling packages such as `@brio-js/mcp` and bindings such as `@brio-js/react` are separate packages with their own dependencies (ADR 0006, ADR 0008).
- WebGL1 is decided in the update of 2026-12-15 below.

## Update (2026-12-15): WebGL1 leaves the cascade

Confirmed by the maintainer (decision DL-03 of [`GAME_LIFECYCLE_STUDY.md`](../architecture/GAME_LIFECYCLE_STUDY.md)).

- **No WebGL1 backend is planned.** Every planned feature needs WebGL2 (uniform buffers, instancing, `texelFetch`, sRGB
  textures), and Canvas2D stays the safety net for hardware without WebGL2. The cascade is `WebGPU -> WebGL2 -> Canvas2D`.
- `"webgl1"` stays in `RenderBackendType` as a deprecated member until 1.0, so code that names it still compiles. It never
  had a built-in backend; under `"auto"` it is skipped, and a backend registered for it with `registerBackend()` is still
  honored when asked for explicitly.
- The sections above that list `WebGL1Backend` describe the original target and are kept as history.

## Update (2026-12-24): WebGPU backend implemented

`WebGPUBackend` (`src/rendering/WebGPUBackend.ts`) is the first tier of the cascade, as decided above. Every game uses the
most capable backend that its device supports and that really starts: WebGPU, then WebGL2, then Canvas2D. No game has to
ask for WebGPU, and there is no separate rule for 2D games. `renderBackend` only chooses where the cascade starts.

- **A backend that starts but cannot show its frames counts as failed.** `init()` of the WebGPU backend draws and reads
  back one pixel, because an adapter does not prove that its canvas can be copied to the visible 2D canvas.
- **When the shader rule of 2026-11-16 applies.** The backend starts before `preload()`, so the shaders are not known
  yet. Under `"auto"` the game moves from WebGPU to WebGL2 at the end of the `preload()` that brings a GLSL-only shader,
  before it is drawn, or when such a shader first appears at run time. Resources upload again on first use.
- **Correction**: a `BrioMaterial` has no `fallback` property. Under an explicit `"webgpu"`, the materials of a GLSL-only
  shader use the built-in shader, with one warning.
- **A lost device is not the end of WebGPU.** The backend asks for a new one; only when there is none does the game
  continue on WebGL2.
- **WebXR needs WebGL2** (`WebGL2Backend.setPresentationTarget()`), so XR games ask for `renderBackend: "webgl2"`.
