# Brio Bench: the BrioJS benchmark site

A website that measures BrioJS in the browser with real game scenes built from openly licensed assets, and exports
every result as JSON. Deployed at <https://bm.briojs.gregorium.com>.

It complements [`benchmarks/run.mjs`](../README.md): that suite runs synthetic scenes headless in CI to catch
regressions; this site runs complete scenes on the player's own machine and GPU, the way a game runs, and reports
frame rate, frame times and pacing the way game benchmarks and frame-time tools do. It runs every published release
of `@brio-js/core` as well as the development build, so versions compare side by side on the same machine.

## Running it

```bash
cd benchmarks/site && bun install && bun run dev
```

Open <http://localhost:5180>. `bun run dev` and `bun run build` first run `scripts/engines.mjs`, which fetches the
published releases from npm (see "Engine versions"); `BRIO_BENCH_ENGINES=none bun run dev` skips them and works
offline. `bun run build` then type-checks the site against the engine's declarations (generated from `../../src` by
`scripts/engine-types.mjs`) and builds `dist/`. The development build of the engine is bundled straight from
`../../src`, so it is the commit the site was built from; the commit is shown in the footer and stored in every
report.

Development aids:

- `/?preview=<id>&t=<seconds>[&engine=<id>][&w=1280&h=720][&fine][&clean][&play]` renders one frame of a scenario
  at a given time on an engine build (`dev` by default, or a release such as `0.3.0`; `fine` pre-rolls at 1/60 s
  instead of 0.1 s steps; `play` keeps it running).
- `node scripts/capture.mjs <url> <dir> <id>@<t>,... [--clean] [--poster] [--fine] [--gpu]` takes screenshots
  through the preview mode with Playwright (set `CHROMIUM_PATH` to use a specific Chromium). The card posters in
  `public/posters/` come from `--clean --poster`.
- `node scripts/bake-characters.mjs <KayKit Adventurers folder> public/assets/characters` re-bakes the characters.

## Engine versions

