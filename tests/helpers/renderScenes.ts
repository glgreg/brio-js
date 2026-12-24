import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { Matrix4 } from "../../src/math/index";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioRenderTarget } from "../../src/rendering/BrioRenderTarget";
import {
    SHADOW_CAST,
    SHADOW_RECEIVE,
    type RenderBackend,
    type RenderPassParameters,
    type SpriteDraw,
    type SpriteImage,
} from "../../src/rendering/contracts/RenderBackend";
import { INSTANCE_FLOATS, RenderSubmission } from "../../src/rendering/gpu/RenderSubmission";
import type { SubmittedInstances } from "../../src/rendering/gpu/RenderSubmission";
import { buildLightingEnvironment, createLightingEnvironment } from "../../src/rendering/lighting";
import { fake } from "./fake";

/** Whole canvas. */
export const FULL_VIEWPORT = { x: 0, y: 0, width: 1, height: 1 };

const BOTH = SHADOW_CAST | SHADOW_RECEIVE;

/** Pass parameters of a camera at (0, 0, 5) without fog or tone mapping, changed by `overrides`. */
export function passParameters(
    overrides: Partial<RenderPassParameters> = {},
): RenderPassParameters {
    return {
        cameraX: 0,
        cameraY: 0,
        cameraZ: 5,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
        time: 0,
        toneMapping: "none",
        exposure: 1,
        fogMode: 0,
        fogColor: "#c8d2dc",
        fogNear: 10,
        fogFar: 50,
        fogDensity: 0.04,
        ...overrides,
    };
}

