# Repository Split Plan

Status: **In progress** (2026-12-22). The six repositories exist, the three websites run from them, and core has the downstream check. Section 2 was confirmed by the maintainer's request to execute this plan and is recorded in [ADR 0009](../adr/0009-one-repository-per-deliverable.md). Open boxes in section 7 are the remaining steps; most need a maintainer's account on npm or Vercel.

Goal: split `brio-js/brio-js` into one repository per deliverable in the `brio-js` organization, so that each package and each website is developed, released and deployed on its own, while the tests that prove the parts work together stay in one place.

## 1. State before the split (checked on 2026-12-22)

| Part                                    | Where                          | Ships to                           | State                                                   |
| --------------------------------------- | ------------------------------ | ---------------------------------- | ------------------------------------------------------- |
| `@brio-js/core`                         | repository root                | npm                                | 0.4.0, published by `release.yml` with a token          |
| `@brio-js/xr`                           | `packages/xr`                  | npm                                | `0.1.0-beta.0`, `private: true`, never published        |
| `@brio-js/mcp`                          | not started                    | npm                                | No code. The MCP plan: M-01 to M-09 are all open        |
| Landing page, games, player, playground | `showcase/` (one Vite package) | Vercel project `brio-js-preview`   | Production serves engine **0.2.0**, built on 2026-11-16 |
| Benchmark site                          | `benchmarks/site`              | Vercel project `brio-js-benchmark` | Up to date with `main`                                  |

Three problems exist today, whatever is decided about the split:

