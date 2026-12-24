// Scenes drawn through the public API by two backends in the same page, and the comparison of the two images. Served to
// the tests of `e2e/webgpu/`, which import it inside the page.
import * as B from "/dist/index.js";
import { WebGPUBackend } from "/dist/rendering/WebGPUBackend.js";

export { B, WebGPUBackend };

/**
 * Draws without antialiasing on both backends from now on. The two APIs place their samples in the same spots but the
 * drivers resolve edges differently, so only aliased images can be compared pixel by pixel.
 */
export function disableAntialiasing() {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
        return getContext.call(
            this,
            type,
            type === "webgl2" ? { ...options, antialias: false } : options,
        );
    };
    B.BrioRenderer.registerBackend("webgpu", () => new WebGPUBackend({ sampleCount: 1 }));
}

/** Creates the WebGPU device at the compatibility feature level (OpenGL ES 3.1 class devices). */
export function useCompatibilityDevice() {
    B.BrioRenderer.registerBackend(
        "webgpu",
        () => new WebGPUBackend({ featureLevel: "compatibility" }),
    );
}

/** An image with 8x4 cells of 8 pixels: opaque colors, one transparent and one half-transparent area. */
async function createArt() {
    const canvas = new OffscreenCanvas(64, 32);
    const ctx = canvas.getContext("2d");
    const colors = [
        "#e63946",
        "#2a9d8f",
        "#e9c46a",
        "#264653",
        "#8338ec",
        "#ffffff",
        "#000000",
        "#3a86ff",
    ];
    for (let i = 0; i < 32; i++) {
        ctx.fillStyle = colors[(i * 5 + (i >> 3)) % 8];
        ctx.fillRect((i % 8) * 8, (i >> 3) * 8, 8, 8);
    }
    ctx.clearRect(16, 8, 16, 8);
    ctx.fillStyle = "rgba(255,120,0,0.5)";
    ctx.fillRect(40, 16, 16, 8);
    return createImageBitmap(canvas, {
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
    });
}

const art = await createArt();

function texture(options) {
    return Object.assign(new B.BrioTexture("art", art), options);
}

function camera(options = {}) {
    return new B.BrioCamera3D(options.name ?? "cam", {
        position: { x: 3, y: 4, z: 7 },
        target: { x: 0, y: 0.4, z: 0 },
        clearColor: "#203040",
        ...options,
    });
}

function sunAndFill(castShadow) {
    return [
        new B.BrioLight("sun", "directional", {
            intensity: 1.8,
            direction: { x: 0.6, y: -1, z: -0.4 },
            castShadow,
            shadow: { size: 8, resolution: 1024 },
        }),
        new B.BrioLight("fill", "ambient", { intensity: 0.25 }),
    ];
}

function place(object, x, y, z, turn = 0, scale = undefined) {
    object.transform.position = { x, y, z };
    object.transform.rotation = { x: 0.2 * turn, y: turn, z: 0 };
    if (scale) object.transform.scale = scale;
    return object;
}

/** A sphere, a box, a mirrored box (negative scale) and a floor, with one material on the three objects. */
function still({ material = {}, map, floorMap = map, shadow = false, view = {}, more = () => [] }) {
    return {
        preload: () => [
            B.BrioMesh.createSphere("mesh_sphere", 0.9, 24, 16),
            B.BrioMesh.createBox("mesh_box", 1, 1, 1),
            B.BrioMesh.createPlane("mesh_plane", 9, 9, 2),
            new B.BrioMaterial("mat", {
                color: map ? "#ffffff" : "#d08040",
                ...(map ? { texture: texture(map) } : {}),
                ...material,
            }),
            new B.BrioMaterial("mat_floor", {
                color: "#a8b8a8",
                ...(floorMap ? { texture: texture(floorMap) } : {}),
            }),
        ],
        load: () => [
            camera(view),
            ...sunAndFill(shadow),
            place(new B.BrioObject3D("sphere", "mesh_sphere", "mat"), -1.2, 0.9, 0, 0.4),
            place(new B.BrioObject3D("box", "mesh_box", "mat"), 1.2, 0.5, 0.6, 0.7),
            place(new B.BrioObject3D("mirrored", "mesh_box", "mat"), 0.4, 0.4, 2, 0.3, {
                x: -0.6,
                y: 0.8,
                z: 0.6,
            }),
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            ...more(),
        ],
    };
}

