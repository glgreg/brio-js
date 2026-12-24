# Benchmarks

Scripted scenes that measure the engine the same way on every run (package F-03 of
[`GAME_LIFECYCLE_PLAN.md`](../docs/plans/GAME_LIFECYCLE_PLAN.md)). A performance claim in a plan, a stone or a pull
request cites a result file produced here.

For measurements on a player's own machine, with complete scenes built from real assets, see the benchmark website
<https://bm.briojs.gregorium.com> ([`brio-js/benchmark`](https://github.com/brio-js/benchmark)).

## Running

```bash
npm run bench
```

```bash
node benchmarks/run.mjs --scenes sprites-10k,meshes-2k-20 --runs 3 --frames 300
```

`npm run bench` builds `dist/` first; `node benchmarks/run.mjs` expects it built. Options: `--scenes`, `--runs`
(fresh page per run, default 5), `--frames` (measured frames per run, default 600), `--warmup` (default 120),
`--out`, `--backend` (`auto`, `webgpu`, `webgl2` or `canvas2d`; the run fails if a scene gets another one), `--gpu` (use the machine's GPU instead of SwiftShader), `--browser-path` (another Chromium executable),
`--no-bundles`.

Results go to `benchmarks/results/<date>-<commit>.json` (ignored by Git). In CI the suite has its own workflow,
`.github/workflows/benchmark.yml`, because it takes about 40 minutes under SwiftShader and gates nothing: it runs by
hand (Actions, Benchmarks, Run workflow, with a choice of scenes, runs and frames), on pull requests labelled
`benchmark`, and on pushes to `main`, so every release keeps one result. The JSON is kept as the `benchmark-results`
artifact for 90 days.

To compare two backends, run each one with the same options and compare the files:

```bash
node benchmarks/run.mjs --backend webgl2 --out webgl2.json
```

```bash
node benchmarks/run.mjs --backend webgpu --out webgpu.json
```

Without a WebGPU adapter in the browser, `auto` measures WebGL2; every scene of the result names its `backend`.

## What is measured

| Field                           | Meaning                                                                                                                                                           |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frameMs`                       | Main-thread time of `tick()` plus `game.step(1 / 60)` per frame, over all runs: median, p95, min, max, interquartile range, and the median of the per-run medians |
| `runMedianSpreadMs`             | Largest minus smallest per-run median: how stable the machine was                                                                                                 |
| `drawCalls`, `triangles`        | Counters of the 3D backend for the last frame (`null` for 2D scenes, drawn by the Canvas2D compositor)                                                            |
| `objectsDrawn`, `objectsCulled` | `game.renderStats` for the last frame                                                                                                                             |
| `instances`, `instancedDraws`   | `renderStats.instances3D` and `instancedDraws3D` for the last frame: instances drawn through instanced calls, and those calls                                     |
| `heapGrowthBytesPerRun`         | Used JS heap after the measured frames minus before, both after a forced garbage collection                                                                       |
| `bundles`                       | Minified size of a minimal game per preset (`2d`, `3d`, `hybrid`, from `bundle/`), raw and gzip, with the chunks loaded later through `import()` counted apart    |

Each result records the machine, the browser and its renderer string, Node, the commit and whether `src/` had
uncommitted changes. Scenes whose engine feature does not exist yet are listed with `pending` and the package that
will make them measurable; nothing stands in for them.

## Reading the numbers

- **Compare results from the same machine and rendering mode only.** By default the browser renders with
  SwiftShader, a CPU implementation of the GPU, so the numbers on a CI runner say more about the CPU than about a
  GPU, and they include rasterization done on the CPU. Use `--gpu` on a desktop machine for numbers that resemble a
  player's.
- `frameMs` is CPU time of the main thread. WebGL work queued by a frame may finish later on the GPU process; the
  2D composite of the WebGL canvas makes most of it synchronous in practice, but not all.
- That is why `frameMs` does not compare WebGPU with WebGL2: a WebGPU frame returns before the GPU has drawn it, and the
  queue shows up as a high p95 instead. The benchmark website compares backends, with the wait included.
- Allocation per frame is checked separately, with a stricter method, by `e2e/heap.spec.ts`.

## Scenes

Defined in [`scenes.js`](./scenes.js), built with the public API only:

| Id                       | Content                                                | Notes                                 |
| ------------------------ | ------------------------------------------------------ | ------------------------------------- |
| `sprites-10k`            | 10,000 moving sprites on one dynamic layer             | GPU 2D renderer (T-01)                |
| `sprites-10k-canvas2d`   | The same scene with `renderer2D: "canvas2d"`           | The 2D canvas path, for comparison    |
| `sprites-50k`            | 50,000 moving sprites on one dynamic layer             | GPU 2D renderer, WP-35 acceptance     |
| `sprites-50k-canvas2d`   | The same scene with `renderer2D: "canvas2d"`           | The 2D canvas path, for comparison    |
| `meshes-4k-static`       | 4,000 static lit cubes                                 | Automatic instancing (R-08 slice 1)   |
| `meshes-4k-instanced`    | The same cubes as one `BrioInstancedMesh`              | Explicit instancing (R-08 slice 2)    |
| `props-10k-static-batch` | 10,000 two-box trees as one `BrioStaticBatch`          | Static batches (R-08 slice 3, DL-09)  |
| `meshes-2k-20`           | 2,000 rotating objects over 20 meshes and 20 materials | The automatic instancing case of R-08 |
| `instances-10k-20`       | 10,000 instances of 20 meshes under a panning camera   | Grid culling, R-08 acceptance         |
| `meshes-1k-split4`       | 1,000 static cubes seen by 4 quarter-screen cameras    | One composite per frame (R-01, D-09)  |
| `meshes-4k-hierarchy`    | 4,000 cubes in 500 chains of 8; every root turns       | The transform hierarchy pass of WP-08 |
| `skinned-16`             | 16 skinned characters                                  | Pending A-03                          |
| `post-processed`         | One scene through the effect chain                     | Pending R-06                          |

Add a scene when a package needs a measurement, and keep existing ids stable so results stay comparable.