1. **Token publishing ends in January 2027.** npm removes direct publishing with granular tokens that bypass 2FA ([npm docs](https://docs.npmjs.com/about-access-tokens)). `release.yml` publishes with `NPM_TOKEN`, so the next core release is expected to fail after that date.
2. **The playground does not deploy.** `brio-js-preview` is still linked to `glgreg/brio-js`, and its last production deployment came from the `tcc` branch. The merge of 0.4.0 into `main` deployed only the benchmark site.
3. **`main` has no protection** (no branch protection, no rulesets), although every push to it publishes a release.

## 2. Decisions (confirmed on 2026-12-22)

The split reverses recorded decisions: DL-07 and ADR 0006 put `@brio-js/mcp` in this repository, and DL-11 gives `@brio-js/xr` the same layout. The reason recorded was that the bridge protocol and introspection change together with core, and one pull request should change both sides with one CI run. Section 5 replaces that guarantee with a downstream check. ADR 0009 supersedes the "Layout" item of ADR 0006 and the layout part of DL-07 and DL-11.

| Id   | Decision                                   | Recommendation                                                                                                                                                                                 |
| ---- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RS-1 | One repository per deliverable             | Yes, with the downstream check of section 5 in place before any code moves                                                                                                                     |
| RS-2 | Name of the core repository                | Rename `brio-js/brio-js` to `brio-js/core` once every module has left it, to match `@brio-js/core` (phase 6). Changed by the maintainer on 2026-12-24; the first decision was to keep the name |
| RS-3 | Where games, templates and the player live | With the playground: it copies game files from its own origin                                                                                                                                  |
| RS-4 | Domains                                    | Playground keeps `playground.briojs.gregorium.com`; the landing page gets `briojs.gregorium.com`, which reaches Vercel today but has no deployment                                             |
| RS-5 | Engine version used by the sites           | A pinned npm version in production, the `next` version in previews                                                                                                                             |
| RS-6 | Visibility                                 | Public, like this repository: provenance needs a public source, and the downstream check needs no token                                                                                        |

Alternative considered: keep one repository and give each part its own workflow and Vercel root directory. It is less work and keeps atomic changes, but every part shares one `main`, one release gate and one issue list, which is what this plan is meant to remove.

## 3. Target layout

| Repository           | Content                                                                                                           | Source                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `brio-js/brio-js`    | `@brio-js/core`: engine, unit and browser tests, examples, ADRs, plans, performance scenes (`benchmarks/run.mjs`) | Stays                                                                                                 |
| `brio-js/xr`         | `@brio-js/xr`, the VR example, the WebXR emulator and its browser tests                                           | `packages/xr`, `examples/3d-vr-gallery`, `e2e/xr.spec.ts`, `e2e/pages/xr.html`, `e2e/tools/fakeXR.ts` |
| `brio-js/mcp`        | `@brio-js/mcp`: server, bridge, skill, templates                                                                  | New, starting at package M-01                                                                         |
| `brio-js/playground` | Playground IDE, game player, games, templates, credits                                                            | `showcase/`, except the landing page                                                                  |
| `brio-js/website`    | Landing page                                                                                                      | `showcase/index.html`, `src/landing.ts`, its styles and scene                                         |
| `brio-js/benchmark`  | Benchmark site                                                                                                    | `benchmarks/site` (20 MB, mostly assets)                                                              |
| `brio-js/.github`    | Reusable workflows, issue and pull request templates, organization profile                                        | New                                                                                                   |

Two constraints shape the website split:

- **The playground origin must not change.** User projects live in IndexedDB (`brio-playground`), which belongs to the origin. Moving the playground to another domain would leave every saved project behind.
- **The landing page and the IDE share about 740 lines** (`base.css`, `chrome.ts`, `i18n.ts`, `mascot.ts`, `dom.ts`). Copy them. A shared package for two sites costs more than it saves.

The playground repository keeps `/play`, `/playground` and `/credits`. Its `/` redirects to the landing page. Links from the landing page become absolute.

## 4. Evidence that the parts stand alone

Rehearsed on 2026-12-22 in a scratch folder, with `@brio-js/core@0.4.0` installed from npm in place of `../src`:

| Part           | Result                                                                           | Change needed                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| XR             | `tsc` clean, 12 of 12 unit tests pass                                            | Copy three test helpers (136 lines); update the `repository.directory` assertion. The playground tests also import `fakeXR.ts` and need a copy |
| Benchmark site | `tsc` and `vite build` clean                                                     | Drop the `../../src` alias and the declaration step; read the version from the installed package                                               |
| Showcase       | Engine build, `tsc` and `vite build` clean, 118 declaration files for the editor | `build-engine.mjs` bundles `@brio-js/core/dist` and copies its declarations                                                                    |

Not rehearsed: the XR browser tests outside this repository, the landing page separated from the playground, and the history extraction.

One behavior is lost: the sites no longer run the engine of the same commit. A core change reaches them through a `next` version (section 6).

## 5. Centralized tests

`brio-js/.github` holds reusable workflows, and each repository calls them from a short file of its own:

- `package-check.yml`: install, type check, tests, build and the package contents check that `ci.yml` repeats today for core and XR.
- `browser-tests.yml`: Playwright with SwiftShader and the report upload.
- `package-release.yml`: section 6.

**Downstream check**, in the CI of core. For each of `xr`, `mcp`, `playground` and `benchmark`:

1. Build core from the pull request and run `npm pack`.
2. Check out the downstream repository: the branch with the same name as the pull request if it exists, otherwise `develop`.
3. Install the packed core and run that repository's own checks.

The matching branch name is what allows a change to both sides to be tested before either is merged. The repositories are public, so no cross-repository token is needed. XR and MCP are required checks; the sites only report.

## 6. Releases

| Trigger                           | Result                                                       |
| --------------------------------- | ------------------------------------------------------------ |
| Merge into `develop` of a package | Prerelease `x.y.z-next.<run>` on the `next` dist-tag         |
| Merge into `main` of a package    | Stable version on `latest`, tag and GitHub release, as today |
| Merge into `main` of a site       | Vercel production deployment                                 |
| Pull request of a site            | Vercel preview                                               |

- Publishing uses npm [trusted publishing](https://docs.npmjs.com/trusted-publishers), so no repository stores an npm token. It needs npm 11.5.1 or later (the current workflow runs Node 22, which ships npm 10) and `id-token: write`. Provenance is automatic.
- npm validates the name of the **calling** workflow, so each package registers its own `release.yml`, in both the stable and the `next` case. `id-token: write` is needed in the caller and in the reusable workflow.
- A trusted publisher must complete its first publish within 2 days of being created. Create it right before a release, not in advance.
- A package must exist before `npm trust` can configure it, so the first version of XR and MCP is published by a maintainer with 2FA.
- A new core version opens a dependency update pull request in each downstream repository (Dependabot or Renovate).
- XR keeps its narrow range on core (`>=0.4.0 <0.5.0`), so each core minor version needs an XR release.

## 7. Order of work

Each phase ends in a working state and can be the last one.

### Phase 0: repairs in this repository

- [x] Move `release.yml` to trusted publishing and prove it with a `next` version. Done on 2026-12-24: `0.4.1-next.8` was published by the trusted publisher (repository `brio-js/brio-js`, workflow `release.yml`), with no token in the workflow.
- [x] Delete the `NPM_TOKEN` repository secret and revoke the token on npm (2026-12-24, by a maintainer).
- [x] Deploy the playground from its own repository (this replaces reconnecting `brio-js-preview` to this one). Lumen Vigil runs with the fallback materials: its licensed `vendor/` sheets are not in git and reach production only through a CLI deployment.
- [x] Protect `main` in the seven repositories: pull requests only, CI required (2026-12-24, ruleset "Protect main" in each repository). The ruleset names the required checks, so renaming a CI job means updating it, or pull requests into `main` wait for a check that never runs.
- [x] Replace the remaining `glgreg/brio-js` links.
- [x] Let `playwright.config.ts` read an optional browser path from an environment variable (`BRIO_E2E_CHROMIUM`), so cloud sessions run `npm run test:e2e` without a second browser.

### Phase 1: foundations

- [x] Confirm section 2 and write ADR 0009.
- [x] Create the six repositories, public, with `develop` and `main`.
- [x] Write the reusable workflows and move the CI of core to them.
- [x] Publish `next` versions of core from `develop`. The first one, `0.4.1-next.7`, came from the merge of the split, still with `NPM_TOKEN`.

### Phase 2: benchmark site

- [x] Extract `benchmarks/site` with its history, apply the changes of section 4, deploy the new repository on the existing Vercel project, and compare it with production.
- [x] Connect the Vercel project `brio-js-benchmark` to `brio-js/benchmark`, so that pushes deploy (2026-12-24, with `vercel git connect`).
- [x] Remove the folder from core.

### Phase 3: XR

- [x] Extract the files of section 3 with their history and add the downstream check to core.
- [x] Publish `0.1.0-beta.0` on the `next` dist-tag from `brio-js/xr`, then configure its trusted publisher. Done on 2026-12-24: a maintainer published the first version, and `0.1.0-next.3` came from the trusted publisher.
- [x] Remove `packages/xr`, the VR example and the XR browser tests from core. The `xr` job of `release.yml` and the XR part of the version check are already gone, so only `brio-js/xr` can publish the package.

### Phase 4: playground and landing page

- [x] Extract `showcase/` into `playground`, on the same Vercel project and domain. A project saved before the switch still opens.
- [x] Build `website` on a new Vercel project at `briojs.gregorium.com`, then redirect the playground's `/` to it.
- [x] Connect the Vercel project `brio-js-preview` to `brio-js/playground`, production branch `main` (2026-12-24).
- [x] Remove `showcase/` from core.

### Phase 5: MCP

- [x] Start M-01 in `brio-js/mcp`. M-02 (the agent surface) stays in core and blocks most of the later packages.
- [x] Publish the first version of `@brio-js/mcp`, then configure its trusted publisher. Done on 2026-12-24: a maintainer published `0.1.0-beta.0`, and `0.1.0-next.3` came from the trusted publisher.

### Phase 6: rename the core repository

Last step, after every module has its own repository and first release (phases 2 to 5). The name then matches the package, as in `brio-js/xr` and `brio-js/mcp`.

- [x] Rename `brio-js/brio-js` to `brio-js/core` on GitHub (2026-12-24, by a maintainer). GitHub redirects the old address while no other repository takes the name `brio-js/brio-js`, so do not reuse it.
- [x] In the same step, register the trusted publisher of `@brio-js/core` again with the repository `core`, and change `repository.url`, `homepage` and `bugs` in `package.json`: npm compares both with the repository that publishes, so no release works between the rename and this change. Proven by `0.4.1-next.10`.
- [x] Update the links in this repository, including the changelog compare links and the README badges.
- [ ] Update the links and mentions in `xr`, `mcp`, the websites and `.github`. The redirects keep them working until then.
- [x] Check what is tied to the repository name: the ruleset of `main` and the access of the Claude GitHub App survived the rename. A cloud session that was started with an older name keeps using that name.

Phases 2 to 4 are independent of each other after phase 1. Phase 6 waits for all of them.

## 8. Moving code safely

- Extract with `git filter-repo` from a fresh clone, never from a working copy. This repository keeps its history and is not rewritten.
- Delete a folder from core only after its new repository has a green CI and a verified release or deployment. Until then a rollback is relinking the Vercel project or releasing from here.
- Merge or close the open branches that touch a folder before extracting it.
- Move the stone of each part with it, and update `.keystone/architecture.md` and the relations that named it.

## 9. Access

| Service | How                                           | Notes                                                                            |
| ------- | --------------------------------------------- | -------------------------------------------------------------------------------- |
| GitHub  | The Claude GitHub App on the organization     | Must cover the new repositories: "All repositories", or add each one             |
| Vercel  | The Vercel connector; git integration deploys | Already installed on `brio-js`                                                   |
| npm     | Trusted publishing from GitHub Actions        | No npm credential in cloud sessions. First publications are made by a maintainer |
