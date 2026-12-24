import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame, type BrioGameConfig } from "../../src/game/BrioGame";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import { Canvas2DBackend } from "../../src/rendering/Canvas2DBackend";
import type { RenderBackend, RenderBackendType } from "../../src/rendering/contracts/RenderBackend";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { WebGPUBackend } from "../../src/rendering/WebGPUBackend";
import { PlatformAdapter } from "../../src/tools/PlatformAdapter";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

// How a game picks its backend (ADR 0001): the first of WebGPU, WebGL2 and Canvas2D that starts, for 2D and 3D games,
// and when it changes afterwards (a GLSL-only shader, a lost device).

const GLSL = { fragment: "void surface(inout BrioSurface s) {}" };
const WGSL = { fragment: "fn surface(s: ptr<function, BrioSurface>) {}" };

let created: RenderBackend[];
let working: Set<RenderBackendType>;
let reports: string[];
let games: BrioGame[];

function backendDouble(type: RenderBackendType): RenderBackend {
    const gpu = type !== "canvas2d";
    const backend = fake<RenderBackend>({
        backendType: type,
        capabilities: { gpu, sprites2D: gpu },
        init: vi.fn(async () => working.has(type)),
        dispose: vi.fn(),
        beginPass: vi.fn(),
        submit: vi.fn(),
        endPass: vi.fn(),
        present: vi.fn(),
        finish: vi.fn(),
        setLights: vi.fn(),
        beginSprites: vi.fn(() => gpu),
        drawSprite: vi.fn(() => true),
        endSprites: vi.fn(),
        stats: { drawCalls: 0, triangles: 0, programs: 0 },
    });
    created.push(backend);
    return backend;
}

beforeEach(() => {
    created = [];
    reports = [];
    games = [];
    working = new Set(["webgpu", "webgl2", "canvas2d"]);
    const { ctx } = createRecordingContext();
    stubCanvasContext(() => ctx);
    vi.spyOn(PlatformAdapter, "detectCapabilities").mockReturnValue({
        ...PlatformAdapter.detectCapabilities(),
        supportsWebGPU: true,
        supportsWebGL2: true,
    });
    vi.spyOn(BrioConsole, "report").mockImplementation((level, ...parts) => {
        reports.push(`${level}: ${parts.map(String).join(" ")}`);
    });
    for (const type of ["webgpu", "webgl2", "canvas2d"] as const) {
        BrioRenderer.registerBackend(type, () => backendDouble(type));
    }
});
afterEach(() => {
    for (const game of games) game.end();
    vi.restoreAllMocks();
    BrioRenderer.registerBackend("webgpu", () => new WebGPUBackend());
    BrioRenderer.registerBackend("webgl2", () => new WebGL2Backend());
    BrioRenderer.registerBackend("canvas2d", () => new Canvas2DBackend());
});

function createGame(config: Partial<BrioGameConfig> = {}): BrioGame {
    const container = document.createElement("div");
    const game = new BrioGame({ width: 64, height: 64, container, dimension: "3d", ...config });
    games.push(game);
    return game;
}

const types = (): string[] => created.map((backend) => backend.backendType);
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("backend of a new game", () => {
    for (const dimension of ["2d", "3d", "hybrid"] as const) {
        it(`is WebGPU for a ${dimension} game when it starts`, async () => {
            const game = createGame({ dimension });
            await game.ready();
            expect(game.renderBackend?.backendType).toBe("webgpu");
            expect(types()).toEqual(["webgpu"]);
        });

        it(`is WebGL2 for a ${dimension} game when WebGPU does not start`, async () => {
            working.delete("webgpu");
            const game = createGame({ dimension });
            await game.ready();
            expect(game.renderBackend?.backendType).toBe("webgl2");
            expect(created[0].dispose).toHaveBeenCalledOnce();
        });
    }

    it("is the one the game asks for", async () => {
        for (const renderBackend of ["webgpu", "webgl2", "canvas2d"] as const) {
            const game = createGame({ renderBackend });
            await game.ready();
            expect(game.renderBackend?.backendType).toBe(renderBackend);
        }
    });

    it("draws the sprites of a 2D game on its canvas when no GPU backend starts", async () => {
        working = new Set(["canvas2d"]);
        const game = createGame({ dimension: "2d" });
        await game.ready();
        expect(game.renderBackend).toBeUndefined();
        expect(created[2].dispose).toHaveBeenCalledOnce();
    });
});

