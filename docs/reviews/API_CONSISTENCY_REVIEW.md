# Public API Consistency Review

Date: 2026-12-10. Scope: everything exported from `src/index.ts` (named exports, type exports and the default
`Brio` object), checked against `GLOSSARY.md`, ADR 0004 (one name per concept), ADR 0008 (interface contract),
`.keystone/standards.md` and the "Before 1.0" public surface review in `docs/ROADMAP.md`. This review is input for
that pre-1.0 review: it lists inconsistencies, proposes a standard for each, and says whether adopting it breaks
existing code.

Method: TypeDoc was run on `src/index.ts` with `--validation.notExported` (with and without `--excludeInternal`) to
find types that public signatures use but the package does not export, and its JSON model was used to list every
public member, boolean, `@internal` symbol and listener method. Every item below was then checked in the source.
File and line references are for the branch this review was committed on.

**Breaking?** column: *no* means the fix is additive (a new name next to a `@deprecated` old one, a new export, or a
doc change); *yes* means existing code or types would stop compiling or change behavior. **Unreleased** marks API
that is listed under `[Unreleased]` in `CHANGELOG.md` and was never published: it can still be renamed outright,
without a deprecation period, before the next release.

## 1. Fixed on this branch

| Change | Where | Breaking? |
| --- | --- | --- |
| `BrioDialogue.on()` took a listener typed with the module-private alias `Listener<K>`, which consumers could not name (TypeDoc: "referenced but not included"). Exported as `BrioDialogueListener<K>`. | `src/ui/BrioDialogue.ts:164`, `src/index.ts` | no |
| The `BrioTextReveal` class example called `input.onPressed()`, which does not exist; replaced with polling `game.input.isPressed()` in `update()`. | `src/ui/BrioTextReveal.ts:47` | no |
| `BrioKeyboard`, `BrioMouse` and `BrioTouch` paired `attach()` / `isAttached` with `removeListener()`, which reads like removing one event listener. Added `detach()`; `removeListener()` is a `@deprecated` alias. | `src/input/BrioKeyboard.ts`, `BrioMouse.ts`, `BrioTouch.ts` | no |
| `BrioCamera2D` was the only class abbreviating its position (`pos`, `renderPos`) while `BrioCamera3D.position`, `transform.position`, `light.position` and `mouse.position` spell it out. Added `position` and `renderPosition`; the old names are `@deprecated` aliases. | `src/cameras/BrioCamera2D.ts:131-187` | no |
| `import * as Math from "./math/BrioMath"` exposes the module's own `BrioMath` object and default export as `BrioMath.BrioMath` and `BrioMath.default`, two duplicate paths to the same helpers. Both marked `@deprecated`. | `src/math/BrioMath.ts:230`, `:249` | no |
| `BrioLight.version` was the only public accessor without TSDoc. Documented as a change counter, like `BrioTileMap.version` and `BrioShader.version`. | `src/objects/BrioLight.ts` | no |

Follow-ups for files this branch did not touch: `BrioGame.end()` still calls the deprecated `removeListener()`
(`src/game/BrioGame.ts:3125-3127`) and the `game.translate()` example uses `camera.pos`
(`src/game/BrioGame.ts:3396`); both should switch to the new names.

## 1a. Decided and applied on 2026-12-15

The maintainer decided these items; the branch `refactor/api-consistency` applies them.

| Item | Outcome |
| --- | --- |
| N1 | `createCheckpoint` / `restoreCheckpoint` on `BrioGame`; the `CheckPoint` spelling stays as `@deprecated` aliases until 1.0. |
| N9 | `BrioTextReveal.isFinished` (renamed, unreleased). |
| N11 | `BrioVirtualStickOptions.deadzone` (renamed, unreleased). |
| N13 | Kept as two ideas: `maxVoices` is a per-sound cap, the voice budget is mixer-wide (glossary term); the TSDoc says so. |
| U1 | `saveDelay` is in seconds (unreleased). The released millisecond APIs stay; `timedAnimation` / `wait` are deprecated. |
| U2 | **Not applied.** The cone angles keep the Web Audio `PannerNode` convention (full angles in degrees), because users who know that API expect it. Rule: follow an established platform API or engine convention, and convert inside the engine when needed, unless that convention is itself the odd one out among engines. |
| L3 | The typed events of `BrioDialogue` stay, as an exception recorded in ADR 0008: the game owns the runner and the events drive game code; interfaces use the published store and requests. |
| E1 | `BrioModelLimitError`; `ModelLimitError` is a `@deprecated` alias of the same class. |
| X2 | Prefix rule written into `.keystone/standards.md`. |
| X3 | The default object reaches every value export, keyed without the prefix, and is `@deprecated` (removed in 1.0); `tests/base/DefaultExport.test.ts` keeps it in step. |
| X6 | `typedoc.json` excludes internals and names `VisualSlotOwner` and `TransformNode3D` as intentionally not exported; TypeDoc runs without warnings. |
| X7 | `BrioVirtualControl` exported as a type. |

