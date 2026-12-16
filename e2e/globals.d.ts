import type { BrioStorage, BrioTextReveal } from "../src/index";
import type { BrioXR } from "../packages/xr/src/index";

/**
 * Values the e2e pages and page scripts put on `window`, so the specs read them with their types. Each page sets only
 * its own, so they are optional: read them through `window.__must()`.
 */
declare global {
    interface Window {
        /** The text reveal of the visual novel example. */
        brioReveal?: BrioTextReveal;
        /** The storage class, exposed by the file storage spec. */
        BrioStorage?: typeof BrioStorage;
        /** Reports what a page observed (clicks, input states), for the DOM root and touch specs. */
        probe?: () => Record<string, unknown>;
        /** Interface messages a page logged. */
        uiLog?: string[];
        /** The WebGL2 context of the backend, captured by the orbit gallery spec. */
        __brioBackendGL?: WebGL2RenderingContext;
        /** The context-loss extension of that context. */
        __brioLoseContext?: WEBGL_lose_context;
        /** Runs `n` frames of the heap scenario. */
        __run?: (n: number) => void;
        /** The XR controller of the XR spec. */
        brioXR?: BrioXR;
        /** Number of `update()` calls of the XR spec's game. */
        brioUpdates?: () => number;
    }
}

export {};
