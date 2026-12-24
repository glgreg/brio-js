# Changelog

All notable changes to BrioJS are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).
While the major version is `0`, minor releases may include breaking changes.

## [Unreleased]

### Added

- WebGPU backend (G-01 to G-04): the first tier of the cascade `WebGPU -> WebGL2 -> Canvas2D` (ADR 0001). It draws
  everything WebGL2 draws (materials, lights, shadows, fog, tone mapping, instancing, render targets, 2D sprites) with
  shaders written by hand in WGSL, and it loads on demand in its own chunk. `init()` draws and reads back one pixel, so
  a browser that has WebGPU but cannot show its frames continues with WebGL2. Devices of the compatibility level are
  used too. A lost device is replaced; when there is no new one, the game continues on WebGL2.
- `BrioShader` variants (part of R-04): `glsl` and `wgsl` options (`BrioShaderVariant`, inline or in a file), `wgsl`,
  `wgslUrl`, `hasGlsl` and `hasWgsl`. The options `fragment`, `vertex` and `url` keep meaning GLSL. A WGSL hook
  declares the parameters it reads in `struct BrioParameters { ... }`.
- `RenderBackend.onDeviceLost` and `RenderBackend.onUnsupportedShader` (optional): how a backend asks the game to move
  to the next one.
- `?backend=` in the Lantern Courtyard example, whose water shader now has both variants.

### Changed

- **`renderBackend: "auto"` (the default) picks WebGPU where the browser and the device support it**, for 2D and 3D
  games. A game with a custom shader that only has GLSL runs on WebGL2, and the console names the shader; give it a
  `wgsl` variant to run on WebGPU. Code that needs a WebGL2 context (`WebGL2Backend.context`, `@brio-js/xr`) must ask
  for `renderBackend: "webgl2"`.
- 2D games follow the same cascade and `renderBackend`: before, they always asked for WebGL2, so
  `renderBackend: "canvas2d"` had no effect on their sprites. Now it draws them on the 2D canvas.

### Fixed

- `renderStats.triangles3D` on WebGL2 counts the triangles of every object drawn into the shadow map. Objects drawn
  one by one were missing, while instanced ones were counted.

## [0.4.0] - 2026-12-21

### Added

- `@brio-js/core/meshopt` (R-11, second slice): `registerMeshoptDecoder()` lets `BrioModel` read glTF files
  compressed with meshoptimizer (`EXT_meshopt_compression` and `KHR_meshopt_compression`, as written by
  `gltfpack -c` or `gltf-transform meshopt`): vertex codec versions 0 and 1, triangle and index-sequence codecs, and
  the `OCTAHEDRAL`, `QUATERNION`, `EXPONENTIAL` and `COLOR` filters. The decoder is plain TypeScript (no WebAssembly,
  no worker, about 3.6 KB gzipped) in its own entry point, so games that do not import it do not download it. It
  checks the extension data from the file, decodes within `maxDecodedBytes`, and rejects malformed or truncated data
  with an error instead of reading out of bounds.
- `game.frameDriver` (`BrioFrameDriver`): replaces `requestAnimationFrame` as the scheduler of the game loop, with a
  clean handover (the pending frame is cancelled with the scheduler that issued it).
- `BrioCamera3D.views` (`BrioCameraView`) and `eyePosition`: a 3D camera with views renders one pass per view, with
  that view's matrices, viewport and frustum culling.
- `WebGL2Backend.setPresentationTarget()` (`WebGL2PresentationTarget`) and `WebGL2Backend.context`: draw straight into
  an external framebuffer instead of compositing onto the 2D canvas.