## 2. Naming

| # | Inconsistency | Where | Proposed standard | Breaking? |
| --- | --- | --- | --- | --- |
| N1 | `BrioGame.createCheckPoint()` / `restoreCheckPoint()` vs `BrioScene.createCheckpoint()` / `restoreCheckpoint()`; the glossary and stones write "checkpoint" as one word. | `src/game/BrioGame.ts:3018`, `:3032`; `src/core/BrioScene.ts:723`, `:745` | `createCheckpoint` / `restoreCheckpoint` on both; keep the `CheckPoint` spelling as `@deprecated` aliases on `BrioGame`. | no (with aliases) |
| N2 | `BrioObject2D.addCollisionMask()` uses "Mask", which `GLOSSARY.md` (Collider: *Avoid: Mask, Hitbox*) rules out; the 3D method is `addCollider3D()`. The two also differ in behavior: the 2D one is a no-op when a collider exists, the 3D one replaces it (`src/objects/.stone.objects.md:64`), and their second parameter is `collisionType` vs `colliderType`. | `src/objects/BrioObject2D.ts:318`; `src/objects/BrioObject3D.ts:311` | One `addCollider()` per class, same parameter name (`colliderType`) and the same replace-or-keep rule; old names `@deprecated`. Needs a decision on the rule first. | no (with aliases); yes if behavior is unified |
| N3 | Three ways to give a 2D object a collider: `object.addCollisionMask(shape, type, px, py, sw, sh)` (positional, keeps an existing one), `BrioCollision.addSquare/addRectangle/addCircle({ ... })` (options object, overwrites), and assigning `object.collision`. `BrioCollision` is a math helper, yet its `add*` methods mutate objects. | `src/math/BrioCollision.ts:430`, `:459`, `:485` | Keep the object method (N2) as the one documented path; mark the `BrioCollision.add*` helpers `@deprecated` or document them as shorthands. | no |
| N4 | Collider offsets are `pos` (`CollisionType.pos`, `Collision3DType.pos`, `SquareCollisionType.pos`...), the last `pos` in the public API after the camera fix. | `src/objects/BrioObject2D.ts:22-40`; `src/math/BrioCollision.ts` | `offset` (it is relative to the transform). Renaming a field of an object-literal type is breaking for readers and writers; plan for 1.0. | yes |
| N5 | Release edge: keyboard, mouse, gamepad, virtual input and `BrioInputMap` call it `isUp(x)` ("true only on the frame when `key` was released"), which reads like the state "not held"; `BrioTouch` calls the same edge `isReleased` and the held state `isTouching` (others: `isDown`). Touch also exposes them as accessors, the others as methods. | `src/input/BrioKeyboard.ts:511`, `BrioMouse.ts:379`, `BrioGamepad.ts:367`, `BrioVirtualInput.ts:90`, `BrioInputMap.ts:860`; `src/input/BrioTouch.ts:179-203` | `isDown` (state), `isPressed` (down edge), `isReleased` (up edge) everywhere; `isUp` kept as a `@deprecated` alias. | no (with aliases) |
| N6 | Disposal verbs: `game.end()`, `scene.destroy()`, `game.destroy(object)` (an entity, not the game), `dispose()` on `BrioAudio`, `BrioTexture`, `BrioDialogue` and the backends, `remove()` on `BrioDOMRoot` and the virtual controls, `stop()` and `dispose()` both on `BrioDialogue`. | `src/game/BrioGame.ts:3109`, `:3372`; `src/core/BrioScene.ts:824`; `src/assets/BrioAudio.ts:814`; `src/assets/BrioTexture.ts:126`; `src/ui/BrioDialogue.ts:372-377`; `src/ui/BrioDOMRoot.ts:151`; `src/ui/BrioVirtualControls.ts:123` | `dispose()` releases what an object owns; `destroy(object)` is the entity lifecycle; `remove()` takes something out of its container. `scene.destroy()` and `game.end()` are the odd ones; decide whether they become `dispose()`. | no (with aliases) |
| N7 | `BrioGame.gameObjects` / `gameObjects3D` vs `BrioScene.objects2D` / `objects3D`; `game.loadedGameSprites` vs `loadedSpriteSheets`, `loadedModels`... ("Game" is redundant on a `BrioGame` member). | `src/game/BrioGame.ts:1090`, `:1102`, `:951`; `src/core/BrioScene.ts:210-215` | `objects2D`, `objects3D`, `loadedSprites`; old names `@deprecated`. | no (with aliases) |
| N8 | `game.addObject()` / `game.addCamera()` take either dimension, the scene splits them into `addObject2D` / `addObject3D` / `addCamera2D` / `addCamera3D`. | `src/game/BrioGame.ts:2525`, `:2592`; `src/core/BrioScene.ts:539-619` | Pick one style for both; the overloaded one matches how `removeObject` works on both classes. | no (with aliases) |
| N9 | Boolean state not phrased as `is*`: `BrioTextReveal.done` while `BrioTween` has `isFinished` and `isPlaying`. | `src/ui/BrioTextReveal.ts:105`; `src/animation/BrioTween.ts:71` | `isFinished`. **Unreleased**: rename directly. | no |
| N10 | `BrioTransform2D.visibility` (boolean) vs `visible` on `BrioLayer`, `BrioDOMRoot`, the virtual controls and tile maps. | `src/objects/BrioTransform2D.ts:528` (and `BrioTransform3D`) | `visible`; `visibility` `@deprecated`. | no (with aliases) |
| N11 | Casing of one word: `BrioVirtualStickOptions.deadZone` vs `BrioGamepad.deadzone` and the `deadzone` parameter of `BrioCamera2D.follow()`. | `src/ui/BrioVirtualControls.ts:28`; `src/input/BrioGamepad.ts:148`; `src/cameras/BrioCamera2D.ts:243` | `deadzone`. **Unreleased**: rename directly. | no |
| N12 | `BrioAudioMixer.mute(bus, muted)` takes a boolean (so `mute(bus, false)` unmutes) next to `isMuted`, `getVolume` and `setVolume`; `busInput()` and `effectiveVolume()` are getters without a verb. | `src/audio/BrioAudioMixer.ts:220`, `:300`, `:321` | `setMuted(bus, muted)`, `getEffectiveVolume(bus)`; `mute` kept for the common call. | no (with aliases) |
| N13 | Voice limits: `BrioAudioOptions.maxVoices` (per audio) and `BrioAudioMixer.voiceBudget` (global) name the same idea differently. | `src/assets/BrioAudio.ts:39`; `src/audio/BrioAudioMixer.ts:403` | Acceptable if documented as "per-sound cap" vs "budget"; otherwise `maxVoices` on both. `voiceBudget` is **Unreleased**. | no |
| N14 | `Vector2.distanceTo(a, b)` / `Vector3.distanceTo(a, b)` next to `distanceSquared(a, b)`, `length` and `lengthSquared`; "To" reads like a method on a receiver. | `src/math/vec2.ts:451`, `:466`; `src/math/vec3.ts:556`, `:571` | `distance`; `distanceTo` `@deprecated`. | no (with aliases) |
| N15 | Random helpers: `BrioMath.randomRange` / `randomInt` vs `BrioRandom.float` / `int`. | `src/math/BrioMath.ts:197`, `:217`; `src/math/BrioRandom.ts:130`, `:140` | Document the mapping, or add `randomFloat` as the twin of `randomInt`. | no |
| N16 | Atomic vectors differ: `BrioVec2` has `setSilent` but no `copyTo`, `BrioVec3` has `copyTo` but no `setSilent`. The `*Self` helpers name their parameters `(self, v)` in `vec2` and `(out, a)` in `vec3`. | `src/math/vec2.ts:45`, `:551`; `src/math/vec3.ts:50`, `:629` | Same member set and parameter names on both. | no |
| N17 | Static `getEmptyInstance()` on `BrioObject2D`, `BrioObject3D`, `BrioCamera2D` and `BrioAudio`: a shared placeholder whose purpose is not in the glossary; and `BrioObject2D.clone()` is a static that duplicates `game.instantiate()`. | `src/objects/BrioObject2D.ts:344`, `:363`; `src/objects/BrioObject3D.ts:339`, `:504`; `src/cameras/BrioCamera2D.ts:536`; `src/assets/BrioAudio.ts:1106` | Mark `@internal` if only the engine needs them, or document the null-object pattern in the glossary. | no |
| N18 | The architecture document names the math helpers `vec2`, `vec3`, `mat4`, `quat`; the package exports them as `Vector2`, `Vector3`, `Matrix4`, `Quaternion`. | `.keystone/architecture.md:9`; `src/math/index.ts` | Update the document to the exported names. | no |