/** View-projection of the camera of `passParameters()`. */
export function sceneViewProjection(): Float32Array {
    const projection = Matrix4.perspective(Matrix4.create(), Math.PI / 3, 4 / 3, 0.1, 100);
    const view = Matrix4.lookAt(
        Matrix4.create(),
        { x: 0, y: 0, z: 5 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
    );
    return Matrix4.multiply(Matrix4.create(), projection, view);
}

/** A translation, scaled by `sx` along X (negative mirrors). */
export function placed(x: number, y: number, z: number, sx: number = 1): Float32Array {
    const m = Matrix4.translate(Matrix4.create(), Matrix4.create(), { x, y, z });
    return Matrix4.scale(Matrix4.create(), m, { x: sx, y: 1, z: 1 });
}

/** A decoded image double of the given size. */
export function bitmap(width: number, height: number): ImageBitmap {
    return fake<ImageBitmap>({ width, height, close: () => {} });
}

/** `count` instances along X, the last `mirrored` ones mirrored, with color tints when `colors` is set. */
export function instanceData(
    count: number,
    mirrored: number,
    colors: boolean,
    version: number = 1,
): SubmittedInstances {
    const data = new Float32Array(count * INSTANCE_FLOATS);
    for (let i = 0; i < count; i++) {
        const sign = i >= count - mirrored ? -1 : 1;
        data.set(placed(i, 0, 0, sign), i * INSTANCE_FLOATS);
        data.set([sign, 0, 0, 0, 1, 0, 0, 0, 1], i * INSTANCE_FLOATS + 16);
    }
    return {
        data,
        count,
        mirroredStart: count - mirrored,
        colors: colors ? new Float32Array(count * 3).fill(0.5) : undefined,
        version,
    };
}

/** A sprite of `image` at (`x`, `y`), changed by `overrides`. */
export function spriteDraw(
    image: SpriteImage,
    x: number,
    y: number,
    overrides: Partial<SpriteDraw> = {},
): SpriteDraw {
    return {
        image,
        x,
        y,
        ux: 16,
        uy: 0,
        vx: 0,
        vy: 16,
        sx: 0,
        sy: 0,
        sw: 0,
        sh: 0,
        opacity: 1,
        ...overrides,
    };
}

type Draw = [
    mesh: BrioMesh,
    material: BrioMaterial,
    world: Float32Array,
    options?: { opacity?: number; shadow?: number; shadowOnly?: boolean; set?: SubmittedInstances },
];

/** Records `draws` as one pass and hands it to `backend`. */
export function drawPass(
    backend: RenderBackend,
    draws: readonly Draw[],
    options: {
        parameters?: Partial<RenderPassParameters>;
        clearColor?: string | undefined;
        viewport?: typeof FULL_VIEWPORT;
        target?: BrioRenderTarget;
    } = {},
): void {
    backend.beginPass({
        viewport: options.viewport ?? FULL_VIEWPORT,
        clearColor: "clearColor" in options ? options.clearColor : "#203040",
        viewProjection: sceneViewProjection(),
        parameters: passParameters(options.parameters),
        target: options.target,
    });
    const submission = new RenderSubmission();
    for (const [mesh, material, world, o] of draws) {
        submission.add(
            mesh,
            material,
            world,
            o?.opacity ?? 1,
            o?.shadow ?? 0,
            o?.shadowOnly ?? false,
            o?.set,
        );
    }
    backend.submit(submission);
    backend.endPass();
}

function shadowLights(): BrioLight[] {
    return [
        new BrioLight("sun", "directional", {
            intensity: 1.5,
            direction: { x: 0.6, y: -1, z: -0.4 },
            castShadow: true,
            shadow: { size: 8, resolution: 512 },
        }),
        new BrioLight("fill", "ambient", { intensity: 0.25 }),
    ];
}

/** Every kind of light, the directional one casting shadows. */
export function allLights(): BrioLight[] {
    return [
        ...shadowLights(),
        new BrioLight("sky", "hemisphere", { intensity: 0.4 }),
        new BrioLight("lamp", "point", {
            color: "#ff8040",
            position: { x: 1, y: 2, z: 2 },
            range: 8,
        }),
        new BrioLight("torch", "spot", { position: { x: -2, y: 4, z: 1 }, range: 12 }),
    ];
}

/** Hands `lights` to `backend`. */
export function setLights(backend: RenderBackend, lights: readonly BrioLight[]): void {
    backend.setLights?.(buildLightingEnvironment([...lights], createLightingEnvironment()));
}

const box = (name: string = "box"): BrioMesh => BrioMesh.createBox(name, 1, 1, 1);

/**
 * Fixed scenes that together reach every drawing path of a GPU backend, driven through render contract v2. The same
 * scenes feed the WebGL2 call trace and the WebGPU unit tests.
 */
export const RENDER_SCENES: Readonly<Record<string, (backend: RenderBackend) => void>> = {
    materials(backend) {
        const mesh = box();
        const textured = new BrioMaterial("textured", { color: "#ffffff", alphaCutoff: 0.5 });
        textured.texture = new BrioTexture("art", bitmap(16, 8));
        const pixels = new BrioTexture("pixels", bitmap(8, 8));
        pixels.filter = "nearest";
        pixels.wrap = "clamp";
        const nearest = new BrioMaterial("nearest", { color: "#ffffff" });
        nearest.texture = pixels;
        for (let frame = 0; frame < 2; frame++) {
            drawPass(
                backend,
                [
                    [mesh, new BrioMaterial("unlit", { shading: "unlit" }), placed(0, 0, 0)],
                    [mesh, new BrioMaterial("flat", { shading: "flat" }), placed(1, 0, 0, -1)],
                    [
                        mesh,
                        new BrioMaterial("pbr", {
                            shading: "standard",
                            roughness: 0.3,
                            metalness: 0.7,
                            emissive: "#3060ff",
                            emissiveIntensity: 0.5,
                        }),
                        placed(2, 0, 0),
                    ],
                    [mesh, textured, placed(3, 0, 0)],
                    [mesh, nearest, placed(4, 0, 0)],
                    [mesh, new BrioMaterial("lines", { wireframe: true }), placed(5, 0, 0)],
                    [mesh, new BrioMaterial("both", { doubleSided: true }), placed(6, 0, 0)],
                    [mesh, new BrioMaterial("glass", { opacity: 0.4 }), placed(0, 0, 2)],
                    [mesh, new BrioMaterial("ghost"), placed(0, 0, -2), { opacity: 0.5 }],
                ],
                {
                    parameters: {
                        toneMapping: "aces",
                        exposure: 1.2,
                        fogMode: 1,
                        fogColor: "rgba(10, 200, 30, 1)",
                        time: frame,
                    },
                },
            );
            backend.present();
        }
    },
    shadows(backend) {
        const mesh = box();
        const material = new BrioMaterial("a");
        const floor = BrioMesh.createPlane("floor", 8, 8, 1);
        setLights(backend, allLights());
        const draws: Draw[] = [
            [mesh, material, placed(0, 1, 0), { shadow: BOTH }],
            [mesh, material, placed(2, 1, 0, -1), { shadow: BOTH }],
            [mesh, material, placed(9, 1, 0), { shadow: SHADOW_CAST, shadowOnly: true }],
            [
                mesh,
                new BrioMaterial("both", { doubleSided: true }),
                placed(-2, 1, 0),
                { shadow: BOTH },
            ],
            [floor, new BrioMaterial("floor"), placed(0, 0, 0), { shadow: SHADOW_RECEIVE }],
            [mesh, material, placed(0, 0, 0), { shadow: BOTH, set: instanceData(4, 1, false) }],
        ];
        drawPass(backend, draws, { parameters: { targetX: 0.3, targetZ: 1.7 } });
        drawPass(backend, draws, {
            parameters: { targetX: 0.3, targetZ: 1.7, reuseShadowMap: true },
        });
        backend.present();
        // Nothing casts: the receivers draw without the shadow variant
        drawPass(backend, [[floor, new BrioMaterial("f2"), placed(0, 0, 0), { shadow: BOTH & 2 }]]);
        backend.present();
    },
    instancing(backend) {
        const mesh = box();
        const other = box("other");
        const material = new BrioMaterial("a", { color: "#d08040" });
        setLights(backend, shadowLights());
        const draws: Draw[] = [];
        for (let i = 0; i < 12; i++) {
            const world = placed(i, 0, 0, i % 4 === 0 ? -1 : 1);
            draws.push([i % 3 ? mesh : other, material, world, { shadow: BOTH }]);
        }
        const tinted = instanceData(6, 2, true);
        const plain = instanceData(3, 0, false);
        draws.push([mesh, material, placed(0, 0, 0), { shadow: BOTH, set: tinted }]);
        draws.push([mesh, material, placed(0, 0, 0), { set: plain }]);
        draws.push([
            mesh,
            new BrioMaterial("glass", { opacity: 0.5 }),
            placed(0, 0, 0),
            { set: tinted },
        ]);
        draws.push([
            mesh,
            new BrioMaterial("wire", { wireframe: true }),
            placed(0, 0, 0),
            { set: plain },
        ]);
        drawPass(backend, draws);
        drawPass(backend, [
            [mesh, material, placed(0, 0, 0), { set: instanceData(5, 3, true, 2) }],
        ]);
        backend.present();
        backend.release?.(tinted);
        backend.autoInstancing = false;
        drawPass(backend, draws);
        backend.present();
        backend.release?.(mesh);
        backend.autoInstancing = true;
        drawPass(backend, draws);
        backend.present();
    },
    viewports(backend) {
        const mesh = box();
        const material = new BrioMaterial("a", { shading: "unlit" });
        const left = { x: 0, y: 0, width: 0.5, height: 1 };
        const right = { x: 0.5, y: 0, width: 0.5, height: 1 };
        const inset = { x: 0.25, y: 0.5, width: 0.25, height: 0.25 };
        for (let frame = 0; frame < 2; frame++) {
            drawPass(backend, [[mesh, material, placed(0, 0, 0)]], { viewport: left });
            drawPass(backend, [[mesh, material, placed(0, 0, 0)]], {
                viewport: right,
                clearColor: undefined,
            });
            drawPass(backend, [], { viewport: inset, clearColor: "rgba(200, 40, 40, 0.4)" });
            backend.present();
        }
        backend.present();
        backend.finish();
    },
    targets(backend) {
        const mesh = box();
        const material = new BrioMaterial("a", { shading: "unlit", color: "#ff0000" });
        const target = new BrioRenderTarget("rt", {
            width: 32,
            height: 16,
            colors: ["srgba8", "rgba8"],
        });
        const flat = new BrioRenderTarget("flat", {
            width: 8,
            height: 8,
            depth: false,
            filter: "nearest",
        });
        const screen = new BrioMaterial("screen", { shading: "unlit", color: "#ffffff" });
        screen.texture = target.texture();
        const second = new BrioMaterial("second", { shading: "unlit", color: "#ffffff" });
        second.texture = target.texture(1);
        drawPass(backend, [[mesh, material, placed(0, 0, 0)]], { target, clearColor: "#408020" });
        drawPass(backend, [[mesh, screen, placed(0, 0, 0)]], { target });
        drawPass(backend, [[mesh, screen, placed(0, 0, 0)]], {
            target: flat,
            clearColor: undefined,
        });
        drawPass(backend, [
            [mesh, screen, placed(0, 0, 0)],
            [mesh, second, placed(1, 0, 0)],
        ]);
        backend.present();
        target.resize(64, 64);
        drawPass(backend, [[mesh, material, placed(0, 0, 0)]], { target });
        backend.release?.(target);
        drawPass(backend, [[mesh, material, placed(0, 0, 0)]]);
        backend.present();
    },
    customShader(backend) {
        const mesh = box();
        const shader = new BrioShader("shd_wave", {
            vertex: `uniform float uHeight;
void vertex(inout vec3 position, inout vec3 normal) { position.y += sin(TIME) * uHeight; }`,
            fragment: `uniform vec3 uDeep;
uniform vec2 uPair;
uniform vec4 uQuad;
void surface(inout BrioSurface s) { s.baseColor = uDeep * uPair.x * uQuad.y; }`,
        });
        const material = new BrioMaterial("water", {
            shading: "standard",
            parameters: { uHeight: 0.2, uDeep: "#0b3c5d", uPair: [1, 2], uQuad: [1, 2, 3, 4] },
        });
        material.shader = shader;
        const draws: Draw[] = [0, 1, 2, 3].map((x) => [mesh, material, placed(x, 0, 0)]);
        drawPass(backend, draws, { parameters: { time: 1.5 } });
        backend.present();
        shader.fragment = "void surface(inout BrioSurface s) { s.baseColor = uWorld[0].xyz; }";
        drawPass(backend, draws, { parameters: { time: 2 } });
        backend.present();
    },
    sprites(backend) {
        const a = bitmap(32, 16);
        const b = bitmap(8, 8);
        const run = (smooth: boolean): void => {
            if (!backend.beginSprites?.(4, 8, 200, 100, smooth)) return;
            backend.drawSprite?.(spriteDraw(a, 10, 10));
            backend.drawSprite?.(
                spriteDraw(a, 30, 12, {
                    ux: 12,
                    uy: 6,
                    vx: -6,
                    vy: 12,
                    sx: 8,
                    sy: 0,
                    sw: 8,
                    sh: 8,
                }),
            );
            backend.drawSprite?.(spriteDraw(b, 50.5, 20.25, { opacity: 0.5 }));
            backend.drawSprite?.(spriteDraw(a, 70, 20));
            backend.endSprites?.();
        };
        run(true);
        drawPass(backend, [[box(), new BrioMaterial("a"), placed(0, 0, 0)]], {
            viewport: { x: 0, y: 0, width: 0.5, height: 0.5 },
        });
        backend.present();
        run(false);
        if (backend.beginSprites?.(0, 0, 50, 50, true)) backend.endSprites?.();
    },
};