- `@brio-js/xr` (a separate package with its own versions and
  [changelog](https://github.com/brio-js/xr/blob/main/CHANGELOG.md); first release planned as `0.1.0-beta.0` on the `next` dist-tag, after this
  core version): `BrioXR` enters an `immersive-vr` WebXR session, renders a `BrioCamera3D` in stereo through the three
  hooks above, and exposes the player `origin`, `worldScale`, the `head` pose and session events. Tested with a fake
  session and an emulated WebXR runtime in Playwright, and run on a Meta Quest 3S.
- Render contract v2 (R-01, second slice): `RenderBackend.beginPass(pass)` (`RenderPassDescriptor`: viewport, clear
  color, view-projection, pass parameters), `submit(submission)`, `endPass()`, `present()`, `capabilities`
  (`RenderCapabilities`, including `shadowMapReuse`), `stats` (`RenderBackendStats`) and `release(resource)`. `RenderSubmission` holds the draws
  of a pass (`SubmittedDraw`) in a pool, so a steady scene allocates nothing per frame. `WebGL2Backend` and
  `Canvas2DBackend` implement it.
- Benchmark scene `meshes-1k-split4`: 1,000 cubes seen by four quarter-screen cameras.
- Render targets (R-01, third slice): `BrioRenderTarget` is an offscreen surface with one or more color attachments
  (`"srgba8"`, `"rgba8"` or `"rgba16f"`) and an optional depth attachment. Set `RenderPassDescriptor.target` to draw a
  pass into it, then sample `target.texture(i)` like any texture. `WebGL2Backend` allocates the framebuffer on first
  use, reallocates it after `resize()`, never samples a target in the pass that draws into it, and frees it in
  `release(target)`. Attachments hold premultiplied color, which built-in materials account for when they sample one.
  Extra color attachments are cleared to zero each pass; built-in programs write only the first. `Canvas2DBackend` and
  legacy backends skip passes into a target (`Canvas2DBackend` warns once).
- `RenderBackend.finish()`: blocks until the GPU has finished the submitted work, for tools that time frames without
  vsync. `RenderCapabilities` gains `maxColorAttachments` and `floatRenderTargets`.

- GPU 2D renderer, first slice (T-01): `BrioGameConfig.renderer2D` (`"auto"` by default, `"gpu"`, `"canvas2d"`).
  With WebGL2, the sprites of `"dynamic"` and `"ui"` layers draw as instanced quads, one draw call per run of sprites
  that share an image (up to 16,384 per call), and each camera viewport is blended over the 2D canvas once. Text, tile
  maps, `"static"` layer caches and debug overlays still draw on the 2D canvas, in layer order. A `"2d"` game starts
  a WebGL2 backend for this (`game.renderBackend`); `"3d"` and `"hybrid"` games share the backend of their 3D passes.
  The image matches the 2D canvas within filtering differences (0.5% of the painted pixels in the browser test).
- `RenderBackend.beginSprites()`, `drawSprite()` (`SpriteDraw`; returns `false` for a sprite the backend cannot draw,
  which then draws on the 2D canvas) and `endSprites()`, optional members behind the new
  `RenderCapabilities.sprites2D`. `CompositorStats.gpuSprites2D` counts the sprites the GPU path drew and
  `spriteRuns2D` the runs; a frame opens at most `MAX_SPRITE_RUNS_PER_FRAME` (16) runs, so a layer that alternates
  sprites and text does not pay one composite per sprite. Sprite textures have mipmaps (trilinear in `"smooth"` mode),
  canvases used as sprite images upload once per run, an image larger than `MAX_TEXTURE_SIZE` draws on the 2D canvas,
  and a run composites only the bounding box of its sprites.
- Benchmark scenes `sprites-10k-canvas2d`, `sprites-50k` and `sprites-50k-canvas2d`, so the two 2D paths are compared
  on the same machine.
- Automatic instancing (R-08, first slice): `game.rendering.autoInstancing` (on unless `false`). `WebGL2Backend` draws
  a run of three or more consecutive opaque objects that share mesh, material and program with one
  `drawElementsInstanced` call (up to 2,048 per call), color passes and shadow map alike; mirrored transforms get a
  second call with the other winding. A `BrioShader` vertex hook that reads `uWorld` keeps working; objects whose
  fragment hook reads `uWorld` or `uNormalMatrix` are not instanced. New counters:
  `renderStats.instances3D` and `instancedDraws3D` (from the optional `RenderBackendStats.instances` and
  `instancedDraws`), shown by the stats overlay, and the optional `RenderBackend.autoInstancing`.
- `BrioInstancedMesh` (R-08, second slice): one object that draws its mesh and material once per instance, each
  instance with its own transform relative to the object (`setMatrixAt()`, `getMatrixAt()`) and an optional color
  tint (`setColorAt()` with a color string or three sRGB channels, `clearColors()`), `count` instances out of a fixed `capacity`, all in one ECS entity. On
  WebGL2 the instances live in their own GPU buffer, uploaded again only when an instance or the object moves, and
  draw with one instanced call (two when some transforms mirror) in color passes and the shadow map; frustum culling
  works on grid cells of instances (fourth slice, below). Canvas2D and first-contract backends draw the instances one by one, without
  tints. `BrioObject3D.clone()` keeps the class of each part (protected `createCopy()`), so a cloned instanced mesh
  keeps its instances. For backends: `SubmittedDraw.instances` (`SubmittedInstances`: world matrices and normal
  matrices, mirrored instances last, tints, a version), the optional last argument of `RenderSubmission.add()`, and
  `RenderBackend.release()` also accepts instance data (`game.destroy()` frees the GPU copy of a set at once).
- Benchmark scene `meshes-4k-instanced`: the cubes of `meshes-4k-static` as one `BrioInstancedMesh`.
- `BrioStaticBatch` (R-08, third slice, decision DL-09): many copies of a template that never move on their own
  (trees, rocks, fences), built from a `BrioObject3D` tree (such as `BrioModel.instantiate()` returns) or a mesh and
  material, and a list of placements (`StaticPlacement`: a matrix, or position, Euler rotation or quaternion and
  scale). The template's drawn nodes are grouped by mesh, material, shadow flags, opacity and depth into one
  `BrioInstancedMesh` child each (`parts`), so the batch takes one ECS entity per group instead of one per node and
  copy: 10,000 trees of a trunk and a crown take 3 entities, not 20,000. Copies cannot move one by one, be found by
  name, carry bodies or colliders, or report collisions. The cost per entity of the default 4,096 is now documented
  on `maxEntities`.
- Benchmark scene `props-10k-static-batch`: 10,000 two-box trees as one `BrioStaticBatch`.
- Grid culling of `BrioInstancedMesh` (R-08, fourth slice): the instances are grouped by position into cells of
  about 16 (at most 256 cells), and each frame only the instances of the cells in view are packed, uploaded and
  drawn, still in one instanced call per winding. Cells out of view that reach the shadow light's box are cast into
  the shadow map only, so shadows of off-screen instances stay. Nothing is packed or uploaded again while the camera
  and the instances stay still. In the new benchmark scene `instances-10k-20` (10,000 instances of 20 meshes, 20 draw
  calls) a frame draws about 2,300 instances and takes 42 ms instead of 119 ms on SwiftShader at 64x64 (107 ms
  instead of 200 ms at 1280x720). `BrioStaticBatch` parts are culled the same way. For backends, the instance data of
  a set now holds the chosen cells only, grouped by cell (front-facing instances first, mirrored ones last, as
  before), and a set with shadow-only cells submits a second instance data, also released by `game.destroy()`.
- Benchmark results report `instances` and `instancedDraws` (`renderStats.instances3D` and `instancedDraws3D` of
  the last frame).

### Changed

- 3D passes go through render contract v2. `WebGL2Backend` copies all the passes of a source onto the 2D canvas in one
  `drawImage()` at `present()` instead of one copy per pass, and reads the camera matrix from the `BrioPass` uniform
  block, uploaded once per pass (and skipped when unchanged), instead of a `uViewProj` uniform per program. Four
  split-screen cameras over 1,000 cubes went from about 72 ms to about 42 ms per frame under SwiftShader, with an
  identical image; single-camera scenes are unchanged. **Breaking for code that implements `RenderBackend`**: the v2
  members are required by the type. A backend written against the first contract still runs: type it as
  `LegacyRenderBackend` (accepted by `BrioRenderer.registerBackend()`), and the engine drives it through an internal
  adapter. `BrioRenderer.createBackend()`, `initBackend()` and so `game.renderBackend` then return that adapter
  instead of the registered object; it forwards the first-contract members. **Breaking for callers too**: `beginFrame`,
  `renderMesh3D` and `endFrame` are now optional on `RenderBackend`, so code that calls them on a `RenderBackend`
  value must handle `undefined` under `strictNullChecks` (or move to the v2 calls).

- A camera with `views` (the eyes of a headset) renders the directional shadow map once per frame instead of once
  per view: later views reuse the first view's map through the new optional `RenderPassParameters.reuseShadowMap`.
  The image is unchanged and a stereo frame does half the shadow work.
- The benchmark site waits for the GPU through `game.renderBackend.finish()` instead of reading the backend's WebGL
  context, and releases that context explicitly after each run. **Breaking for code that implements
  `RenderBackend`**: `finish()` is required by the type (a `LegacyRenderBackend` may omit it).

- **Default change**: 2D sprites draw on the GPU when WebGL2 is available (`renderer2D: "auto"`). Set
  `renderer2D: "canvas2d"` to keep the previous path. Under SwiftShader, which rasterizes on the CPU, a frame of
  10,000 sprites costs about the same on both paths and 50,000 sprites about 23% less on the GPU path; the main-thread
  work outside rasterization went from about 31 ms to about 5 ms at 10,000 sprites, which is the part a hardware GPU
  removes. **Breaking for code that implements `RenderBackend`**: `capabilities.sprites2D` is required by the type.

- **Default change**: 3D objects that share mesh and material draw instanced (`game.rendering.autoInstancing`), and
  the opaque draw order groups items of one material by mesh before depth (with `autoInstancing = false` the former
  order returns). The image is unchanged (identical pixels
  in the browser test, golden frames unchanged). `meshes-4k-static` went from 4,000 draw calls to 2 and about 16%
  faster under SwiftShader; `meshes-2k-20` from 2,000 draw calls to 20 with the same frame time there, since
  SwiftShader rasterizes on the CPU and the draw-call cost a hardware GPU saves does not show.

### Deprecated

- First render contract members, kept as optional members of `RenderBackend` and on the built-in backends:
  `beginFrame()`, `setPassParameters()`, `renderMesh3D()`, `renderShadowCaster3D()`, `endFrame()`, `drawCalls`,
  `trianglesRendered`, `releaseMesh()` and `releaseTexture()`. Use `beginPass()`, `submit()`, `endPass()`,
  `present()`, `stats` and `release()`. On `WebGL2Backend`, the first `renderMesh3D()` of a pass now sets the
  view-projection of the whole pass.

### Fixed

- 3D frustum culling and the shadow caster test no longer cut objects under shear. The bounding sphere of a mesh grew
  by the longest column of its world matrix, which bounds the stretch only when the columns are orthogonal. A child
  rotated 45 degrees under a parent scaled `(2, 1, 1)`, common in glTF models, reaches 2 along x while each column
  is about 1.58 long, so an object whose only visible part was that edge disappeared. The compositor now uses the
  Frobenius norm of the matrix, always an upper bound, when its columns are not orthogonal, and keeps the tight
  bound for rotation and scale.
- `BrioInputMap.isPressed()` no longer drops a second press that lands before the next frame. When an action was
  still held as one frame closed, and its key was then released and pressed again before the next frame, the map
  ignored the new press, although `game.keyboard.isPressed()` reported it. The miss showed up at low frame rates and
  with scripted input, and made `e2e/visual-novel.spec.ts` fail about one run in four. Such a frame now reports
  `isPressed()` and `isUp()` together, like a tap shorter than one frame. Pressing a second binding while the action
  is held, or rolling from one binding to another, is still a single press.
- Directional shadows no longer vanish when their caster leaves the view. Frustum culling dropped a mesh before the
  shadow pass, so the shadow of an object just past the edge of the screen disappeared from the visible floor, and in
  VR it flickered at the edges of each eye (seen on a Meta Quest 3S). The compositor now queues culled `castShadow`
  meshes that lie inside the shadow light's box for the shadow map only, through the new optional
  `RenderBackend.renderShadowCaster3D()` (implemented by `WebGL2Backend`). `renderStats.objects3DShadowOnly` counts
  them.
- Moving a 3D camera no longer allocates. The frustum planes, rebuilt on every frame the camera moves, measured their
  length with `Math.hypot`, whose arguments V8 boxes: 18 small allocations per frame. `e2e/heap.spec.ts` now covers
  moving instanced meshes under a moving camera (`instances3d`).
- The shadow pass no longer allocates per caster. `WebGL2Backend` looked up each mesh's GPU buffers through a method
  that also held the upload closure, so V8 created a context on every call, about 10 bytes per caster per frame.
  `e2e/heap.spec.ts` now covers a shadowed scene (`shadows3d`).

## [0.3.0] - 2026-12-16

### Added

- `BrioConsole.report(level, message, detail?)` and `BrioConsole.diagnostics`: engine diagnostics that show even with
  a game's console disabled (a frame or listener that threw, a failed shader, an unknown bus, a request without a
  handler) now go through one place and can be silenced. No engine file calls `console` directly any more.
