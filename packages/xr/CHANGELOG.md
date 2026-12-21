# Changelog of @brio-js/xr

All notable changes to `@brio-js/xr` are documented here. The package has its own versions, independent of
`@brio-js/core`; each release names the core versions it works with (`peerDependencies`). The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).
While the major version is `0`, minor releases may include breaking changes.

## [Unreleased]

First release, as a beta: tested with a fake session and an emulated WebXR runtime, and run on a Meta Quest 3S
(Quest Browser 158), but the budget measurements of the XR study (phase 2) and the controller and hand input are not
done yet. Needs `@brio-js/core` 0.4.

### Added

- `BrioXR`: `enterVR()` starts an `immersive-vr` WebXR session from a user gesture, renders a `BrioCamera3D` once
  per eye straight into the headset's layer and hands the game loop to the session; `exit()`, or the end of the
  session from the browser, returns the game to the page with its state intact.
- `origin` (`position`, `yaw`) places the player in the world for locomotion and snap turns, `worldScale` sets how
  many world units one real meter covers, and `head` is the head pose in world space, updated before every game step.
- `referenceSpaces` (default `local-floor`, then `local`), `framebufferScaleFactor` and `optionalFeatures` options;
  `isSupported()`, `isPresenting`, `session`, `referenceSpace`, `onSessionStart()` and `onSessionEnd()`.
- `BRIO_XR_VERSION` and `BRIO_XR_CORE_RANGE`. `enterVR()` checks that the installed `@brio-js/core` has the hooks this
  package drives and fails with one message that names both packages when it does not.
- Structural WebXR types (`XRSessionLike`, `XRSystemLike`, ...), so the package compiles without `@types/webxr` and
  runs against emulators through the `system` and `layer` options.

[Unreleased]: https://github.com/glgreg/brio-js/commits/develop/packages/xr
