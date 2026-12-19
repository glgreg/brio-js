import { BrioAssetIdTable } from "../ecs/BrioAssetIdTable";
import {
    type ComponentStorage,
    VISUAL_ASSET_OFFSET,
    VISUAL_FLAGS_OFFSET,
    VISUAL_MATERIAL_OFFSET,
    VisualFlag,
    type VisualSlotOwner,
} from "../ecs/ComponentStorage";
import { CollisionListener, CollisionListeners } from "../physics/BrioCollisionEvents";
import { Vec3 } from "../math/vec3";
import { captureBody, CollisionColliderType } from "./BrioObject2D";
import { BrioRigidBody, type BrioRigidBodyState } from "../physics/BrioRigidBody";
import { BrioTransform3D } from "./BrioTransform3D";

/**
 * Geometric primitive shapes supported by 3D collision detection.
 */
export type CollisionShape3DType = "box" | "sphere";

/**
 * Represents a 3D collision volume (`"box"` or `"sphere"`) attached to a `BrioObject3D`.
 */
export interface Collision3DType {
    /** Controls whether 3D collision detection is active for this collider. */
    enabled: boolean;
    /** Physical interaction behavior (`"solid"` blocks movement, `"trigger"` detects overlap without physical blocking). */
    colliderType: CollisionColliderType;
    /** 3D geometric primitive (`"box"` or `"sphere"`). */
    shape: CollisionShape3DType;
    /** Local offset `{ x, y, z }` relative to `transform.position`. */
    pos: Vec3;
    /** Dimensions `{ x, y, z }` of the collider (for `"sphere"`, `size.x` stores the diameter). */
    size: Vec3;
    /**
     * Collision groups this collider belongs to, as bit flags (defaults to `1` when omitted). Queries such as
     * `game.physics.raycast3D` only report colliders that share a bit with their `groups` option.
     */
    groups?: number;
}

/**
 * Properties of a `BrioObject3D` that live outside the ECS buffers (mesh, material, tag, collider and the list of
 * child parts). Captured by checkpoints next to the ECS bytes.
 */
export interface BrioObject3DState {
    /** Mesh name. */
    readonly mesh: string;
    /** Material name. */
    readonly material: string;
    /** Free-form `tag`. */
    readonly tag: string;
    /** A copy of the collider, or `undefined` without one. */
    readonly collision: Collision3DType | undefined;
    /** The rigid body and its gravity, or `undefined` without one (its other values live in the ECS slot). */
    readonly body?: BrioRigidBodyState;
    /** Child parts at capture time. */
    readonly children: readonly BrioObject3D[];
}

/** Deep copy of a 3D collider (or `undefined`). */
function copyCollision3D(collision: Collision3DType | undefined): Collision3DType | undefined {
    if (!collision) return undefined;
    return {
        enabled: collision.enabled,
        shape: collision.shape,
        colliderType: collision.colliderType,
        pos: { x: collision.pos.x, y: collision.pos.y, z: collision.pos.z },
        size: { x: collision.size.x, y: collision.size.y, z: collision.size.z },
        ...(collision.groups !== undefined ? { groups: collision.groups } : {}),
    };
}

/**
 * Concrete 3D interactive entity within a scene (`BrioObject3D`).
 * Possesses a 3D spatial transform (`BrioTransform3D`), optional mesh and material identifiers,
 * an optional 3D collider (`Collision3DType`), an ECS entity handle (`entityId` + `entityGeneration`),
 * and child `BrioObject3D` parts (`children`) rendered with the parent world matrix (e.g. multi-mesh models).
 *
 * @example
 * ```ts
 * const crate = new BrioObject3D("obj_crate", "mesh_box", "mat_wood");
 * crate.transform.position = { x: 0, y: 1, z: -5 };
 * crate.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: 2, y: 2, z: 2 });
 * ```
 */
export class BrioObject3D implements VisualSlotOwner {
    #name: string;
    #mesh: string;
    #material: string;
    #meshId: number = 0;
    #materialId: number = 0;
    #castShadow: boolean = true;
    #receiveShadow: boolean = true;
    #transform: BrioTransform3D = new BrioTransform3D();
    #entityId: number = -1;
    #parent?: BrioObject3D;
    readonly #children: BrioObject3D[] = [];
    /** Sequential 1-based instance ID when spawned via `game.instantiate()`, or `0` for a manually created object. */
    public instanceId: number = 0;
    /**
     * Free-form group label (e.g. `"enemy"`, `"pickup"`), copied to clones by `game.instantiate()`; handy to tell
     * objects apart in collision callbacks without parsing names.
     */
    public tag: string = "";

