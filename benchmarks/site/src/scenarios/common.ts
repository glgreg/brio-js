// Helpers shared by the scenarios: model libraries, a hexagon grid, camera paths, the sky and particles.
import {
    BrioGame,
    BrioMaterial,
    BrioMesh,
    BrioModel,
    BrioObject3D,
    BrioShader,
    type BrioCamera3D,
    type CSSColor,
} from "@brio-js/core";
import type { ScenarioSettings } from "./types";

export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

export const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

/** Creates a 3D game sized by the benchmark settings. The runner steps it; `game.update()` is never called. */
export function createGame(settings: ScenarioSettings, maxEntities: number, seed = 7): BrioGame {
    return new BrioGame({
        width: settings.width,
        height: settings.height,
        container: settings.container,
        dimension: "3d",
        pixelRatio: settings.pixelRatio,
        maxEntities,
        pauseWhenHidden: false,
        seed,
        renderBackend: "webgl2",
    });
}

/** Deterministic random numbers independent of the game (mulberry32), so layouts are identical everywhere. */
export function random(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

let uniqueId = 0;
/** A unique entity name. */
export const uid = (prefix: string): string => `${prefix}_${++uniqueId}`;

/**
 * A family of glTF models that share one texture atlas (every KayKit pack does). All objects use one shared material,
 * so the atlas is uploaded once and draws do not switch textures: the same setup a Godot or Unity import produces.
 */
export class ModelLibrary {
    readonly models = new Map<string, BrioModel>();
    #material = "";

    constructor(
        readonly prefix: string,
        readonly baseUrl: string,
        files: readonly string[],
        readonly extension = ".gltf",
    ) {
        for (const file of files) this.models.set(file, new BrioModel(`${prefix}_${file}`, `${baseUrl}${file}${extension}`));
    }

    get assets(): BrioModel[] {
        return [...this.models.values()];
    }

    /** Name of the shared material (the first model's), valid after `preload()`. */
    get material(): string {
        if (!this.#material) this.#material = this.models.values().next().value!.primaryMaterial!.name;
        return this.#material;
    }

    model(file: string): BrioModel {
        const model = this.models.get(file);
        if (!model) throw new Error(`model ${file} is not in ${this.prefix}`);
        return model;
    }

    /** An object drawing the model's first mesh with the shared material. */
    object(file: string, name = uid(file)): BrioObject3D {
        return new BrioObject3D(name, this.model(file).primaryMesh!.name, this.material);
    }

    /** The model's full node tree (for models with moving parts), every part using the shared material. */
    tree(file: string, name = uid(file)): BrioObject3D {
        const root = this.model(file).instantiate(name);
        const visit = (object: BrioObject3D): void => {
            if (object.mesh) object.material = this.material;
            for (const child of object.children) visit(child);
        };
        visit(root);
        return root;
    }
}

/** Every object of a tree, root first. */
export function flatten(root: BrioObject3D, out: BrioObject3D[] = []): BrioObject3D[] {
    out.push(root);
    for (const child of root.children) flatten(child, out);
    return out;
}

/** Finds a descendant whose name ends with `suffix`. */
export function findPart(root: BrioObject3D, suffix: string): BrioObject3D | undefined {
    for (const object of flatten(root)) if (object.name.endsWith(suffix)) return object;
    return undefined;
}

export function place(object: BrioObject3D, x: number, y: number, z: number, rotationY = 0, scale = 1): BrioObject3D {
    object.transform.position = { x, y, z };
    object.transform.rotation.y = rotationY;
    if (scale !== 1) object.transform.scale = { x: scale, y: scale, z: scale };
    return object;
}

// ------------------------------------------------------------------------------------------------ hexagon grid
/** KayKit hexagon tiles are pointy-topped, 2 units wide (x) and 2.31 deep (z). */
export const HEX_WIDTH = 2;
export function hexToWorld(q: number, r: number, scale: number): { x: number; z: number } {
    return { x: (q + r / 2) * HEX_WIDTH * scale, z: r * Math.sqrt(3) * scale };
}
export function hexDistance(q: number, r: number): number {
    return (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;
}
/** Every axial coordinate within `radius` rings of the origin. */
export function hexRange(radius: number): [number, number][] {
    const out: [number, number][] = [];
    for (let q = -radius; q <= radius; q++)
        for (let r = Math.max(-radius, -q - radius); r <= Math.min(radius, -q + radius); r++) out.push([q, r]);
    return out;
}

// ------------------------------------------------------------------------------------------------ camera paths
export interface CameraKey {
    t: number;
    position: Vec3;
    target: Vec3;
}

const catmull = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
};
const smooth = (t: number): number => t * t * (3 - 2 * t);

/** A camera flight through keyframes (Catmull-Rom), a pure function of time so every run sees the same frames. */
export class CameraPath {
    readonly #keys: CameraKey[];
    readonly #position = v3(0, 0, 0);
    readonly #target = v3(0, 0, 0);

    constructor(keys: CameraKey[]) {
        this.#keys = keys;
    }

    apply(camera: BrioCamera3D, time: number): void {
        const keys = this.#keys;
        const t = Math.max(keys[0].t, Math.min(keys[keys.length - 1].t, time));
        let i = 0;
        while (i < keys.length - 2 && keys[i + 1].t <= t) i++;
        const a = keys[Math.max(0, i - 1)];
        const b = keys[i];
        const c = keys[i + 1];
        const d = keys[Math.min(keys.length - 1, i + 2)];
        const f = smooth((t - b.t) / Math.max(1e-6, c.t - b.t)) * 0.35 + ((t - b.t) / Math.max(1e-6, c.t - b.t)) * 0.65;
        for (const k of ["x", "y", "z"] as const) {
            this.#position[k] = catmull(a.position[k], b.position[k], c.position[k], d.position[k], f);
            this.#target[k] = catmull(a.target[k], b.target[k], c.target[k], d.target[k], f);
        }
        camera.position = this.#position;
        camera.lookAt(this.#target);
    }
}

// ------------------------------------------------------------------------------------------------ sky
/** A sky dome shader: vertical gradient, sun disc and glow, and slow procedural clouds (fbm). */
export const SKY_SHADER = `
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform float uClouds;
// The dome sits at a fixed distance, so linear fog blends it by a constant amount: the hook pre-compensates it
uniform vec3 uSkyFogColor;
uniform float uSkyFogAmount;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
    return v;
}

void surface(inout BrioSurface s) {
    vec3 dir = normalize(s.worldPosition - CAMERA_POSITION);
    float h = dir.y;
    vec3 color = h > 0.0 ? mix(uHorizon, uTop, pow(clamp(h * 1.6, 0.0, 1.0), 0.6)) : mix(uHorizon, uGround, clamp(-h * 4.0, 0.0, 1.0));
    vec3 sunDir = normalize(uSunDir);
    float sun = max(dot(dir, sunDir), 0.0);
    color += uSunColor * (pow(sun, 900.0) * 6.0 + pow(sun, 12.0) * 0.35 + pow(sun, 3.0) * 0.12);
    if (uClouds > 0.0 && h > 0.0) {
        vec2 uv = dir.xz / (h + 0.12) * 1.4 + vec2(TIME * 0.012, TIME * 0.004);
        float c = smoothstep(0.48, 0.85, fbm(uv));
        vec3 cloudColor = mix(uHorizon * 1.08, vec3(1.0), 0.35) + uSunColor * pow(sun, 4.0) * 0.6;
        color = mix(color, cloudColor, c * uClouds * smoothstep(0.0, 0.25, h));
    }
    s.baseColor = max((color - uSkyFogColor * uSkyFogAmount) / max(1.0 - uSkyFogAmount, 0.05), vec3(0.0));
}
`;

export interface SkyColors {
    top: CSSColor;
    horizon: CSSColor;
    ground: CSSColor;
    sun: CSSColor;
    sunDirection: Vec3;
    clouds: number;
    /** Linear fog of the camera and the dome radius, compensated in the sky shader. */
    fog?: { color: CSSColor; near: number; far: number; radius: number };
}

export function skyAssets(prefix: string, colors: SkyColors): (BrioMesh | BrioShader | BrioMaterial)[] {
    return [
        BrioMesh.createSphere(`${prefix}_mesh_sky`, 1, 32),
        new BrioShader(`${prefix}_shd_sky`, { fragment: SKY_SHADER }),
        new BrioMaterial(`${prefix}_mat_sky`, {
            shading: "unlit",
            doubleSided: true,
            shader: `${prefix}_shd_sky`,
            parameters: {
                uTop: colors.top,
                uHorizon: colors.horizon,
                uGround: colors.ground,
                uSunColor: colors.sun,
                uSunDir: [colors.sunDirection.x, colors.sunDirection.y, colors.sunDirection.z],
                uClouds: colors.clouds,
                uSkyFogColor: colors.fog?.color ?? "#000000",
                uSkyFogAmount: colors.fog
                    ? Math.min(0.95, Math.max(0, (colors.fog.radius - colors.fog.near) / (colors.fog.far - colors.fog.near)))
                    : 0,
            },
        }),
    ];
}

/** The sky dome; call `follow` every frame so it stays centered on the camera. */
export function skyDome(prefix: string, radius: number): { object: BrioObject3D; follow(camera: BrioCamera3D): void } {
    const object = new BrioObject3D(`${prefix}_sky`, `${prefix}_mesh_sky`, `${prefix}_mat_sky`);
    object.transform.scale = { x: radius, y: radius, z: radius };
    object.castShadow = false;
    object.receiveShadow = false;
    return {
        object,
        follow(camera) {
            const p = camera.position;
            object.transform.position.x = p.x;
            object.transform.position.y = p.y;
            object.transform.position.z = p.z;
        },
    };
}

// ------------------------------------------------------------------------------------------------ particles
/**
 * GPU particles: one mesh of camera-facing quads animated entirely in the vertex hook from TIME, as engines do with
 * GPU particle systems. Each vertex stores the emitter-space seed position; the normal carries (corner x, corner y,
 * random) and the uv the corner, so a single draw call animates thousands of particles. The fragment hook receives the
 * particle's life through the normal (packed as a direction) because the hooks have no other varying.
 */
export function particleMesh(name: string, count: number, seed: number, center: Vec3, spread: Vec3): BrioMesh {
    const rnd = random(seed);
    const positions = new Float32Array(count * 12);
    const normals = new Float32Array(count * 12);
    const uvs = new Float32Array(count * 8);
    const indices = count * 4 > 65535 ? new Uint32Array(count * 6) : new Uint16Array(count * 6);
    const corners = [-1, -1, 1, -1, 1, 1, -1, 1];
    for (let p = 0; p < count; p++) {
        const x = center.x + (rnd() * 2 - 1) * spread.x;
        const y = center.y + rnd() * spread.y;
        const z = center.z + (rnd() * 2 - 1) * spread.z;
        const r = rnd();
        for (let c = 0; c < 4; c++) {
            const v = p * 4 + c;
            positions.set([x, y, z], v * 3);
            normals.set([corners[c * 2], corners[c * 2 + 1], r], v * 3);
            uvs.set([(corners[c * 2] + 1) / 2, (corners[c * 2 + 1] + 1) / 2], v * 2);
        }
        indices.set([p * 4, p * 4 + 1, p * 4 + 2, p * 4, p * 4 + 2, p * 4 + 3], p * 6);
    }
    return new BrioMesh(name, positions, normals, uvs, indices);
}

/** GPU particles spread over several emitters (torches, candles): each seed is an emitter plus a jitter in a disc. */
export function emitterParticleMesh(name: string, emitters: readonly Vec3[], perEmitter: number, radius: number, seed: number): BrioMesh {
    const rnd = random(seed);
    const count = emitters.length * perEmitter;
    const positions = new Float32Array(count * 12);
    const normals = new Float32Array(count * 12);
    const uvs = new Float32Array(count * 8);
    const indices = count * 4 > 65535 ? new Uint32Array(count * 6) : new Uint16Array(count * 6);
    const corners = [-1, -1, 1, -1, 1, 1, -1, 1];
    let p = 0;
    for (const e of emitters) {
        for (let i = 0; i < perEmitter; i++, p++) {
            const a = rnd() * Math.PI * 2;
            const d = Math.sqrt(rnd()) * radius;
            const x = e.x + Math.cos(a) * d;
            const z = e.z + Math.sin(a) * d;
            const r = rnd();
            for (let c = 0; c < 4; c++) {
                const v = p * 4 + c;
                positions.set([x, e.y, z], v * 3);
                normals.set([corners[c * 2], corners[c * 2 + 1], r], v * 3);
                uvs.set([(corners[c * 2] + 1) / 2, (corners[c * 2 + 1] + 1) / 2], v * 2);
            }
            indices.set([p * 4, p * 4 + 1, p * 4 + 2, p * 4, p * 4 + 2, p * 4 + 3], p * 6);
        }
    }
    return new BrioMesh(name, positions, normals, uvs, indices);
}

/**
 * Vertex hook shared by GPU particle shaders: `particle(seed, random, life)` is provided by each effect and returns the
 * world position, the size and writes the life in [0, 1]. The quad faces the camera.
 */
export const GPU_PARTICLE_VERTEX = (body: string): string => `
uniform float uSize;
${body}
void vertex(inout vec3 position, inout vec3 normal) {
    vec2 corner = normal.xy;
    float rnd = normal.z;
    float life;
    float size;
    vec3 center = particle(position, rnd, life, size);
    vec3 toCamera = normalize(CAMERA_POSITION - center);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCamera));
    vec3 up = cross(toCamera, right);
    position = center + (right * corner.x + up * corner.y) * size * uSize;
    // Life packed as a direction for the fragment hook (normalized there): x / y = life
    normal = vec3(life, 1.0, rnd);
}
`;

/**
 * CPU billboard particles: a pool of quad objects whose orientation comes from two camera vectors shared by every
 * particle of a material (uniforms updated once per frame). Positions, sizes and fades are simulated in JavaScript, the
 * way small engines and most hand-written effects do it: one draw call per particle.
 */
export const BILLBOARD_VERTEX = `
uniform vec3 uCamRight;
uniform vec3 uCamUp;
void vertex(inout vec3 position, inout vec3 normal) {
    position = uCamRight * position.x + uCamUp * position.y;
    normal = normalize(cross(uCamRight, uCamUp));
}
`;

/** A unit quad in the XY plane, used by billboards. */
export function quadMesh(name: string): BrioMesh {
    return new BrioMesh(
        name,
        new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
        new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        new Uint16Array([0, 1, 2, 0, 2, 3]),
    );
}

/** Right and up vectors of a camera, for billboard materials. */
export function cameraBasis(camera: BrioCamera3D, right: number[], up: number[]): void {
    const p = camera.position;
    const t = camera.target;
    let fx = t.x - p.x;
    let fy = t.y - p.y;
    let fz = t.z - p.z;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl;
    fy /= fl;
    fz /= fl;
    // right = forward x worldUp
    let rx = -fz;
    let rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl;
    rz /= rl;
    right[0] = rx;
    right[1] = 0;
    right[2] = rz;
    // up = right x forward
    up[0] = -rz * fy;
    up[1] = rz * fx - rx * fz;
    up[2] = rx * fy;
}

export interface CpuParticle {
    object: BrioObject3D;
    age: number;
    life: number;
    vx: number;
    vy: number;
    vz: number;
    size: number;
    grow: number;
    alpha: number;
    active: boolean;
}

/** A fixed pool of CPU particles; spawning reuses dead ones, nothing is created while measuring. */
export class ParticlePool {
    readonly particles: CpuParticle[] = [];
    #next = 0;
    alive = 0;

    constructor(prefix: string, count: number, mesh: string, material: string) {
        for (let i = 0; i < count; i++) {
            const object = new BrioObject3D(`${prefix}_${i}`, mesh, material);
            object.castShadow = false;
            object.receiveShadow = false;
            object.transform.visibility = false;
            this.particles.push({ object, age: 0, life: 1, vx: 0, vy: 0, vz: 0, size: 1, grow: 0, alpha: 1, active: false });
        }
    }

    get objects(): BrioObject3D[] {
        return this.particles.map((p) => p.object);
    }

    spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, grow: number, alpha = 1): void {
        const p = this.particles[this.#next];
        this.#next = (this.#next + 1) % this.particles.length;
        p.active = true;
        p.age = 0;
        p.life = life;
        p.vx = vx;
        p.vy = vy;
        p.vz = vz;
        p.size = size;
        p.grow = grow;
        p.alpha = alpha;
        const t = p.object.transform;
        t.position.x = x;
        t.position.y = y;
        t.position.z = z;
        t.visibility = true;
    }

    /** Moves every live particle; `drag` slows them, `lift` accelerates them upward. */
    update(dt: number, drag = 0.4, lift = 0): void {
        let alive = 0;
        for (const p of this.particles) {
            if (!p.active) continue;
            p.age += dt;
            const t = p.object.transform;
            if (p.age >= p.life) {
                p.active = false;
                t.visibility = false;
                continue;
            }
            alive++;
            const k = Math.max(0, 1 - drag * dt);
            p.vx *= k;
            p.vz *= k;
            p.vy = p.vy * k + lift * dt;
            t.position.x += p.vx * dt;
            t.position.y += p.vy * dt;
            t.position.z += p.vz * dt;
            const f = p.age / p.life;
            const s = p.size + p.grow * f;
            t.scale.x = s;
            t.scale.y = s;
            t.scale.z = s;
            // Fade in quickly, out slowly
            t.opacity = p.alpha * Math.min(1, f * 6) * (1 - f) * (1 - f);
        }
        this.alive = alive;
    }
}