The visitor picks one or more engine builds on the home page: the development build (`dev`, the repository at the
site's commit) and every stable release of `@brio-js/core` on npm. With several builds, each scenario runs on each
build in turn (scene by scene, so slow drifts such as heat spread over all builds), and the results open in a
comparison view: one column per build, deltas against a chosen baseline, frame-time charts overlaid, and a score
over the scenarios every build completed.

How the builds get into the site:

- **Discovery at build time.** `scripts/engines.mjs` reads `https://registry.npmjs.org/@brio-js/core`, keeps the
  stable versions that are not deprecated (prereleases such as `0.0.0-stage` are left out), downloads each tarball,
  checks it against the registry's `dist.integrity` (SHA-512), extracts `package/dist` into `.engines/<version>/`
  and writes `src/engines.generated.ts` (both ignored by Git). Nothing names a version, so a new release appears with
  the next build. `BRIO_BENCH_ENGINES` limits the list (`none`, or `0.3.0,0.4.0`); `BRIO_BENCH_REGISTRY` points at a
  mirror. Without network it uses the cached registry answer and tarballs (`node_modules/.cache/brio-engines`), and
  without those the build fails rather than silently dropping versions.
- **One chunk per build, same pipeline.** Each release is a lazy `import()` that Vite bundles into its own chunk, with
  the same bundler, minifier and target as the development build (the published `dist/` is `tsc` output with target
  ESNext, so the only difference from the sources is the type stripping). The deployed site serves every engine from
  its own origin, with hashed file names: no CDN at run time, no third-party script for a content security policy to
  allow, immutable caching, and it works offline once loaded. The trade-off is a rebuild for each release, which the
  release workflow triggers (see "Deployment").
- **One build per page.** Every (build, scenario) pair runs in a fresh same-origin iframe (`/?frame=run&engine=...`,
  `src/frame.ts`) that loads one engine, runs one scenario and posts the result back. A build's module state, caches
  and garbage never reach the next run, and two builds never share a page. Scenarios import the engine classes from
  `src/brio.ts`, whose live bindings `useEngine()` points at the loaded build, so the same scenario code runs on every
  version.

Loading a published ESM build from a CDN at run time was the alternative: no rebuild per release, but results would
depend on a third party serving the same bytes (jsDelivr's `+esm` bundles change with its bundler), the page would
need network and a wider content security policy, and the development build would go through a different bundler
than the releases.

### Which version runs which scenario

A scenario declares the oldest release that runs its exact workload (`requires` in its definition, with the features
that set it). On an older release it is shown as "not supported in this version", recorded in the report's
`skipped` list, and never built: running a scene without its lights, shadows or shaders would measure a different
workload under the same scenario `version`. The development build runs every scenario, since the site type-checks
them against its sources. The minimums come from type-checking the scenarios against each release's declarations and
rendering each scenario on each release:

| Scenario    | 0.1.0 | 0.2.0 | 0.3.0 | 0.4.0 and dev | Set by                                                                     |
| ----------- | ----- | ----- | ----- | ------------- | -------------------------------------------------------------------------- |
| `village`   | no    | no    | yes   | yes           | point lights, shadow maps, `BrioShader`, emissive `"standard"` materials, tone mapping, exposure (0.3.0) |
| `kingdom`   | no    | no    | yes   | yes           | `"standard"` shading, shadow maps, a `BrioShader` sky, tone mapping (0.3.0) |
| `graveyard` | no    | no    | yes   | yes           | point and spot lights, shadow maps, `BrioShader`, emissive materials, tone mapping (0.3.0) |
| `vault`     | no    | no    | yes   | yes           | `BrioShader` GPU particles, point lights, shadow maps, tone mapping (0.3.0) |
| `tidewater` | no    | no    | yes   | yes           | `BrioShader` ocean, terrain, grass and sky, `"standard"` shading, shadow maps, tone mapping (0.3.0) |
| `sprites`   | yes   | yes   | yes   | yes           | 2D sprites on layers and `game.step()`                                     |

A new scenario sets `requires.version` to the release that first has everything it uses (the development build
counts as the next version). A scenario that changes its workload bumps its `version` as before, and may raise
`requires.version`.

The runner reads only what every release has and records where releases differ:

- Releases before 0.3.0 have no profiler (`game.debugging.profile`): `cpu.updateMs` and `cpu.renderMs` are `null`
  and the GPU timer is not read; frame time and CPU time per frame are measured the same way on every build.
- Releases before 0.3.0 have no 3D counters in `renderStats`; they count as 0.
- Releases before 0.4.0 have no `RenderBackend.finish()`. The unlocked mode then waits for the GPU with a 1-pixel
  `readPixels` on the WebGL2 context the engine created, which is what `finish()` does. `gpuWait` in each result
  says which wait was used (`"finish"`, `"readPixels"`, or `"none"` for frames drawn only on the 2D canvas, such as
  2D sprites before 0.4.0 moved them to the GPU). The comparison warns when builds differ there: compare such a
  scenario in display-synced mode.

To keep results comparable, compare builds run in the same pacing mode, at the same resolution, on the same machine,
with the same scenario `version`; the comparison view warns when any of these differ.

## How it measures

- **Same frames on every machine.** The runner owns the loop. Each frame calls the scenario's `update(time, dt)`
  and `game.step(1 / 60)`: camera paths, animations and effects are functions of the simulated time and every random
  number is seeded, so a slow device renders the same frames as a fast one.
- **Warm-up.** Each scenario renders 2 to 3 s before measuring. Build time (downloads, decoding), the first frame
  (shader compilation, uploads) and the slowest warm-up frame are reported apart.
- **Two pacing modes.** *Display-synced* (`vsync`) renders one frame per `requestAnimationFrame` and records the
  interval between frames: what a player sees, capped at the refresh rate. *Unlocked* renders frames back to back
  in tasks and waits for the GPU after each one (a 1-pixel `readPixels` on the WebGL2 context), so the frame time is
  the CPU plus GPU cost of the frame, above the refresh rate. Only compare runs of the same mode.
- **Segments.** Every scenario is cut into named parts measured on their own. The lighting, particle and sprite
  scenarios replay the same camera loop while the load grows, so the cost of one feature is the difference between
  two parts.

## Scenarios

| Id          | Title        | Stresses                                                    | Measured  |
| ----------- | ------------ | ----------------------------------------------------------- | --------- |
| `village`   | Hearthvale   | A complete game scene: buildings, ~90 characters, lights, particles, shaders, shadows | 50 s, 5 parts |
| `kingdom`   | Kingdom      | Thousands of objects: 2,791 tiles, ~6,500 objects, culling  | 36 s, 3 parts |
| `graveyard` | Hollow Vigil | Lights and shadows: 8 point and spot lights, moon shadow map off / 2048² / 4096² | 32 s, 4 parts |
| `vault`     | Emberhold    | Particles: GPU flames and dust, CPU sparks and smoke, a 20,000-particle vortex, overdraw | 32 s, 4 parts |
| `tidewater` | Tidewater    | Heavy shaders: Gerstner ocean, procedural terrain, 90,000 wind-blown grass blades, fbm sky | 30 s, 3 parts |
| `sprites`   | Sprite Storm | 2D: the classic bouncing-sprites test, 1,000 to 30,000 sprites | 30 s, 5 parts |

Each scenario definition (`src/scenarios/*.ts`) carries a `spec` with its workload in numbers (objects, lights,
shadow sizes, particle counts, shader work, camera), a `version` bumped whenever the workload changes, its segments
and its asset credits. These are what a port to another engine reproduces.

### Rebuilding a scenario in Godot or Unity

The assets are the same packs those engines use: the KayKit packs ship as Godot add-ons and as FBX/glTF for Unity,
and the Kenney sprites come from a Godot starter kit. To compare:

1. Import the same pack and place the objects as the scenario's `build()` does (positions are plain numbers; the
   hexagon helpers are in `src/scenarios/common.ts`: a tile is 2 × 2.31 units, axial `(q, r)` maps to
   `x = (q + r / 2) · 2 · S`, `z = r · √3 · S`).
2. Use one directional light with the listed shadow map size, the listed point and spot lights, AgX tone mapping
   and the listed fog.
3. Drive the camera with the keyframes of the scenario's `CameraPath` (Catmull-Rom through the keys, times in
   seconds) and advance the simulation by exactly 1/60 s per frame.
