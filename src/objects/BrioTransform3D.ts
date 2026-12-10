import {
    ComponentStorage,
    DirtyFlag,
    VISUAL_VISIBILITY_OFFSET,
    type VisualSlotOwner,
} from "../ecs/ComponentStorage";
import type { TransformHierarchy3D, TransformNode3D } from "../ecs/TransformHierarchy3D";
import { clamp } from "../math/BrioMath";
import { BrioQuat, BrioVec3, Mat4, Matrix4, Quat, Quaternion, Vec3, Vector3 } from "../math/index";

/**
 * Contract representing a 3D spatial transform component with local and world matrix hierarchy.
 */
export interface Transform3D {
    /** Local 3D position `{ x, y, z }`. */
    position: Vec3;
    /** Local 3D scale `{ x, y, z }`. */
    scale: Vec3;
    /** Local Euler angles `{ x, y, z }` in radians (XYZ order). */
    rotation: Vec3;
    /** Local unit rotation quaternion `{ x, y, z, w }`. */
    quaternion: Quat;
    /** Whether the 3D object is visible during rendering. */
    visibility: boolean;
    /** Opacity factor clamped to `[0, 1]`. */
    opacity: number;
    /** Non-negative drawing order (depth) of the object. */
    depth: number;
    /** Optional parent `BrioTransform3D` in the 3D scene graph. */
    parent?: BrioTransform3D;
    /** Read-only array of child `BrioTransform3D` nodes. */
    readonly children: readonly BrioTransform3D[];
    /** Local 4x4 transformation matrix (`Float32Array(16)`). */
    readonly localMatrix: Mat4;
    /** World 4x4 transformation matrix (`Float32Array(16)`). */
    readonly worldMatrix: Mat4;
}

/**
 * Scratch records of the Euler / quaternion sync, so `rotation.y += dt` allocates nothing per frame. They are
 * instances of their own classes, not object literals: literals with the same keys share one hidden class with
 * every `{ x, y, z }` of the program, whose fields can end up in the generic representation where each write of a
 * floating-point value allocates. Fields start as non-integers so they keep the double representation.
 */
class EulerScratch implements Vec3 {
    x = 0.5;
    y = 0.5;
    z = 0.5;
}
class QuatScratch implements Quat {
    x = 0.5;
    y = 0.5;
    z = 0.5;
    w = 0.5;
}
const SYNC_EULER = new EulerScratch();
const SYNC_QUAT = new QuatScratch();

/**
 * Concrete 3D spatial transformation class managing `position` (`BrioVec3`), `scale` (`BrioVec3`),
 * `rotation` (Euler radians `BrioVec3`), `quaternion` (`BrioQuat`), parent-child scene graph hierarchy,
 * lazy `localMatrix` / `worldMatrix` (`Mat4`) computation, and direct ECS `ComponentStorage` binding.
 *
 * @example
 * ```ts
 * const transform3D = new BrioTransform3D({ x: 0, y: 2, z: -10 });
 * transform3D.rotation.y = Math.PI / 4; // Automatically updates quaternion and marks matrices dirty
 * const worldMat = transform3D.worldMatrix;
 * ```
 */
export class BrioTransform3D implements Transform3D, TransformNode3D {
    #position: BrioVec3;
    #scale: BrioVec3;
    #rotation: BrioVec3;
    #quaternion: BrioQuat;
    #visibility: boolean = true;
    #opacity: number = 1;
    #depth: number = 1;

    #parent?: BrioTransform3D;
    #children: BrioTransform3D[] = [];
    #localMatrix: Mat4 = Matrix4.create();
    /** World matrix used while unbound; a bound transform writes into its row of `storage.worldMatrix3D`. */
    readonly #ownWorldMatrix: Mat4 = Matrix4.create();
    #worldMatrix: Mat4 = this.#ownWorldMatrix;
    #localDirty: boolean = true;
    #worldDirty: boolean = true;
    #syncingRotation: boolean = false;
    /** Position, scale and quaternion (10 floats) the cached `localMatrix` was built from, for bound slots. */
    readonly #localSource = new Float32Array(10);
    /** Incremented whenever `localMatrix` / `worldMatrix` is recomputed, so dependants detect stale caches. */
    #localVersion: number = 0;
    #worldVersion: number = 0;
    /** `#localVersion` and the parent's `#worldVersion` that the cached `worldMatrix` was built from. */
    #worldLocalVersion: number = -1;
    #worldParentVersion: number = -1;

