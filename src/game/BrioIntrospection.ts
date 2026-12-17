import type { BrioObject2D } from "../objects/BrioObject2D";
import type { BrioObject3D } from "../objects/BrioObject3D";
import type { BrioLayer } from "../core/BrioLayer";
import type { BrioScene } from "../core/BrioScene";
import type { BrioCamera2D } from "../cameras/BrioCamera2D";
import type { BrioCamera3D } from "../cameras/BrioCamera3D";
import type { BrioLight } from "../objects/BrioLight";
import type { BrioStateRegistry } from "../ui/BrioStateRegistry";
import type { BrioInputMap } from "../input/BrioInputMap";
import type { CompositorStats } from "../rendering/BrioCompositor";
import type { RenderBackend } from "../rendering/contracts/RenderBackend";
import type { ECSWorld } from "../ecs/ECSWorld";

/**
 * Version of the `BrioIntrospection` data shape. It changes when a field is renamed or removed, so tools that read
 * the data (the `@brio-js/mcp` server, test helpers) can refuse a shape they do not know.
 */
export const BRIO_INTROSPECTION_VERSION = 1;

/** A 2D vector copied out of the ECS. */
export interface BrioIntrospectionVec2 {
    x: number;
    y: number;
}

/** A 3D vector copied out of the ECS. */
export interface BrioIntrospectionVec3 {
    x: number;
    y: number;
    z: number;
}

/** Rigid body of an object, as copied by `game.introspect()`. */
export interface BrioIntrospectionBody {
    velocity: BrioIntrospectionVec3;
    mass: number;
    isStatic: boolean;
}

/** A `BrioObject2D`, as copied by `game.introspect()`. */
export interface BrioIntrospectionObject2D {
    name: string;
    tag: string;
    /** `"game"` for objects of the game, or the name of the scene that owns the object. */
    owner: string;
    entityId: number;
    sprite: string;
    /** Name of the layer holding the object, when it is registered in one. */
    layer?: string;
    position: BrioIntrospectionVec2;
    rotation: number;
    scale: BrioIntrospectionVec2;
    size: BrioIntrospectionVec2;
    visible: boolean;
    opacity: number;
    depth: number;
    body?: BrioIntrospectionBody;
}

/** A `BrioObject3D`, as copied by `game.introspect()`. */
export interface BrioIntrospectionObject3D {
    name: string;
    tag: string;
    /** `"game"` for objects of the game, or the name of the scene that owns the object. */
    owner: string;
    entityId: number;
    mesh: string;
    material: string;
    parent?: string;
    position: BrioIntrospectionVec3;
    /** Euler angles in radians. */
    rotation: BrioIntrospectionVec3;
    scale: BrioIntrospectionVec3;
    body?: BrioIntrospectionBody;
}

/**
 * Plain, serializable description of a running game returned by `game.introspect()`: lifecycle, layers, cameras,
 * lights, objects with their transforms, scenes, assets, state stores and input actions. Every value is a copy, so
 * the data can be kept, compared or sent to a tool without touching the live game.
 */
export interface BrioIntrospection {
    /** `BRIO_INTROSPECTION_VERSION` of this data. */
    version: number;
    game: {
        dimension: string;
        width: number;
        height: number;
        headless: boolean;
        /** Lifecycle stage: `"unset"`, `"preload"`, `"load"`, `"update"` or `"error"`. */
        state: string;
        running: boolean;
        /** Game time in seconds, advanced by every frame step. */
        time: number;
        fixedTimestep: number;
        interpolate: boolean;
        /** Backend of the 3D passes, or `null` when 3D passes are disabled. */
        renderBackend: string | null;
        /** Error that stopped the lifecycle, when there is one. */
        error?: string;
    };
    ecs: { activeEntities: number; capacity: number };
    renderStats: CompositorStats;
    layers: Array<{
        name: string;
        order: number;
        policy: string;
        visible: boolean;
        objectCount: number;
    }>;
    cameras2D: Array<{
        name: string;
        position: BrioIntrospectionVec2;
        zoom: number;
        rotation: number;
        size: BrioIntrospectionVec2;
        target?: string;
    }>;
    cameras3D: Array<{
        name: string;
        projection: string;
        position: BrioIntrospectionVec3;
        target: BrioIntrospectionVec3;
        fov: number;
    }>;
    lights: Array<{
        name: string;
        type: string;
        enabled: boolean;
        intensity: number;
        color: string;
    }>;
    /** Objects of the game, then those of the active scene. */
    objects2D: BrioIntrospectionObject2D[];
    /** Objects of the game, then those of the active scene. */
    objects3D: BrioIntrospectionObject3D[];
    scenes: Array<{
        name: string;
        active: boolean;
        loaded: boolean;
        paused: boolean;
        objects2D: number;
        objects3D: number;
    }>;
    /** Names of the registered assets, sorted. */
    assets: {
        sprites: string[];
        spriteSheets: string[];
        models: string[];
        meshes: string[];
        materials: string[];
        shaders: string[];
        tileMaps: string[];
    };
    /** Snapshot of every state store (`game.state`), by store name. */
    state: Record<string, Record<string, unknown>>;
    input: { actions: string[]; recording: boolean; replaying: boolean };
}