## 3. Units

| # | Inconsistency | Where | Proposed standard | Breaking? |
| --- | --- | --- | --- | --- |
| U1 | Time is in seconds almost everywhere (`dt`, `BrioTimer`, tweens, `camera.shake`, music `fade`, ducking `attack`/`release`, text reveal speed). Milliseconds remain in `BrioGamepad.vibrate(durationMs, ...)`, `BrioAudio.playMany(iterations, delay)`, `BrioStateStoreOptions.saveDelay` and `BrioUtils.timedAnimation` / `wait`. | `src/input/BrioGamepad.ts:455`; `src/assets/BrioAudio.ts:636-650`; `src/ui/BrioStateStore.ts:35`; `src/tools/BrioUtils.ts:21`, `:59` | Seconds for every public time value; milliseconds only for profiler readings. `saveDelay` is **Unreleased** (switch now); the others need a new parameter name or option to change without breaking. | yes for the released ones |
| U2 | Angles are radians everywhere (transforms, cameras, lights, `Quaternion`) except `BrioSpatialSoundOptions.coneInnerAngle` / `coneOuterAngle`, which are full angles in degrees (mirroring the Web Audio `PannerNode`), while a spot light's `angle` is a half-angle in radians. | `src/audio/BrioSpatialAudio.ts:60-68`; `src/objects/BrioLight.ts:57` | Radians; say "half-angle" or "full angle" in the name or TSDoc. **Unreleased**: change now. | no (unreleased) |

