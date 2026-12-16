import { BrioObject2D, type BrioObject2DState } from "../objects/BrioObject2D";
import { BrioObject3D, type BrioObject3DState } from "../objects/BrioObject3D";
import type { BrioLayer } from "./BrioLayer";
import type { BrioTileMap } from "../assets/BrioTileMap";
import type { CollisionType } from "../objects/BrioObject2D";
import type { Collision3DType } from "../objects/BrioObject3D";
import { BrioRigidBody, type BrioRigidBodyState } from "../physics/BrioRigidBody";

/**
 * A world captured for a checkpoint: ECS bytes paired with live object references (the shape of `BrioSceneState`
 * and of the game's own capture).
 *
 * @internal
 */
export interface CapturedWorld {
    readonly bytes: Uint8Array;
    readonly objects2D: ReadonlyArray<{
        object: BrioObject2D;
        entityId: number;
        layer?: BrioLayer;
        state: BrioObject2DState;
    }>;
    readonly objects3D: ReadonlyArray<{
        object: BrioObject3D;
        entityId: number;
        state: BrioObject3DState;
    }>;
    readonly parts3D: ReadonlyArray<{
        object: BrioObject3D;
        entityId: number;
        state: BrioObject3DState;
    }>;
    readonly tileMaps: ReadonlyArray<{ map: BrioTileMap; tiles: Uint32Array }>;
}

/** The part of a rigid body kept outside the ECS slot. */
export interface PersistedBody {
    gravity: [number, number, number];
}

/** A 2D object of a persisted world: its slot and the state kept outside the ECS, with references as names. */
export interface PersistedObject2D {
    name: string;
    entityId: number;
    layer?: string;
    sprite: string;
    flipX: boolean;
    flipY: boolean;
    /** Name of the parent object, if any. */
    parent?: string;
    tag: string;
    collision?: CollisionType;
    /** The rigid body's gravity, when the object has a body (its other values are in the ECS snapshot). */
    body?: PersistedBody;
    /** Subclass state (`captureExtraState()`), kept only when it is plain JSON data. */
    extra?: unknown;
}

/** A 3D object or part of a persisted world. */
export interface PersistedObject3D {
    name: string;
    entityId: number;
    mesh: string;
    material: string;
    tag: string;
    collision?: Collision3DType;
    /** The rigid body's gravity, when the object has a body. */
    body?: PersistedBody;
    /** Names of its child parts. */
    children: string[];
}

/**
 * A captured world written as plain JSON: objects are named instead of referenced, and the ECS bytes and tile
 * arrays live in binary sections, so it survives a page reload.
 *
 * @internal
 */
export interface PersistedWorld {
    /** Index of the ECS snapshot section. */
    bytes: number;
    objects2D: PersistedObject2D[];
    objects3D: PersistedObject3D[];
    parts3D: PersistedObject3D[];
    /** Tile maps with the index of their tiles section. */
    tileMaps: { name: string; tiles: number }[];
}

/**
 * How a world finds its live objects, layers and tile maps by name when a persisted world is restored.
 *
 * @internal
 */
export interface WorldLookup {
    object2D(name: string): BrioObject2D | undefined;
    /** A registered 3D root or one of its parts. */
    object3D(name: string): BrioObject3D | undefined;
    layer(name: string): BrioLayer | undefined;
    tileMap(name: string): BrioTileMap | undefined;
}

/** `value` when it survives a JSON round trip unchanged in shape (plain data), otherwise `undefined`. */
function plainData(value: unknown): unknown {
    if (value === undefined) return undefined;
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        return undefined;
    }
}

/** The persisted form of a captured body, or `undefined` without one. */
function persistBody(state: BrioRigidBodyState | undefined): PersistedBody | undefined {
    if (!state) return undefined;
    return { gravity: [state.gravity.x, state.gravity.y, state.gravity.z] };
}

/**
 * The body a persisted entry gives `object`: its current body (or a new one when it has none) with the saved
 * gravity. Nothing is changed on the object here; `restoreState` attaches the body and sets the gravity.
 */