    /** Whether this object casts shadows from a shadow-casting directional light (defaults to `true`). */
    public get castShadow(): boolean {
        return this.#castShadow;
    }
    public set castShadow(value: boolean) {
        this.#castShadow = value;
        this.#writeFlags();
    }

    /** Whether shadows are drawn on this object (defaults to `true`). */
    public get receiveShadow(): boolean {
        return this.#receiveShadow;
    }
    public set receiveShadow(value: boolean) {
        this.#receiveShadow = value;
        this.#writeFlags();
    }

    /** Collision listeners of this object (`undefined` until one is registered). */
    #collisionListeners?: CollisionListeners<BrioObject3D>;

    /**
     * Collision listeners registered through `onCollisionEnter` / `onCollisionStay` / `onCollisionExit`
     * (`undefined` when none was registered). Read by the engine's collision event pass.
     */
    public get collisionListeners(): CollisionListeners<BrioObject3D> | undefined {
        return this.#collisionListeners;
    }

    #listeners(): CollisionListeners<BrioObject3D> {
        return (this.#collisionListeners ??= new CollisionListeners<BrioObject3D>());
    }

    /**
     * Registers `listener` for the first frame this object's collider overlaps another enabled collider
     * (`"solid"` or `"trigger"`). Both objects must be registered in the game or in the active scene. Events fire
     * once per frame, after the `update()` callback; they only report contacts (there is no 3D contact solver yet), tested
     * with `BrioCollision.isColliding3D` on the colliders added by `addCollider3D()`. Clones made by `game.instantiate()` inherit the
     * prefab's listeners, so use the `self` argument instead of the prefab variable inside a shared listener.
     *
     * @param listener Callback receiving the other object and this object
     * @returns Function that unregisters the listener
     * @example
     * ```ts
     * ship.onCollisionEnter((other) => {
     *     if (other.tag === "asteroid") game.destroy(other);
     * });
     * ```
     */
    public onCollisionEnter(listener: CollisionListener<BrioObject3D>): () => void {
        return this.#listeners().add("enter", listener);
    }

    /**
     * Registers `listener` for every frame after the first one in which this object keeps overlapping another
     * collider (see `onCollisionEnter` for the rules).
     *
     * @param listener Callback receiving the other object and this object
     * @returns Function that unregisters the listener
     * @example
     * ```ts
     * ship.onCollisionStay((other) => {
     *     if (other.tag === "lava") health -= 10 * dt;
     * });
     * ```
     */
    public onCollisionStay(listener: CollisionListener<BrioObject3D>): () => void {
        return this.#listeners().add("stay", listener);
    }

    /**
     * Registers `listener` for the first frame this object stops overlapping another collider, including when the
     * other object is destroyed or its collider disabled (see `onCollisionEnter` for the rules).
     *
     * @param listener Callback receiving the other object and this object
     * @returns Function that unregisters the listener
     * @example
     * ```ts
     * zone.onCollisionExit((other) => {
     *     if (other === ship) hint.transform.visibility = false;
     * });
     * ```
     */
    public onCollisionExit(listener: CollisionListener<BrioObject3D>): () => void {
        return this.#listeners().add("exit", listener);
    }

    /**
     * Copies every collision listener of `source` onto this object (`game.instantiate()` does it for clones).
     *
     * @param source Object whose listeners are copied
     */
    public copyCollisionListenersFrom(source: BrioObject3D): void {
        const listeners = source.collisionListeners;
        if (listeners && !listeners.isEmpty) this.#listeners().copyFrom(listeners);
    }
    /** Generation of the `ECSWorld` slot captured when `entityId` was assigned. */
    public entityGeneration: number = 0;
    /** Optional 3D collider configuration. */
    public collision?: Collision3DType;

    #body: BrioRigidBody | undefined;
    /** Storage and slot the transform is bound to, so a body attached later binds to the same slot. */
    #slotStorage: ComponentStorage | undefined;
    #slotEntity: number = -1;

    static #emptyInstance?: BrioObject3D;