## 4. Parameters: options objects vs positional

| # | Inconsistency | Where | Proposed standard | Breaking? |
| --- | --- | --- | --- | --- |
| P1 | `BrioCamera3D(name, options)` vs `BrioCamera2D(name, position, size, viewport)`. | `src/cameras/BrioCamera3D.ts:157`; `src/cameras/BrioCamera2D.ts:114` | `(name, options)` for every constructor with more than one optional setting (as `BrioLight`, `BrioAudio`, `BrioText` already do); accept both shapes during deprecation. | no (overload) |
| P2 | `CameraBounds2D` is exported but no public signature uses it: `setBounds()` takes four numbers and there is no `bounds` getter. | `src/cameras/BrioCamera2D.ts:12`, `:265` | Add a `bounds` accessor or a `setBounds(bounds)` overload, or stop exporting the type. | no |
| P3 | `BrioObject2D.addCollisionMask(shape, type, px, py, sw, sh)` takes six positional values; `addCollider3D` takes vectors; `BrioCollision.add*` take an options object. | see N2, N3 | Options object, as `BrioCollision.add*` already does. | no (with N2) |
| P4 | `BrioMusicPlayer.play(audio, { fade })` but `stop(fade)`. | `src/audio/BrioMusicPlayer.ts:101`, `:151` | `stop({ fade })` (accept a number too). | no (overload) |
| P5 | Options-type suffixes vary: `*Options` (most), `*Config` (`BrioGameConfig`, `PlayTogetherConfig`), `*Properties` (`SpriteProperties`, the five `Debug*Properties`), `*Param` (`AssetLoaderParam`, `UpdaterObjectParam`); parameters named `configurationObject` in `BrioAudio.playTogether` and `BrioCollision.add*`. | `src/index.ts:86-308` | `*Options` for option bags, `options` as the parameter name; old type names as deprecated type aliases. | no (type aliases) |
| P6 | The suffix `Type` names both object shapes (`CollisionType`, `Collision3DType`, `RectangleCollisionType`, `SpriteType`) and string unions (`CollisionColliderType`, `CollisionShapeType`, `RenderBackendType`, `HostPlatformType`); `IterationTypes` is plural for a single value. | `src/objects/BrioObject2D.ts`, `src/math/BrioCollision.ts`, `src/assets/BrioAudio.ts:16` | `Type` only for unions; object shapes take a noun (`Collider2D`, `ColliderOptions`). | no (type aliases) |

## 5. Listeners and callbacks