    #ecsStorage?: ComponentStorage;
    #entityId: number = -1;
    #visualOwner?: VisualSlotOwner;
    /** Hierarchy pass of the storage this transform is bound to, and the number of the last pass it took part in. */
    #hierarchy?: TransformHierarchy3D;
    #passStamp: number = -1;

    /**
     * Creates a new `BrioTransform3D` instance.
     *
     * @param position Initial 3D position (defaults to `{ x: 0, y: 0, z: 0 }`)
     * @param scale Initial 3D scale (defaults to `{ x: 1, y: 1, z: 1 }`)
     * @param rotation Initial Euler rotation in radians (defaults to `{ x: 0, y: 0, z: 0 }`)
     * @example
     * ```ts
     * const t3d = new BrioTransform3D({ x: 0, y: 5, z: -15 });
     * ```
     */
    constructor(
        position: Vec3 = Vector3.create(0, 0, 0),
        scale: Vec3 = Vector3.create(1, 1, 1),
        rotation: Vec3 = Vector3.create(0, 0, 0),
    ) {
        this.#position = new BrioVec3(position.x, position.y, position.z, () => {
            this.#markLocalDirty();
        });

        this.#scale = new BrioVec3(scale.x, scale.y, scale.z, () => {
            this.#markLocalDirty();
        });

        // The listeners take no parameters and pass objects, never loose numbers, between the two
        // representations: a floating-point argument of a call that is not inlined is boxed, which
        // used to allocate about 50 bytes per rotating object per frame (e2e/heap.spec.ts, boxes3d).
        this.#quaternion = new BrioQuat(0, 0, 0, 1, () => {
            if (!this.#syncingRotation) {
                this.#syncingRotation = true;
                Quaternion.toEuler(SYNC_EULER, this.#quaternion.copyTo(SYNC_QUAT));
                this.#rotation.copy(SYNC_EULER);
                this.#syncingRotation = false;
            }
            this.#markLocalDirty();
        });

        this.#rotation = new BrioVec3(rotation.x, rotation.y, rotation.z, () => {
            if (!this.#syncingRotation) {
                this.#syncingRotation = true;
                Quaternion.fromEulerVec3(SYNC_QUAT, this.#rotation.copyTo(SYNC_EULER));
                this.#quaternion.copy(SYNC_QUAT);
                this.#syncingRotation = false;
            }
            this.#markLocalDirty();
        });

        if (rotation.x !== 0 || rotation.y !== 0 || rotation.z !== 0) {
            const q = { x: 0, y: 0, z: 0, w: 1 };
            Quaternion.fromEuler(q, rotation.x, rotation.y, rotation.z);
            this.#syncingRotation = true;
            this.#quaternion.set(q.x, q.y, q.z, q.w);
            this.#syncingRotation = false;
        }
    }

    /**
     * Binds this 3D transform directly to an entity slot in `ComponentStorage`.
     *
     * @param storage Target ECS `ComponentStorage`
     * @param entityId Allocated entity ID
     * @param adopt When `true`, adopts the values already stored in the slot (e.g. after a snapshot restore)
     * instead of writing the local transform state into it (defaults to `false`)
     * @returns This `BrioTransform3D` instance
     */
    public bindECS(storage: ComponentStorage, entityId: number, adopt: boolean = false): this {
        this.#ecsStorage = storage;
        this.#entityId = entityId;
        const base = storage.getTransform3DOffset(entityId);
        const buf = storage.transform3D;

        this.#position.bindBuffer(buf, base, adopt);
        this.#scale.bindBuffer(buf, base + 3, adopt);
        this.#rotation.bindBuffer(buf, base + 6, adopt);
        this.#quaternion.bindBuffer(buf, base + 9, adopt);
        const vis = storage.getVisualOffset(entityId) + VISUAL_VISIBILITY_OFFSET;
        if (adopt) {
            this.#opacity = buf[base + 13];
            this.#depth = buf[base + 14];
            this.#visibility = storage.visual[vis] !== 0;
            this.#markLocalDirty();
        } else {
            buf[base + 13] = this.#opacity;
            buf[base + 14] = this.#depth;
            storage.visual[vis] = this.#visibility ? 1 : 0;
        }
        this.#visualOwner?.writeVisualSlot(storage.visual, storage.getVisualOffset(entityId));
        this.#attachHierarchy(storage, entityId);
        this.#visualOwner?.bindSlot?.(storage, entityId, adopt);
        return this;
    }

    /**
     * Moves the world matrix into the storage row of `entityId` and links the slot to its parent and children that
     * are bound to the same storage.
     */
    #attachHierarchy(storage: ComponentStorage, entityId: number): void {
        const hierarchy = storage.hierarchy3D;
        if (!hierarchy) return;
        const row = entityId * 16;
        const view = storage.worldMatrix3D.subarray(row, row + 16);
        view.set(this.#worldMatrix);
        this.#worldMatrix = view;
        this.#worldDirty = true;
        this.#hierarchy = hierarchy;
        this.#passStamp = -1;
        hierarchy.attach(entityId, this);
        const parent = this.#parent;
        hierarchy.setParent(
            entityId,
            parent && parent.#hierarchy === hierarchy ? parent.#entityId : -1,
        );
        for (let i = 0; i < this.#children.length; i++) {
            const child = this.#children[i];
            if (child.#hierarchy === hierarchy) hierarchy.setParent(child.#entityId, entityId);
        }
    }

    /** Gives the world matrix its own array again and unlinks the slot from the storage hierarchy. */
    #detachHierarchy(): void {
        const hierarchy = this.#hierarchy;
        if (!hierarchy) return;
        this.#ownWorldMatrix.set(this.#worldMatrix);
        this.#worldMatrix = this.#ownWorldMatrix;
        for (let i = 0; i < this.#children.length; i++) {
            const child = this.#children[i];
            if (child.#hierarchy === hierarchy) hierarchy.setParent(child.#entityId, -1);
        }
        hierarchy.detach(this.#entityId);
        this.#hierarchy = undefined;
        this.#passStamp = -1;
    }

    /** Links a bound child's slot to this transform's slot when both live in the same storage. */
    #linkChild(child: BrioTransform3D): void {
        const hierarchy = child.#hierarchy;
        if (!hierarchy) return;
        const parent = child.#parent;
        hierarchy.setParent(
            child.#entityId,
            parent && parent.#hierarchy === hierarchy ? parent.#entityId : -1,
        );
    }

    /**
     * Detaches this 3D transform from its ECS slot, keeping the last slot values as local state.
     * Called when the owning object is destroyed so later writes cannot corrupt a recycled slot.
     *
     * @returns This `BrioTransform3D` instance
     */
    public unbindECS(): this {
        if (!this.#ecsStorage || this.#entityId < 0) return this;
        this.#visualOwner?.unbindSlot?.();
        const base = this.#ecsStorage.getTransform3DOffset(this.#entityId);
        const buf = this.#ecsStorage.transform3D;
        this.#opacity = buf[base + 13];
        this.#depth = buf[base + 14];
        this.#visibility =
            this.#ecsStorage.visual[
                this.#ecsStorage.getVisualOffset(this.#entityId) + VISUAL_VISIBILITY_OFFSET
            ] !== 0;

        this.#detachHierarchy();
        this.#position.unbindBuffer();
        this.#scale.unbindBuffer();
        this.#rotation.unbindBuffer();
        this.#quaternion.unbindBuffer();
        this.#ecsStorage = undefined;
        this.#entityId = -1;
        return this;
    }

    /**
     * Registers the object whose asset ids and flags share this transform's `visual` slot; its `writeVisualSlot`
     * runs on every `bindECS`.
     *
     * @internal
     */
    public attachVisualOwner(owner: VisualSlotOwner): void {
        this.#visualOwner = owner;
    }

    /**
     * Writes the local position into `out`. A bound transform is read from its ECS slot directly: the accessors of
     * a bound `BrioVec3` are not inlined by V8 and box every fractional value they return, so per-object loops of the
     * engine read positions through this.
     *
     * @param out Receives the local position
     * @returns `out`
     * @internal
     */
    public copyPosition(out: { x: number; y: number; z: number }): {
        x: number;
        y: number;
        z: number;
    } {
        const storage = this.#ecsStorage;
        if (storage && this.#entityId >= 0) {
            const base = storage.getTransform3DOffset(this.#entityId);
            out.x = storage.transform3D[base];
            out.y = storage.transform3D[base + 1];
            out.z = storage.transform3D[base + 2];
        } else {
            out.x = this.#position.x;
            out.y = this.#position.y;
            out.z = this.#position.z;
        }
        return out;
    }

    /**
     * `transform3D` buffer of the slot this transform is bound to (`undefined` while unbound). The physics step
     * writes positions here (at `ecsOffset`) and then calls `positionWritten()`.
     *
     * @internal
     */
    public get ecsBuffer(): Float32Array | undefined {
        return this.#entityId >= 0 ? this.#ecsStorage?.transform3D : undefined;
    }

    /**
     * Index of this transform's slot in `ecsBuffer` (`-1` while unbound).
     *
     * @internal
     */
    public get ecsOffset(): number {
        return this.#ecsStorage && this.#entityId >= 0
            ? this.#ecsStorage.getTransform3DOffset(this.#entityId)
            : -1;
    }

    /**
     * Invalidates the matrices after a direct write of the position into `ecsBuffer`, as a write through
     * `position` would.
     *
     * @internal
     */
    public positionWritten(): void {
        this.#markLocalDirty();
    }

    /**
     * `visual` buffer of the slot this transform is bound to (`undefined` while unbound).
     *
     * @internal
     */
    public get visualBuffer(): Uint32Array | undefined {
        return this.#entityId >= 0 ? this.#ecsStorage?.visual : undefined;
    }

    /**
     * Start index of this transform's slot in `visualBuffer` (`-1` while unbound).
     *
     * @internal
     */
    public get visualOffset(): number {
        return this.#ecsStorage && this.#entityId >= 0
            ? this.#ecsStorage.getVisualOffset(this.#entityId)
            : -1;
    }

    /** Whether this transform is currently bound to an ECS slot. */
    public get isBoundToECS(): boolean {
        return this.#ecsStorage !== undefined && this.#entityId >= 0;
    }

    /** Local 3D position `{ x, y, z }`. */
    public get position(): Vec3 {
        return this.#position;
    }
    public set position(value: Vec3) {
        this.#position.set(value.x, value.y, value.z);
    }

    /**
     * Computed world-space 3D position extracted from `worldMatrix`.
     *
     * @example
     * ```ts
     * const worldPos = cameraTarget.transform.worldPosition;
     * ```
     */
    public get worldPosition(): Vec3 {
        const wm = this.worldMatrix;
        return { x: wm[12], y: wm[13], z: wm[14] };
    }

    /** Local 3D scale `{ x, y, z }`. */
    public get scale(): Vec3 {
        return this.#scale;
    }
    public set scale(value: Vec3) {
        this.#scale.set(value.x, value.y, value.z);
    }

    /**
     * Local Euler rotation `{ x, y, z }` in radians (intrinsic XYZ).
     * Mutating `rotation` automatically updates `quaternion`.
     */
    public get rotation(): Vec3 {
        return this.#rotation;
    }
    public set rotation(value: Vec3) {
        this.#rotation.set(value.x, value.y, value.z);
    }

    /**
     * Local rotation quaternion `{ x, y, z, w }`.
     * Mutating `quaternion` automatically updates `rotation` Euler angles.
     */
    public get quaternion(): Quat {
        return this.#quaternion;
    }
    public set quaternion(value: Quat) {
        this.#quaternion.set(value.x, value.y, value.z, value.w);
    }

    /**
     * Controls whether the 3D object is rendered.
     * When bound to an ECS slot the flag lives in the `visual` buffer, so checkpoints capture it.
     */
    public get visibility(): boolean {
        if (this.#ecsStorage && this.#entityId >= 0) {
            return (
                this.#ecsStorage.visual[
                    this.#ecsStorage.getVisualOffset(this.#entityId) + VISUAL_VISIBILITY_OFFSET
                ] !== 0
            );
        }
        return this.#visibility;
    }
    public set visibility(value: boolean) {
        this.#visibility = value;
        if (this.#ecsStorage && this.#entityId >= 0) {
            this.#ecsStorage.visual[
                this.#ecsStorage.getVisualOffset(this.#entityId) + VISUAL_VISIBILITY_OFFSET
            ] = value ? 1 : 0;
        }
        this.#markWorldDirty();
    }

    /** Opacity factor clamped to `[0, 1]`; read from the ECS slot when bound. */
    public get opacity(): number {
        if (this.#ecsStorage && this.#entityId >= 0) {
            return this.#ecsStorage.transform3D[
                this.#ecsStorage.getTransform3DOffset(this.#entityId) + 13
            ];
        }
        return this.#opacity;
    }
    public set opacity(value: number) {
        this.#opacity = clamp(value, 0, 1);
        if (this.#ecsStorage && this.#entityId >= 0) {
            const base = this.#ecsStorage.getTransform3DOffset(this.#entityId);
            this.#ecsStorage.transform3D[base + 13] = this.#opacity;
        }
        this.#markWorldDirty();
    }

    /** Non-negative drawing order (depth) of the object; read from the ECS slot when bound. */
    public get depth(): number {
        if (this.#ecsStorage && this.#entityId >= 0) {
            return this.#ecsStorage.transform3D[
                this.#ecsStorage.getTransform3DOffset(this.#entityId) + 14
            ];
        }
        return this.#depth;
    }
    public set depth(value: number) {
        this.#depth = Math.abs(value);
        if (this.#ecsStorage && this.#entityId >= 0) {
            const base = this.#ecsStorage.getTransform3DOffset(this.#entityId);
            this.#ecsStorage.transform3D[base + 14] = this.#depth;
        }
        this.#markWorldDirty();
    }

    /** Optional parent `BrioTransform3D` in the 3D scene graph. */
    public get parent(): BrioTransform3D | undefined {
        return this.#parent;
    }
    public set parent(newParent: BrioTransform3D | undefined) {
        if (this.#parent === newParent) return;
        if (this.#parent) {
            this.#parent.removeChild(this);
        }
        if (newParent) {
            newParent.addChild(this);
        }
    }

    /** Read-only array of child `BrioTransform3D` nodes. */
    public get children(): readonly BrioTransform3D[] {
        return this.#children;
    }

    /**
     * Attaches a child `BrioTransform3D` to this node in the 3D scene graph.
     *
     * @param child Child `BrioTransform3D` to attach
     * @returns This `BrioTransform3D` instance
     * @example
     * ```ts
     * carTransform.addChild(wheelTransform);
     * ```
     */
    public addChild(child: BrioTransform3D): this {
        if (child === this) {
            throw new Error("BrioTransform3D cannot be a child of itself.");
        }
        if (child.#parent === this) return this;
        if (child.#parent) {
            child.#parent.removeChild(child);
        }
        child.#parent = this;
        this.#children.push(child);
        this.#linkChild(child);
        child.#markWorldDirty();
        return this;
    }

    /**
     * Removes a child `BrioTransform3D` from this node.
     *
     * @param child Child `BrioTransform3D` to detach
     * @returns This `BrioTransform3D` instance
     */
    public removeChild(child: BrioTransform3D): this {
        const idx = this.#children.indexOf(child);
        if (idx !== -1) {
            this.#children.splice(idx, 1);
            child.#parent = undefined;
            this.#linkChild(child);
            child.#markWorldDirty();
        }
        return this;
    }

    /**
     * Returns the lazily recomputed 4x4 local transformation matrix (`Float32Array(16)`).
     * While bound, the cache is also invalidated by direct writes into the slot's position, scale or
     * quaternion (`transform3D[base + 0..5]` and `[base + 9..12]`), detected by comparing 10 floats on access.
     * Direct writes must update the quaternion: the Euler `rotation` slots are not read by the matrix.
     */
    public get localMatrix(): Mat4 {
        const storage = this.#ecsStorage;
        if (!this.#localDirty && storage && this.#entityId >= 0) {
            const buf = storage.transform3D;
            const base = storage.getTransform3DOffset(this.#entityId);
            const src = this.#localSource;
            if (
                buf[base] !== src[0] ||
                buf[base + 1] !== src[1] ||
                buf[base + 2] !== src[2] ||
                buf[base + 3] !== src[3] ||
                buf[base + 4] !== src[4] ||
                buf[base + 5] !== src[5] ||
                buf[base + 9] !== src[6] ||
                buf[base + 10] !== src[7] ||
                buf[base + 11] !== src[8] ||
                buf[base + 12] !== src[9]
            ) {
                this.#localDirty = true;
            }
        }
        if (this.#localDirty) {
            Matrix4.fromRotationTranslationScale(
                this.#localMatrix,
                this.#quaternion,
                this.#position,
                this.#scale,
            );
            if (storage && this.#entityId >= 0) {
                const buf = storage.transform3D;
                const base = storage.getTransform3DOffset(this.#entityId);
                const src = this.#localSource;
                for (let i = 0; i < 6; i++) src[i] = buf[base + i];
                for (let i = 0; i < 4; i++) src[6 + i] = buf[base + 9 + i];
            }
            this.#localDirty = false;
            this.#localVersion++;
        }
        return this.#localMatrix;
    }

    /**
     * Returns the lazily recomputed 4x4 world transformation matrix (`Float32Array(16)`),
     * combining `parent.worldMatrix * localMatrix`. It is rebuilt whenever this node's local matrix or any
     * ancestor's world matrix was rebuilt, including after direct writes into an ancestor's ECS slot.
     */
    public get worldMatrix(): Mat4 {
        const local = this.localMatrix;
        const parent = this.#parent;
        const parentWorld = parent ? parent.worldMatrix : undefined;
        const parentVersion = parent ? parent.#worldVersion : -1;
        this.#refreshWorld(local, parentWorld, parentVersion);
        return this.#worldMatrix;
    }

    /**
     * World matrix for the renderer: while the frame of the storage's hierarchy pass is open and this transform took
     * part in it, the matrix of that pass, read without checks; otherwise `worldMatrix`.
     *
     * @internal
     */
    public get frameWorldMatrix(): Mat4 {
        const hierarchy = this.#hierarchy;
        return hierarchy !== undefined && hierarchy.open && this.#passStamp === hierarchy.stamp
            ? this.#worldMatrix
            : this.worldMatrix;
    }

    /**
     * Step of the hierarchy pass (`TransformHierarchy3D.update`): the same checks as `worldMatrix`, without walking
     * up the tree, since a parent of the same storage was brought up to date earlier in the pass.
     *
     * @internal
     */
    public updateWorldInPass(stamp: number): void {
        const local = this.localMatrix;
        const parent = this.#parent;
        let parentWorld: Mat4 | undefined;
        let parentVersion = -1;
        if (parent) {
            parentWorld = parent.#passStamp === stamp ? parent.#worldMatrix : parent.worldMatrix;
            parentVersion = parent.#worldVersion;
        }
        this.#refreshWorld(local, parentWorld, parentVersion);
        this.#passStamp = stamp;
    }

    /** Rebuilds the world matrix when this node, its local matrix or its parent's world matrix changed. */
    #refreshWorld(local: Mat4, parentWorld: Mat4 | undefined, parentVersion: number): void {
        if (
            this.#worldDirty ||
            this.#worldLocalVersion !== this.#localVersion ||
            this.#worldParentVersion !== parentVersion
        ) {
            if (parentWorld) {
                Matrix4.multiply(this.#worldMatrix, parentWorld, local);
            } else {
                Matrix4.copy(this.#worldMatrix, local);
            }
            this.#worldDirty = false;
            this.#worldLocalVersion = this.#localVersion;
            this.#worldParentVersion = parentVersion;
            this.#worldVersion++;
        }
    }

    #markLocalDirty(): void {
        this.#localDirty = true;
        this.#markWorldDirty();
    }

    #markWorldDirty(): void {
        this.#worldDirty = true;
        if (this.#ecsStorage && this.#entityId >= 0) {
            this.#ecsStorage.markDirty(this.#entityId, DirtyFlag.TRANSFORM | DirtyFlag.RENDER);
        }
        for (let i = 0; i < this.#children.length; i++) {
            this.#children[i].#markWorldDirty();
        }
    }
}

export default BrioTransform3D;
