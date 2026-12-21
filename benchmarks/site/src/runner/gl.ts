// Remembers the WebGL2 context the engine creates. Releases up to 0.3.0 have neither `RenderBackend.finish()` nor a
// public `WebGL2Backend.context`, so the runner waits for the GPU and releases the context through the one it saw
// created. Each run has its own page (see src/frame.ts), so wrapping `getContext` affects nothing else.
let last: WebGL2RenderingContext | null = null;
let installed = false;

export function captureWebGL2Contexts(): void {
    if (installed) return;
    installed = true;
    const original = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, type: string, options?: unknown) => RenderingContext | null;
    const wrapped = function (this: HTMLCanvasElement, type: string, options?: unknown): RenderingContext | null {
        const context = original.call(this, type, options);
        if (type === "webgl2" && context) last = context as WebGL2RenderingContext;
        return context;
    };
    HTMLCanvasElement.prototype.getContext = wrapped as typeof HTMLCanvasElement.prototype.getContext;
}

/** The last WebGL2 context created since the previous call, then forgets it. */
export function takeWebGL2Context(): WebGL2RenderingContext | null {
    const context = last;
    last = null;
    return context;
}