/** Two cameras side by side; an odd width makes one viewport end a pixel past the canvas. */
function split(width) {
    const shadows = still({ material: { shading: "standard", roughness: 0.6 }, shadow: true });
    return {
        size: [width, 180],
        preload: shadows.preload,
        load: () => [
            camera({
                name: "cam_left",
                viewport: B.BrioViewport.fromPreset("split-vertical-left"),
            }),
            camera({
                name: "cam_right",
                viewport: B.BrioViewport.fromPreset("split-vertical-right"),
                position: { x: -4, y: 3, z: 5 },
                clearColor: "#402020",
            }),
            ...shadows.load().slice(1),
        ],
    };
}

/** Forty objects that auto-instancing merges and a `BrioInstancedMesh` with colors, some of each mirrored. */
const instances = {
    preload: () => [
        B.BrioMesh.createBox("mesh_box", 0.7, 0.7, 0.7),
        B.BrioMesh.createPlane("mesh_plane", 14, 14, 2),
        new B.BrioMaterial("mat", { color: "#ffffff", shading: "standard", roughness: 0.6 }),
        new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
    ],
    load: () => {
        const set = new B.BrioInstancedMesh("set", "mesh_box", "mat", 40);
        const objects = [];
        for (let i = 0; i < 40; i++) {
            const object = place(
                new B.BrioObject3D(`box${i}`, "mesh_box", "mat"),
                (i % 8) - 3.5,
                0.35,
                Math.floor(i / 8) - 5,
                i * 0.3,
                i % 5 ? undefined : { x: -1, y: 1.4, z: 1 },
            );
            objects.push(object);
            set.setMatrixAt(i, new Float32Array(object.transform.localMatrix));
            set.setColorAt(i, ["#ffffff", "#5b8bd8", "#e07a3f", "#40c070"][i % 4]);
        }
        place(set, 0, 0, 5);
        return [
            camera({ position: { x: 0, y: 8, z: 11 }, target: { x: 0, y: 0, z: 0 } }),
            ...sunAndFill(true),
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            set,
            ...objects,
        ];
    },
};

/** A tile with no normals, no UVs and an odd number of 16-bit indices, beside a complete mesh. */
const bareMesh = {
    preload: () => [
        new B.BrioMesh(
            "mesh_bare",
            new Float32Array([-1.5, 0, 0, 1.5, 0, 0, 0, 2.5, 0]),
            new Float32Array(0),
            new Float32Array(0),
            new Uint16Array([0, 1, 2]),
        ),
        B.BrioMesh.createBox("mesh_box", 1, 1, 1),
        new B.BrioMaterial("mat", { color: "#d08040", texture: texture({}), doubleSided: true }),
    ],
    load: () => [
        camera(),
        ...sunAndFill(false),
        new B.BrioObject3D("bare", "mesh_bare", "mat"),
        place(new B.BrioObject3D("box", "mesh_box", "mat"), 2, 0.5, 0, 0.7),
    ],
};

const lamps = () => [
    new B.BrioLight("point", "point", {
        color: "#ff8040",
        intensity: 6,
        position: { x: 1, y: 2, z: 2 },
        range: 8,
    }),
    new B.BrioLight("spot", "spot", {
        color: "#40a0ff",
        intensity: 12,
        position: { x: -2, y: 4, z: 1 },
        direction: { x: 0.3, y: -1, z: 0 },
        range: 12,
    }),
];

