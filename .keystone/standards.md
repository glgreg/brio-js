# Engineering Standards

## 1. Version Control

### Branches

- `main` holds released code; `develop` integrates finished work; work happens on `feat/*`, `fix/*`, `chore/*`
  branches merged into `develop` through pull requests, and `develop` is merged into `main` for releases.
- `tcc` is a frozen archive of the academic artifacts: it is not a base for work, and it is merged into only when a
  maintainer asks. Nothing on `develop` or `main` depends on it. `refactor` is the historical rewrite branch.

### Commit Messages

- **Format**: `<type>(<scope>): <short summary>`, scope optional, summary in English, imperative mood, no emojis
  (e.g. `feat(math): add seeded deterministic BrioRandom (xoshiro128**)`).
- **Language**: commits, pull requests and every text in the repository (code, comments, docs, stones) are written in
  English. Commit history up to 2026-10-28 is in Portuguese; `TODO.md` and the architecture documents were translated
  for v0.2.
- **Types**: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`.
- **Scope**: the affected module, matching a stone id when one exists (`core`, `math`, `cameras`, `release`,
  `examples`, ...).
- Commits are atomic: one logical change each.
- No AI authorship: no `Co-Authored-By` trailers or "Generated with" lines in commits, PRs, issues or releases
  (see `CLAUDE.md` and `.claude/settings.json`).

### Pull Requests

- A concise summary of the change and its motivation.
- A link to the issue or ticket when one exists.
- Impact analysis: affected stones (`keystone stone show <id>` lists the impact set) and public API changes, which
  also go into `CHANGELOG.md`.
- Test evidence: `npm run check` (typecheck, Vitest, build) passes locally before every push; CI repeats it on
  Node 22 and 24. Changes to rendering, input or the examples also run `npm run test:e2e`.

## 2. Code Conventions

- **Prefix rule** (2026-12-15): every new public class, error class and options or state type of a public class
  (`BrioGame`, `BrioModelLimitError`, `BrioRigidBodyOptions`) carries the `Brio` prefix, so user code does not
  collide with engine names (`Game`, `Sprite`, `Timer` are common in games) and the API keeps one voice. Plain data
  shapes and unions that are not tied to one class (`Vec2`, `CSSColor`, `KeyboardKey`) and engine internals that the
  "Before 1.0" review of `docs/ROADMAP.md` may stop exporting (`ECSWorld`, `WebGL2Backend`) may stay unprefixed. A
  rename of a released name keeps the old one as a `@deprecated` alias until 1.0.
- **Diagnostics**: engine code never calls `console` directly. A message a game's console controls goes through
  `game.debugging.console` (`out()`, `error()`); a diagnostic that must show even with that console disabled (a frame
  or listener that threw, a failed shader, an unknown bus, a request without a handler) goes through
  `BrioConsole.report()`, which `BrioConsole.diagnostics = false` silences. `tests/base/ConsoleRule.test.ts` fails on a
  direct call.
- **Naming**: public classes are prefixed `Brio` and use PascalCase; methods and properties use camelCase; asset and
  object identifiers follow `spr_`, `obj_`, `mesh_`, `mat_` style prefixes in examples. Canonical names come from
  `GLOSSARY.md` (`trigger`, never `sensor`; `BrioAtlas`, never `BrioSpriteAtlas`; `BrioConsole`, never `BrioLogger`).
- **Formatting**: Prettier (`.prettierrc`: 4 spaces, width 100, semicolons).
- **Types**: strict TypeScript; template literal types, discriminated unions and generics where they improve
  autocompletion. Code never escapes the checker, in `src/`, `tests/`, `e2e/` or `showcase/`: no `any` (written or
  inferred: a `JSON.parse` result or other `any` value is annotated `unknown` and narrowed), no non-null assertions
  (`value!`: check the value or throw), no double assertions (`x as unknown as T`), no `Function` or `Object` types
  and no `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` (type tests use `expectTypeOf`). Tests name a test double
  or a deliberately invalid input only through `fake()` / `invalid()` in `tests/helpers/fake.ts`, and unwrap an
  optional value with `must()`. A single `as` is kept for a value whose type the code cannot check (a generic
  storage read, a module served as plain JavaScript) and says why next to it. `npm run typecheck` runs
  `scripts/check-type-escapes.mjs` after both TypeScript projects (`tsconfig.json`, `tsconfig.tests.json`), and the
  showcase build runs it on `showcase/tsconfig.json`.
- **Performance**: zero allocation in the game loop; dense arrays and module-level comparators in hot paths.
- **Numbers in hot paths**: numeric private fields have an initializer (`#x: number = 0`), because a field declared
  without one starts as `undefined` and V8 then boxes every floating-point write to it. Code that runs per object
  per frame passes objects or typed arrays between functions instead of loose floating-point arguments and return
  values, which are boxed whenever the call is not inlined. Lists reused every frame keep their length and track a
  count (`length = 0` drops their storage) and are cleared with a loop, not `fill(undefined, ...)`, after which
  V8 allocated on the next stores. Scratch vectors written every frame are `ScratchVec2` (`src/math/scratch.ts`) or
  typed arrays, not `{ x: 0, y: 0 }` literals: the literals share one hidden class with every `{ x, y }` of the page,
  whose fields can become tagged and box every fractional store. Per-object loops read the position of a bound 2D
  transform with `copyPosition` / `getWorldPosition` (or straight from its ECS slot), not through `position.x`: the
  own accessors of a bound `BrioVec2` / `BrioVec3` are not inlined by V8 and box every fractional value they return.
  Sort comparators return `-1`, `0` or `1`, not a fractional difference. A large method does not get small
  number-taking helpers inlined, so it writes the numbers into a scratch object at the call site (as
  `BrioCharacterBody` does with its `query` and `shift`). Code that runs once per frame rather than per object stays
  longer in the tiers that box every double; heap measurements of it need a longer warm-up. `e2e/heap.spec.ts` and
  `e2e/tools/profile-allocations.mjs` find violations.
