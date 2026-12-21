# Contributing to BrioJS

Thank you for helping improve BrioJS. This guide covers the setup, the checks every change must pass and the
conventions the codebase follows. The detailed engineering conventions live in
[`.keystone/standards.md`](./.keystone/standards.md).

## Setup

```sh
git clone https://github.com/glgreg/brio-js.git
cd brio-js
npm install
```

The published package supports Node 18 and later, but the development toolchain (Vitest and jsdom) needs
**Node 22 or later**. CI runs on Node 22 and 24.

## Checks

Run the full check before every push:

```sh
npm run check      # type check, Vitest, build (the same steps as CI)
npm run test:watch # Vitest in watch mode while you work
```

Browser behavior is covered by end-to-end tests with Playwright:

```sh
npm run test:e2e         # builds the package, serves the repository and runs the examples in Chromium
npm run test:e2e:update  # updates the golden screenshots after an intended visual change
```

Run the end-to-end tests whenever a change affects rendering, input or the examples, and commit updated golden
screenshots together with the change that explains them.

Performance is measured with scripted scenes (see [`benchmarks/README.md`](./benchmarks/README.md)):

```sh
npm run bench            # builds, runs every scene in Chromium and writes benchmarks/results/<date>-<commit>.json
```

A pull request that claims a performance result cites a benchmark file from the same machine, before and after.

## Branches and Pull Requests

- `main` holds released code; `develop` integrates finished work.
- Work on a feature branch (`feat/*`, `fix/*`, `chore/*`) created from `develop` and open the pull request against
  `develop`. `develop` is merged into `main` for releases.
- A pull request describes the context, the impact analysis (affected stones and public API changes) and the test
  evidence. The pull request template lists the items.

## Commit Messages

```text
<type>(<scope>): <short summary>
```

- English, imperative mood, no emojis, e.g. `feat(math): add seeded deterministic BrioRandom (xoshiro128**)`.
- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`.
- The scope is optional and names the affected module, matching a stone id when one exists (`core`, `math`,
  `cameras`, `rendering`, `examples`, ...).
- One logical change per commit.

## Engineering Rules

- **Zero runtime dependencies.** `package.json` has no `dependencies`; rendering, math, physics, audio and
  serialization are implemented in the engine ([ADR 0001](./docs/adr/0001-zero-dependency-multi-backend-renderer.md)).
  Development dependencies are fine when they are justified.
- **No allocations in the game loop.** Code that runs every frame reuses arrays, vectors and scratch objects instead
  of creating closures, object literals or temporary arrays; hot paths use dense arrays and module-level comparators.
- **Ubiquitous language.** [`GLOSSARY.md`](./GLOSSARY.md) defines the canonical names for the domain (`BrioAtlas`,
  `trigger`, `BrioConsole`, ...). Use them in code, docs and discussions, and never add semantic aliases for the
  terms it lists under _Avoid_.
- **TSDoc on every public symbol.** Every exported class, method, function, interface, type and property has TSDoc
  with `@param`, `@returns`, `@default` and `@example` where they apply. Comments explain _why_, not _how_.
- **Formatting.** Prettier with the repository configuration (`.prettierrc`: 4 spaces, width 100, semicolons).
- **Tests.** Logic-dense code (ECS, math, serialization, loaders, collision) has unit tests in `tests/`, mirroring
  `src/` by module. A bug fix comes with a test that reproduces the bug.

## Changelog

Every user-visible change (new API, behavior change, bug fix, deprecation) gets an entry under `## [Unreleased]` in
[`CHANGELOG.md`](./CHANGELOG.md), in the matching `Added`, `Changed`, `Fixed` or `Removed` section. Internal
refactors and test-only changes do not need one.

## Releasing

Releases are automatic: every push to `main` runs `.github/workflows/release.yml`, which publishes the version in
`package.json` to npm (with provenance) and creates the `v<version>` tag and GitHub release, with the notes of the
matching `## [<version>]` section of `CHANGELOG.md`. A push whose version is already on npm and on GitHub does
nothing. To release:

1. On `develop` (through a `release/<x.y.z>` branch and its pull request), run
   `npm version <x.y.z> --no-git-tag-version` and rename `## [Unreleased]` in `CHANGELOG.md` to
   `## [<x.y.z>] - <date>` (keep an empty `## [Unreleased]` above it and update the links at the bottom).
2. Open a pull request from `develop` into `main` and merge it when CI is green.

