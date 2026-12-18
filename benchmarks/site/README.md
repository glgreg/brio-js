# Brio Bench: the BrioJS benchmark site

A website that measures BrioJS in the browser with real game scenes built from openly licensed assets, and exports
every result as JSON. Deployed at <https://bm.briojs.gregorium.com>.

It complements [`benchmarks/run.mjs`](../README.md): that suite runs synthetic scenes headless in CI to catch
regressions; this site runs complete scenes on the player's own machine and GPU, the way a game runs, and reports
frame rate, frame times and pacing the way game benchmarks and frame-time tools do.

## Running it

```bash
cd benchmarks/site && bun install && bun run dev
```

Open <http://localhost:5180>. `bun run build` type-checks the site against the engine's declarations (generated
from `../../src` by `scripts/engine-types.mjs`) and builds `dist/`. The site bundles the engine straight from
`../../src`, so it always measures the commit it was built from; the commit is shown in the footer and stored in
every report.

Development aids:

- `/?preview=<id>&t=<seconds>[&w=1280&h=720][&fine][&clean][&play]` renders one frame of a scenario at a given
  time (`fine` pre-rolls at 1/60 s instead of 0.1 s steps; `play` keeps it running).
- `node scripts/capture.mjs <url> <dir> <id>@<t>,... [--clean] [--poster] [--fine] [--gpu]` takes screenshots
  through the preview mode with Playwright (set `CHROMIUM_PATH` to use a specific Chromium). The card posters in
  `public/posters/` come from `--clean --poster`.
- `node scripts/bake-characters.mjs <KayKit Adventurers folder> public/assets/characters` re-bakes the characters.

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

A run downloads as one file, `brio-bench-<engine version>-<mode>-<date>.json`, schema `brio-bench/1`
(`src/report.ts`):

| Field                     | Content                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `engine`                  | BrioJS version, commit, branch and build time of the site                                     |
| `device`                  | Browser, platform, CPU threads, memory class, GPU vendor and renderer, display size, pixel ratio and refresh rate, WebGL2 and GPU timer support |
| `settings`                | Pacing mode, rendered resolution, pixel ratio                                                 |
| `score`                   | Geometric mean of the average FPS of the completed scenarios                                  |
| `summary[]`               | Per scenario: average, 1% low, 0.1% low, minimum and peak FPS, median and p99 frame time, stutters |
| `scenarios[]`             | Everything the runner measured (`ScenarioResult` in `src/runner/runner.ts`), below            |

Per scenario:

| Field              | Meaning                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `fps`              | `average` (frames / wall time), `median`, `max` (peak), `min`, `low1` and `low01` (1000 / mean of the slowest 1% and 0.1% of frame times) |
| `frameMs`          | Frame time distribution: mean, standard deviation, min, p1, p5, p25, median, p75, p90, p95, p99, p99.9, max |
| `pacing`           | `jitterMs` (mean absolute change between consecutive frames) and its p95, `stutters` (frames over twice the mean of their 16 neighbours and 8 ms slower), `hitches` (frames over 50 ms), `stability` (share within 20% of the median), `within16ms`, `within33ms` |
| `cpu`              | Main-thread time per frame (`stepMs`) and the engine profiler's `updateMs` and `renderMs`                 |
| `gpuMs`            | GPU time of the 3D pass (`EXT_disjoint_timer_query_webgl2`), `null` where the browser hides it            |
| `rendering`        | Draw calls (3D GPU draws plus one per 2D object and tile chunk), triangles, objects drawn and culled      |
| `counters`         | Scenario workload per frame, such as live CPU particles, GPU particles, lights, sprites                   |
| `load`             | Build time, first frame, slowest warm-up frame (ms)                                                       |
| `memory`           | JS heap at start, end and peak (Chromium only)                                                            |
| `segments[]`       | The same summaries per part                                                                               |
| `series`           | Raw per-frame arrays: frame time, CPU time, GPU time, draw calls, triangles                               |

The site keeps the last runs in `localStorage` (without the raw series) and opens any report file to view it or to
compare it with another run.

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
`bun run build`.