/** One custom shader in both languages: every parameter type, both hooks, `TIME` and `CAMERA_POSITION`. */
const stripes = () =>
    new B.BrioShader("shd_stripes", {
        glsl: {
            fragment: `
uniform float uAmount; uniform vec2 uScale; uniform vec3 uTint; uniform vec4 uBand;
void surface(inout BrioSurface s) {
    float band = step(0.5, fract(dot(s.uv, uScale) + TIME));
    s.baseColor = mix(s.baseColor, uTint, band * uAmount) * uBand.rgb;
    s.emissive += vec3(0.02) * length(CAMERA_POSITION - s.worldPosition) * uBand.a;
    s.roughness = 0.3;
}`,
            vertex: `
uniform float uSwell;
void vertex(inout vec3 position, inout vec3 normal) { position += normal * uSwell; }`,
        },
        wgsl: {
            fragment: `
struct BrioParameters { uAmount: f32, uScale: vec2f, uTint: vec3f, uBand: vec4f };
fn surface(s: ptr<function, BrioSurface>) {
    let band = step(0.5, fract(dot((*s).uv, parameters.uScale) + TIME));
    (*s).baseColor = mix((*s).baseColor, parameters.uTint, band * parameters.uAmount) * parameters.uBand.rgb;
    (*s).emissive += vec3f(0.02) * length(CAMERA_POSITION - (*s).worldPosition) * parameters.uBand.a;
    (*s).roughness = 0.3;
}`,
            vertex: `
struct BrioParameters { uSwell: f32 };
fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) {
    *position += *normal * parameters.uSwell;
}`,
        },
    });

/** Every scene by name: `preload` and `load` callbacks of a `"3d"` game, and the canvas `size`. */
export const scenes = {
    unlit: still({ material: { shading: "unlit" } }),
    smooth: still({ material: { shading: "smooth" } }),
    flat: still({ material: { shading: "flat" } }),
    standard: still({ material: { shading: "standard", roughness: 0.35, metalness: 0.4 } }),
    emissive: still({
        material: { shading: "standard", emissive: "#3060ff", emissiveIntensity: 0.6 },
    }),
    wireframe: still({ material: { wireframe: true } }),
    texture: still({ map: {}, material: { shading: "smooth" } }),
    "texture-nearest": still({ map: { filter: "nearest" } }),
    "texture-clamp": still({ map: { wrap: "clamp" } }),
    "alpha-test": still({
        map: { filter: "nearest" },
        material: { alphaCutoff: 0.6, doubleSided: true },
    }),
    transparent: still({ material: { opacity: 0.45, shading: "standard" } }),
    "double-sided": still({ material: { doubleSided: true, shading: "flat" } }),
    shadow: still({ material: { shading: "standard", roughness: 0.6 }, shadow: true }),
    lamps: still({ material: { shading: "standard", roughness: 0.4 }, more: lamps }),
    "translucent-clear": still({ view: { clearColor: "rgba(200, 40, 40, 0.4)" } }),
    "no-clear": still({ view: { clearColor: undefined } }),
    "custom-shader": still({
        material: {
            shading: "standard",
            shader: stripes(),
            parameters: {
                uAmount: 0.8,
                uScale: [6, 3],
                uTint: "#40c0ff",
                uBand: [1, 0.9, 0.8, 0.5],
                uSwell: 0.08,
            },
        },
    }),
    "bare-mesh": bareMesh,
    instances,
    split: split(240),
    "split-odd": split(241),
};
for (const mode of ["linear", "exponential", "exponential2"]) {
    scenes[`fog-${mode}`] = still({
        view: { fog: { mode, color: "#c8d2dc", near: 3, far: 14, density: 0.12 } },
    });
}
for (const toneMapping of ["reinhard", "aces", "agx", "neutral"]) {
    scenes[`tone-${toneMapping}`] = still({
        material: { shading: "standard", emissive: "#ffffff", emissiveIntensity: 0.4 },
        view: { toneMapping, exposure: 1.4 },
    });
}

/** Resolves when the shaders of a WebGPU backend have been accepted or replaced. */
export async function settle(backend) {
    if (backend instanceof WebGPUBackend) await backend.shadersSettled();
}