4. Measure the same segments, after the same warm-up, and compare average FPS, 1% lows and the frame time
   percentiles of the same pacing mode and resolution.

Characters: BrioJS has no skinning yet (package A-03), so the Adventurers are baked offline into posed meshes
(`scripts/bake-characters.mjs`: 8 walk frames, 4 idle, 4 cheer, 1 sitting) and a person swaps meshes as a flipbook.
A port can use the skinned originals; the draw count is the same (one per character).

## The report (JSON)

A run downloads as one file, `brio-bench-<engine version>-<mode>-<date>.json`, schema `brio-bench/2`
(`src/report.ts`). A run on several builds produces one report per build, sharing a `group` id, and downloads as one
file of schema `brio-bench/2-set` (`{ schema, reports: [...] }`). Reports of schema `brio-bench/1`, written before
builds could be chosen, are read and upgraded (they measured the development build).

| Field                     | Content                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `engine`                  | The engine build: `id` (`dev` or the version), `version`, `label`, `source` (`npm` or `source`), `ref` (commit or tag), `branch` (development builds), `published` and `integrity` (releases) |
| `site`                    | Commit and build time of the site, which hold the scenario and runner code                    |
| `group`                   | Shared by the reports of one run on several builds                                            |
| `device`                  | Browser, platform, CPU threads, memory class, GPU vendor and renderer, display size, pixel ratio and refresh rate, WebGL2 and GPU timer support |
| `settings`                | Pacing mode, rendered resolution, pixel ratio                                                 |
| `score`                   | Geometric mean of the average FPS of the completed scenarios                                  |
| `summary[]`               | Per scenario: average, 1% low, 0.1% low, minimum and peak FPS, median and p99 frame time, stutters |
| `scenarios[]`             | Everything the runner measured (`ScenarioResult` in `src/runner/runner.ts`), below            |
| `skipped[]`               | Selected scenarios this build did not measure: `status` `unsupported` (with the reason) or `failed` (with the error) |

