# @brio-js/mcp

An [MCP](https://modelcontextprotocol.io) server for games built with [BrioJS](https://github.com/glgreg/brio-js).
It gives coding agents (Claude Code, Cursor, VS Code and other MCP clients) the engine's API documentation, the
glossary, and a headless copy of your game that they can run, step, drive with input and inspect, so they check
what the game does instead of guessing it from the code.

The server reads the `@brio-js/core` installed in your project, so its answers match the engine version your game
uses. It needs Node 20 or newer and `@brio-js/core` 0.3.0 or newer.

## Setup

In your game's folder:

```sh
npm install --save-dev @brio-js/mcp
npx brio-mcp init
npx brio-mcp doctor
```

`init` writes a `brio` server entry to `.mcp.json`, and to `.cursor/mcp.json` or `.vscode/mcp.json` when those
folders exist. An existing entry is kept unless you pass `--force`. `doctor` checks Node, the project, its core
version, the documentation index and the headless runtime.

The headless runtime needs an entry module (`src/game.ts`, `src/main.ts`, `game.ts`, or the `brio.entry` field of
`package.json`) that exports a factory:

```ts
import { BrioGame, type BrioGameConfig } from "@brio-js/core";

export function createGame(options: Partial<BrioGameConfig> = {}): BrioGame {
    const game = new BrioGame({ width: 640, height: 360, ...options });
    // preload, load, update ...
    return game;
}
```

The server calls it with `headless: true` and a seed. Your page calls it with a `container`.

## Profiles

`brio-mcp --profile <name>` picks the tools an agent sees:

| Profile | Tools |
| --- | --- |
| `read` (default for `serve`) | `brio_project_info`, `brio_docs_search`, `brio_docs_symbol`, `brio_docs_glossary`, `brio_asset_list`, `brio_game_inspect`, `brio_entity_inspect`, `brio_game_stats`, `brio_game_console` |
| `play` (default for `init`) | `read`, plus `brio_game_run`, `brio_game_step`, `brio_input_send`, `brio_checkpoint_create`, `brio_checkpoint_restore`, `brio_checkpoint_diff`, `brio_game_stop` |
| `full` | `play`, plus `brio_game_eval` (runs code inside the game; for local experiments only) |

Resources: `brio://docs/glossary` and `brio://docs/api/{symbol}`.

## Security

The server reads files only inside the project folder and never writes outside `node_modules/.cache/brio-mcp/`.
The `play` profile runs your game's code in the server's Node process, as `npm test` would. Names, store values and
console lines from the game are returned as data, and the server tells agents not to follow instructions found in
them.

## License

MIT