function resolveBody(
    value: unknown,
    object: BrioObject2D | BrioObject3D,
    name: string,
): BrioRigidBodyState | undefined {
    if (value === undefined) return undefined;
    const gravity = (value as PersistedBody | null)?.gravity;
    if (
        !Array.isArray(gravity) ||
        gravity.length !== 3 ||
        !gravity.every((n) => typeof n === "number" && Number.isFinite(n))
    ) {
        throw new Error(`Save data is malformed: the body of '${name}' has no valid gravity.`);
    }
    return {
        body: object.body ?? new BrioRigidBody(),
        gravity: { x: gravity[0], y: gravity[1], z: gravity[2] },
    };
}

const bytesOf = (array: Uint32Array): Uint8Array =>
    new Uint8Array(array.buffer, array.byteOffset, array.byteLength);

/**
 * Writes a captured world as a `PersistedWorld`, appending its binary data to `sections`.
 *
 * @internal
 */
export function persistWorld(world: CapturedWorld, sections: Uint8Array[]): PersistedWorld {
    const nameOfTransform = new Map<unknown, string>();
    for (const { object } of world.objects2D) nameOfTransform.set(object.transform, object.name);

    const object3D = (entry: CapturedWorld["objects3D"][number]): PersistedObject3D => ({
        name: entry.object.name,
        entityId: entry.entityId,
        mesh: entry.state.mesh,
        material: entry.state.material,
        tag: entry.state.tag,
        ...(entry.state.collision ? { collision: entry.state.collision } : {}),
        ...(entry.state.body ? { body: persistBody(entry.state.body) } : {}),
        children: entry.state.children.map((child) => child.name),
    });

    sections.push(world.bytes);
    const persisted: PersistedWorld = {
        bytes: sections.length - 1,
        objects2D: world.objects2D.map(({ object, entityId, layer, state }) => {
            const parent = state.parent ? nameOfTransform.get(state.parent) : undefined;
            const extra = plainData(state.extra);
            return {
                name: object.name,
                entityId,
                ...(layer ? { layer: layer.name } : {}),
                sprite: state.sprite,
                flipX: state.flipX,
                flipY: state.flipY,
                ...(parent !== undefined ? { parent } : {}),
                tag: state.tag,
                ...(state.collision ? { collision: state.collision } : {}),
                ...(state.body ? { body: persistBody(state.body) } : {}),
                ...(extra !== undefined ? { extra } : {}),
            };
        }),
        objects3D: world.objects3D.map(object3D),
        parts3D: world.parts3D.map(object3D),
        tileMaps: [],
    };
    for (const { map, tiles } of world.tileMaps) {
        sections.push(bytesOf(tiles));
        persisted.tileMaps.push({ name: map.name, tiles: sections.length - 1 });
    }
    return persisted;
}

/** Throws unless `value` is a string. */
function text(value: unknown, what: string): string {
    if (typeof value !== "string")
        throw new Error(`Save data is malformed: ${what} is not a string.`);
    return value;
}

/** Throws unless `value` is a non-negative integer (an entity slot, or `-1` for a part without one). */
function slot(value: unknown, what: string): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < -1) {
        throw new Error(`Save data is malformed: ${what} is not an entity slot.`);
    }
    return value;
}

/** Throws unless `value` is an array. */
function list<T>(value: unknown, what: string): T[] {
    if (!Array.isArray(value)) throw new Error(`Save data is malformed: ${what} is not a list.`);
    return value as T[];
}

/** The section at `index`, or an error naming it. */
function section(sections: readonly Uint8Array[], index: unknown, what: string): Uint8Array {
    const bytes = typeof index === "number" ? sections[index] : undefined;
    if (!bytes) throw new Error(`Save data is malformed: ${what} names a missing section.`);
    return bytes;
}

/**
 * Turns a persisted world back into a `CapturedWorld` of live objects found by name. Objects that no longer exist
 * are recreated as plain `BrioObject2D` / `BrioObject3D` with their saved assets (a warning names each). Nothing is
 * registered or bound here: the result is applied by the world's ordinary checkpoint restore, so every check (shape,
 * sections, tile counts) runs before the world is touched.
 *
 * @throws {Error} When the persisted data is malformed
 * @internal
 */