Per scenario:

| Field              | Meaning                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `fps`              | `average` (frames / wall time), `median`, `max` (peak), `min`, `low1` and `low01` (1000 / mean of the slowest 1% and 0.1% of frame times) |
| `frameMs`          | Frame time distribution: mean, standard deviation, min, p1, p5, p25, median, p75, p90, p95, p99, p99.9, max |
| `pacing`           | `jitterMs` (mean absolute change between consecutive frames) and its p95, `stutters` (frames over twice the mean of their 16 neighbours and 8 ms slower), `hitches` (frames over 50 ms), `stability` (share within 20% of the median), `within16ms`, `within33ms` |
| `cpu`              | Main-thread time per frame (`stepMs`) and the engine profiler's `updateMs` and `renderMs` (`null` before 0.3.0) |
| `gpuWait`          | How the unlocked mode waited for the GPU: `finish`, `readPixels` or `none` (see "Engine versions")        |
| `gpuMs`            | GPU time of the 3D pass (`EXT_disjoint_timer_query_webgl2`), `null` where the browser hides it            |
| `rendering`        | Draw calls (3D GPU draws plus one per 2D object and tile chunk), triangles, objects drawn and culled      |
| `counters`         | Scenario workload per frame, such as live CPU particles, GPU particles, lights, sprites                   |
| `load`             | Engine chunk load, build time, first frame, slowest warm-up frame (ms)                                    |
| `memory`           | JS heap at start, end and peak (Chromium only)                                                            |
| `segments[]`       | The same summaries per part                                                                               |
| `series`           | Raw per-frame arrays: frame time, CPU time, GPU time, draw calls, triangles                               |

The site keeps the last runs in `localStorage` (without the raw series except frame times) and opens any report file
to view it, to compare it with another run, or, with several runs ticked in the history, to compare them side by side.

## Assets and licenses

All assets allow free use, public display included. Each folder in `public/assets/` keeps its license file.

| Pack                          | Author                | License | Source                                                        |
| ----------------------------- | --------------------- | ------- | ------------------------------------------------------------- |
| Medieval Hexagon Pack         | Kay Lousberg (KayKit) | CC0 1.0 | <https://kaylousberg.itch.io/kaykit-medieval-hexagon>          |
| Adventurers Character Pack    | Kay Lousberg (KayKit) | CC0 1.0 | <https://kaylousberg.itch.io/kaykit-adventurers>               |
| Halloween Bits                | Kay Lousberg (KayKit) | CC0 1.0 | <https://kaylousberg.itch.io/halloween-bits>                   |
| Dungeon Remastered Pack       | Kay Lousberg (KayKit) | CC0 1.0 | <https://kaylousberg.itch.io/kaykit-dungeon-remastered>        |
| Starter Kit Match-3 sprites   | Kenney                | CC0 1.0 | <https://github.com/KenneyNL/Starter-Kit-Match-3>              |

## Deployment

Vercel project with root directory `benchmarks/site` (it reads the engine from `../../src`, so files outside the
root directory must stay available to the build, the Vercel default). `vercel.json` sets Vite, `bun install` and
`bun run build`; the build needs network access to `registry.npmjs.org` for the releases.

New releases reach the site without edits: the `bench-site` job of `.github/workflows/release.yml` runs after a push
to `main` that published a new core version, waits until the registry lists it, and calls a Vercel Deploy Hook,
which rebuilds the site with the new release included. Set it up once: in the Vercel project, Settings, Git, Deploy
Hooks, create a hook for the production branch, and store its URL as the `BENCH_SITE_DEPLOY_HOOK` repository secret
on GitHub. Without the secret the job only leaves a notice, and the next deployment of the site (any push that
rebuilds it, or a redeploy from the Vercel dashboard) picks the release up. A tag or GitHub release cannot trigger
this instead: the release workflow creates them with `GITHUB_TOKEN`, whose events start no workflows.