/** The standard scene with a `BrioShader` of `options` on its box (none without them), after its shaders settled. */
export async function startShader(options, backend) {
    const container = document.createElement("div");
    const game = new B.BrioGame({
        width: 240,
        height: 180,
        container,
        dimension: "3d",
        renderBackend: backend,
        pixelRatio: 1,
        pauseWhenHidden: false,
    });
    game.preload(() => [
        ...scenes.standard.preload().filter((asset) => asset.name !== "mat"),
        new B.BrioMaterial("mat", {
            color: "#d08040",
            ...(options ? { shader: new B.BrioShader("shd_test", options) } : {}),
        }),
    ]);
    game.load(scenes.standard.load);
    await game.ready();
    game.renderFrame();
    await settle(game.renderBackend);
    game.renderFrame();
    return game;
}

/** Starts `scene` on `backend` and draws one frame; throws when the cascade ended on another backend. */
export async function start(scene, backend) {
    const container = document.createElement("div");
    document.body.append(container);
    const [width, height] = scene.size ?? [240, 180];
    const game = new B.BrioGame({
        width,
        height,
        container,
        dimension: "3d",
        renderBackend: backend,
        pixelRatio: 1,
        pauseWhenHidden: false,
    });
    game.preload(scene.preload);
    game.load(scene.load);
    await game.ready();
    const actual = game.renderBackend?.backendType;
    if (actual !== backend) throw new Error(`expected ${backend}, the game runs on ${actual}`);
    game.renderFrame();
    return game;
}

/** Pixels of the canvas of `game`. */
export function pixels(game) {
    const { canvas } = game;
    return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Compares two images of one size.
 *
 * @returns `off2` and `off8`: pixels with a channel that differs by more than 2 and 8 levels; `max`: the largest
 * difference; `flatMax`: the largest one away from edges (where the 3x3 neighborhood of both images varies by at most
 * 16 levels), so antialiasing differences do not hide a wrong shade; `colors`: distinct colors of `a`
 */
export function compare(a, b) {
    if (a.width !== b.width || a.height !== b.height) throw new Error("the image sizes differ");
    const { width, height } = a;
    const result = { pixels: width * height, off2: 0, off8: 0, max: 0, flatMax: 0, colors: 0 };
    for (let i = 0; i < a.data.length; i += 4) {
        let difference = 0;
        for (let c = 0; c < 4; c++) {
            difference = Math.max(difference, Math.abs(a.data[i + c] - b.data[i + c]));
        }
        if (difference === 0) continue;
        if (difference > 2) result.off2++;
        if (difference > 8) result.off8++;
        result.max = Math.max(result.max, difference);
        if (difference > result.flatMax && neighborhoodRange(a, b, i / 4) <= 16) {
            result.flatMax = difference;
        }
    }
    result.colors = new Set(new Uint32Array(a.data.buffer)).size;
    return result;
}

/** Largest range of one channel over the 3x3 neighborhood of pixel `index` in both images. */
function neighborhoodRange(a, b, index) {
    const x = index % a.width;
    const y = Math.floor(index / a.width);
    let range = 0;
    for (let c = 0; c < 4; c++) {
        let low = 255;
        let high = 0;
        for (let v = Math.max(0, y - 1); v <= Math.min(a.height - 1, y + 1); v++) {
            for (let u = Math.max(0, x - 1); u <= Math.min(a.width - 1, x + 1); u++) {
                const at = (v * a.width + u) * 4 + c;
                low = Math.min(low, a.data[at], b.data[at]);
                high = Math.max(high, a.data[at], b.data[at]);
            }
        }
        range = Math.max(range, high - low);
    }
    return range;
}

/** Draws the scene `name` with WebGL2 and with WebGPU and compares the images. */
export async function compareScene(name) {
    const webgl2 = await start(scenes[name], "webgl2");
    const webgpu = await start(scenes[name], "webgpu");
    await settle(webgpu.renderBackend);
    const result = {
        ...compare(pixels(webgl2), pixels(webgpu)),
        drawCalls: [webgl2.renderStats.drawCalls3D, webgpu.renderStats.drawCalls3D],
        triangles: [webgl2.renderStats.triangles3D, webgpu.renderStats.triangles3D],
        images: [webgl2.canvas.toDataURL(), webgpu.canvas.toDataURL()],
    };
    webgl2.destroy();
    webgpu.destroy();
    return result;
}

/** Decodes an image file into pixels. */
export async function decode(url) {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
