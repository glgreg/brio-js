# BrioJS

BrioJS is an educational and rapid-prototyping 2D and 3D web game engine that bridges the gap between visual block-based tools and professional game engines through a progressive, human-and-AI-friendly domain model.

## Core Lifecycle & World

**Game (`BrioGame`)**:
The central application entrypoint that manages the host container, dimension **Preset** (`"2d"`, `"3d"` or `"hybrid"`) or advanced configuration object, global subsystems, and scene orchestration.
_Avoid_: App, Engine, Context, Stage

**Preset**:
The dimension a game is created for: `"2d"` (the default; no 3D transform buffer, `BrioObject3D` rejected), `"3d"` or `"hybrid"` (both). Presets are the only configuration values with aliases.
_Avoid_: Mode, Profile, Template

**Fixed Step (`fixedUpdate()`, `fixedTimestep`)**:
Simulation run at a constant rate (`1 / 60` by default) a whole number of times per frame, at most `maxFixedSteps`, independent of the display rate; scenes join it with `onFixedUpdate()` and systems with the `"fixed"` phase.
_Avoid_: Physics Tick, Fixed Frame

**Interpolation (`interpolate: true`)**:
Drawing each object between its last two fixed-step states (position, rotation, scale) by the fraction of a step left over, then restoring the simulated values, so motion looks smooth while the simulation stays fixed.
_Avoid_: Extrapolation, Smoothing (for this)

**Timer (`BrioTimer`)**:
The game-time scheduler of a game or scene (`game.timer`, `scene.timer`): delayed, repeating and progress tasks that stop while the game is paused and follow `game.step()`.
_Avoid_: Clock, Scheduler (for the class), setTimeout

**Scene (`BrioScene`)**:
An isolated, self-contained game stage (such as a main menu, playable level, or game-over screen) that owns its lifecycle phases (`preload`, `load`, `update`), active objects, layers, and cameras.
_Avoid_: Level, Screen, Room, World

**Object2D (`BrioObject2D`)**:
A concrete 2D interactive entity within a scene that possesses a 2D spatial transform and optional 2D visual, physical, or behavioral capabilities.
_Avoid_: BrioObject (as an ambiguous alias), Actor2D, Node2D, Sprite (when referring to the entity itself)

**Object3D (`BrioObject3D`)**:
A concrete 3D interactive entity within a scene that possesses a 3D spatial transform and optional mesh, material, lighting, or 3D physical capabilities.
_Avoid_: BrioObject (as an ambiguous alias), Actor3D, Node3D, Model (when referring to the entity itself)

**Prefab**:
A configured object template used to spawn and recycle multiple identical object instances at runtime without manual state reconstruction.
_Avoid_: Prototype, Clone Source, Blueprint

**Transform2D (`BrioTransform2D`)**:
The spatial state of a 2D object, encompassing 2D position, base size, render size, scale, scalar rotation, skew, pivot, flip, visibility, opacity, depth (drawing order inside its layer), and local-to-world parent-child hierarchy.
_Avoid_: Coordinates, Bounds, Placement

**Depth (`transform.depth`)**:
The drawing order of an object inside its layer (higher values draw on top). Called `transform.layer` before v0.2.
_Avoid_: Layer (for this value), Z-Index, ZOrder

**Tag (`object.tag`)**:
A free-form group label on an object (`"enemy"`, `"coin"`) copied to its clones, used to tell objects apart in collision listeners and gameplay code.
_Avoid_: Type, Category, Group (for this label)

**Transform3D (`BrioTransform3D`)**:
The spatial state of a 3D object, encompassing 3D position, scale, quaternion/Euler rotation, visibility, opacity, and local-to-world parent-child hierarchy.
_Avoid_: Coordinates3D, Placement3D

**Hierarchy Pass**:
The loop that computes the world matrix of every 3D transform bound to a storage, parents before children, into `storage.worldMatrix3D`. It runs once per drawn frame, before the 3D passes; between passes, `transform.worldMatrix` stays exact on its own.
_Avoid_: Scene Graph Update, Transform Sync