    /**
     * Creates a new `BrioObject3D` instance.
     *
     * @param name Unique identifier for the 3D object
     * @param mesh Identifier of the `BrioMesh` geometry asset (defaults to `""`)
     * @param material Identifier of the `BrioMaterial` asset (defaults to `""`)
     * @param depth Non-negative drawing order (`transform.depth`, defaults to `1`)
     * @example
     * ```ts
     * const ship = new BrioObject3D("obj_ship", "mesh_fighter", "mat_hull");
     * ```
     */
    constructor(name: string, mesh: string = "", material: string = "", depth: number = 1) {
        this.#name = name;
        this.#mesh = mesh;
        this.#material = material;
        this.#meshId = BrioAssetIdTable.shared.intern(mesh);
        this.#materialId = BrioAssetIdTable.shared.intern(material);
        this.#transform.depth = Math.round(Math.abs(depth));
        this.#transform.attachVisualOwner(this);
    }

    /** Unique identifier of this `BrioObject3D`. */
    public get name(): string {
        return this.#name;
    }

    /** Spatial 3D transformation component (`BrioTransform3D`). */
    public get transform(): BrioTransform3D {
        return this.#transform;
    }

    /** Name of the 3D `BrioMesh` asset attached to this entity. */
    public get mesh(): string {
        return this.#mesh;
    }
    public set mesh(value: string) {
        this.#mesh = value;
        this.#meshId = BrioAssetIdTable.shared.intern(value);
        const visual = this.#transform.visualBuffer;
        if (visual) visual[this.#transform.visualOffset + VISUAL_ASSET_OFFSET] = this.#meshId;
    }

    /**
     * Id of `mesh` in `BrioAssetIdTable.shared` (`0` for no mesh). The render path resolves the mesh through it, and
     * a bound object keeps it in its ECS `visual` slot.
     */
    public get meshId(): number {
        return this.#meshId;
    }

    /** Name of the 3D `BrioMaterial` asset attached to this entity. */
    public get material(): string {
        return this.#material;
    }
    public set material(value: string) {
        this.#material = value;
        this.#materialId = BrioAssetIdTable.shared.intern(value);
        const visual = this.#transform.visualBuffer;
        if (visual)
            visual[this.#transform.visualOffset + VISUAL_MATERIAL_OFFSET] = this.#materialId;
    }

    /** Id of `material` in `BrioAssetIdTable.shared` (`0` for no material), kept like `meshId`. */
    public get materialId(): number {
        return this.#materialId;
    }

    /**
     * Writes the mesh and material ids and the shadow flags into the ECS `visual` slot this object's transform was
     * bound to.
     *
     * @internal
     */
    public writeVisualSlot(visual: Uint32Array, offset: number): void {
        visual[offset + VISUAL_ASSET_OFFSET] = this.#meshId;
        visual[offset + VISUAL_MATERIAL_OFFSET] = this.#materialId;
        visual[offset + VISUAL_FLAGS_OFFSET] = this.#flagBits(visual[offset + VISUAL_FLAGS_OFFSET]);
    }

    /**
     * Binds the rigid body to the slot the transform was just bound to.
     *
     * @internal
     */
    public bindSlot(storage: ComponentStorage, entityId: number, adopt: boolean): void {
        this.#slotStorage = storage;
        this.#slotEntity = entityId;
        this.#body?.bindECS(storage, entityId, adopt);
    }

    /**
     * Detaches the rigid body from the slot the transform is leaving.
     *
     * @internal
     */
    public unbindSlot(): void {
        this.#body?.unbindECS();
        this.#slotStorage = undefined;
        this.#slotEntity = -1;
    }

    /**
     * Rigid body simulated by the game in the fixed phase, or `undefined` (the default). The game integrates the
     * body and pushes it out of solid `"box"` and `"sphere"` colliders, with `restitution` deciding the bounce.
     * Only objects registered with the game or a scene are simulated, not child parts. While the object is
     * registered, the body is a view of its ECS slot, so checkpoints and saves carry it. One body belongs to one
     * object.
     *
     * @example
     * ```ts
     * crate.body = new BrioRigidBody({ gravity: { x: 0, y: -9.8, z: 0 }, restitution: 0.2 });
     * crate.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 });
     * ```
     */
    public get body(): BrioRigidBody | undefined {
        return this.#body;
    }
    public set body(body: BrioRigidBody | undefined) {
        this.#setBody(body, false);
    }

    /** Attaches `body` (binding it to the current slot; `adopt` reads the slot into it) and releases the old one. */
    #setBody(body: BrioRigidBody | undefined, adopt: boolean): void {
        if (body === this.#body) return;
        body?.attachTo(this);
        const previous = this.#body;
        if (previous) {
            previous.unbindECS();
            previous.attachTo(undefined);
        }
        this.#body = body;
        if (body && this.#slotStorage) body.bindECS(this.#slotStorage, this.#slotEntity, adopt);
    }

    #flagBits(current: number): number {
        const shadowBits = VisualFlag.CAST_SHADOW | VisualFlag.RECEIVE_SHADOW;
        return (
            (current & ~shadowBits) |
            (this.#castShadow ? VisualFlag.CAST_SHADOW : 0) |
            (this.#receiveShadow ? VisualFlag.RECEIVE_SHADOW : 0)
        );
    }

    #writeFlags(): void {
        const visual = this.#transform.visualBuffer;
        if (!visual) return;
        const at = this.#transform.visualOffset + VISUAL_FLAGS_OFFSET;
        visual[at] = this.#flagBits(visual[at]);
    }

    /** Numeric entity ID allocated in `ECSWorld` (`-1` if unbound). */
    public get entityId(): number {
        return this.#entityId;
    }
    public set entityId(id: number) {
        this.#entityId = id;
    }

    /**
     * Attaches a 3D collider (`"box"` or `"sphere"`) to this `BrioObject3D`.
     *
     * @param shape 3D collider shape (`"box"` or `"sphere"`)
     * @param colliderType Interaction mode (`"solid"` or `"trigger"`)
     * @param pos Local offset `{ x, y, z }` from `transform.position`
     * @param size Extents `{ x, y, z }` (or diameter on `x` for `"sphere"`)
     * @example
     * ```ts
     * sphereObj.addCollider3D("sphere", "trigger", { x: 0, y: 0, z: 0 }, { x: 4, y: 4, z: 4 });
     * ```
     */
    public addCollider3D(
        shape: CollisionShape3DType = "box",
        colliderType: CollisionColliderType = "solid",
        pos: Vec3 = { x: 0, y: 0, z: 0 },
        size: Vec3 = { x: 1, y: 1, z: 1 },
    ): void {
        this.collision = {
            enabled: true,
            shape,
            colliderType,
            pos: { x: pos.x, y: pos.y, z: pos.z },
            size: { x: size.x, y: size.y, z: size.z },
        };
    }

    /**
     * Creates a deep copy of a `BrioObject3D`, preserving its 3D transform, mesh, material, `tag`, 3D collider and
     * (recursively) its child parts. Child names that start with the source name are renamed to start with `name`
     * (`"ship/hull"` becomes `"ship-2/hull"`), so parts of different copies stay distinguishable.
     *
     * @param source Source `BrioObject3D` to clone
     * @param name Name of the copy (defaults to the source name)
     * @returns Cloned `BrioObject3D`
     * @example
     * ```ts
     * const clonedCrate = BrioObject3D.clone(cratePrefab, "obj_crate_2");
     * ```
     */
    public static clone(source: BrioObject3D, name: string = source.#name): BrioObject3D {
        const copy = source.createCopy(name);
        copy.tag = source.tag;
        copy.body = source.#body?.clone();
        copy.castShadow = source.castShadow;
        copy.receiveShadow = source.receiveShadow;
        copy.transform.position = {
            x: source.transform.position.x,
            y: source.transform.position.y,
            z: source.transform.position.z,
        };
        copy.transform.scale = {
            x: source.transform.scale.x,
            y: source.transform.scale.y,
            z: source.transform.scale.z,
        };
        copy.transform.quaternion = {
            x: source.transform.quaternion.x,
            y: source.transform.quaternion.y,
            z: source.transform.quaternion.z,
            w: source.transform.quaternion.w,
        };
        copy.transform.visibility = source.transform.visibility;
        copy.transform.opacity = source.transform.opacity;

        copy.collision = copyCollision3D(source.collision);
        for (const child of source.#children) {
            const childName = child.#name.startsWith(source.#name)
                ? name + child.#name.slice(source.#name.length)
                : child.#name;
            copy.addChild(BrioObject3D.clone(child, childName));
        }
        return copy;
    }

    /**
     * Creates the bare copy that `clone()` fills: an object of the same class with the same mesh, material and
     * depth. Subclasses that hold more data (such as `BrioInstancedMesh`) override it to copy that data too.
     *
     * @param name Name of the copy
     * @returns The new object
     */
    protected createCopy(name: string): BrioObject3D {
        return new BrioObject3D(name, this.#mesh, this.#material, this.#transform.depth);
    }

    /**
     * Captures the properties of this object that are not stored in the ECS (see `BrioObject3DState`).
     *
     * @returns Plain state accepted by `restoreState()`
     * @example
     * ```ts
     * const saved = ship.captureState();
     * ship.material = "mat_damaged";
     * ship.restoreState(saved);
     * ```
     */
    public captureState(): BrioObject3DState {
        return {
            mesh: this.#mesh,
            material: this.#material,
            tag: this.tag,
            collision: copyCollision3D(this.collision),
            body: captureBody(this.#body),
            children: this.#children.slice(),
        };
    }

    /**
     * Restores the properties captured by `captureState()`, re-attaching captured child parts that were removed
     * and detaching parts added afterwards.
     *
     * @param state State captured from this object
     */
    public restoreState(state: BrioObject3DState): void {
        this.mesh = state.mesh;
        this.material = state.material;
        this.tag = state.tag;
        this.collision = copyCollision3D(state.collision);
        this.#setBody(state.body?.body, true);
        if (state.body) {
            const g = state.body.gravity;
            state.body.body.gravity.set(g.x, g.y, g.z);
        }
        for (let i = this.#children.length - 1; i >= 0; i--) {
            const child = this.#children[i];
            if (!state.children.includes(child)) this.removeChild(child);
        }
        for (const child of state.children) {
            if (child.#parent !== this) this.addChild(child);
        }
    }

    /** Parent `BrioObject3D`, if this object is a child part. */
    public get parent(): BrioObject3D | undefined {
        return this.#parent;
    }

    /** Read-only list of child `BrioObject3D` parts attached via `addChild()`. */
    public get children(): readonly BrioObject3D[] {
        return this.#children;
    }

    /**
     * Attaches `child` as a part of this object, linking both the object tree and the `BrioTransform3D` hierarchy.
     * Children are rendered by `BrioGame` together with their root; they do not need to be returned from `load()`.
     *
     * @param child Child `BrioObject3D` part
     * @returns This `BrioObject3D` instance
     * @example
     * ```ts
     * ship.addChild(new BrioObject3D("obj_ship_wing", "mesh_wing", "mat_hull"));
     * ```
     */
    public addChild(child: BrioObject3D): this {
        if (child === this) {
            throw new Error("BrioObject3D cannot be a child of itself.");
        }
        if (child.#parent === this) return this;
        child.#parent?.removeChild(child);
        child.#parent = this;
        this.#children.push(child);
        this.#transform.addChild(child.transform);
        return this;
    }

    /**
     * Detaches `child` from this object's parts.
     *
     * @param child Child `BrioObject3D` to remove
     * @returns This `BrioObject3D` instance
     */
    public removeChild(child: BrioObject3D): this {
        const idx = this.#children.indexOf(child);
        if (idx !== -1) {
            this.#children.splice(idx, 1);
            child.#parent = undefined;
            this.#transform.removeChild(child.transform);
        }
        return this;
    }

    /**
     * Calls `visit` for every descendant part (children, grandchildren, ...), depth-first, excluding this object.
     *
     * @param visit Callback receiving each descendant
     * @example
     * ```ts
     * ship.forEachDescendant((part) => (part.transform.visibility = false));
     * ```
     */
    public forEachDescendant(visit: (part: BrioObject3D) => void): void {
        for (let i = 0; i < this.#children.length; i++) {
            const child = this.#children[i];
            visit(child);
            child.forEachDescendant(visit);
        }
    }

    /**
     * Returns a shared singleton fallback `BrioObject3D` instance.
     */
    public static getEmptyInstance(): BrioObject3D {
        if (!this.#emptyInstance) {
            this.#emptyInstance = new BrioObject3D("", "", "", 1);
        }
        return this.#emptyInstance;
    }
}
