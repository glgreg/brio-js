import { vi } from "vitest";
import { fake } from "./fake";

/** A single recorded 2D context call (`name` + arguments, and the styles set when it was made). */
export interface RecordedCall {
    name: string;
    args: unknown[];
    fillStyle?: unknown;
    strokeStyle?: unknown;
}

const METHODS = [
    "save",
    "restore",
    "scale",
    "translate",
    "rotate",
    "transform",
    "setTransform",
    "clearRect",
    "fillRect",
    "drawImage",
    "beginPath",
    "closePath",
    "moveTo",
    "lineTo",
    "rect",
    "arc",
    "clip",
    "fill",
    "stroke",
    "fillText",
    "strokeText",
    "reset",
] as const;

/**
 * Creates a fake `CanvasRenderingContext2D` that records every method call in order,
 * so tests can assert the exact draw sequence produced by the compositor.
 *
 * @returns The fake context and its call log
 */
export function createRecordingContext(): {
    ctx: CanvasRenderingContext2D;
    calls: RecordedCall[];
    count: (name: string) => number;
    /** The `fillStyle` of every `fill` call, or the `strokeStyle` of every `stroke` call, in order. */
    styles: (name: "fill" | "stroke") => string[];
    clear: () => void;
} {
    const calls: RecordedCall[] = [];
    const ctx: Record<string, unknown> = {
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "medium",
        globalAlpha: 1,
        lineWidth: 1,
        strokeStyle: "#000",
        fillStyle: "#000",
        font: "16px monospace",
        textRendering: "auto",
    };
    for (const name of METHODS) {
        ctx[name] = vi.fn((...args: unknown[]) => {
            calls.push({ name, args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle });
        });
    }
    // Monospace estimate, enough for layout code that sizes boxes around text
    ctx.measureText = vi.fn((text: string) => ({ width: String(text).length * 6 }));
    return {
        ctx: fake<CanvasRenderingContext2D>(ctx),
        calls,
        count: (name: string) => calls.filter((c) => c.name === name).length,
        styles: (name) =>
            calls
                .filter((c) => c.name === name)
                .map((c) => String(name === "fill" ? c.fillStyle : c.strokeStyle)),
        clear: () => {
            calls.length = 0;
        },
    };
}