describe("custom shaders under renderBackend 'auto'", () => {
    it("move the game to WebGL2 before its first frame when one only has GLSL", async () => {
        const game = createGame();
        game.preload(() => [new BrioShader("shd_old", GLSL)]);
        await game.ready();
        expect(game.renderBackend?.backendType).toBe("webgl2");
        expect(created[0].dispose).toHaveBeenCalledOnce();
        expect(created[0].beginPass).not.toHaveBeenCalled();
        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain("'shd_old' has no WGSL variant");
    });

    it("move it for a shader given to a material by reference", async () => {
        const game = createGame();
        const shader = new BrioShader("shd_inline", GLSL);
        game.preload(() => [new BrioMaterial("mat", { shader })]);
        await game.ready();
        expect(game.renderBackend?.backendType).toBe("webgl2");
    });

    it("keep WebGPU with a WGSL variant", async () => {
        const game = createGame();
        game.preload(() => [
            new BrioShader("shd_both", { glsl: GLSL, wgsl: WGSL }),
            new BrioShader("shd_wgsl", { wgsl: WGSL }),
        ]);
        await game.ready();
        expect(types()).toEqual(["webgpu"]);
        expect(reports).toEqual([]);
    });

    it("move it once when the shader first appears at run time", async () => {
        const game = createGame();
        await game.ready();
        const [webgpu] = created;
        const unsupported = must(webgpu.onUnsupportedShader);
        unsupported(new BrioShader("shd_late", GLSL));
        unsupported(new BrioShader("shd_later", GLSL));
        // The game keeps its backend until the next one is ready
        expect(game.renderBackend).toBe(webgpu);
        await settle();
        expect(game.renderBackend?.backendType).toBe("webgl2");
        expect(types()).toEqual(["webgpu", "webgl2"]);
        expect(webgpu.dispose).toHaveBeenCalledOnce();
        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain("shd_late");
    });

    it("keep WebGPU without WebGL2", async () => {
        working.delete("webgl2");
        const game = createGame();
        game.preload(() => [new BrioShader("shd_old", GLSL)]);
        await game.ready();
        expect(game.renderBackend?.backendType).toBe("webgpu");
        for (const other of created.slice(1)) expect(other.dispose).toHaveBeenCalledOnce();
    });

    it("keep a backend the game asked for", async () => {
        const game = createGame({ renderBackend: "webgpu" });
        game.preload(() => [new BrioShader("shd_old", GLSL)]);
        await game.ready();
        expect(types()).toEqual(["webgpu"]);
        expect(created[0].onUnsupportedShader).toBeUndefined();
    });
});

describe("lost device", () => {
    it("moves the game to WebGL2, also when it asked for WebGPU", async () => {
        const game = createGame({ renderBackend: "webgpu" });
        await game.ready();
        must(created[0].onDeviceLost)();
        await settle();
        expect(game.renderBackend?.backendType).toBe("webgl2");
        expect(created[0].dispose).toHaveBeenCalledOnce();
    });

    it("is ignored after end()", async () => {
        const game = createGame();
        await game.ready();
        const lost = must(created[0].onDeviceLost);
        game.end();
        lost();
        await settle();
        expect(types()).toEqual(["webgpu"]);
    });

    it("releases the replacement when the game ends meanwhile", async () => {
        const game = createGame();
        await game.ready();
        must(created[0].onDeviceLost)();
        game.end();
        await settle();
        expect(game.renderBackend).toBeUndefined();
        expect(created[0].dispose).toHaveBeenCalledOnce();
        for (const other of created.slice(1)) expect(other.dispose).toHaveBeenCalledOnce();
    });
});
