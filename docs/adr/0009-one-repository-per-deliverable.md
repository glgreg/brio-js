# One Repository per Deliverable, With a Downstream Check in Core

Status: **Accepted** (2026-12-22)

Each package and each website of BrioJS lives in its own repository of the [`brio-js`](https://github.com/brio-js) organization, and is developed, released and deployed on its own. This repository keeps `@brio-js/core`. The CI of core runs the checks of the other repositories against the core of each pull request. This supersedes the "Layout" item of [ADR 0006](./0006-mcp-agentic-game-authoring.md) (update of 2026-11-16) and the layout part of decisions DL-07 and DL-11 of [`GAME_LIFECYCLE_STUDY.md`](../architecture/GAME_LIFECYCLE_STUDY.md). The plan, with its evidence, is [`REPOSITORY_SPLIT_PLAN.md`](../plans/REPOSITORY_SPLIT_PLAN.md).

## Repositories

| Repository | Content | Ships to |
| --- | --- | --- |
| [`brio-js`](https://github.com/brio-js/brio-js) | `@brio-js/core`: engine, tests, examples, performance scenes, ADRs and plans | npm |
| [`xr`](https://github.com/brio-js/xr) | `@brio-js/xr`, the VR example and the WebXR emulation of its tests | npm |
| [`mcp`](https://github.com/brio-js/mcp) | `@brio-js/mcp` and its plan | npm |
| [`playground`](https://github.com/brio-js/playground) | Playground, game player, demo games and the VR check page | playground.briojs.gregorium.com |
| [`website`](https://github.com/brio-js/website) | Landing page | briojs.gregorium.com |
| [`benchmark`](https://github.com/brio-js/benchmark) | Benchmark site | bm.briojs.gregorium.com |
| [`.github`](https://github.com/brio-js/.github) | Reusable workflows, issue and pull request templates, organization profile | None |

## Rules

- **Decisions and plans stay here**, for every repository, except the plan of the MCP package, which lives with its code.
- **The other repositories use released versions of core** (a peer dependency for packages, a pinned version for websites). None of them reads the sources of this repository.
- **The downstream check** (`.github/workflows/ci.yml`) packs the core of the commit, installs it in each of the other repositories and runs their own checks. It uses the branch with the same name when that repository has one, and `develop` otherwise, so a change to both sides is tested before either is merged. XR and MCP must pass; the websites only report, because they pin a released version.
- **A merge into `develop` publishes a prerelease** (`x.y.z-next.<run>`, dist-tag `next`), so the other repositories can use unreleased core. A merge into `main` publishes the stable version, as before.

## Considered Options

- **Keep one repository, with a workflow and a Vercel root directory per part**: Changes stay atomic and nothing moves. But all parts share one `main`, one release gate and one issue list: a website fix waits for a core release, and a merge into `main` for a website goes through the npm release job.
- **One repository per deliverable, without a common check**: The simplest result. But the bridge protocol, introspection and the XR hooks change together with core, and nothing would tell the author of a core change that it breaks a package. This was the reason DL-07 gave for one repository.
- **One repository per deliverable with the downstream check (chosen)**: Independent releases, and the author of a core change still sees the breakage in the pull request.

## Consequences

- A change to core and to a package takes two pull requests, with the same branch name, instead of one.
- The websites no longer run the engine of the same commit. They get a core change when their pinned version is updated.
- The core of a pull request is tested by code that lives in other repositories: a red downstream check can come from their `develop`, not from the change.
- This repository keeps its history. The other repositories were extracted with theirs.
- Update (2026-12-24): once every module has left this repository, it is renamed from `brio-js/brio-js` to `brio-js/core`, to match `@brio-js/core`. The steps are phase 6 of the plan.