- `BrioModelLimitError`, the prefixed name of the model limit error, and the `BrioVirtualControl` type, the common
  base of `BrioVirtualStick` and `BrioVirtualButton`.
- `game.createCheckpoint()` and `game.restoreCheckpoint()`, spelled like `BrioScene` and the glossary.
- `typedoc.json`: `npm run doc` hides `@internal` members and builds without warnings.
- Physics in the ECS (P-01, first slice): `object.body = new BrioRigidBody(...)` on a `BrioObject2D` or
  `BrioObject3D` makes the game simulate it in the fixed phase, after `fixedUpdate()`: it integrates gravity, forces
  and friction, pushes the body out of solid colliders with its `restitution`, and shares the push and an impulse
  between two moving bodies by mass. Triggers still only raise collision events, and objects without a body are not
  moved. The body is a view of the object's ECS `rigidBody` slot, so checkpoints, `game.step` replays and saves
  restore its velocity and settings. A body alone also turns on the default `1/60` fixed step. The step works on
  the ECS slots and does not allocate per object or per contact (a `physics` scenario of the heap test checks it).
  `BrioCollision.computeMTV3D()` and `resolveCollision3D()` separate 3D boxes and spheres, `BrioRigidBody.clone()`
  copies a body, and clones made by `BrioObject2D.clone` / `BrioObject3D.clone` and `game.instantiate()` copy it.
- `SpatialHash3D`, the new name of the uniform 3D broad-phase grid.
- Physics queries (P-02) through `game.physics`: `raycast2D` / `raycast3D` and their `raycastAll*` forms,
  `overlapRect2D`, `overlapCircle2D`, `overlapBox3D`, `overlapSphere3D`, `overlapCapsule3D`, and the shape casts
  `circleCast2D`, `rectCast2D`, `sphereCast3D`, `boxCast3D`. Options filter by collision groups (new optional
  `collision.groups` bit flags, `1` by default), skip triggers or exclude an object. `game.pick(x, y)` returns the 3D
  object under a canvas point, by mesh bounds or, with `{ triangles: true }`, by triangle. Results are written into
  reused or caller-provided records, so queries do not allocate after warm-up. `BrioCamera3D.ndcToRay` and
  `screenToRay` accept an optional `out` ray.
- Character bodies (P-03): `new BrioCharacterBody2D(object, game.physics, options)` and `BrioCharacterBody3D` move an
  object by its `velocity` with `moveAndSlide(dt)`, sliding along solid colliders through shape casts (no tunneling at
  any speed) and reporting `isOnFloor`, `isOnWall`, `isOnCeiling`, their normals, the floor object and the contacts of
  the move. Options set the steepest floor (`maxSlope`), the ledge height climbed while walking (`stepHeight`), the
  snap down steps and slopes (`floorSnap`), the gap kept from surfaces (`margin`), the collision groups and the up
  direction. A floor that moves carries the character. `collision.oneWay` makes a 2D solid collider a one-way
  platform, and query options take a `filter` function. The tile platformer example moves its hero with a
  character body.
- Camera controls (P-05): `BrioOrbitControls` (drag to turn, right-drag to pan, wheel to zoom, optional inertia),
  `BrioFirstPersonControls` (mouse-look with pointer lock, riding an object at eye height, `forward` / `right` for
  movement) and `BrioThirdPersonControls` (an arm behind a target that a sphere cast through `game.physics` keeps in
  front of walls). Call `controls.update(dt)` once per frame. `BrioCamera3D.follow(target, options)` and
  `shake(intensity, duration)` work like their 2D counterparts; the game updates 3D cameras each frame and gives
  them `game.random`. The orbit gallery example uses `BrioOrbitControls`.

- Save slots (C-05): `game.saves.save(slot, { label, data })` writes the game world, the active scene, positional
  sounds, the random state, every state store and every participant added with `game.saves.register()` to a
  `.briosave` file, and `game.saves.load(slot)` restores it, also after a page reload: objects are matched by name
  in the rebuilt game, and objects that no longer exist are recreated and listed in the result's `warnings`.
  `configure({ version, migrate, storage })` versions saves and migrates older ones in order; saves from a newer
  version are refused. `list()`, `has()`, `delete()`, `export()` and `import()` manage slots and files. A corrupt or
  foreign file, or a world that does not fit the game, is rejected with `BrioSaveFileError` or an `Error` before
  anything changes. `BrioSerializer.validateSnapshot()` runs the restore checks without restoring.
- glTF scene tree (A-02): `ParsedModelData.nodes` lists a model's nodes (parent, translation, rotation, scale, meshes,
  skin, joint) and `BrioModel.nodes` exposes them. Meshes are shared by every node that draws them, and joints become
  objects only when they lead to a mesh or a non-joint node. `bake: true` (`GLTFLoadOptions`, accepted by
  `GLBLoader`, `GLTFLoader` and `BrioModelOptions`) bakes one copy per node instead. New loader limits `maxNodes`,
  `maxSkins` and `maxJoints`.
- `SpatialHash2D.getPotentialPairs`, `SpatialHash2D.queryNear` and `SpatialOctree3D.getPotentialPairs` accept an
  optional `out` list filled in place, and `BrioCollision.computeMTV` and `resolveCollision` an optional `out`
  vector.
