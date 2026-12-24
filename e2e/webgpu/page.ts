import type { BrioGame, BrioShaderOptions, RenderBackend } from "../../src/index";
import type { WebGPUBackend } from "../../src/rendering/WebGPUBackend";

/** Result of `compare()` in `e2e/pages/parity.js`. */
export interface Comparison {
    /** Number of pixels of the image. */
    pixels: number;
    /** Pixels with a channel that differs by more than 2 levels. */
    off2: number;
    /** Pixels with a channel that differs by more than 8 levels. */
    off8: number;
    /** Largest difference of a channel. */
    max: number;
    /** Largest difference away from edges. */
    flatMax: number;
    /** Distinct colors of the first image. */
    colors: number;
}

/** A scene of `e2e/pages/parity.js`. */
export interface ParityScene {
    size?: [number, number];
    preload: Parameters<BrioGame["preload"]>[0];
    load: Parameters<BrioGame["load"]>[0];
}

/** Module `e2e/pages/parity.js`, imported inside the page. */
export interface ParityPage {
    B: typeof import("../../src/index");
    WebGPUBackend: typeof WebGPUBackend;
    scenes: Record<string, ParityScene>;
    disableAntialiasing(): void;
    useCompatibilityDevice(): void;
    settle(backend: RenderBackend | undefined): Promise<void>;
    start(scene: ParityScene, backend: string): Promise<BrioGame>;
    startShader(options: BrioShaderOptions | undefined, backend: string): Promise<BrioGame>;
    pixels(game: BrioGame): ImageData;
    compare(a: ImageData, b: ImageData): Comparison;
    compareScene(name: string): Promise<
        Comparison & {
            drawCalls: [number, number];
            triangles: [number, number];
            images: [string, string];
        }
    >;
    decode(url: string): Promise<ImageData>;
}
