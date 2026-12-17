# MCP Evaluation: tools against reading the code

Status: **Measured** on 2026-12-17, against `@brio-js/mcp` 0.1.0 (M-01, M-03 and M-04 of
[`MCP_PACKAGE_PLAN.md`](../plans/MCP_PACKAGE_PLAN.md)) and `@brio-js/core` 0.3.0 with the M-02 agent surface. It
answers one question: does an agent that uses the MCP server answer questions about a BrioJS game more correctly or
more cheaply than an agent that only reads the code and the documentation?

## 1. Setup

- **Project.** `packages/mcp/tests/fixtures/coin-run`, a small original 2D platformer written for the evaluation
  and the package tests: a player that runs and jumps, a slime that patrols, eight coins placed with the seeded
  `game.random`, and a `hud` state store. Its entry exports `createGame(options)`.
- **Tasks.** Seven tasks with a known answer ([`packages/mcp/eval/tasks.md`](../../packages/mcp/eval/tasks.md)).
  Three are about the API (D1 material options, D2 checkpoint handles, D3 the headless mode). Four are about runtime
  behavior that cannot be read off the code without simulating it (R1 a position after 150 frames, R2 store values
  and remaining coins after 240 frames of input, R3 the first frame of a hit, R4 a seeded run with jumps). The
  ground truth came from the headless runtime and was checked by hand where possible (R1: 320 + 150 x 70/60 = 495).
- **Conditions.**
  - **A, code only.** The agent may read the whole repository (engine source, `dist`, documentation, fixture) and
    run its own scripts, but not the MCP package's source or tools.
  - **B, MCP.** The agent uses the server (profile `play`) and may read the fixture's own source, but not the
    engine repository, and may not run its own scripts against the engine.
- **Agents.** Claude Code general-purpose subagents on the three model tiers (haiku, sonnet, opus), one run per
  model and condition, started at the same time with the same instructions apart from the condition.
- **Bridge.** Subagents cannot load an MCP server as native tools in this harness, so condition B called it
  through `packages/mcp/eval/proxy.mjs` (a real MCP client of the SDK, protocol 2026-07-28, that logs every call)
  and `eval/mcp.mjs` from the shell. The tools, schemas and results are the ones a native client gets; only the
  transport around them differs.

## 2. Results

Correct answers out of 7 (D3 counts as correct only with all four members: the `canvas` getter, `useMouse()`,
`useTouch()` and `captureFrame()`).

| Run | Model | Correct | Tokens | Tool calls | Time | MCP calls (result size) |
| --- | --- | --- | --- | --- | --- | --- |
| A | haiku | 7 | 109.6k | 19 | 62 s | - |
| A | sonnet | 7 | 101.6k | 15 | 59 s | - |
| A | opus | 7 | 109.2k | 18 | 80 s | - |
| B, round 1 | haiku | 6 (D3 partial) | 106.0k | 17 | 66 s | 101 (77 KB) |
| B, round 1 | sonnet | 6 (D3 partial) | 97.4k | 12 | 65 s | 506 (187 KB) |
| B, round 1 | opus | no answer | - | - | - | 401 (104 KB) before the run stopped on a usage limit |
| B, round 2 | haiku | 7 | 111.2k | 19 | 81 s | 117 (115 KB) |
| B, round 2 | sonnet | 7 | 94.8k | 10 | 69 s | 501 (142 KB) |
| B, round 2 | opus | 7 | 100.6k | 11 | 61 s | 102 (66 KB) |

Tokens are the subagent's total, which includes the same fixed system prompt and tool definitions in every run.
The server spent under one second in total per run (sum of call durations).

**Round 1 to round 2.** In round 1, both MCP runs that finished missed part of D3 and only inferred D2's `false`
from the `boolean` return type, while every code-only run read both facts from the source. The cause was the
documentation index: `dist/meta/api.json` kept summaries and examples but dropped the `@returns` and `@throws`
tags, and the headless throws of `canvas`, `useMouse()` and `useTouch()` were only in code, not in their doc
comments. Round 2 ran after fixing both (the index now keeps `returns` and `throws`, and those members document
the headless case). Round 1 of opus ended on an account usage limit and is not scored.

## 3. Findings

1. **No measurable gain in correctness.** With the fixed index, both conditions answered every task correctly on
   every model tier. Before the fix the MCP condition was worse: an index is a lossy copy of the source, and an
   agent that can only see the copy cannot recover what it dropped.
2. **No measurable gain in cost.** Tokens are within about 10% across all runs, in no consistent direction
   (sonnet and opus used 7-8% fewer with MCP in round 2; haiku used 3% fewer in round 1 and 1.5% more in round 2). Sonnet and opus made fewer tool calls with MCP
   (10-11 against 15-18); haiku made the same number. Wall time was similar. One run per cell cannot separate
   differences this small from noise.
3. **The code-only agents reached the runtime answers through the engine's headless mode, not by reasoning.**
   All three wrote a short harness that bundles the fixture with esbuild, creates the game with `headless: true`,
   injects keys with `game.input.inject()` and calls `game.step()`, which is exactly what the MCP runtime does.
   That core surface (M-02) is what made the runtime tasks answerable in both conditions; without it neither
   condition had a way to run the game in Node.
4. **The MCP runtime has a trap that code reading does not.** One MCP run restored a checkpoint, kept stepping and
   saw different hits from a fresh run: the fixture keeps its invulnerability timer in a closure, which checkpoints
   do not restore (the tool description says so; core checkpoints cover the ECS state and the MCP layer adds state
   stores). The agent noticed and switched to fresh runs. A code-only agent re-runs its script from the start and
   does not meet this.
5. **Agents use the runtime in fine steps.** Sonnet stepped one frame at a time for R3 in both rounds (about 500
   calls); the others bisected (about 100 calls). Each call is cheap for the server, and the agents batched them
   in one shell loop, so this did not show in tool calls; a native client would pay one model turn per call.
   `brio_game_step` could accept a stop condition (for example "until store `hud.hits` changes") so a search like
   R3 is one call.

## 4. What the evaluation does not show

- **Native clients.** Calls went through a shell bridge, so the agents could loop over tools inside one command.
  A client that exposes the tools natively makes each call a model turn, which raises the cost of fine stepping
  (finding 5) and lowers the cost of a single lookup.
- **Agents without a shell or a source tree.** Every agent here could read the engine's source and run Node.
  The cases where the server is the only way in (a chat client without a terminal, an agent in a sandbox that may
  not execute project code, a project that has the engine only as an installed package) were not measured; there
  the comparison is MCP against reading `.d.ts` files without running anything.
- **Larger projects and longer tasks.** A small fixture and short questions favor reading code. The tools that
  scale with the project (inspection filters, diffs between checkpoints, the console) were barely exercised.
- **Variance.** One run per cell. The same comparison should be repeated with several runs per cell, other
  projects, and tasks written by someone who did not write the server.

## 5. Consequences for the plan

- The objective gain measured here comes from the core agent surface (headless mode, introspection, input
  injection), which helps every agent with or without the server. The server adds no measured gain for agents that
  can read the source and run scripts; its value for agents that cannot remains to be measured.
- The documentation index must not drop information that the source has: `returns` and `throws` are now kept, and
  a test of the MCP package should compare the index against a sample of doc comments.
- Candidates for the next packages: a stop condition for `brio_game_step` (finding 5), and either checkpoints that
  cover more game state or a clearer error when a restored run diverges (finding 4). Both are maintainer decisions.
- The bridge (`packages/mcp/eval/`) and the task sheet stay in the repository so the evaluation can be repeated.