export function resolveWorld(
    persisted: PersistedWorld,
    sections: readonly Uint8Array[],
    lookup: WorldLookup,
    warnings: string[],
): CapturedWorld {
    if (typeof persisted !== "object" || persisted === null) {
        throw new Error("Save data is malformed: a world is missing.");
    }
    const bytes = section(sections, persisted.bytes, "the world snapshot");

    const objects2D = list<PersistedObject2D>(persisted.objects2D, "objects2D").map((entry) => {
        const name = text(entry?.name, "an object name");
        let object = lookup.object2D(name);
        if (!object) {
            object = new BrioObject2D(name, text(entry.sprite, `the sprite of '${name}'`));
            warnings.push(`Object '${name}' no longer exists; recreated as a plain BrioObject2D.`);
        }
        return { entry, object, entityId: slot(entry.entityId, `the slot of '${name}'`) };
    });
    const byName2D = new Map(objects2D.map(({ object }) => [object.name, object]));

    const resolved3D = new Map<string, BrioObject3D>();
    const resolve3D = (entry: PersistedObject3D) => {
        const name = text(entry?.name, "an object name");
        let object = lookup.object3D(name);
        if (!object) {
            object = new BrioObject3D(
                name,
                text(entry.mesh, `the mesh of '${name}'`),
                text(entry.material, `the material of '${name}'`),
            );
            warnings.push(`Object '${name}' no longer exists; recreated as a plain BrioObject3D.`);
        }
        resolved3D.set(name, object);
        return { entry, object, entityId: slot(entry.entityId, `the slot of '${name}'`) };
    };
    const roots = list<PersistedObject3D>(persisted.objects3D, "objects3D").map(resolve3D);
    const parts = list<PersistedObject3D>(persisted.parts3D, "parts3D").map(resolve3D);
    const state3D = (entry: PersistedObject3D, object: BrioObject3D): BrioObject3DState => {
        const name = object.name;
        return {
            mesh: text(entry.mesh, `the mesh of '${name}'`),
            material: text(entry.material, `the material of '${name}'`),
            tag: text(entry.tag, `the tag of '${name}'`),
            collision: entry.collision,
            body: resolveBody(entry.body, object, name),
            children: list<string>(entry.children, `the children of '${name}'`).flatMap((child) => {
                const part = resolved3D.get(child) ?? lookup.object3D(child);
                if (!part) warnings.push(`Part '${child}' of '${name}' is missing; left out.`);
                return part ? [part] : [];
            }),
        };
    };

    const tileMaps = list<{ name: string; tiles: number }>(persisted.tileMaps, "tileMaps").flatMap(
        ({ name, tiles }) => {
            const map = lookup.tileMap(text(name, "a tile map name"));
            const data = section(sections, tiles, `the tiles of '${name}'`);
            if (!map) {
                warnings.push(`Tile map '${name}' no longer exists; its tiles are not restored.`);
                return [];
            }
            if (data.byteLength !== map.captureTiles().byteLength) {
                warnings.push(`Tile map '${name}' changed size; its tiles are not restored.`);
                return [];
            }
            // A copy: Uint32Array views need 4-byte alignment, and the map keeps its own array
            return [{ map, tiles: new Uint32Array(data.slice().buffer) }];
        },
    );

    return {
        bytes,
        objects2D: objects2D.map(({ entry, object, entityId }) => {
            const layer = entry.layer !== undefined ? lookup.layer(entry.layer) : undefined;
            if (entry.layer !== undefined && !layer) {
                warnings.push(
                    `Layer '${entry.layer}' of '${object.name}' no longer exists; the default layer is used.`,
                );
            }
            let parent: BrioObject2D["transform"] | undefined;
            if (entry.parent !== undefined) {
                parent = (byName2D.get(entry.parent) ?? lookup.object2D(entry.parent))?.transform;
                if (!parent) {
                    warnings.push(
                        `Parent '${entry.parent}' of '${object.name}' is missing; restored as a root.`,
                    );
                }
            }
            return {
                object,
                entityId,
                layer,
                state: {
                    sprite: text(entry.sprite, `the sprite of '${object.name}'`),
                    flipX: entry.flipX === true,
                    flipY: entry.flipY === true,
                    parent,
                    tag: text(entry.tag, `the tag of '${object.name}'`),
                    collision: entry.collision,
                    body: resolveBody(entry.body, object, object.name),
                    extra: entry.extra,
                },
            };
        }),
        objects3D: roots.map(({ entry, object, entityId }) => ({
            object,
            entityId,
            state: state3D(entry, object),
        })),
        parts3D: parts.map(({ entry, object, entityId }) => ({
            object,
            entityId,
            state: state3D(entry, object),
        })),
        tileMaps,
    };
}
