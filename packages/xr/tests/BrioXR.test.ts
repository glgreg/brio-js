import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
    BrioCamera3D,
    BrioGame,
    BrioRenderer,
    Matrix4,
    type RenderBackend,
    type WebGL2PresentationTarget,
} from "@brio-js/core";
import { BRIO_XR_CORE_RANGE, BRIO_XR_VERSION, BrioXR } from "../src/index";
import type {
    XRFrameLike,
    XRReferenceSpaceType,
    XRRenderStateInit,
    XRSessionLike,
    XRSystemLike,
    XRViewLike,
    XRWebGLLayerConstructor,
    XRWebGLLayerLike,
} from "../src/index";
import { createRecordingContext } from "../../../tests/helpers/recordingContext";
import { fake, must } from "../../../tests/helpers/fake";
import { stubCanvasContext } from "../../../tests/helpers/canvas";

beforeEach(() => {
    stubCanvasContext(() => createRecordingContext().ctx);
    vi.stubGlobal(
        "requestAnimationFrame",
        vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

/** A rigid transform at `(x, y, z)` with no rotation, as WebXR reports it. */
function transform(x: number, y: number, z: number) {
    const matrix = Matrix4.create();
    matrix[12] = x;
    matrix[13] = y;
    matrix[14] = z;
    return { position: { x, y, z, w: 1 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, matrix };
}

function view(eye: "left" | "right", x: number): XRViewLike {
    const projectionMatrix = Matrix4.create();
    Matrix4.perspective(projectionMatrix, 1.7, 0.9, 0.1, 100);
    return { eye, projectionMatrix, transform: transform(x, 1.6, 0) };
}

/** A session that runs frames when the test calls `frame()`, with a 2 x 1000 by 1000 side-by-side layer. */
class FakeSession extends EventTarget implements XRSessionLike {
    readonly frames = new Map<number, (time: number, frame: XRFrameLike) => void>();
    readonly renderStates: XRRenderStateInit[] = [];
    readonly refusedSpaces = new Set<XRReferenceSpaceType>();
    readonly space = new EventTarget();
    pose: { views: XRViewLike[]; transform: ReturnType<typeof transform> } | null = {
        views: [view("left", -0.032), view("right", 0.032)],
        transform: transform(0, 1.6, 0),
    };
    #next = 1;
    ended = false;

    updateRenderState(state: XRRenderStateInit): void {
        this.renderStates.push(state);
    }
    async requestReferenceSpace(type: XRReferenceSpaceType) {
        if (this.refusedSpaces.has(type)) throw new Error(`${type} is not supported`);
        return this.space;
    }
    requestAnimationFrame(callback: (time: number, frame: XRFrameLike) => void): number {
        this.frames.set(this.#next, callback);
        return this.#next++;
    }
    cancelAnimationFrame(handle: number): void {
        this.frames.delete(handle);
    }
    async end(): Promise<void> {
        this.ended = true;
        this.dispatchEvent(new Event("end"));
    }
    frame(time: number): void {
        const callbacks = [...this.frames.values()];
        this.frames.clear();
        const frame: XRFrameLike = {
            getViewerPose: (space) => (space === this.space ? this.pose : null),
        };
        for (const callback of callbacks) callback(time, frame);
    }
}

class FakeLayer implements XRWebGLLayerLike {
    readonly framebuffer = null;
    readonly framebufferWidth = 2000;
    readonly framebufferHeight = 1000;
    getViewport(xrView: XRViewLike) {
        return { x: xrView.eye === "left" ? 0 : 1000, y: 0, width: 1000, height: 1000 };
    }
}
const Layer: XRWebGLLayerConstructor = FakeLayer;

function system(session: FakeSession, supported = true): XRSystemLike {
    return {
        isSessionSupported: vi.fn(async () => supported),
        requestSession: vi.fn(async () => session),
    };
}

/**
 * A WebGL2-like backend: a context to share and a presentation target to record. Without `withTarget` it is the
 * backend of a core older than the presentation target hook.
 */
function presentingBackend(type: "webgl2" | "canvas2d" = "webgl2", withTarget = true) {
    const targets: (WebGL2PresentationTarget | undefined)[] = [];
    const makeXRCompatible = vi.fn(async () => undefined);
    const members = {
        backendType: type,
        context: fake<WebGL2RenderingContext>({ makeXRCompatible }),
        init: vi.fn(async () => true),
        beginFrame: vi.fn(),
        renderMesh3D: vi.fn(),
        endFrame: vi.fn(),
        dispose: vi.fn(),
    };
    const setPresentationTarget = vi.fn((target: WebGL2PresentationTarget | undefined) =>
        targets.push(target === undefined ? undefined : { ...target }),
    );
    const backend = fake<RenderBackend>(
        withTarget ? { ...members, setPresentationTarget } : members,
    );
    return { backend, targets, makeXRCompatible };
}

async function vrGame(type: "webgl2" | "canvas2d" = "webgl2") {
    const { backend, targets, makeXRCompatible } = presentingBackend(type);
    vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
    const game = new BrioGame({
        width: 200,
        height: 100,
        container: document.createElement("div"),
        dimension: "3d",
    });
    const camera = new BrioCamera3D("cam", {
        position: { x: 4, y: 3, z: 10 },
        target: { x: 4, y: 3, z: 0 },
    });
    const times: number[] = [];
    game.load(() => [camera]).update(() => times.push(game.time));
    await game.ready();
    return { game, camera, targets, times, makeXRCompatible };
}

describe("BrioXR", () => {
    it("reports support only where WebXR and immersive-vr exist", async () => {
        const { game, camera } = await vrGame();
        const session = new FakeSession();
        expect(
            await new BrioXR(game, camera, { system: system(session), layer: Layer }).isSupported(),
        ).toBe(true);
        expect(
            await new BrioXR(game, camera, {
                system: system(session, false),
                layer: Layer,
            }).isSupported(),
        ).toBe(false);
        // jsdom has no navigator.xr
        expect(await new BrioXR(game, camera).isSupported()).toBe(false);
        await expect(new BrioXR(game, camera).enterVR()).rejects.toThrow(/no WebXR/);
    });

    it("refuses games without the WebGL2 backend, naming the backend", async () => {
        const { game, camera } = await vrGame("canvas2d");
        const session = new FakeSession();
        const xr = new BrioXR(game, camera, { system: system(session), layer: Layer });
        await expect(xr.enterVR()).rejects.toThrow(/"webgl2" backend.*"canvas2d"/);
        expect(xr.isPresenting).toBe(false);
    });

    it("presents: the session drives the loop and each eye renders into its half of the layer", async () => {
        const { game, camera, targets, times, makeXRCompatible } = await vrGame();
        const session = new FakeSession();
        const xr = new BrioXR(game, camera, { system: system(session), layer: Layer });
        const started = vi.fn();
        xr.onSessionStart(started);
        await xr.enterVR();

        expect(xr.isPresenting).toBe(true);
        expect(started).toHaveBeenCalledTimes(1);
        expect(makeXRCompatible).toHaveBeenCalledTimes(1);
        expect(xr.referenceSpace).toBe("local-floor");
        expect(session.renderStates).toHaveLength(1);
        expect(must(session.renderStates[0])).toMatchObject({ depthNear: 0.1, depthFar: 1000 });
        expect(must(session.renderStates[0]).baseLayer).toBeInstanceOf(FakeLayer);
        expect(game.frameDriver).toBeDefined();
        expect(game.pauseWhenHidden).toBe(false);
        // The origin stands on the floor under the camera, facing where it faced (-Z)
        expect(xr.origin.position).toEqual({ x: 4, y: 0, z: 10 });
        expect(xr.origin.yaw).toBeCloseTo(0);

        session.frame(1000);
        session.frame(1016);
        expect(times.length).toBe(2);
        expect(must(targets.at(-1))).toEqual({ framebuffer: null, width: 2000, height: 1000 });
        expect(camera.views.map((v) => ({ ...v.viewport }))).toEqual([
            { x: 0, y: 0, width: 0.5, height: 1 },
            { x: 0.5, y: 0, width: 0.5, height: 1 },
        ]);
        // Each eye's view matrix places it at origin + eye offset: x = 4 -/+ 0.032, y = 1.6, z = 10
        const eyes = camera.views.map((v) => {
            const world = Matrix4.invert(
                Matrix4.create(),
                Matrix4.copy(Matrix4.create(), Float32Array.from(v.viewMatrix)),
            );
            return [world[12], world[13], world[14]].map((n) => Math.round(n * 1000) / 1000);
        });
        expect(eyes).toEqual([
            [3.968, 1.6, 10],
            [4.032, 1.6, 10],
        ]);
        expect(xr.head.position.x).toBe(4);
        expect(xr.head.position.y).toBeCloseTo(1.6, 5);
        expect(xr.head.position.z).toBe(10);
    });

    it("moves the player with the origin: position, yaw and world scale", async () => {
        const { game, camera } = await vrGame();
        const session = new FakeSession();
        const xr = new BrioXR(game, camera, {
            system: system(session),
            layer: Layer,
            worldScale: 2,
        });
        await xr.enterVR();
        xr.origin.position.x = 0;
        xr.origin.position.z = 0;
        xr.origin.yaw = Math.PI / 2; // turned left: the eyes' right (+x in meters) points to -z in the world
        session.frame(1000);
        const right = Float32Array.from(must(camera.views[1]).viewMatrix);
        const world = Matrix4.invert(Matrix4.create(), right);
        // Two world units per meter: eye height 1.6 m is 3.2 units, the 32 mm offset is 0.064 units along -z
        expect(world[12]).toBeCloseTo(0, 5);
        expect(world[13]).toBeCloseTo(3.2, 5);
        expect(world[14]).toBeCloseTo(-0.064, 5);
        expect(xr.head.position.y).toBeCloseTo(3.2, 5);
        expect(xr.head.orientation.y).toBeCloseTo(Math.sin(Math.PI / 4), 5);
    });

    it("falls back to the next reference space, keeping the camera height without a floor", async () => {
        const { game, camera } = await vrGame();
        const session = new FakeSession();
        session.refusedSpaces.add("local-floor");
        const xr = new BrioXR(game, camera, { system: system(session), layer: Layer });
        await xr.enterVR();
        expect(xr.referenceSpace).toBe("local");
        expect(xr.origin.position).toEqual({ x: 4, y: 3, z: 10 });
    });

    it("presents nothing in a frame where tracking is lost", async () => {
        const { game, camera, targets } = await vrGame();
        const session = new FakeSession();
        const xr = new BrioXR(game, camera, { system: system(session), layer: Layer });
        await xr.enterVR();
        session.pose = null;
        session.frame(1000);
        expect(camera.views).toHaveLength(0);
        expect(targets.at(-1)).toBeUndefined();
    });

    it("returns the game to the page when the session ends, by exit() or by the browser", async () => {
        const { game, camera, targets } = await vrGame();
        for (const how of ["exit", "browser"] as const) {
            const session = new FakeSession();
            const xr = new BrioXR(game, camera, { system: system(session), layer: Layer });
            const ended = vi.fn();
            xr.onSessionEnd(ended);
            await xr.enterVR();
            session.frame(1000);
            if (how === "exit") await xr.exit();
            else session.dispatchEvent(new Event("end"));
            expect(ended, how).toHaveBeenCalledTimes(1);
            expect(xr.isPresenting).toBe(false);
            expect(game.frameDriver).toBeUndefined();
            expect(game.pauseWhenHidden).toBe(true);
            expect(camera.views).toHaveLength(0);
            expect(targets.at(-1)).toBeUndefined();
            expect(session.frames.size).toBe(0);
        }
    });

    it("leaves everything as it was when the browser refuses the session", async () => {
        const { game, camera } = await vrGame();
        const refusing: XRSystemLike = {
            isSessionSupported: async () => true,
            requestSession: async () => {
                throw new DOMException("user denied", "NotAllowedError");
            },
        };
        const xr = new BrioXR(game, camera, { system: refusing, layer: Layer });
        await expect(xr.enterVR()).rejects.toThrow(/user denied/);
        expect(xr.isPresenting).toBe(false);
        expect(game.frameDriver).toBeUndefined();
        // A second attempt is allowed
        await expect(xr.enterVR()).rejects.toThrow(/user denied/);
    });

    it("rejects a second enterVR() while a session runs", async () => {
        const { game, camera } = await vrGame();
        const xr = new BrioXR(game, camera, { system: system(new FakeSession()), layer: Layer });
        await xr.enterVR();
        await expect(xr.enterVR()).rejects.toThrow(/already running/);
    });

    it("names both packages when the installed core lacks the hooks it drives", async () => {
        const { camera } = await vrGame();
        const session = new FakeSession();
        const both = `@brio-js/xr ${BRIO_XR_VERSION} needs @brio-js/core ${BRIO_XR_CORE_RANGE}`;
        // A core without the frame driver (0.3 and older)
        const oldGame = fake<BrioGame>({ renderBackend: presentingBackend().backend });
        await expect(
            new BrioXR(oldGame, camera, { system: system(session), layer: Layer }).enterVR(),
        ).rejects.toThrow(`${both}, and the installed core has no game.frameDriver.`);
        // A WebGL2 backend that cannot draw into an external framebuffer
        const oldBackend = presentingBackend("webgl2", false).backend;
        const gameWithOldBackend = fake<BrioGame>({
            frameDriver: undefined,
            renderBackend: oldBackend,
        });
        await expect(
            new BrioXR(gameWithOldBackend, camera, {
                system: system(session),
                layer: Layer,
            }).enterVR(),
        ).rejects.toThrow(/has no WebGL2Backend\.setPresentationTarget\(\)/);
        expect(session.ended).toBe(false);
    });
});

describe("@brio-js/xr packaging", () => {
    it("imports core only by its package name", async () => {
        const { readFileSync, readdirSync } = await import("node:fs");
        const { resolve } = await import("node:path");
        const dir = resolve(__dirname, "../src");
        for (const file of readdirSync(dir)) {
            const text = readFileSync(resolve(dir, file), "utf8");
            for (const match of text.matchAll(
                /^(?:import|export)[^;]*?from\s+["']([^"']+)["']/gm,
            )) {
                const specifier = must(match[1]);
                expect(
                    specifier === "@brio-js/core" || specifier.startsWith("./"),
                    `${file}: ${specifier}`,
                ).toBe(true);
            }
        }
    });

    it("keeps the version constants equal to package.json, and ships a publishable manifest", async () => {
        const { existsSync, readFileSync } = await import("node:fs");
        const { resolve } = await import("node:path");
        const root = resolve(__dirname, "..");
        const manifest: unknown = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
        expect(manifest).toMatchObject({
            name: "@brio-js/xr",
            version: BRIO_XR_VERSION,
            peerDependencies: { "@brio-js/core": BRIO_XR_CORE_RANGE },
            repository: { directory: "packages/xr" },
            publishConfig: { access: "public" },
        });
        expect(manifest).not.toHaveProperty("dependencies");
        // `"private": true` is the documented hold that lets a merge into main release core alone before the first XR
        // release (CONTRIBUTING.md, "Releasing @brio-js/xr"); anything else must be publishable as is
        expect([undefined, true]).toContain((manifest as { private?: unknown }).private);
        for (const file of ["README.md", "LICENSE.txt", "CHANGELOG.md"]) {
            expect(existsSync(resolve(root, file)), file).toBe(true);
        }
    });
});