- `detach()` on `BrioKeyboard`, `BrioMouse` and `BrioTouch`, the counterpart of `attach()` and `isAttached`.
- `BrioCamera2D.position` and `renderPosition`, named like every other position in the API.
- The `BrioDialogueListener<K>` type, the listener of `dialogue.on()`, is exported.
- glTF extensions (R-11, first slice): `KHR_mesh_quantization` models load (integer and normalized attributes,
  dequantized by their node transforms). `BrioModel.registerExtension(name, handler)` lets a decoder rewrite a
  document that uses an extension into core glTF before it is read; its output is checked like any file, and the new
  `maxDecodedBytes` loader limit caps what it may add. A model whose `extensionsRequired` names an unknown extension
  now fails with an error naming it, instead of failing later with an unrelated error or loading broken geometry.
- Debug views, profiler and frame capture (X-01): `game.debugging.stats.enabled = true` times every frame and draws
  an overlay with the time of each part of the step (fixed, update, collisions, render), the GPU time where
  `EXT_disjoint_timer_query_webgl2` is available, draw counts and the slowest systems; the values are in
  `game.debugging.profile`. While off, it costs one check per frame and phase. `game.debugging.render.wireframe3D`
  draws every 3D mesh as edges and `showBounds3D` outlines their bounding boxes. `game.renderStats` gains
  `drawCalls3D` and `triangles3D`. `game.captureFrame({ type, quality })` returns the canvas as an image with every
  backend; DOM roots are not included.
- Dialogue and text reveal (U-05): `BrioDialogue` runs a dialogue script given as plain data (nodes with lines,
  choices, conditions and flag effects over a state store), reports `line`, `choices`, `node` and `end` events, and
  saves and loads its position. With `publish: { game }` it keeps a state store of the current line and options and
  takes `"dialogue.advance"` and `"dialogue.choose"` requests, so the interface does not hold the runner.
  `BrioTextReveal` shows a line over game time (characters per second, pauses after punctuation, `skip()`,
  `seek()`, `isFinished`) into a `BrioText` or a DOM element, and `parseTextMarkup()` reads `[color]`, `[b]`, `[i]` and `[pause]`.
  New example `examples/2d-visual-novel`.
- Voice budget and custom buses (S-02): at most `BrioAudioMixer.voiceBudget` (32 by default) sounds play through
  source nodes at once. Over it, the sounds of lowest `priority` (`BrioAudio` option and property, or the emitter
  option), then the quietest (volume, bus volumes and distance), become virtual: they keep their place in time and play
  again from there when they rank within the budget, and virtual one-shots end when their sound would have. Music
  ranks above effects. `BrioAudioMixer.addBus("ambience", { parent: "sfx" })` adds a bus with volume, mute and ducking
  like the default ones; `BrioAudioMixer.voiceStats` counts real and virtual voices per bus, and `audio.realVoices`
  counts an audio's. Positional sounds are part of checkpoints, snapshots and `restart()`: they play again from the
  time they had reached.
- Music (S-03): `game.music.play(audio, { fade, loopStart, loopEnd, volume })` crossfades from the current track,
  plays an intro once and then loops the region between `loopStart` and `loopEnd`, and `game.music.stop(fade)` fades
  out. `BrioAudioMixer.duck("bgm", { by: "sfx", amount, attack, release })` lowers one bus while another plays.
- Interface contract (U-01, ADR 0008): `game.state.define(name, { defaults, tier, version, migrate })` creates a
  state store whose immutable snapshot keeps its identity until a value changes and whose listeners run at most once
  per frame, after `update()` (`subscribe`, `subscribe(key)`, and `subscribeFrame(key)` with the value for per-frame
  style writes). Stores can persist in `session`, `local`, `db` or `opfs`, with versioned migrations, writing
  `saveDelay` seconds after a change. `game.ui.send()`
  queues a request that the game's `onRequest()` handler runs at the start of the next frame (a scene can own a
  handler); `game.ui.notify()` sends a notice to `onNotice()` listeners after the frame. While the game is paused,
  messages are handled at once, so pause menus work. Requests are part of input recordings and replays.
- `BrioScene.onDestroy(callback)`: runs when the scene is destroyed.
- Touch controls (U-06): `BrioVirtualStick` and `BrioVirtualButton` put an analog stick (`deadzone`, optional
  dynamic origin in a zone) and buttons in a DOM root, multi-touch through pointer capture, shown on touch devices
  by default. They report to `game.input.virtual`, read by `{ device: "virtual", control }` bindings (with `axis` and
  `direction` for stick directions), so they drive the same actions as keys and gamepads and are recorded and
  replayed. `game.touch.isPressed`, `isReleased` and `endFrame()`.
- DOM roots (U-03): `game.ui.mount(name, { order, scene })` creates an element over the canvas, and
  `game.ui.mount(element)` adopts one, for plain markup or a framework. One CSS pixel in a root is one logical game
  pixel at every device pixel ratio and in `useFullScreen("fit")`. Roots let pointer events through except on their
  controls, follow their scene's visibility, get `data-brio-paused` while the game is paused and are removed by
  `game.end()`. `game.ui.focusNavigation` moves DOM focus with input-map actions, for gamepads.
- Storage v2 (C-04): `BrioStorage.namespace(name)` gives a game its own `session`, `local`, `db` and `opfs`,
  isolated from other games of the origin (D-16), with `db.migrateFrom(BrioStorage.db)` to move existing data.
  `keys()` on every tier, `db.getMany()` and `db.setMany()` (one transaction). `BrioStorage.opfs` stores binary files
  in the origin private file system (atomic replace, falling back to IndexedDB). `BrioStorage.file.exportFile()`
  (save dialog or download) and `importFile()` (file picker), with native dialogs through
  `PlatformAdapter.fileHooks`. `BrioStorage.requestPersistence()` and `BrioStorage.estimate()`.
- Positional audio (S-01): `game.audio.playAt(audio, position, options)` and `game.audio.playOn(object, audio,
  options)` return a `BrioAudioEmitter`. 3D sounds use a Web Audio `PannerNode` (distance model, `refDistance`,
  `maxDistance`, `rolloffFactor`, `"HRTF"` panning) whose cones follow the object's forward axis; 2D sounds pan by the
  horizontal offset to the camera and fade with distance. `game.audio.listener` takes a camera or a pose and defaults
  to the first camera of the active scene, then of the game. Without Web Audio, sounds fade by volume only.
- Input injection and replay (X-05): `game.input.inject(event)` applies keyboard, mouse, touch and gamepad events
  without DOM events (also `inject()` on each controller); `game.input.record()` captures the time of each frame and
  every input event, and `replay(recording)` feeds them back, so a recorded run with the same seed reaches the same
  snapshot. `replay()` takes `unknown` and checks the recording's shape, so a recording parsed from storage needs no
  cast. `gamepad.inject(state)` replaces a browser pad slot until `gamepad.clearInjected()`.
- `BrioSpriteAnimator` (T-06, D-13): plays a sprite clip on one object with its own frame, speed and pause, so
  objects sharing a `BrioAnimation` animate independently; register it with `game.systems.add(animator)`.
- `BrioTween` and `game.tween(target, props, duration, ease)`: property animation on `game.timer` (stops while the
  game is paused), with parallel (`and`) and chained (`to`, `wait`, `call`) steps, pause, resume and cancel.
  `BrioEasing` has `linear` plus the in, out, in-out and out-in forms of ten curves from Robert Penner's equations.
- `showcase/`: the project website, rebuilt for the TCC presentation (English and Portuguese). A landing page with a
  live WebGL2 scene, four demo games that use only the WebGL2 backend (Lumen Vigil, a pixel-art survivor drawn as lit
  GPU quads; Araucária Run, a low-poly glTF runner; Prism Stack, a neon stacker; Comet Garden, a risograph-style
  gravity puzzle), a player page, asset credits, and a
  playground IDE (Monaco with the engine's type definitions, projects and assets stored in IndexedDB, a service worker
  sandbox, console with source links, zip export and import). Not part of the npm package.