/** What `introspect()` reads from the game, including the parts that are private to `BrioGame`. */
export interface IntrospectionSource {
    dimension: string;
    width: number;
    height: number;
    headless: boolean;
    state: string;
    running: boolean;
    time: number;
    fixedTimestep: number;
    interpolate: boolean;
    backend: RenderBackend | undefined;
    error: Error | undefined;
    world: ECSWorld;
    renderStats: Readonly<CompositorStats>;
    layers: Iterable<BrioLayer>;
    cameras2D: Iterable<BrioCamera2D>;
    cameras3D: Iterable<BrioCamera3D>;
    lights: Iterable<BrioLight>;
    objects2D: Iterable<BrioObject2D>;
    objects3D: Iterable<BrioObject3D>;
    layerOf: (object: BrioObject2D) => BrioLayer | undefined;
    scenes: Iterable<BrioScene>;
    activeScene: BrioScene | undefined;
    assets: {
        sprites: Iterable<string>;
        spriteSheets: Iterable<string>;
        models: Iterable<string>;
        meshes: Iterable<string>;
        materials: Iterable<string>;
        shaders: Iterable<string>;
        tileMaps: Iterable<string>;
    };
    stateStores: BrioStateRegistry;
    input: BrioInputMap;
}

function vec2(v: { x: number; y: number }): BrioIntrospectionVec2 {
    return { x: v.x, y: v.y };
}

function vec3(v: { x: number; y: number; z: number }): BrioIntrospectionVec3 {
    return { x: v.x, y: v.y, z: v.z };
}

function body(
    b:
        | { velocity: { x: number; y: number; z: number }; mass: number; isStatic: boolean }
        | undefined,
): BrioIntrospectionBody | undefined {
    return b ? { velocity: vec3(b.velocity), mass: b.mass, isStatic: b.isStatic } : undefined;
}

function sortedNames(names: Iterable<string>): string[] {
    return [...names].sort();
}

/** Copies a value that can travel as JSON; other values (functions, class instances) become a short label. */
function plainCopy(value: unknown, depth: number = 0): unknown {
    if (value === null || typeof value === "boolean" || typeof value === "string") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
    if (typeof value === "undefined") return undefined;
    if (depth > 8) return "[depth limit]";
    if (Array.isArray(value)) return value.map((item) => plainCopy(item, depth + 1));
    if (typeof value === "object") {
        const proto: unknown = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) {
            return `[${value.constructor.name}]`;
        }
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value)) {
            const item: unknown = Reflect.get(value, key);
            out[key] = plainCopy(item, depth + 1);
        }
        return out;
    }
    return `[${typeof value}]`;
}

function object2D(
    object: BrioObject2D,
    owner: string,
    layerOf: (object: BrioObject2D) => BrioLayer | undefined,
): BrioIntrospectionObject2D {
    const t = object.transform;
    const layer = layerOf(object);
    const out: BrioIntrospectionObject2D = {
        name: object.name,
        tag: object.tag,
        owner,
        entityId: object.entityId,
        sprite: object.sprite,
        position: vec2(t.position),
        rotation: t.rotation,
        scale: vec2(t.scale),
        size: vec2(t.size),
        visible: t.visibility,
        opacity: t.opacity,
        depth: t.depth,
    };
    if (layer) out.layer = layer.name;
    const b = body(object.body);
    if (b) out.body = b;
    return out;
}

function object3D(object: BrioObject3D, owner: string): BrioIntrospectionObject3D {
    const t = object.transform;
    const out: BrioIntrospectionObject3D = {
        name: object.name,
        tag: object.tag,
        owner,
        entityId: object.entityId,
        mesh: object.mesh,
        material: object.material,
        position: vec3(t.position),
        rotation: vec3(t.rotation),
        scale: vec3(t.scale),
    };
    if (object.parent) out.parent = object.parent.name;
    const b = body(object.body);
    if (b) out.body = b;
    return out;
}