- **Paths**: relative references (`./`, `../`) in code and docs, never machine-local absolute paths.
- No emojis in code or documentation.
- **Third-party code**: adapted files carry the header defined in ADR 0007, and their notice lives in
  `THIRD_PARTY_NOTICES.md`.

## 3. Testing

- Vitest + jsdom; `tests/` mirrors `src/` by module.
- Logic-dense code (ECS, math, serialization, loaders, collision) has unit tests; regressions get a test that
  reproduces them (e.g. mesh winding for every primitive).
- Browser behavior is tested end to end with Playwright (`e2e/`, `npm run test:e2e`): every `examples/` project is
  loaded in Chromium (SwiftShader WebGL2, so pixels match on any host) and checked for page errors, input handling,
  gameplay rules and golden screenshots with a frozen clock (`page.clock`), plus WebGL context loss and a high-DPI
  run. Golden frames hide `BrioText` (glyphs depend on the host fonts) and are regenerated with
  `npm run test:e2e:update`; the CI image (`mcr.microsoft.com/playwright`, Ubuntu) renders them pixel-identically.
  Firefox and WebKit run opt-in with `BRIO_E2E_ALL_BROWSERS=1`.
- Unit tests cover what jsdom can observe (draw call sequences through `tests/helpers/recordingContext.ts`, fake
  WebGL2 and Web Audio); anything that depends on real rasterization belongs in `e2e/`.
- The package content is validated with `npm pack --dry-run` in CI.

## 4. Documentation

- Every public class, method, function, interface, type and property has TSDoc (`@param`, `@returns`, `@default`,
  `@example`), so editors and agents see usage inline.
- Comments explain _why_, not _how_.
- Architecture decisions go to `docs/adr/`; module invariants live in stones; user-facing changes go to
  `CHANGELOG.md`; known issues and plans to `docs/ROADMAP.md`.