| # | Inconsistency | Where | Proposed standard | Breaking? |
| --- | --- | --- | --- | --- |
| L1 | `on*` methods return different things: an unsubscribe function (`game.onError`, `game.onLoadProgress`, `onCollision*`, `scene.onDestroy`, `ui.onRequest`, `ui.onNotice`, `dialogue.on`), `this` for chaining with no way to remove (`scene.onUpdate`, `scene.onFixedUpdate`, `tween.onComplete`), or nothing because `onComplete` is an assignable property (`BrioSpriteAnimator`). | `src/core/BrioScene.ts:656`, `:675`, `:814`; `src/animation/BrioTween.ts:159`; `src/animation/BrioSpriteAnimator.ts:42`; `src/game/BrioGame.ts:1855`, `:2636` | `onX(listener)` returns an unsubscribe function; chaining builders (`BrioTween`) may keep returning `this` but should then not use the `on` prefix (`then()`/`finally()`), or document the exception. | yes for the chaining ones |
| L2 | Lifecycle registration: `game.preload(cb)`, `game.load(cb)`, `game.update(cb)`, `game.fixedUpdate(cb)` vs `scene.preload(cb)`, `scene.load(cb)`, `scene.onUpdate(cb)`, `scene.onFixedUpdate(cb)`. | `src/game/BrioGame.ts:1426-1796`; `src/core/BrioScene.ts:240-675` | One spelling on both classes; `GAME_LIFECYCLE_PLAN.md` owns this, so it should be settled there. | no (with aliases) |
| L3 | `BrioDialogue.on(event, listener)` is a general event emitter on an engine object; ADR 0008 says "There is no general event emitter on engine objects for interfaces to subscribe to". The dialogue also publishes its state through a store, so the emitter may be redundant. | `src/ui/BrioDialogue.ts:281`; `docs/adr/0008-two-tier-interface-and-react-package.md` | Confirm the exception in the ADR or the dialogue stone, or replace `on()` with store fields and notices. **Unreleased**. | no (unreleased) |
| L4 | Input controllers subscribe with `useKeyboard()` / `useMouse()` on the game but `attach()` / `detach()` on the controller; `BrioAudioMixer.enableAutoUnlock()` is a third verb for the same kind of thing. | `src/game/BrioGame.ts:3474-3522`; `src/audio/BrioAudioMixer.ts:598` | Document the pairs; no rename needed. | no |

## 6. Errors

| # | Inconsistency | Where | Proposed standard | Breaking? |
| --- | --- | --- | --- | --- |
| E1 | Error classes: `ModelLimitError` has no `Brio` prefix, `BrioStorageQuotaError` has one. | `src/assets/loaders/limits.ts:21`; `src/storage/BrioStorageErrors.ts:45` | `Brio*Error`; export `BrioModelLimitError` and keep `ModelLimitError` as a deprecated alias of the same class (so `instanceof` keeps working). | no |
| E2 | Message formats vary: `"Class.method: ..."` (`BrioInputMap.load:`, `BrioAudioMixer.addBus:`, `BrioUI.mount:`), `"Class: ..."` (`BrioDialogue:`, `BrioTween:`), `"Class 'name': ..."` (`BrioStateStore`, `BrioAtlas`, `BrioTileMap`), domain prefixes (`"Tiled map:"`, `"Tile map CSV:"`, `"Invalid BrioSnapshot:"`), no prefix at all (`"clamp.min was set to higher than clamp.max"`, `"voiceBudget must be at least 1"`, the binding errors of `BrioInputMap`, `"storage refused the write"`), and a typo (`"playInSequence method shoud receive ..."`). Some end with a period, some do not. | `src/math/BrioMath.ts:43`; `src/math/vec2.ts:432`; `src/audio/BrioAudioMixer.ts:409`; `src/input/BrioInputMap.ts:295-370`; `src/ui/BrioStateStore.ts:416`; `src/assets/BrioAudio.ts:1089` | `"<Class>.<method>: <what is wrong> (<got>)"`, sentence without a final period; tests that match messages would need updating. | no for the API, yes for code that matches message text |
| E3 | The three clamp helpers throw a generic message naming `clamp.min`, which does not say which function threw. | `src/math/BrioMath.ts:43`; `src/math/vec2.ts:432`; `src/math/vec3.ts:467` | Covered by E2. | no |

## 7. Exports

