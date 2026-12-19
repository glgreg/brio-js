import type { CanvasFPSPosition } from "../game/BrioSpriteRenderer";
import type { CompositorStats } from "../rendering/BrioCompositor";
import type { BrioProfiler } from "./BrioProfiler";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const FONT_SIZE = 11;
const LINE_HEIGHT = 14;
const PADDING = 6;
const MARGIN = 8;

/** Fixed-width text of a number of milliseconds. */
function ms(value: number): string {
    return value.toFixed(2).padStart(6);
}

/** Compact count (`1.2k`, `3.4M`). */
function count(value: number): string {
    if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
    if (value >= 1e4) return `${Math.round(value / 1e3)}k`;
    if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
    return String(value);
}

/**
 * Lines of the statistics overlay: frame and part times, GPU time, draw counts and the slowest systems.
 *
 * @internal Exported for tests.
 */
export function statsOverlayLines(
    profile: BrioProfiler,
    stats: Readonly<CompositorStats>,
    fps: number,
    systems: number,
): string[] {
    const frame = profile.section("frame");
    const gpu = profile.gpu;
    const lines = [
        `frame  ${ms(frame)} ms  ${fps.toFixed(0).padStart(3)} fps`,
        `fixed  ${ms(profile.section("fixed"))}  update ${ms(profile.section("update"))}`,
        `coll.  ${ms(profile.section("collisions"))}  render ${ms(profile.section("render"))}`,
        `gpu    ${gpu === undefined ? "   n/a" : ms(gpu)}`,
        `2D     ${count(stats.objectsDrawn)} drawn, ${count(stats.objectsCulled)} culled`,
    ];
    if (stats.passes3D > 0) {
        lines.push(
            `3D     ${count(stats.objects3DDrawn)} drawn, ${count(stats.objects3DCulled)} culled`,
            `       ${count(stats.drawCalls3D)} calls, ${count(stats.triangles3D)} tris`,
        );
        if (stats.instancedDraws3D > 0) {
            lines.push(
                `       ${count(stats.instances3D)} instanced in ${count(stats.instancedDraws3D)} calls`,
            );
        }
    }
    const timings = profile.systems;
    const shown = Math.min(systems, timings.length);
    for (let i = 0; i < shown; i++) {
        const timing = timings[i];
        const name = timing.name.length > 14 ? `${timing.name.slice(0, 13)}~` : timing.name;
        lines.push(`${name.padEnd(14)} ${ms(timing.ms)}`);
    }
    return lines;
}

/**
 * Draws the statistics overlay of `game.debugging.stats` in a corner of the logical game area.
 *
 * @internal Called by `BrioGame.renderFrame()` while the overlay is enabled.
 */
export function drawStatsOverlay(
    ctx: Context2D,
    gameWidth: number,
    gameHeight: number,
    position: CanvasFPSPosition,
    lines: readonly string[],
): void {
    ctx.save();
    ctx.font = `${FONT_SIZE}px monospace`;
    ctx.textBaseline = "top";
    let width = 0;
    for (let i = 0; i < lines.length; i++) {
        const lineWidth = ctx.measureText(lines[i]).width;
        if (lineWidth > width) width = lineWidth;
    }
    const boxWidth = Math.ceil(width) + PADDING * 2;
    const boxHeight = lines.length * LINE_HEIGHT + PADDING * 2;
    const [horizontal, vertical] = position.split("-");
    const x =
        horizontal === "left"
            ? MARGIN
            : horizontal === "right"
              ? gameWidth - boxWidth - MARGIN
              : (gameWidth - boxWidth) / 2;
    const y =
        vertical === "top"
            ? MARGIN
            : vertical === "bottom"
              ? gameHeight - boxHeight - MARGIN
              : (gameHeight - boxHeight) / 2;
    ctx.globalAlpha = 1;
    ctx.fillStyle = "rgba(15, 23, 42, 0.8)";
    ctx.fillRect(x, y, boxWidth, boxHeight);
    ctx.fillStyle = "#e2e8f0";
    for (let i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i], x + PADDING, y + PADDING + i * LINE_HEIGHT);
    }
    ctx.restore();
}