- `BrioTexture.filter` (`"linear"` or `"nearest"`) and `BrioTexture.wrap` (`"repeat"` or `"clamp"`): a `"nearest"`
  texture uploads to WebGL2 with one level and no mipmaps, so pixel art stays crisp on 3D quads; `"clamp"` keeps
  sprite-sheet frames from bleeding at the borders. Both are read once at upload.
- `BrioShader`: custom GLSL hooks for materials (`material.shader`, by reference or by preloaded name). The fragment
  hook `surface(inout BrioSurface s)` edits base color, opacity, normal, emissive, roughness and metalness before
  lighting; the vertex hook `vertex(inout vec3 position, inout vec3 normal)` moves vertices. Built-ins `TIME` and
  `CAMERA_POSITION`; `material.parameters` / `material.set()` feed the hooks' uniforms (numbers, 2-4 vectors, CSS
  colors). Loaded by `preload()` from inline code or a `.glsl` file (`// @vertex` splits the hooks), recompiled when
  its source changes, and replaced by the built-in shader when it fails to compile (logged once).
- `game.time`: game time in seconds, paused with the game.
- `BrioVec3.copyTo(out)`, `BrioQuat.copyTo(out)` and `Quaternion.fromEulerVec3(out, euler)`: copy and convert without
  passing loose numbers through calls, for hot paths (numeric arguments of calls the JIT does not inline are boxed).
- `examples/3d-lantern-courtyard`: a night scene showing the 3D features.

- Directional shadows on WebGL2: `castShadow` and `shadow` (`size`, `distance`, `resolution`, `bias`, `normalBias`,
  `strength`) on `BrioLight`, `castShadow` / `receiveShadow` on `BrioObject3D`. One shadow map per pass, centered on
  the camera target, snapped to texels and filtered with hardware PCF plus a 3x3 kernel;
  `RenderBackend.renderMesh3D()` takes optional shadow flags (`SHADOW_CAST`, `SHADOW_RECEIVE`).

- `"point"` and `"spot"` `BrioLight`s with `position`, `range`, `decay`, `angle` and `penumbra` (up to 8 per pass,
  `KHR_lights_punctual` attenuation), on WebGL2 and on the Canvas2D fallback.
- `shading: "standard"` on `BrioMaterial`: metallic-roughness shading with GGX highlights, Fresnel and reflections
  of the hemisphere sky (`roughness`, `metalness`); `emissive` and `emissiveIntensity` on every material.
- `BrioCamera3D` `toneMapping` (`"none"`, `"reinhard"`, `"aces"`, `"agx"`, `"neutral"`), `exposure` and distance `fog`
  (`"linear"`, `"exponential"`, `"exponential2"`), applied per camera pass; `RenderBackend.setPassParameters?()`.
- A shader program that fails to compile or link is logged once instead of throwing inside the frame (D-07), and its
  meshes are drawn with a solid magenta error material, so the broken variant is visible (a failed `BrioShader` keeps
  falling back to the built-in shader). The draws are skipped only if the error material fails too.
- `benchmarks/`: scripted scenes (10,000 sprites, 4,000 static meshes, 2,000 objects over 20 meshes) driven by
  `game.step(1 / 60)` in Chromium, with frame time, draw calls, heap growth and bundle size per preset written as
  JSON with the machine, browser and commit (`npm run bench`). CI keeps the results as an artifact. Not part of the
  npm package.
- `tests/rendering/ShaderSources.test.ts` compiles every WebGL2 program variant offline with `glslangValidator`
  when it is installed.

- `scene.onFixedUpdate()`: scene simulation at the game's fixed rate (`1 / 60` when the game has no
  `fixedUpdate()`), smoothed by `interpolate` like game objects.
- `game.onError()` and an error boundary in the frame loop: an exception in `update()`, `fixedUpdate()`, a scene
  or a collision listener stops the game with a message on the canvas and in the console, instead of freezing it
  silently.
- `pauseWhenHidden` option and `game.pauseWhenHidden` (default `true`): the game pauses, audio included, while its
  page is hidden and resumes when it is visible.
- `transform.getWorldPosition(out)` on `BrioTransform2D`, allocation-free.
- `e2e/heap.spec.ts`: an allocation budget for the game loop, and `e2e/tools/profile-allocations.mjs` to find
  allocation sites.
- Asset ids in the ECS `visual` buffer (WP-07): `BrioAssetIdTable` interns sprite, mesh and material names
  (`BrioAssetIdTable.shared`, id `0` for none); `BrioObject2D.spriteId`, `BrioObject3D.meshId` and `materialId`
  expose them, and `VisualFlag` names the flag bits (flip X and Y, cast and receive shadow).
- Systems (WP-09): `game.systems.add({ phase, order, update })` runs per-frame logic at a fixed point of every frame
  (`"preFixed"`, `"fixed"`, `"update"`, `"postUpdate"`, `"preRender"`). `ecsWorld.commands` queues create, destroy
  and component changes and the game plays them back after each system phase, so a system can destroy entities
  while it iterates a query. `world.query()` reads a dense index per mask, updated on structural changes only, and
  `world.count(mask)` returns the number of matches.
- A type gate: `npm run typecheck` also checks `tests/`, `e2e/` and the root configs (`tsconfig.tests.json`) and
  runs `scripts/check-type-escapes.mjs`, which fails on `any` (written or inferred), non-null assertions, double
  assertions, the `Function` and `Object` types and `@ts-` comments; the showcase build runs it on its own project.
  The engine, the tests, the end-to-end specs and the showcase have none. The glTF schema objects that model
  extension handlers see (`BrioModelDocument.json`) type their `extensions` and `extras` as `unknown`.

### Changed

- Camera culling, the collision event sweep, sprite drawing and `BrioCollision` read the position of a registered
  2D object from its ECS slot, and their per-frame scratch vectors keep unboxed number fields. With fractional
  positions (any moving body) these paths allocated about 60 bytes per object per frame in Chromium; they now
  allocate nothing per object.

- glTF models keep their scene tree (A-02): `BrioModel.instantiate` recreates the node hierarchy, one
  `"<name>/<node>"` object per node with its local transform, instead of baking each mesh's first node into the
  vertices and returning flat `"<name>_part_<i>"` children. Mesh vertices therefore stay in local space. Load with
  `new BrioModel(name, url, { bake: true })` for the previous flat, baked layout.
- Less work per frame in rendering: `WebGL2Backend` skips uniform uploads and texture binds whose values did not
  change (a run of one material under one camera now uploads only the object matrices) and caches resolved clear
  colors; `Canvas2DBackend` sorts a pass in place without allocating; the sprite renderer reads each transform
  value once per sprite. About 4 ms less per frame on `meshes-4k-static` under software rendering.
- Less work per frame outside rendering: the spatial grids reuse their cells between rebuilds (packed integer keys
  instead of strings), so a per-frame broad phase no longer allocates; `computeMTV` resolves each world position once
  instead of twice; collision events, the `game.ui` frame hooks, the updater getters and `input.virtual.endFrame()`
  allocate less. The type check also enables `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`,
  `noUnusedLocals` and `noUnusedParameters`.