**Asset Id**:
The small integer that `BrioAssetIdTable.shared` assigns to an asset name (sprite, mesh, material), stored in an entity's `visual` slot and used by the render path to find the asset without a string lookup. `0` means none.
_Avoid_: Asset Handle, Asset Index

**System (`BrioSystem`)**:
Per-frame logic that the game runs in a named phase of every frame (`preFixed`, `fixed`, `update`, `postUpdate`, `preRender`) and in a fixed order; registered with `game.systems.add()`.
_Avoid_: Job, Processor, Behaviour

**Command Buffer (`ECSCommandBuffer`)**:
The queue of structural changes (create, destroy, add and remove components) of an `ECSWorld`, recorded during iteration and applied at once by `playback()`.
_Avoid_: Deferred Queue, Pending Changes

**Snapshot**:
A high-speed binary capture of a scene's complete entity and component state at a specific moment in time, used for instant checkpoints, scene restarts, or translation to persistent storage.
_Avoid_: Cache, Dump, StringifiedState

**Checkpoint**:
An in-memory capture of a game or scene: its **Snapshot** bytes plus what lives outside the ECS (each object's sprite, flip, parent, tag, collider and text, 3D parts, tile map contents, the `game.random` state, positional sounds), restored by `restoreCheckPoint()` and used by `restart()`.
_Avoid_: Save (for the in-memory capture), Savepoint

**Save (`game.saves`)**:
A **Checkpoint** written to storage as a `.briosave` file in a named slot, with the state stores and registered participants, so it can be restored after a page reload. Objects are recorded by name and matched to the live objects of the rebuilt game.
_Avoid_: Savegame, Save state, Persisted checkpoint

**Storage Tier**:
One place `BrioStorage` keeps data: `state` (memory), `session`, `local` (Web Storage), `db` (IndexedDB), `opfs` (origin private file system) or `file` (user-visible files).
_Avoid_: Backend, Store (for the tier itself)

**Storage Namespace (`BrioStorage.namespace(name)`)**:
The storage tiers of one game, isolated from other games on the same origin by key prefix, database name and folder.
_Avoid_: Profile, Bucket

## Rendering, Cameras & Composition

**Text (`BrioText`)**:
A 2D object that draws a string with a font, color, alignment, wrapping, outline and shadow; its size is measured from the text.
_Avoid_: Label, TextSprite, Caption (as class names)

**Shader (`BrioShader`)**:
Custom hooks attached to a material (`surface()` per pixel, `vertex()` per vertex) that change what the built-in pipeline computes; lighting, shadows, fog and tone mapping still apply. Written in one or two Shader Variants.
_Avoid_: Program, Effect (for the asset)

**Shader Variant (`BrioShaderVariant`)**:
The hooks of a `BrioShader` in one language: GLSL for WebGL2 or WGSL for WebGPU. The variants are written separately and never translated into each other.
_Avoid_: Shader Version, Translation (the feature combinations of the built-in shader are not variants in this sense)

**Error Material**:
The solid magenta material the GPU backends draw in place of a built-in shader program that failed to compile or link, so a broken variant is visible instead of missing. A failed `BrioShader` falls back to the built-in shader instead.
_Avoid_: Fallback Shader, Missing Material

**Tone Mapping (`camera.toneMapping`)**:
The curve that maps lit colors, which can exceed 1 in linear light, to displayable colors (`"aces"`, `"agx"`, `"neutral"`, `"reinhard"`), after `exposure`.
_Avoid_: Color Grading, HDR (for the curve itself)

**Pixel Ratio (`game.pixelRatio`)**:
The number of canvas pixels per logical pixel. Game code, cameras and input always use logical pixels; the backing store is scaled by the pixel ratio (device pixel ratio times the fit scale).
_Avoid_: Resolution, DPI, Zoom (for this factor)

**Render Backend (`RenderBackend`)**:
The graphics API implementation that draws the 3D passes and, on the GPU, 2D sprites (`WebGPUBackend`, `WebGL2Backend`, and the `Canvas2DBackend` software fallback), chosen by the backend cascade of `BrioRenderer` and loaded on demand. Other 2D content is drawn on the canvas 2D context, not by a backend.
_Avoid_: Renderer (for the backend), Driver, Storage Backend (a storage tier is not a backend)

**Compositor (`BrioCompositor`)**:
The per-frame stage that draws the game, then the active scene: 2D passes per 2D camera, 3D passes per 3D camera, then every `ui` layer on top.
_Avoid_: Render Loop, Pipeline (for the frame composition)

**Render Submission (`RenderSubmission`)**:
The draws the compositor hands to a backend for one 3D pass (`RenderBackend.submit()`): mesh, material, world matrix, opacity, shadow flags and whether the draw only casts a shadow, in submission order and pooled. The backend turns them into its own Render List.
_Avoid_: Draw List, Command List (for the submission)

**Present (`RenderBackend.present()`)**:
The call that brings every 3D pass ended since the previous one onto the visible canvas, once per compositor source. `WebGL2Backend` copies them in one `drawImage()`; `Canvas2DBackend` draws on the canvas directly and does nothing.
_Avoid_: Flush, Swap (for this call)

**Automatic Instancing (`game.rendering.autoInstancing`)**:
The GPU backend draws a run of consecutive opaque objects that share mesh, material and program (three or more) with one instanced call, the per-object matrices read from an instance buffer, in color passes and in the shadow map. The image is the same with it off; `renderStats.instances3D` and `instancedDraws3D` report what it merged.
_Avoid_: Batching (for this mechanism, which merges draws of one mesh only), GPU Instancing (for the setting)

**Instanced Mesh (`BrioInstancedMesh`)**:
One 3D object that draws a mesh and material many times, each instance with its own transform relative to the object and an optional color tint, in one ECS entity. The GPU backend keeps the instances in a buffer uploaded when they change and draws them with one instanced call; its instances are grouped by position into grid cells, and only the cells in view (or casting a shadow into it) are packed and drawn.
_Avoid_: Instance (for the object itself; an instance is one copy it draws), Static Batch (for a single set)

**Static Batch (`BrioStaticBatch`)**:
Many copies of a template (an object tree, or a mesh and material) placed once and drawn without one object per copy: the template's drawn nodes are grouped into one Instanced Mesh each, children of the batch, so the batch takes one ECS entity per group whatever the number of copies. The copies cannot move one by one, carry bodies or report collisions; the batch as a whole can move, hide or fade.
_Avoid_: Prefab (for the template), Merged Mesh (vertices are not merged; each group stays one instanced draw)

**Grid Culling (instance cells)**:
Frustum culling of an Instanced Mesh by groups of nearby instances: the instances are sorted into cells of a grid over their positions (about 16 per cell, at most 256 cells), each cell is tested against the view and the shadow light's box, and only the chosen cells are packed into the instance buffer, which is uploaded again only when the choice changes. The draw call count does not depend on the number of cells.
_Avoid_: Per-instance culling (cells, not instances, are tested), Occlusion culling (nothing is hidden behind other geometry)

**GPU 2D Renderer (`renderer2D`)**:
The path that draws 2D sprites as instanced quads on a GPU backend instead of one `drawImage()` per sprite: the compositor opens a Sprite Run per camera viewport and the backend blends it over the 2D canvas. Text, tile maps, static layer caches and debug overlays stay on the 2D canvas, in layer order.
_Avoid_: WebGL Mode, Hardware Canvas (for this path)

**Sprite Run (`beginSprites()` / `endSprites()`)**:
Consecutive sprites the GPU 2D Renderer draws inside one canvas rectangle before anything draws on the 2D canvas again; it ends at the end of a camera pass, before a static layer, a tile map or text, and the area its sprites cover is then blended over the 2D canvas in one copy. A frame opens at most `MAX_SPRITE_RUNS_PER_FRAME` (16) runs; the rest of it draws on the 2D canvas.
_Avoid_: Batch (a run holds one batch per image), Flush (for the whole run)

**Render Target (`BrioRenderTarget`)**:
An offscreen surface a 3D pass draws into instead of the canvas (`RenderPassDescriptor.target`): one or more color attachments and an optional depth attachment, allocated by each backend on first use. Its colors are read back as textures with `target.texture(i)`.
_Avoid_: Framebuffer, Offscreen Canvas (for the engine object)

**Render List (`RenderList`)**:
The draws a backend queued for one pass, pooled and split into opaque (sorted by a packed state key, then front-to-back) and transparent (back-to-front). It makes no graphics API call, so every GPU backend shares it.
_Avoid_: Draw Queue, Command Buffer (for the list itself)

**Layer (`BrioLayer`)**:
A discrete rendering plane with a defined update policy (`static`, `parallax`, `dynamic`, or `ui`) and ordering index, used to isolate redraw costs and stack gameplay graphics, dialogue boxes, and HUD overlays.
_Avoid_: Z-Index, Depth, Priority

**Light (`BrioLight`)**:
A light of a scene's 3D passes: `"ambient"`, `"hemisphere"`, `"directional"` (optionally casting shadows), `"point"` or `"spot"`. Without lights, a default rig is used.
_Avoid_: Lamp, LightSource

**Viewport**:
A normalized rectangular region of the screen assigned to a camera, enabling full-screen views, minimaps, or local multiplayer split-screen layouts.
_Avoid_: ScreenSplit, Window, SubCanvas

**Camera2D (`BrioCamera2D`)**:
An orthographic 2D observer that defines which portion of a 2D scene is visible within a target viewport, supporting target following, deadzones, zoom, rotation, boundary confinement, and screen shake.
_Avoid_: View2D, Eye2D

**Camera3D (`BrioCamera3D`)**:
A perspective or orthographic 3D observer that projects a 3D scene onto a target viewport using field-of-view, near/far clipping planes, and spatial orientation.
_Avoid_: View3D, Eye3D

## Visual Assets (2D & 3D)

**Texture (`BrioTexture`)**:
A raw, decoded visual image resource loaded from a single source URI and shared across any number of 2D sprites or 3D materials without memory duplication.
_Avoid_: Image, Bitmap, RawSprite

**Atlas (`BrioAtlas`)**:
A single atlas image (name, pixel size, source URI) decoded into an `ImageBitmap` by `mount()`, intended to hold named, arbitrary rectangular sub-regions over that image and act as a factory for individual sprites or animation sequences.
_Current state_: named regions are defined with `defineRegion()` (or the `regions` constructor option) and turned into sprites with `createSprite(region)`; the image is shared through `TextureRegistry`.
_Avoid_: SpriteAtlas, BrioSpriteAtlas, TextureMap, Pack

**SpriteSheet (`BrioSpriteSheet`)**:
A specialized atlas organized as a uniform grid of rows and columns of equal-sized cells over a texture, acting as a factory for sprites and frame animations.
_Avoid_: TileSet (when used for character animations), Strip

**Sprite (`BrioSprite`)**:
A 2D visual unit ready to be attached to a `BrioObject2D`, referencing either a full texture or a specific region within an atlas or spritesheet.
_Current state_: a `BrioSprite` loads its own image from a source URI and draws the region in its optional `sourceRect` (set by `BrioSpriteSheet.createSprite` and `BrioAtlas.createSprite`), or the whole image without one.
_Avoid_: Graphic, ImageElement, Frame

**Animation (`BrioAnimation`)**:
A sprite clip: a time-based sequence of sprite frames with a frame rate, looping and ping-pong settings.
_Avoid_: Render, Draw, Loop

**Sprite Animator (`BrioSpriteAnimator`)**:
The per-object playback of a sprite clip (current frame, speed, pause), so several objects can play one clip independently; a `BrioSystem` in the `update` phase.
_Avoid_: Animation Controller, Animation State

**Tween (`BrioTween`)**:
A timed change of numeric properties from their current values to target values along an easing curve, driven by a `BrioTimer` and chainable in steps.
_Avoid_: Transition, Lerp Animation

**Easing (`BrioEasing`)**:
A curve that maps normalized time to progress, such as `cubicOut` or `bounceIn`, used by tweens.
_Avoid_: Interpolator, Timing Function

**TileMap (`BrioTileMap`)**:
A grid-based 2D spatial map composed of reusable visual cells from a spritesheet (its **tileset**) and automatically merged static collision boundaries. It is drawn by the layer that holds it in cached **chunks** of tiles; maps can be imported from Tiled JSON.
_Avoid_: BackgroundSprite, GridMap, Level (for the map itself)

**Mesh (`BrioMesh`)**:
A 3D geometric surface composed of vertices, normals, UV coordinates, and indices ready to be rendered on a `BrioObject3D`.
_Avoid_: Geometry, Shape3D

**Material (`BrioMaterial`)**:
The surface appearance definition of a 3D mesh, specifying color, textures, shading mode, and opacity.
_Avoid_: Skin, ShaderConfig

**Model (`BrioModel`)**:
A loaded 3D file (glTF 2.0, GLB, OBJ) whose meshes and materials are registered under `"<model>/<name>"` and turned into objects with `instantiate()`.
_Avoid_: Scene (for the file), Asset Pack, Prefab (for the loaded file)

**Model Extension (`BrioModel.registerExtension`)**:
A handler that rewrites a glTF document using an extension (a compressed buffer, a compressed mesh) into core glTF before the loader reads it. `KHR_mesh_quantization` is built in; decoders are plugins.
_Avoid_: Loader Plugin, Codec (for the handler)

## Physics & Collision

**Collider**:
A spatial volume (2D rectangle, square, circle, or 3D box, sphere) attached to an object for intersection testing and physical resolution.
_Avoid_: Mask, Hitbox, BoundingBox

**Solid**:
A collider mode that enforces physical obstruction by calculating the minimum translation vector and resolving penetration between colliding objects.
_Avoid_: Blocker, HardCollider, Wall

**Trigger**:
A collider mode (`colliderType: "trigger"`) that detects spatial overlap without obstructing physical movement.
Overlaps raise collision events like solid colliders do; a trigger makes `BrioCollision.resolveCollision` skip displacement.
_Avoid_: Intangible, Sensor, Ghost, PassThrough

**Collision Event**:
A notification dispatched by the engine once per frame, after `update()`, when two registered colliders start (`enter`), keep (`stay`) or stop (`exit`) overlapping; registered with `onCollisionEnter` / `onCollisionStay` / `onCollisionExit`. Events report contacts; they do not resolve them.
_Avoid_: Hit, Callback (as the concept), OnTrigger

**RigidBody (`BrioRigidBody`)**:
An optional physical simulation profile attached to an object as `object.body` that governs velocity, acceleration, gravity, mass, friction, and restitution. The game steps attached bodies in the fixed phase (the physics step) and keeps their values in the object's ECS `rigidBody` slot.
_Avoid_: PhysicsBody, Mover

**Physics Step**:
The pass the game runs once per fixed step, after the game's own fixed code, while any rigid body is registered: it integrates every dynamic body and separates it from the solid colliders it overlaps. It is not a contact solver.
_Avoid_: Physics tick, Simulation loop, Solver

**Collision Group (`collision.groups`)**:
Bit flags on a collider (`1` when omitted) naming the groups it belongs to. A query reports a collider only when it shares a bit with the query's `groups` option (all bits by default).
_Avoid_: Layer (reserved for render layers), Category, Mask (as the collider's own field)

**Query**:
A question asked of the colliders at one instant through `game.physics` (raycast, overlap test, shape cast) or `game.pick`, answered without moving anything; results go into reused or caller-provided records.
_Avoid_: Trace, Probe, Physics test

**Character Body (`BrioCharacterBody2D`, `BrioCharacterBody3D`)**:
A kinematic controller for a player or creature: the game sets its `velocity` and calls `moveAndSlide(dt)`, and the body moves the object along it through shape casts, sliding along what it touches and reporting floors, walls and ceilings. It is not simulated by the physics step.
_Avoid_: Kinematic body, Player controller, Rigid body (a `BrioRigidBody` is simulated)

**Camera Controls (`BrioOrbitControls`, `BrioFirstPersonControls`, `BrioThirdPersonControls`)**:
Objects that turn and place a `BrioCamera3D` from the mouse each frame (`controls.update(dt)`): around a point (orbit), from a character's eyes (first person) or on an arm behind it (third person).
_Avoid_: Camera rig, Camera controller (a controller moves characters), Camera manager

**One-Way Platform (`collision.oneWay`)**:
A 2D solid collider that blocks a character body only when it comes down onto its top; the character passes through it from below and from the sides.
_Avoid_: Jump-through platform, Semi-solid

## Audio

**Bus**:
A named mixing stage of `BrioAudioMixer` (`master`, `bgm`, `sfx`, and those added with `addBus`) with its own volume and mute; every audio feeds one bus, and each bus feeds its parent up to `master`.
_Avoid_: Channel, Track

**Audio Emitter (`BrioAudioEmitter`)**:
One playing positional sound, at a fixed world point (`game.audio.playAt`) or following an object (`game.audio.playOn`), whose panning and gain follow its distance and direction from the **Audio Listener**. Directional emitters shape the sound with cones around their forward axis.
_Avoid_: Sound Source, Speaker, 3D Sound

**Ducking**:
Lowering one bus while another plays, such as music under dialogue or effects (`BrioAudioMixer.duck`). The gain ramps down over the attack when the first voice of the trigger bus starts and back up over the release after its last voice.

**Voice Budget**:
The most sounds that play through a source node at once (`BrioAudioMixer.voiceBudget`, 32 by default). Over it, the sounds of lowest priority and then lowest audibility become **Virtual Voices**.
_Avoid_: Channel Limit, Polyphony

**Virtual Voice**:
A playing sound over the **Voice Budget**: it keeps its place in time without a source node and plays again from there when it ranks within the budget.
_Avoid_: Muted Voice, Paused Voice

**Music Player (`game.music`)**:
Plays one music track at a time, crossfading between tracks and looping a region after an optional intro.
_Avoid_: Jukebox, Soundtrack Manager

**Audio Listener**:
The pose (position, forward, up) positional sound is heard from: a camera by default (`game.audio.listener`), or a pose set by code such as an XR head.
_Avoid_: Ear, Microphone

## Interface

**State Store (`BrioStateStore`)**:
Named values the game publishes for its interface (`game.state.define(name, { defaults })`), read with `get` and as immutable snapshots (`getSnapshot`), with listeners called at most once per frame after `update()`. A store can persist in a storage tier.
_Avoid_: Model, Reactive State, Observable

**Request**:
A named, plain-data message from the interface to the game (`game.ui.send(name, payload)`), handled by the game's `game.ui.onRequest` handler at the start of the next frame. Gameplay input is an **Action**, not a request.
_Avoid_: Command, UI Event, Action (for this)

**DOM Root (`BrioDOMRoot`)**:
An HTML element over the canvas (`game.ui.mount(name)`) where the interface is built with markup or a framework, sized so that one CSS pixel is one logical game pixel; it talks to the game only through state stores, requests and notices.
_Avoid_: Overlay, HTML Layer, UI Layer (a **Layer** is a canvas rendering plane)

**Dialogue Runner (`BrioDialogue`)**:
Runs a dialogue script given as plain data (nodes of lines, then choices, with conditions over flags) and reports lines and choices as events, with no rendering of its own. Its position is plain data, so it is saved and replayed.
_Avoid_: Dialogue System, Conversation Manager

**Text Reveal (`BrioTextReveal`)**:
Shows a line character by character over game time, pausing after punctuation and where the markup says, and can skip to the end.
_Avoid_: Typewriter (in code), Text Animation

**Notice**:
A named, plain-data, transient message from the game to the interface (`game.ui.notify(name, payload)`), delivered after `update()` to `game.ui.onNotice` listeners; for things that are not state, such as a toast.
_Avoid_: Event, Signal, Broadcast

## Input

**Action**:
A named gameplay intent (`"jump"`, `"left"`) bound to one or more inputs (keys, mouse buttons, gamepad buttons or axes, touch) in the **Input Map** (`game.input`, `BrioInputMap`). Gameplay code queries actions instead of devices, so controls can be rebound and saved.
_Avoid_: Command, Control, Keybind (for the action itself)

**Input Injection**:
Applying an input event (`game.input.inject(event)`, a `BrioInputEvent`) through the same path a DOM event takes, without the device: for tests, bots and replays.
_Avoid_: Fake Input, Simulated Event

**Virtual Control (`BrioVirtualStick`, `BrioVirtualButton`)**:
An on-screen stick or button in a **DOM Root** that reports a named control of `game.input.virtual`, bound to actions with `{ device: "virtual", control }` like a key or a gamepad button.
_Avoid_: Virtual Joystick, Touch Button, On-Screen Gamepad

**Input Recording (`BrioInputRecording`)**:
The time of each frame and the input events applied before it, captured by `game.input.record()` and fed back by `replay()`; with the same seed and starting state, a replay reproduces the run.
_Avoid_: Demo, Macro, Input Log

## Debugging

**Profiler (`game.debugging.profile`)**:
The per-frame timing of the parts of a step (fixed, update, collisions, render, the whole frame), of each system and, where the browser allows it, of the GPU, smoothed over frames. It runs only while the **Stats Overlay** is on.
_Avoid_: Tracer, Benchmark (for the in-game timing)

**Stats Overlay (`game.debugging.stats`)**:
The panel drawn over the canvas with the **Profiler** times, draw counts and the slowest systems.
_Avoid_: HUD, Performance Monitor

**Frame Capture (`game.captureFrame()`)**:
The canvas encoded as an image (PNG by default) as the last step drew it, with every backend; DOM roots are not part of it.
_Avoid_: Screenshot (for the engine call; screenshots of the page include DOM roots)

## Virtual Reality (`@brio-js/xr`)

**Frame Driver (`game.frameDriver`, `BrioFrameDriver`)**:
The scheduler of the game loop: `requestAnimationFrame` by default, the XR session's frame callback while presenting.
_Avoid_: Ticker, Clock

**Camera View (`camera.views`, `BrioCameraView`)**:
A view matrix, a projection matrix and a viewport supplied from outside a `BrioCamera3D` (one per eye in XR); the camera renders one pass per view.
_Avoid_: Eye Camera, Sub-camera

**Presentation Target (`setPresentationTarget()`)**:
An external framebuffer the WebGL2 backend draws into instead of its own canvas, such as the XR layer's.
_Avoid_: Render Target, Output Surface

**XR Session (`BrioXR`, `enterVR()`)**:
The time the game is shown in a headset through WebXR (`immersive-vr`), started from a user gesture and ended by `exit()` or by the browser.
_Avoid_: VR Mode

**Reference Space**:
The tracking space the runtime reports poses in: `local-floor` (y = 0 is the floor) or, as a fallback, `local` (origin at the starting head position).
_Avoid_: Tracking Origin

**Origin (`xr.origin`)**:
Where the tracking space sits in the game world (position and yaw); games move the player by moving the origin, while the head moves freely around it.
_Avoid_: Rig, Player Root

**World Scale (`worldScale`)**:
How many world units one real meter covers; 2 makes the player twice as large.
_Avoid_: Player Scale