Every merge into `main` is a release, so `main` accepts changes only through pull requests, and a pull request into
`main` must bring a new version: the "Release version" CI job (`scripts/check-release-version.mjs`) fails when the
version in `package.json` is not greater than the one on `main`, when its tag exists, when `CHANGELOG.md` has no
`## [<x.y.z>]` section and link, or when `[Unreleased]` still has entries. While the major version is `0`, a version
with new features or breaking changes bumps the minor number (`0.2.0` to `0.3.0`) and a version with fixes only bumps
the patch number.

Versions with a prerelease suffix (`0.3.0-beta.1`) are published under the `next` dist-tag. The workflow needs the
`NPM_TOKEN` repository secret: an npm granular access token with publish rights on every package the workflow
publishes (`@brio-js/core` and `@brio-js/xr`; a token limited to `@brio-js/core` cannot publish the first version of
`@brio-js/xr`, so give it the `@brio-js` scope).

After a push that published a new core version, the `bench-site` job of the same workflow rebuilds the benchmark site
(`benchmarks/site`), which then lists the new release. It calls the Vercel Deploy Hook stored in the
`BENCH_SITE_DEPLOY_HOOK` repository secret and only leaves a notice when the secret is missing (see "Deployment" in
`benchmarks/site/README.md`).

### Releasing `@brio-js/xr`

`packages/xr` has its own versions, in `packages/xr/package.json`, and its own `packages/xr/CHANGELOG.md`. The `xr`
job of the same workflow runs after the core job on every push to `main` and publishes the XR version when it is not on
npm yet, with the tag `xr-v<version>` and a GitHub release. It does nothing while the manifest is `private`, and it
fails while no released core satisfies the XR peer range (`peerDependencies`), so a core that XR needs must be released
first or in the same merge.

1. On `develop`, set the version in `packages/xr/package.json` (and `BRIO_XR_VERSION` in `packages/xr/src/version.ts`,
   which a test keeps equal) and rename `## [Unreleased]` of `packages/xr/CHANGELOG.md` to
   `## [<x.y.z>] - <date>`, with a link at the bottom. When the XR package needs a new core, raise the peer range and
   `BRIO_XR_CORE_RANGE` together.
2. Merge into `main` as for core. A pull request into `main` may release core, XR or both: the "Release version" job
   accepts any of them and checks the changelog of each package it releases. To release core alone while XR has
   unreleased changes, leave the XR version as it is on `main`; before the first XR release, when `main` has no public
   XR version, set `"private": true` in `packages/xr/package.json` for that merge.

## Running on a headset

WebXR needs a secure context, which `localhost` is. To try a local build on a Meta Quest, enable developer mode,
connect the headset over USB, run `adb reverse tcp:8080 tcp:8080` and open `http://localhost:8080/...` (for example
`examples/3d-vr-gallery/`) in the headset browser, with the repository served on port 8080. Desktop Chromium's
`chrome://inspect` shows the headset's tabs and console. `/xr-check/` on the showcase deployment reports the headset's
WebXR capabilities and frame times without a local server (`showcase/public/xr-check/`).

## Architecture Context (Keystone)

The architecture is described by Keystone ([`.keystone/protocol.md`](./.keystone/protocol.md)):

- `.keystone/architecture.md` is the system map and the index of stones.
- A stone is a `.stone.<id>.md` file next to the code it governs (for example `src/ecs/.stone.ecs.md`). It records
  why the module exists, its invariants, contracts and anti-patterns.
- Read the stone of a module before changing it. When a change alters behavior, contracts, dependencies or decisions,
  update the affected stone in the same pull request.
- Architecture decisions go to [`docs/adr/`](./docs/adr/); planned work lives in [`docs/ROADMAP.md`](./docs/ROADMAP.md)
  and the detailed checklist in [`TODO.md`](./TODO.md).

Useful commands (run from the repository root):

```sh
node .keystone/bin/keystone.js stone search <terms>  # find the stone that governs an area
node .keystone/bin/keystone.js stone show <id>       # a stone, its relations and impact set
node .keystone/bin/keystone.js stone doctor          # integrity audit; resolve errors before opening a PR
```

## Reporting Issues

Use the issue templates on GitHub. A bug report needs the BrioJS version, the browser and operating system, the
render backend (`game.renderBackend?.backendType`), the preset (`2d`, `3d` or `hybrid`) and a minimal reproduction.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE.txt).