- 3D transform hierarchy over arrays (WP-08, completes F-04): world matrices of the 3D objects bound to a game or
  scene live in `storage.worldMatrix3D`, parent links in `storage.parent3D`, and one pass per drawn frame computes
  them parents first instead of each object walking up its ancestors. On a benchmark of 4,000 cubes in chains of 8
  whose roots turn every frame, computing the world matrices costs about 0.45 ms instead of 0.65 ms; flat scenes
  cost about the same (0.2 ms). `transform.worldMatrix` stays exact between frames, and while bound it returns a
  view of the storage row, so keep reading it from the transform rather than caching an array across a bind.
  New benchmark scene `meshes-4k-hierarchy`.
- Deprecated, kept until 1.0: `removeListener()` on the keyboard, mouse and touch controllers (use `detach()`),
  `BrioCamera2D.pos` and `renderPos` (use `position` and `renderPosition`), and the duplicate `BrioMath.BrioMath`
  and `BrioMath.default` paths (call the `BrioMath` functions directly).
- `game.keyboard` and the input map ignore key presses into text fields (`<input>`, `<textarea>`, `<select>` and
  editable elements), and do not call `preventDefault()` on them, so typing in a menu does not move the player. Key
  releases still apply.

- `BrioTimer`: a task scheduled from inside a timer callback starts with the next `update` instead of also
  receiving the current frame's time.
- 2D hierarchy is rendered (D-01): a child is drawn inside its ancestors' frames (position, rotation and skew around
  the pivot, scale). `worldPosition` follows the same math, so it now rotates around the parent's pivot; camera
  follow, culling, collision tests and collision events use world positions.
- `transform.opacity` of a `BrioObject3D` takes effect and multiplies down the hierarchy (D-06);
  `RenderBackend.renderMesh3D()` takes an optional `opacity`.
- `LightingEnvironment.key` (a string built every pass) is replaced by a numeric `version`, and the environment is
  only rebuilt when a light changes (D-04).
- Render interpolation covers rotation and scale (2D angle, 3D quaternion along the shortest arc), not only
  position (D-19).
- The canvas claims touch gestures (`touch-action: none`), so dragging on a game no longer scrolls or zooms the page.
- The Canvas2D fallback lights triangles with world-space normals (rotated objects used to keep their lighting).
- The render path resolves sprites, meshes and materials by asset id instead of a `Map` lookup by name per object:
  `game.assets.sprites`, `meshes` and `materials` are `BrioAssetMap`s, still plain `Map`s by name.
- A bound object keeps `flip`, `castShadow`, `receiveShadow` and its asset ids in its ECS slot; a direct write
  such as `transform.flip.x = true` now also redraws a cached `"static"` layer.

### Deprecated

- `game.createCheckPoint()` / `restoreCheckPoint()`: use `createCheckpoint()` / `restoreCheckpoint()`.
- `ModelLimitError`: use `BrioModelLimitError`, the same class, so `instanceof` checks keep working.
- The default export (`import Brio from "@brio-js/core"`): use named imports, which tree-shake. The default object now
  reaches every value export, keyed by its name without the `Brio` prefix (`Brio.CharacterBody2D`, `Brio.Profiler`
  and the other members it lacked are added), and its prefixed keys `BrioAssetIdTable`, `BrioVec2`, `BrioVec3` and
  `BrioQuat` are deprecated in favor of `AssetIdTable`, `Vec2`, `Vec3` and `Quat`.
- `BrioUtils.timedAnimation()` and `BrioUtils.wait()`: they run on `requestAnimationFrame` and `setTimeout`, so
  they ignore `game.pause()`, `game.step()` and replays, and take milliseconds. Use `game.timer.after()`,
  `game.timer.every()` and `game.timer.tween()`, in seconds of game time.
- These deprecated names are removed in 1.0.
- The `"webgl1"` backend type: BrioJS has no WebGL1 backend and does not plan one (ADR 0001, decision DL-03). The
  automatic cascade is now `webgpu -> webgl2 -> canvas2d`; a backend registered for `"webgl1"` is used only when
  asked for explicitly. The type member is removed in 1.0.
- `SpatialOctree3D`: use `SpatialHash3D`. The grid is uniform, not an octree; the old name is an alias of the same
  class and will be removed in a later minor version.

### Fixed

- Turning on the debugging grid or axis rulers in a WebGL2 game threw on every frame, because the sprite renderer
  drew them on a 2D context the game does not have. They are now skipped there.
- `BrioMath.smoothstep(value, edge, edge)` with equal edges returned `0` for every value; it is now a step, `0` below
  the edge and `1` at or above it.
- `set(key, undefined)` on the `local` and `session` tiers stored the text `"undefined"`, read back as that string.
  Storing `undefined` now deletes the key on every tier (`state`, `session`, `local`, `db`).
- An `.mtl` value that is not a number (`Kd x 0 0`, `d half`) gave colors like `#NaN00ff` and a `NaN` opacity. It
  now takes its default (`1` for a color channel and `d`, `0` for `Tr`) and is reported in the `warnings` of
  `OBJLoader.parse` (or once through `BrioConsole.report()` when `parseMTL` is called alone); opacity is clamped to
  `[0, 1]`.
- `BrioSerializer.restoreSnapshot()` and `fromJSON()` accepted an `activeCount` that did not match the alive flags,
  leaving the world with a wrong entity count; they now reject it without changing the world.
- `BrioAudio.play()` after `dispose()` still played through a new element clone, and in `HTMLAudioElement` fallback
  mode the clones of `play()` kept playing after `stop()` and `dispose()`. A disposed audio now ignores every play
  method until `load()` runs again (warning once), and `stop()` stops the clones.
- A glTF mesh drawn by several nodes renders at every node, not only at the first (D-03), and glTF meshes that share
  a name no longer replace each other in the mesh registry (the later ones get a `_<n>` suffix).
- The Canvas2D backend culls the front faces of mirrored objects (negative scale) no longer: like WebGL2, it flips
  its winding test when the world matrix mirrors. Baking a mirroring glTF node also reverses the triangle winding.
- OBJ files with relative (negative) face indices no longer reuse earlier vertices for later faces, and
  `maxAccessorComponents` also caps the triangle indices of each OBJ group.
- glTF triangle strips and fans load as triangle lists in the specification's vertex order; point and line
  primitives, and primitives whose `POSITION` is not a `VEC3`, are skipped with a warning instead of drawing
  scrambled triangles or throwing.
- `BrioSerializer.toJSON` and `fromJSON` reject corrupt entity counts and fields with an error naming the field
  before allocating, instead of trying to allocate gigabytes.
- `BrioInputMap.replay()` rejects malformed recorded events up front instead of throwing on every frame.
- Without Web Audio, pausing the game pauses the `HTMLAudioElement` fallback too, and resuming restarts only the
  sounds that were playing.
- A touch shorter than one frame reaches `BrioInputMap` touch bindings: the touch controller latches the start of a
  touch until the end of the frame.
- `BrioStorage.db` writes resolve once the transaction has committed, not when the request succeeds, and a
  connection closes on `versionchange` so other tabs can upgrade (D-15). A full store no longer throws into game
  code: writes return `{ ok: false, reason: "quota" }`, or throw `BrioStorageQuotaError` with
  `BrioStorage.quotaPolicy = "throw"`. `set` on every tier now returns that result instead of `undefined`.
- glTF accessors decode correctly (D-02): signed bytes and shorts keep their sign, `normalized` components use the
  glTF formulas, `sparse` accessors are applied, byte and short matrices honor column padding, and quantized
  positions, normals and texture coordinates (`KHR_mesh_quantization`) load as floats instead of being dropped.
