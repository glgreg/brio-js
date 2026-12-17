## Tasks

The game project is `packages/mcp/tests/fixtures/coin-run` (entry `src/game.ts`, which exports `createGame(options)`). Definitions for the runtime tasks: the game is created with `createGame({ headless: true, seed: S })` and its loading finishes; a "frame" is one call of `game.step(1 / 60)`; "holding a key from frame 0" means the key goes down before the first step and stays down; frames are counted from 1.

- D1. In the installed `@brio-js/core`, which values does `BrioMaterialOptions.shading` accept, what is its default, and what is the default of `alphaCutoff`?
- D2. A game needs several checkpoints at once. Which `BrioGame` call creates a checkpoint that can still be restored after newer checkpoints are created (name the call and its return type), and what does `restoreCheckpoint` return when given a handle it does not know?
- D3. Which `BrioGameConfig` option runs a game without a canvas, DOM listeners or animation frames, and which `BrioGame` members throw or reject in that mode?
- R1. Seed 7, no input. After 150 frames, what is the slime's x position (2 decimals)?
- R2. Seed 7, holding ArrowRight from frame 0. After 240 frames, what are the values of the `hud` state store (score, coins, lives, hits), and which coins remain uncollected?
- R3. Seed 7, holding ArrowRight from frame 0. At which frame does `hits` first become 1?
- R4. Seed 42, holding ArrowRight and Space (jump) from frame 0. After 300 frames, what are `hud.score` and `hud.coins`, and the player's position (x, y)?

## Answer format

End your reply with one JSON object and nothing after it:
{"D1": "...", "D2": "...", "D3": "...", "R1": 0.00, "R2": {"score": 0, "coins": 0, "lives": 0, "hits": 0, "remaining": ["..."]}, "R3": 0, "R4": {"score": 0, "coins": 0, "x": 0, "y": 0}, "confidence": {"D1": "high|medium|low", ...}, "method": {"D1": "one line on how you found it", ...}}
Answer every task; if you cannot determine a value, give your best estimate and mark it low confidence.
