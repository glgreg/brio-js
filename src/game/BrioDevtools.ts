import type { BrioGame } from "./BrioGame";
import { BrioConsole } from "../debugging/BrioConsole";

/**
 * Version of the contract between `BrioGame` and a devtools hook. Tools that install a hook (the browser bridge of
 * `@brio-js/mcp`) compare it with their own and refuse a different major version.
 */
export const BRIO_DEVTOOLS_PROTOCOL = 1;

/**
 * Hook that developer and agent tools install on `globalThis.__BRIO_DEVTOOLS_HOOK__` before game code runs. Every
 * `BrioGame` announces itself to it once, at the end of its constructor, and again when it ends. Without a hook the
 * cost is one property read; game code never imports a tool, so production builds contain none.
 *
 * @example
 * ```ts
 * globalThis.__BRIO_DEVTOOLS_HOOK__ = {
 *     protocol: BRIO_DEVTOOLS_PROTOCOL,
 *     attach: (game) => console.log("game created", game.width, game.height),
 * };
 * ```
 */
export interface BrioDevtoolsHook {
    /** `BRIO_DEVTOOLS_PROTOCOL` the hook was written for. */
    protocol: number;
    /** Called once per game, at the end of its constructor. */
    attach(game: BrioGame): void;
    /** Called when the game ends (`game.end()`). */
    detach?(game: BrioGame): void;
}

declare global {
    /** Devtools hook read by every `BrioGame` (see `BrioDevtoolsHook`). */
    var __BRIO_DEVTOOLS_HOOK__: BrioDevtoolsHook | undefined;
}

/**
 * Announces a game to the devtools hook when one is installed. A hook that throws is reported and ignored, so a
 * broken tool never stops a game.
 *
 * @param game Game to announce
 * @param event `"attach"` after construction, `"detach"` when the game ends
 */
export function notifyDevtools(game: BrioGame, event: "attach" | "detach"): void {
    const hook = globalThis.__BRIO_DEVTOOLS_HOOK__;
    if (hook === undefined) return;
    try {
        if (event === "attach") hook.attach(game);
        else hook.detach?.(game);
    } catch (error) {
        BrioConsole.report("warn", "BrioJS: the devtools hook failed.", error);
    }
}