- 2D culling stays on with a rotated camera, any `game.scale` and parallax layers (D-12).
- Assigning the current sprite again no longer redraws `"static"` layers (D-14).
- A `BrioCamera3D` without objects clears its viewport to its clear color.
- `BrioCamera3D.viewProjectionMatrix` is cached; `BrioTransform3D` rotation sync, the WebGL2 draw sort and the
  collision event sweep no longer allocate per frame.
- The 3D path no longer allocates per object per frame (about 52 bytes per rotating cube before; P-1 of
  `docs/plans/PERFORMANCE_FOLLOWUPS.md`): numeric private fields have initializers, so V8 keeps them in a
  floating-point representation instead of boxing every write; `BrioVec2`/`BrioVec3`/`BrioQuat` call a listener
  declared without parameters with no arguments; the Euler and quaternion sync passes objects; the WebGL2 backend's
  draw lists keep their storage between frames. `e2e/heap.spec.ts` now checks the 3D scenario too.

## [0.2.0] - 2026-11-04

Preview release for simple 2D and 3D games: engine-drawn text, collision events, tile maps, action-based input,
high-DPI rendering, complete checkpoints, and 3D backends and model loaders loaded on demand.

### Breaking changes

- `transform.depth` replaces `transform.layer` (drawing order inside a `BrioLayer`) on `BrioTransform2D` /
  `BrioTransform3D`, and the third constructor argument of `BrioObject2D` / fourth of `BrioObject3D` is named
  `depth`. Rename `.transform.layer` to `.transform.depth`.
- `KeyboardKey` and `CSSColor` are strict unions: arbitrary strings no longer type-check. `KeyboardKey` covers the UI
  Events named keys (including `" "` and `F1`-`F24`), ASCII letters, digits and symbols (cast layout-specific keys
  such as `"ç"` with `as KeyboardKey`); `CSSColor` covers hex, color functions, the 148 named colors, `transparent`
  and `currentcolor`. Gradients moved to `CSSGradient`, accepted by `game.background.color`.
- `BrioRenderer.createBackend()` returns a `Promise<RenderBackend>`, and backend factories passed to
  `registerBackend()` may be asynchronous (`RenderBackendFactory`).
- `Canvas2DBackend` lives in `rendering/Canvas2DBackend` (still exported from the package root).
- `game.ready()` rejects with the `Error` of the lifecycle stage that failed (it used to resolve); the error is also
  available as `game.lifecycleError`. Asset load failures reject with `Error` objects instead of strings.
- `game.instantiate()` is generic: it accepts `BrioObject3D` prefabs and returns the prefab's concrete type.
- The `"ui"` layers of every composition source are drawn after all world passes, so a game-level HUD stays above the
  active scene (before, scene content covered it).
- New canvases render at `devicePixelRatio` (capped at 2) by default; pass `pixelRatio: 1` for the 0.1 behavior.
  `game.width` / `game.height`, cameras and input keep using logical pixels.
- Snapshots are written in format version 3 (see "Added"); versions 1 and 2 are still read.

### Added

- **Text**: `BrioText` (a `BrioObject2D`) draws text with font, size, weight, style, color, alignment, line height,
  wrapping (`maxWidth`), outline and drop shadow; its `transform.size` is measured from the text, so culling,
  pivots and colliders follow it. Works in world space and on `"ui"` layers, and is covered by checkpoints.
- **Collision events**: `onCollisionEnter` / `onCollisionStay` / `onCollisionExit` on `BrioObject2D` and
  `BrioObject3D`, dispatched once per frame after `update()` with a sort-and-sweep broad phase; listeners receive
  `(other, self)`, may destroy objects, and are inherited by clones made with `game.instantiate()`. New `tag`
  property on 2D and 3D objects to group them.
- **Tile maps**: `BrioTileMap` renders through a `BrioSpriteSheet` `tileset` in cached 16x16-tile chunks (only
  visible chunks are drawn, an edited tile re-rasterizes only its chunk), with `position`, `visible`, `opacity`,
  `fill()`, `worldToTile()` / `getTileAtWorld()`, `BrioTileMap.fromTiled()` (Tiled JSON, orthogonal, CSV data,
  `TILE_MAP_LIMITS`) and `fromCSV()`. `BrioLayer.addTileMap()`, `game.addTileMap()` and `scene.addTileMap()`; maps
  returned by `load()` join the `"default"` layer. `BrioSpriteSheet` is a `PreloadAsset` and
  `assets.getSpriteSheet()` / `game.loadedSpriteSheets` expose it.
- **Input map**: `game.input` (`BrioInputMap`) binds actions to keys, mouse buttons, gamepad buttons and axes, and
  touch, with `isDown` / `isPressed` / `isUp` / `value` / `axis`, runtime `rebind()`, `toJSON()` / `load()` for
  saved settings and `captureNext()` for rebinding screens.
- **Mouse**: Pointer Lock (`requestPointerLock()`, `exitPointerLock()`, `isPointerLocked`, raw movement deltas);
  mouse and touch positions are mapped to logical game pixels (`logicalSize`), whatever the canvas CSS size.
- **Gamepad**: edges latch across several `poll()` calls per frame; `endFrame()`, `isConnected()`, `getAxis()`,
  `getButtonValue()`, `GAMEPAD_BUTTON_NAMES` (and `MOUSE_BUTTON_NAMES`).
- **Screen**: `pixelRatio` / `maxPixelRatio` options and `game.pixelRatio`; `game.resize(width, height)`;
  `game.useFullScreen("resize" | "fit")` (`"fit"` keeps the logical size and scales the canvas to the window,
  letterboxed, rendering at the displayed resolution); `game.canvas`.
- **Assets**: `game.onLoadProgress()` reports every finished asset of a game or scene `preload()`;
  `game.unloadAsset()` frees images, audio buffers and GPU copies (`RenderBackend.releaseMesh` /
  `releaseTexture`, implemented by WebGL2); `game.removeScene()` destroys an inactive scene and unloads the assets
  only it requested (reference counting by owner).
- **3D**: per-object frustum culling with mesh bounding spheres; `renderStats.objects3DDrawn`,
  `objects3DCulled` and `tileChunksDrawn`.
- **Checkpoints**: `createCheckPoint()` / `restoreCheckPoint()` / `restart()` (game and scenes) now also restore
  sprite, flip, hierarchy, tag and collider of 2D objects, `BrioText` content, mesh, material, collider and child parts
  of 3D objects, and tile map tiles (`captureState()` / `restoreState()` on objects, `captureTiles()` /
  `restoreTiles()` on maps).
- **Snapshot format v3**: the header records the stride of every component section, so snapshots stay readable
  when a later version appends fields (missing fields read as `0`). `BrioSerializer.FORMAT_VERSION` and
  `BrioSerializer.inspect()` report the version, layout, counts and strides of a snapshot without restoring it.
- `BrioSprite.sourceRect`; `BrioSpriteSheet.createSprite(name, cellIndex)` and `createCellSprites()`; named regions
  on `BrioAtlas` (`defineRegion`, `getRegion`, `hasRegion`, `regionNames`, `createSprite(region)`).

- `BrioSprite.sourceRect`; `BrioSpriteSheet.createSprite(name, cellIndex)` and `createCellSprites()`; named regions
  on `BrioAtlas` (`defineRegion`, `getRegion`, `hasRegion`, `regionNames`, `createSprite(region)`).