| # | Inconsistency | Where | Proposed standard | Breaking? |
| --- | --- | --- | --- | --- |
| X1 | Types renamed on export: `Atlas` as `AtlasData`, `Transform2D` as `Transform2DProps`, `Transform3D` as `Transform3DProps`. Editors and stack traces show the source name, the docs show the export name. | `src/index.ts:109`, `:273-274` | Rename the source types to their public names. | no |
| X2 | Brio prefix on types: 106 of the 224 exported type names have it and 118 do not (`PreloadAsset`, `LoadProgress`, `CollisionType`, `InputBinding`...), with no rule for which get it. Value exports are mostly prefixed; the unprefixed ones are the engine internals the ROADMAP already lists, plus `GameState`, `parseTextMarkup`, `SpatialHash2D`, `SpatialOctree3D`, `configureModelLoaderLimits` / `getModelLoaderLimits` and the constants. | `src/index.ts` | Prefix classes and option bags; plain data shapes and unions may stay unprefixed. Write the rule into `.keystone/standards.md` before 1.0. | no (type aliases) |
| X3 | The default `Brio` object omits named exports (`DEFAULT_LAYER_NAME`, `TILE_MAP_LIMITS`, `GAMEPAD_BUTTON_NAMES`, `MOUSE_BUTTON_NAMES`, `configureModelLoaderLimits`, `getModelLoaderLimits`, `ModelLimitError`, `BrioProfiler`), strips the prefix from most members (`Brio.Game`) but keeps it on four (`Brio.BrioAssetIdTable`, `Brio.BrioVec2`, `Brio.BrioVec3`, `Brio.BrioQuat`), and exposes the math namespace as `Brio.Math`. `BrioProfiler` is also exported on its own line outside the main block. | `src/index.ts:308`, `:425-509` | Generate the default object from the named exports, or drop it before 1.0 (named imports are the recommended form). | yes if dropped |
| X4 | Mutable collections returned where others are read-only: `game.scenes`, `game.tileMaps` and every `game.loaded*` return `Map` (callers can bypass `addScene()` / `unloadAsset()`), while `game.layers`, `cameras2D`, `lights` and every `BrioScene` collection return `ReadonlyMap`. | `src/game/BrioGame.ts:905`, `:951`, `:1114-1147` | `ReadonlyMap` everywhere. | yes (types) |
| X5 | Internal-looking public members that are not marked `@internal`: `BrioGame.ctx` (a writable field), the `entityId` setter and the writable `entityGeneration` field of both object classes (the handle the ECS relies on), and `BrioScene.compositorSource`. | `src/game/BrioGame.ts:415`; `src/objects/BrioObject2D.ts:205`, `:300`; `src/objects/BrioObject3D.ts:189`, `:295`; `src/core/BrioScene.ts:161` | Mark `@internal` (docs only) now; make the setters non-public at 1.0. | no now, yes at 1.0 |
| X6 | `BrioObject2D` implements `VisualSlotOwner`, a type marked `@internal` and not exported (TypeDoc warns). Harmless for users, but it is the one remaining "referenced, not exported" warning. | `src/objects/BrioObject2D.ts:91`; `src/ecs/ComponentStorage.ts:73` | Leave internal; exclude it in the TypeDoc configuration or keep the warning documented. | no |
| X7 | The virtual controls extend an unexported abstract `VirtualControl`, so code cannot type "any virtual control" except as `BrioVirtualStick \| BrioVirtualButton`. | `src/ui/BrioVirtualControls.ts:69` | Export it as `BrioVirtualControl` (type only) if a common type is wanted. **Unreleased**. | no |
| X8 | `KeyActions` (the map behind `keyboard.customActions`) is exported from `BrioObject2D.ts`, the wrong module. | `src/objects/BrioObject2D.ts:17`; `src/index.ts` | Move it to `BrioKeyboard.ts`; the public name stays. | no |
| X9 | `SnapshotInfo.supported` vs `isSupported` elsewhere (`BrioAudioMixer.isSupported`). | `src/storage/BrioSerializer.ts:78` | Fine for a plain data record; listed for completeness. | no |

## 8. Suggested order

1. Before the next release, at no cost: the **Unreleased** items (N9, N11, N13, U1 `saveDelay`, U2, L3, X7).
2. Additive renames with `@deprecated` aliases: N1, N5, N7, N10, N14, E1, X1, X8, and the `BrioGame` follow-ups in
   section 1.
3. Decisions for the pre-1.0 surface review: N2/N3/P3 (one collider API), N6 (disposal verbs), L1/L2 (listener and
   lifecycle shape, owned by the game lifecycle plan), X2 (prefix rule), X3 (default object), X4/X5 (read-only and
   internal members), U1 for the released millisecond APIs.