/**
 * Builds a `BrioIntrospection` from a game's parts. Runs on demand, outside the frame, so it allocates freely; it
 * never hands out a live buffer or object.
 *
 * @param source Parts of the game to describe
 * @returns A plain copy of the game state
 */
export function buildIntrospection(source: IntrospectionSource): BrioIntrospection {
    const scene = source.activeScene;
    const objects2D: BrioIntrospectionObject2D[] = [];
    for (const object of source.objects2D) objects2D.push(object2D(object, "game", source.layerOf));
    const objects3D: BrioIntrospectionObject3D[] = [];
    for (const object of source.objects3D) objects3D.push(object3D(object, "game"));
    const layers = [...source.layers];
    const cameras2D = [...source.cameras2D];
    const cameras3D = [...source.cameras3D];
    const lights = [...source.lights];
    if (scene) {
        const sceneLayers = [...scene.layers.values()];
        const layerOfScene = (object: BrioObject2D): BrioLayer | undefined => {
            for (const layer of sceneLayers) if (layer.hasObject(object)) return layer;
            return undefined;
        };
        for (const object of scene.objects2D.values()) {
            objects2D.push(object2D(object, scene.name, layerOfScene));
        }
        for (const object of scene.objects3D.values()) objects3D.push(object3D(object, scene.name));
        layers.push(...sceneLayers);
        cameras2D.push(...scene.cameras2D.values());
        cameras3D.push(...scene.cameras3D.values());
        lights.push(...scene.lights.values());
    }

    const state: Record<string, Record<string, unknown>> = {};
    for (const name of source.stateStores.names) {
        const store = source.stateStores.get(name);
        if (!store) continue;
        const copy = plainCopy(store.getSnapshot());
        state[name] =
            typeof copy === "object" && copy !== null && !Array.isArray(copy) ? { ...copy } : {};
    }

    const game: BrioIntrospection["game"] = {
        dimension: source.dimension,
        width: source.width,
        height: source.height,
        headless: source.headless,
        state: source.state,
        running: source.running,
        time: source.time,
        fixedTimestep: source.fixedTimestep,
        interpolate: source.interpolate,
        renderBackend: source.backend ? source.backend.backendType : null,
    };
    if (source.error) game.error = source.error.message;

    return {
        version: BRIO_INTROSPECTION_VERSION,
        game,
        ecs: { activeEntities: source.world.activeCount, capacity: source.world.storage.capacity },
        renderStats: { ...source.renderStats },
        layers: layers.map((layer) => ({
            name: layer.name,
            order: layer.order,
            policy: layer.policy,
            visible: layer.visible,
            objectCount: layer.objectCount,
        })),
        cameras2D: cameras2D.map((camera) => {
            const out: BrioIntrospection["cameras2D"][number] = {
                name: camera.name,
                position: vec2(camera.position),
                zoom: camera.zoom,
                rotation: camera.rotation,
                size: vec2(camera.size),
            };
            if (camera.target) out.target = camera.target.name;
            return out;
        }),
        cameras3D: cameras3D.map((camera) => ({
            name: camera.name,
            projection: camera.projection,
            position: vec3(camera.position),
            target: vec3(camera.target),
            fov: camera.fov,
        })),
        lights: lights.map((light) => ({
            name: light.name,
            type: light.type,
            enabled: light.enabled,
            intensity: light.intensity,
            color: light.color,
        })),
        objects2D,
        objects3D,
        scenes: [...source.scenes].map((s) => ({
            name: s.name,
            active: s === scene,
            loaded: s.isLoaded,
            paused: s.isPaused,
            objects2D: s.objects2D.size,
            objects3D: s.objects3D.size,
        })),
        assets: {
            sprites: sortedNames(source.assets.sprites),
            spriteSheets: sortedNames(source.assets.spriteSheets),
            models: sortedNames(source.assets.models),
            meshes: sortedNames(source.assets.meshes),
            materials: sortedNames(source.assets.materials),
            shaders: sortedNames(source.assets.shaders),
            tileMaps: sortedNames(source.assets.tileMaps),
        },
        state,
        input: {
            actions: [...source.input.actions].map(String),
            recording: source.input.isRecording,
            replaying: source.input.isReplaying,
        },
    };
}