- `Matrix4.perspectiveZO` / `orthographicZO` (`[0, 1]` depth for WebGPU-style backends).
- `BrioRigidBody.applyCollisionResponse(separation)`, which applies `restitution`.
- Optional `RandomSource` argument on `BrioMath.randomRange` / `randomInt` (accepts `game.random`).
- Input controllers: `endFrame()`, `releaseAll()`, `attach()`, `isAttached`; `CameraScreenSpace2D` for
  `BrioCamera2D.worldToScreen` / `screenToWorld`.
- `BrioAudioMixer.resume()` and `isSuspended`; `AsyncDatabaseStorage.isPersistent()` and `persistent`.
- `BrioScene` `layout` constructor argument and `useLayout()`; `game.addScene()` narrows scenes to the game preset.
- `THIRD_PARTY_NOTICES.md` in the npm package, with the three.js and Godot notices; ADR 0007 records the policy for
  adapting third-party code.

### Fixed

- glTF/GLB: each `bufferView` reads the buffer it names (multiple and `data:` buffers); a missing buffer throws
  `ModelLimitError` instead of reading buffer 0.
- OBJ: `usemtl` binds materials to meshes; `BrioMesh.fromOBJ` shares the `OBJLoader` parser and its limits, computes
  flat normals without `vn` and uses 32-bit indices for large meshes.
- `BrioSpriteSheet.createSprite()` draws one cell instead of the whole sheet.
- `BrioCamera2D.worldToScreen` / `screenToWorld` and `BrioMouse.getWorldPosition` account for rotation, zoom, shake,
  `game.scale` and viewport offset; `BrioCamera3D.isSphereInFrustum` tests all six planes.
- Keyboard and mouse taps shorter than one frame report `isPressed` / `isUp`; `BrioKeyboard.globalIsUp()` works;
  calling `useKeyboard()` / `useMouse()` / `useTouch()` twice no longer stacks listeners; window blur releases input.
- `game.pause()` suspends Web Audio and `resume()` resumes it; `game.end()` stops audio, disposes the 3D backend and
  clears meshes, materials and models.
- The game loop no longer allocates per frame for interpolation or keyboard state.
- Circle-rectangle `computeMTV` is exact; spatial grids no longer drop pairs of objects that share a name.
- Snapshots are fully validated before the world is cleared; `toJSON` reports the input version.
- Bound 3D `opacity` / `layer` read the ECS buffer and 3D matrices refresh after direct buffer writes; visibility is
  stored in the ECS and restored by checkpoints.
- Scenes rebind 3D parts on restore, unbind them on destroy, and release the previous object when a name is reused.
- Documentation (ADRs 0001-0005, rendering study, glossary, JSDoc) now matches the implementation.
- `game.useFullScreen()` no longer stacks window listeners when called again, and `game.end()` removes them.
- `BrioCollision.isColliding` no longer allocates for rectangle pairs.
- `BrioCamera2D`s registered in a `BrioScene` use `game.random` for shakes (they used `Math.random()`), so a fixed
  `seed` reproduces them.
- Releasing a letter key also releases its other case (pressing `w`, then Shift, then releasing no longer leaves
  `w` held).

### Changed

- The WebGL2 and Canvas2D backends and the GLB / glTF / OBJ loaders are loaded on demand with `import()`, so bundlers
  split them out: a 2D game no longer bundles them (`BrioGame` still references the 3D object classes; see
  `docs/ROADMAP.md`).
- `game.preload()` accepts an empty asset list.
- `BrioObject3D.clone(source, name?)` deep-clones child parts and renames them after the new name.
- `BrioStorage.local` / `session` store keys as `"brio:<key>"` and `clear()` removes only those keys; old unprefixed
  keys are still read and migrated on write.
- `Vector2.clamp` / `Vector3.clamp` throw when `min > max`.
- `OBJLoader.parse` returns `meshMaterials` and `warnings`; meshes split by `usemtl` are named `"<group>_<material>"`
  and duplicate names get a `_<n>` suffix.
- `GLTFLoader.parse(text, binBuffers)` maps `binBuffers[i]` to `json.buffers[i]`.
- Malformed snapshots throw `Error` before any change instead of `RangeError` after clearing the world.
- `TODO.md` and the architecture documents are in English; added `CONTRIBUTING.md`, issue and pull request templates,
  a release workflow (npm provenance) and a Playwright end-to-end suite in CI.

## [0.1.0] - 2026-10-27

First public release.

### Added

- **Engine core**: `BrioGame` lifecycle (`preload` -> `load` -> `update`), `"2d"`, `"3d"`, and `"hybrid"` presets, a
  Structure-of-Arrays ECS with generational handles and O(1) pooling, and binary snapshots for checkpoints and
  restarts.
- **Scenes**: `BrioScene` with its own `preload()` / `load()` / `restart()`, run on first activation and covered by
  `game.createCheckPoint()`, `restoreCheckPoint()`, and `restart()`.
- **Fixed timestep**: `game.fixedUpdate()` with `fixedTimestep`, `maxFixedSteps`, optional render interpolation
  (`interpolate`, `interpolationAlpha`), and `game.step(dt)` for manual stepping.
- **Determinism**: `BrioRandom` (xoshiro128\*\*) exposed as `game.random`, seeded with the `seed` option and saved in
  checkpoints.
- **2D rendering**: `BrioLayer` compositor (`static` cache, `parallax`, `dynamic` with culling, `ui`), multiple
  `BrioCamera2D` viewports (split-screen, picture-in-picture), sprites, atlases, sprite sheets, and animations.
- **3D rendering**: `WebGL2Backend` (GPU-resident meshes, sRGB textures with mipmaps, per-material programs,
  transparency sorting) with a Canvas2D software rasterizer as fallback; the backend cascade tries the next backend
  when one fails to initialize, and `BrioRenderer.registerBackend()` accepts custom backends.
- **Lights**: `BrioLight` (`directional`, `ambient`, `hemisphere`) per game or scene, uploaded through a uniform
  buffer on WebGL2 and approximated by luminance on Canvas2D.
- **Meshes and models**: procedural `createBox`, `createPlane` (subdividable), `createSphere`, `createCylinder`
  (cones and frustums); GLB, glTF, and OBJ/MTL loaders with textures, alpha modes, node transforms, model-namespaced
  names, and resource limits against hostile files (`configureModelLoaderLimits()`).
- **Cameras**: `BrioCamera3D` (perspective/orthographic) with `screenToRay()` / `ndcToRay()` for picking;
  `BrioCamera2D` with framerate-independent follow, deadzone, bounds, zoom, and shake.
- **Audio**: `BrioAudio` over the Web Audio API with `BrioAudioMixer` buses (master, bgm, sfx), automatic unlock on
  the first user gesture, voice limits, and an `HTMLAudioElement` fallback.
- **Input**: keyboard, mouse (screen and world position, buttons, wheel), touch (multi-touch), and gamepad (deadzone, vibration) controllers.
- **Physics**: 2D collision with minimum translation vector resolution, `BrioRigidBody`, `SpatialHash2D`, and
  `SpatialOctree3D` broad phases.
- **Storage**: `BrioStorage` (memory, session, local, IndexedDB) and `BrioSerializer` binary snapshots.
- **Examples**: a complete 2D game and a 3D scene in `examples/`, with procedural assets only.

### Known issues

See [`docs/ROADMAP.md`](./docs/ROADMAP.md#known-issues).

[Unreleased]: https://github.com/brio-js/brio-js/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/brio-js/brio-js/releases/tag/v0.4.0
[0.3.0]: https://github.com/brio-js/brio-js/releases/tag/v0.3.0
[0.2.0]: https://github.com/brio-js/brio-js/releases/tag/v0.2.0
[0.1.0]: https://github.com/brio-js/brio-js/releases/tag/v0.1.0
