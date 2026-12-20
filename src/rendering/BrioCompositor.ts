import { BrioMaterial } from "../assets/BrioMaterial";
import { BrioMesh } from "../assets/BrioMesh";
import { BrioCamera2D } from "../cameras/BrioCamera2D";
import { BrioCamera3D } from "../cameras/BrioCamera3D";
import { BrioLayer } from "../core/BrioLayer";
import { BrioRegistry } from "../core/BrioRegistry";
import { BrioViewport, type ViewportRect } from "../core/BrioViewport";
import { DirtyFlag } from "../ecs/ComponentStorage";
import { ECSWorld } from "../ecs/ECSWorld";
import { BrioSpriteRenderer, SpriteDrawResult } from "../game/BrioSpriteRenderer";
import { BrioObject2D } from "../objects/BrioObject2D";
import { BrioInstancedMesh, CELL_IN_VIEW, CELL_SHADOW } from "../objects/BrioInstancedMesh";
import { BrioObject3D } from "../objects/BrioObject3D";
import { Mat4 } from "../math/index";
import { BrioLight } from "../objects/BrioLight";
import {
    LegacyRenderBackend,
    RenderBackend,
    RenderPassDescriptor,
    RenderPassParameters,
    SHADOW_CAST,
    SHADOW_RECEIVE,
    type SpriteDraw,
} from "./contracts/RenderBackend";
import { Affine2D, type Transform2DSink } from "./gpu/Affine2D";
import { RenderSubmission } from "./gpu/RenderSubmission";
import { adaptRenderBackend } from "./LegacyBackendAdapter";
import { buildLightingEnvironment, createLightingEnvironment } from "./lighting";
import { drawTileMaps } from "./BrioTileMapRenderer";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Asset registry the render path reads by asset id (`BrioAssetMap` implements it). */
export interface AssetsById<T> {
    /** Asset registered under the name that `id` stands for in `BrioAssetIdTable.shared`. */
    byId(id: number): T | undefined;
}

const NO_ASSETS: AssetsById<never> = { byId: () => undefined };

/** View-projection held by the reused pass descriptor between frames, so it keeps no camera alive. */
const NO_VIEW_PROJECTION: Mat4 = new Float32Array(16);

/**
 * Renderable content consumed by `BrioCompositor` each frame: the layers, cameras, and 3D objects of
 * a `BrioGame` or of its active `BrioScene`, plus the `ECSWorld` whose dirty flags drive `"static"` layer caching.
 */
export interface CompositorSource {
    /** `ECSWorld` the source objects are bound to. */
    readonly world: ECSWorld;
    /** Layers of the source (sorted by `order` by the compositor). */
    readonly layers: BrioRegistry<BrioLayer>;
    /** 2D cameras; when empty, a full-screen camera at the world origin is used. */
    readonly cameras2D: readonly BrioCamera2D[];
    /** 3D cameras; each one renders `objects3D` into its viewport. */
    readonly cameras3D: readonly BrioCamera3D[];
    /** Root 3D objects (children are rendered through `BrioObject3D.children`). */
    readonly objects3D: readonly BrioObject3D[];
    /** Lights of the 3D passes; when empty or omitted, the default rig (`BrioLight.createDefaultRig()`) is used. */
    readonly lights?: readonly BrioLight[];
}

/**
 * Debug overlays drawn inside each 2D camera pass.
 */
export interface CompositorDebugOptions {
    /** Draws render bounds of world-space objects. */
    showRenderBounds: boolean;
    /** Draws collider outlines of world-space objects. */
    showCollisionBounds: boolean;
    /** Draws every 3D mesh as edges in one flat color, whatever its material (defaults to `false`). */
    wireframe3D?: boolean;
    /** Outlines the local bounding box of every drawn 3D mesh (defaults to `false`). */
    showBounds3D?: boolean;
}

/**
 * Per-frame rendering counters exposed through `game.renderStats` (reset at the start of every frame,
 * except `staticRedrawsTotal`, which accumulates).
 */
export interface CompositorStats {
    /** 2D camera passes rendered in the last frame. */
    passes2D: number;
    /** 3D camera passes rendered in the last frame. */
    passes3D: number;
    /** `BrioObject2D` draw calls issued in the last frame (including static cache rasterization). */
    objectsDrawn: number;
    /** `BrioObject2D` skipped by 2D frustum culling in the last frame. */
    objectsCulled: number;
    /** `"static"` layer caches re-rasterized in the last frame. */
    staticRedraws: number;
    /** `"static"` layer caches re-rasterized since the compositor was created. */
    staticRedrawsTotal: number;
    /** Tile map chunk images drawn in the last frame (`BrioTileMap` on a layer). */
    tileChunksDrawn: number;
    /** `BrioObject3D` meshes submitted to the 3D backend in the last frame. */
    objects3DDrawn: number;
    /** `BrioObject3D` meshes skipped by per-object frustum culling in the last frame. */
    objects3DCulled: number;
    /**
     * Culled meshes queued only for the shadow map in the last frame: outside the view but inside the shadow light's
     * box, so they still cast into the visible part of the scene (also counted in `objects3DCulled`).
     */
    objects3DShadowOnly: number;
    /** Draw calls the 3D backend issued in the last frame (`0` when the backend does not report them). */
    drawCalls3D: number;
    /** Triangles the 3D backend submitted in the last frame (`0` when the backend does not report them). */
    triangles3D: number;
    /**
     * 3D items drawn through instanced draws in the last frame, color and shadow passes (`autoInstancing`, R-08;
     * `0` when the backend does not report them).
     */
    instances3D: number;
    /** Instanced draw calls of the last frame (included in `drawCalls3D`). */
    instancedDraws3D: number;
    /** `BrioObject2D` sprites drawn by the GPU 2D renderer in the last frame (also counted in `objectsDrawn`). */
    gpuSprites2D: number;
    /**
     * Sprite runs of the GPU 2D renderer in the last frame. Each run costs a composite of its pixels onto the 2D
     * canvas; after `MAX_SPRITE_RUNS_PER_FRAME` the rest of the frame draws on the 2D canvas.
     */
    spriteRuns2D: number;
}

/**
 * Sprite runs the GPU 2D renderer opens per frame. Every object that needs the 2D canvas (text) ends a run, and each
 * run composites its pixels: a layer that alternates sprites and text draws through the 2D canvas past this cap.
 */
export const MAX_SPRITE_RUNS_PER_FRAME = 16;

/** Local bounds of a mesh: sphere (center and radius) and box, in mesh space. */
interface MeshBounds {
    x: number;
    y: number;
    z: number;
    radius: number;
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
}

/** Corner indices (bit 0: x, bit 1: y, bit 2: z) joined by the 12 edges of a box. */
const BOX_EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

/** Cached raster of a `"static"` layer for one camera, valid while the camera state below is unchanged. */
interface StaticLayerCache {
    surface: HTMLCanvasElement | OffscreenCanvas;
    ctx: Context2D | null;
    valid: boolean;
    x: number;
    y: number;
    zoom: number;
    rotation: number;
    width: number;
    height: number;
    scale: number;
    pixelRatio: number;
}

function compareLayerOrder(a: BrioLayer, b: BrioLayer): number {
    return a.order - b.order;
}

/**
 * Frame compositor for `BrioGame` (ADR-0003). For every `CompositorSource` it renders, in order:
 * 1. one **2D world pass per `BrioCamera2D`**, clipped to the camera `BrioViewport` (split-screen / picture-in-picture),
 *    drawing every non-`"ui"` `BrioLayer` by ascending `order`:
 *    - `"dynamic"`: redrawn every frame with frustum culling;
 *    - `"parallax"`: redrawn every frame with the camera offset multiplied by `scrollFactor`;
 *    - `"static"`: rasterized into an offscreen cache per camera and only re-rasterized when the layer, one of its objects,
 *      the camera, or `game.scale` changes;
 * 2. one **3D pass per `BrioCamera3D`** through the active `RenderBackend`;
 *
 * and then, once every source's world content is drawn, every **`"ui"` layer** of every source in canvas (screen)
 * space, on top of all viewports (so a game-level HUD stays above the active scene).
 *
 * @example
 * ```ts
 * const compositor = new BrioCompositor(spriteRenderer);
 * compositor.renderFrame(ctx, 1280, 720, game.scale, [gameSource], debugOptions);
 * ```
 */
export class BrioCompositor {
    readonly #sprites: BrioSpriteRenderer;
    #backend3D?: RenderBackend;
    #meshes: AssetsById<BrioMesh> = NO_ASSETS;
    #materials: AssetsById<BrioMaterial> = NO_ASSETS;
    readonly #defaultMaterial = new BrioMaterial("mat_brio_default", { color: "#9ca3af" });
    readonly #defaultCamera = new BrioCamera2D("cam_brio_default");
    readonly #defaultCameraList: BrioCamera2D[] = [this.#defaultCamera];
    readonly #defaultLights: readonly BrioLight[] = BrioLight.createDefaultRig();
    readonly #lightEnvironment = createLightingEnvironment();
    readonly #staticCaches = new WeakMap<BrioLayer, Map<BrioCamera2D, StaticLayerCache>>();
    readonly #stats: CompositorStats = {
        passes2D: 0,
        passes3D: 0,
        objectsDrawn: 0,
        objectsCulled: 0,
        staticRedraws: 0,
        staticRedrawsTotal: 0,
        tileChunksDrawn: 0,
        objects3DDrawn: 0,
        objects3DCulled: 0,
        objects3DShadowOnly: 0,
        drawCalls3D: 0,
        triangles3D: 0,
        instances3D: 0,
        instancedDraws3D: 0,
        gpuSprites2D: 0,
        spriteRuns2D: 0,
    };
    /** Material drawn in place of every 3D material by the `wireframe3D` debug view. */
    #wireframeMaterial: BrioMaterial | undefined;
    /** Objects drawn in the current 3D pass, kept for the `showBounds3D` debug view. */
    readonly #boundsQueue: (BrioObject3D | undefined)[] = [];
    #boundsCount = 0;
    /** Clip-space corners of the box being outlined (x, y, w per corner). */
    readonly #boxCorners = new Float64Array(24);
    /** Debug options of the frame being rendered. */
    #debug: CompositorDebugOptions | undefined;
    /** Bounding spheres of meshes, computed once per mesh (positions are treated as immutable). */
    readonly #meshBounds = new WeakMap<BrioMesh, MeshBounds>();
    /** World-space sphere center reused by the culling test. */
    readonly #cullCenter = { x: 0, y: 0, z: 0 };
    /** World-space sphere radius of the culling test (a field: a returned double would be boxed per call). */
    #cullRadius = 0;
    /** Scratch sphere `(x, y, z, radius)` for the shadow box and cell tests. */
    readonly #sphere = new Float64Array(4);
    /** Whether culled casters of the current pass are tested against the shadow light's box. */
    #shadowCulling = false;
    /** Center of the shadow light's box in the current pass (the camera target, as the backend places it). */
    readonly #shadowCenter = { x: 0, y: 0, z: 0 };
    /** Half the depth of the shadow light's box along its direction. */
    #shadowHalfDepth = 0;
    /** Distance from the light axis through the box center that bounds the box (half-diagonal plus margin). */
    #shadowReach = 0;
    /** Game time in seconds, set by `BrioGame` every frame step (custom shaders read it as `TIME`). */
    public time: number = 0;
    /** Pass parameters handed to the 3D backend, reused for every camera. */
    readonly #passParams: RenderPassParameters = {
        cameraX: 0,
        cameraY: 0,
        cameraZ: 0,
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
        reuseShadowMap: false,
    };
    /** Draws of the current 3D pass, reused by every pass. */
    readonly #submission = new RenderSubmission();
    /** Descriptor handed to `beginPass()`, reused by every pass. */
    readonly #pass: RenderPassDescriptor = {
        viewport: { x: 0, y: 0, width: 1, height: 1 },
        clearColor: undefined,
        viewProjection: NO_VIEW_PROJECTION,
        parameters: this.#passParams,
    };
    /** Canvas pixels per logical pixel of the frame being rendered. */
    #pixelRatio: number = 1;
    /** Backend of the GPU 2D renderer (`capabilities.sprites2D`), or `undefined` to draw sprites on the 2D canvas. */
    #backend2D: RenderBackend | undefined;
    /** Whether a sprite run is open on `#backend2D` (nothing may draw on the 2D canvas until it ends). */
    #spriteRun = false;
    /** Set when `beginSprites()` refused in this frame: the rest of the frame draws on the 2D canvas. */
    #spritesRefused = false;
    /** Canvas-pixel rectangle of the sprite run to open (the camera viewport, or the whole canvas for `ui`). */
    #runX = 0;
    #runY = 0;
    #runW = 0;
    #runH = 0;
    /** Canvas-pixel matrix of the layer being drawn (pixel ratio, viewport, camera). */
    readonly #layerMatrix = new Affine2D();
    /** Sprite record handed to `drawSprite()`, reused for every sprite. */
    readonly #spriteDraw: SpriteDraw = {
        image: undefined,
        x: 0,
        y: 0,
        ux: 0,
        uy: 0,
        vx: 0,
        vy: 0,
        sx: 0,
        sy: 0,
        sw: 0,
        sh: 0,
        opacity: 1,
    };

    /**
     * Creates a new `BrioCompositor`.
     *
     * @param sprites 2D sprite renderer used to draw `BrioObject2D` entities
     */
    constructor(sprites: BrioSpriteRenderer) {
        this.#sprites = sprites;
    }

    /** Counters of the most recently rendered frame. */
    public get stats(): Readonly<CompositorStats> {
        return this.#stats;
    }

    /**
     * Sets the backend and asset registries used by the 3D passes.
     *
     * @param backend Initialized `RenderBackend` (3D passes are skipped while `undefined`); a `LegacyRenderBackend`
     * is driven through an adapter
     * @param meshes Mesh registry indexed by asset id (`BrioAssetMap.byId`)
     * @param materials Material registry indexed by asset id
     */
    public configure3D(
        backend: RenderBackend | LegacyRenderBackend | undefined,
        meshes: AssetsById<BrioMesh>,
        materials: AssetsById<BrioMaterial>,
    ): void {
        this.#backend3D = backend ? adaptRenderBackend(backend) : undefined;
        this.#meshes = meshes;
        this.#materials = materials;
    }

    /**
     * Sets the backend of the GPU 2D renderer (T-01). Sprites of `"dynamic"` and `"ui"` layers then draw in batches
     * on it; text, tile maps, `"static"` layer caches and debug overlays stay on the 2D canvas, in the same order.
     *
     * @param backend Initialized backend; ignored (sprites stay on the 2D canvas) unless `capabilities.sprites2D`
     */
    public configure2D(backend: RenderBackend | undefined): void {
        this.#backend2D =
            backend?.capabilities?.sprites2D && backend.beginSprites && backend.drawSprite
                ? backend
                : undefined;
    }

    /** Whether sprites draw through the GPU 2D renderer (`configure2D()` got a backend with `sprites2D`). */
    public get gpuSprites(): boolean {
        return this.#backend2D !== undefined;
    }

    /**
     * Renders one frame of every source onto `ctx`, then clears layer and ECS dirty state.
     *
     * @param ctx Game canvas 2D context
     * @param width Canvas width in pixels
     * @param height Canvas height in pixels
     * @param gameScale Global `game.scale` multiplier
     * @param sources Sources rendered back-to-front (e.g. the game, then its active scene)
     * @param debug Debug overlays drawn inside 2D camera passes
     * @param pixelRatio Canvas pixels per logical pixel (`ctx` already maps logical pixels; `"static"` layer caches
     * are rasterized at this resolution)
     */
    public renderFrame(
        ctx: Context2D,
        width: number,
        height: number,
        gameScale: number,
        sources: readonly CompositorSource[],
        debug: CompositorDebugOptions,
        pixelRatio: number = 1,
    ): void {
        const stats = this.#stats;
        stats.passes2D = 0;
        stats.passes3D = 0;
        stats.objectsDrawn = 0;
        stats.objectsCulled = 0;
        stats.staticRedraws = 0;
        stats.tileChunksDrawn = 0;
        stats.objects3DDrawn = 0;
        stats.objects3DCulled = 0;
        stats.objects3DShadowOnly = 0;
        stats.drawCalls3D = 0;
        stats.triangles3D = 0;
        stats.instances3D = 0;
        stats.instancedDraws3D = 0;
        stats.gpuSprites2D = 0;
        stats.spriteRuns2D = 0;
        // A frame that threw left its run open: the backend drops it when the next run begins
        this.#spriteRun = false;
        this.#spritesRefused = false;
        this.#debug = debug;
        this.#pixelRatio = pixelRatio > 0 ? pixelRatio : 1;

        for (let s = 0; s < sources.length; s++) {
            const source = sources[s];
            const layers = source.layers.sortIfNeeded(compareLayerOrder);
            const cameras =
                source.cameras2D.length > 0 ? source.cameras2D : this.#defaultCameraList;

            for (let c = 0; c < cameras.length; c++) {
                this.#renderCameraPass(
                    ctx,
                    width,
                    height,
                    gameScale,
                    source,
                    layers,
                    cameras[c],
                    debug,
                );
            }

            this.#endSpriteRun();
            this.#render3DPasses(ctx, source, width, height);
        }

        // Screen-space "ui" layers of every source go on top of all world content (a game-level HUD stays
        // visible over the active scene)
        for (let s = 0; s < sources.length; s++) {
            const layers = sources[s].layers.sortIfNeeded(compareLayerOrder);
            for (let l = 0; l < layers.length; l++) {
                const layer = layers[l];
                if (!layer.visible || layer.policy !== "ui") continue;
                if (layer.tileMaps.length > 0) {
                    this.#endSpriteRun();
                    stats.tileChunksDrawn += drawTileMaps(
                        ctx,
                        layer.tileMaps,
                        0,
                        0,
                        width / gameScale,
                        height / gameScale,
                        gameScale,
                    );
                }
                const objects = layer.getSortedObjects();
                if (this.#backend2D) {
                    const ratio = this.#pixelRatio;
                    this.#setRunRect(0, 0, width * ratio, height * ratio);
                    this.#layerMatrix.set(ratio, 0, 0, ratio, 0, 0);
                    this.#queueObjects(ctx, objects, undefined, 1, undefined, layer, 0, 0, 0, 0);
                    continue;
                }
                for (let i = 0; i < objects.length; i++) {
                    this.#sprites.renderObject(objects[i], ctx);
                }
                stats.objectsDrawn += objects.length;
            }
        }
        this.#endSpriteRun();

        for (let s = 0; s < sources.length; s++) {
            const layers = sources[s].layers.list;
            for (let l = 0; l < layers.length; l++) {
                layers[l].clearDirty();
            }
            sources[s].world.clearAllDirty();
        }
    }

    #renderCameraPass(
        ctx: Context2D,
        width: number,
        height: number,
        gameScale: number,
        source: CompositorSource,
        layers: readonly BrioLayer[],
        camera: BrioCamera2D,
        debug: CompositorDebugOptions,
    ): void {
        const viewport = camera.viewport;
        const vx = Math.round(viewport.x * width);
        const vy = Math.round(viewport.y * height);
        const vw = Math.round(viewport.width * width);
        const vh = Math.round(viewport.height * height);
        if (vw <= 0 || vh <= 0) return;
        this.#stats.passes2D++;

        // Keeps follow/deadzone/culling math in sync with the real viewport size (split-screen)
        if (camera.size.x !== vw || camera.size.y !== vh) {
            camera.size.x = vw;
            camera.size.y = vh;
        }

        ctx.save();
        ctx.beginPath();
        ctx.rect(vx, vy, vw, vh);
        ctx.clip();

        for (let l = 0; l < layers.length; l++) {
            const layer = layers[l];
            if (!layer.visible || layer.policy === "ui") continue;

            if (layer.policy === "static") {
                this.#endSpriteRun();
                this.#renderStaticLayer(ctx, source, layer, camera, vx, vy, vw, vh, gameScale);
            } else if (this.#backend2D) {
                if (layer.tileMaps.length > 0) {
                    this.#endSpriteRun();
                    ctx.save();
                    ctx.translate(vx, vy);
                    this.#applyCameraTransform(ctx, camera, layer, vw, vh, gameScale);
                    this.#drawLayerTileMaps(ctx, layer, camera, vw, vh, gameScale);
                    ctx.restore();
                }
                const ratio = this.#pixelRatio;
                this.#setRunRect(vx * ratio, vy * ratio, vw * ratio, vh * ratio);
                const matrix = this.#layerMatrix.set(ratio, 0, 0, ratio, 0, 0);
                matrix.translate(vx, vy);
                this.#applyCameraTransform(matrix, camera, layer, vw, vh, gameScale);
                this.#queueObjects(
                    ctx,
                    layer.getSortedObjects(),
                    layer.policy === "dynamic" ? camera : undefined,
                    gameScale,
                    camera,
                    layer,
                    vx,
                    vy,
                    vw,
                    vh,
                );
            } else {
                ctx.save();
                ctx.translate(vx, vy);
                this.#applyCameraTransform(ctx, camera, layer, vw, vh, gameScale);
                this.#drawLayerTileMaps(ctx, layer, camera, vw, vh, gameScale);
                // Culling stays on for rotated cameras and any game.scale (D-12)
                this.#drawObjects(
                    ctx,
                    layer.getSortedObjects(),
                    layer.policy === "dynamic" ? camera : undefined,
                    gameScale,
                    layer.scrollFactor,
                );
                ctx.restore();
            }
        }

        // The run blends over the 2D canvas inside this pass's clip, before the debug outlines
        this.#endSpriteRun();
        if (debug.showRenderBounds || debug.showCollisionBounds) {
            ctx.save();
            ctx.translate(vx, vy);
            for (let l = 0; l < layers.length; l++) {
                const layer = layers[l];
                if (!layer.visible || layer.policy === "ui") continue;
                ctx.save();
                this.#applyCameraTransform(ctx, camera, layer, vw, vh, gameScale);
                const objects = layer.getSortedObjects();
                if (debug.showRenderBounds) this.#sprites.renderBounds(objects);
                if (debug.showCollisionBounds) this.#sprites.renderCollisions(objects);
                ctx.restore();
            }
            ctx.restore();
        }

        ctx.restore();
    }

    #applyCameraTransform(
        ctx: Transform2DSink,
        camera: BrioCamera2D,
        layer: BrioLayer,
        vw: number,
        vh: number,
        gameScale: number,
    ): void {
        const zoom = camera.zoom;
        if (camera.rotation !== 0) {
            ctx.translate(vw * 0.5, vh * 0.5);
            ctx.rotate(-camera.rotation);
            ctx.translate(-vw * 0.5, -vh * 0.5);
        }
        if (zoom !== 1) ctx.scale(zoom, zoom);
        const sf = layer.scrollFactor;
        ctx.translate(-camera.renderX * sf.x * gameScale, -camera.renderY * sf.y * gameScale);
    }

    /** Draws the visible chunks of the layer's tile maps (world rectangle seen by `camera`, rotation-safe). */
    #drawLayerTileMaps(
        ctx: Context2D,
        layer: BrioLayer,
        camera: BrioCamera2D,
        vw: number,
        vh: number,
        gameScale: number,
    ): void {
        if (layer.tileMaps.length === 0) return;
        const sf = layer.scrollFactor;
        const k = 1 / (camera.zoom * gameScale);
        let left = camera.renderX * sf.x;
        let top = camera.renderY * sf.y;
        let right = left + vw * k;
        let bottom = top + vh * k;
        if (camera.rotation !== 0) {
            // A rotated view fits in the circle around its center
            const cx = (left + right) * 0.5;
            const cy = (top + bottom) * 0.5;
            const half = Math.hypot(vw, vh) * 0.5 * k;
            left = cx - half;
            right = cx + half;
            top = cy - half;
            bottom = cy + half;
        }
        this.#stats.tileChunksDrawn += drawTileMaps(
            ctx,
            layer.tileMaps,
            left,
            top,
            right,
            bottom,
            gameScale,
        );
    }

    #drawObjects(
        ctx: Context2D,
        objects: readonly BrioObject2D[],
        cullCamera?: BrioCamera2D,
        gameScale: number = 1,
        scrollFactor?: { readonly x: number; readonly y: number },
    ): void {
        for (let i = 0; i < objects.length; i++) {
            const obj = objects[i];
            if (cullCamera && !cullCamera.isVisible(obj, gameScale, scrollFactor)) {
                this.#stats.objectsCulled++;
                continue;
            }
            this.#sprites.renderObject(obj, ctx);
            this.#stats.objectsDrawn++;
        }
    }

    /** Sets the canvas rectangle of the next sprite run; ends the open run if it covers another rectangle. */
    #setRunRect(x: number, y: number, w: number, h: number): void {
        if (
            this.#spriteRun &&
            (x !== this.#runX || y !== this.#runY || w !== this.#runW || h !== this.#runH)
        ) {
            this.#endSpriteRun();
        }
        this.#runX = x;
        this.#runY = y;
        this.#runW = w;
        this.#runH = h;
    }

    /** Ends the open sprite run, which blends it over the 2D canvas. */
    #endSpriteRun(): void {
        if (!this.#spriteRun) return;
        this.#spriteRun = false;
        this.#backend2D?.endSprites?.();
    }

    /**
     * Draws `objects` through the GPU 2D renderer with `#layerMatrix` (set by the caller), opening a run on the first
     * sprite. Objects that need the 2D canvas (text) end the run and draw there with the same camera transform, so
     * the order of the layer is kept.
     *
     * @param camera Camera of the layer (`undefined` for `ui` layers, drawn in screen space)
     */
    #queueObjects(
        ctx: Context2D,
        objects: readonly BrioObject2D[],
        cullCamera: BrioCamera2D | undefined,
        gameScale: number,
        camera: BrioCamera2D | undefined,
        layer: BrioLayer,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
    ): void {
        const backend = this.#backend2D;
        const sprites = this.#sprites;
        const draw = this.#spriteDraw;
        const matrix = this.#layerMatrix;
        const scrollFactor = layer.scrollFactor;
        const stats = this.#stats;
        for (let i = 0; i < objects.length; i++) {
            const obj = objects[i];
            if (cullCamera && !cullCamera.isVisible(obj, gameScale, scrollFactor)) {
                stats.objectsCulled++;
                continue;
            }
            stats.objectsDrawn++;
            const result = sprites.spriteDrawOf(obj, matrix, draw);
            if (result === SpriteDrawResult.Nothing) continue;
            if (
                result === SpriteDrawResult.Sprite &&
                backend &&
                this.#openSpriteRun(backend) &&
                backend.drawSprite?.(draw)
            ) {
                stats.gpuSprites2D++;
                continue;
            }
            this.#endSpriteRun();
            ctx.save();
            if (camera) {
                ctx.translate(vx, vy);
                this.#applyCameraTransform(ctx, camera, layer, vw, vh, gameScale);
            }
            sprites.renderObject(obj, ctx);
            ctx.restore();
        }
    }

    /**
     * Opens a sprite run over `#runX..#runH` unless one is open; `false` when the backend refuses or the frame has
     * opened `MAX_SPRITE_RUNS_PER_FRAME` runs.
     */
    #openSpriteRun(backend: RenderBackend): boolean {
        if (this.#spriteRun) return true;
        if (this.#spritesRefused) return false;
        if (this.#stats.spriteRuns2D >= MAX_SPRITE_RUNS_PER_FRAME) {
            this.#spritesRefused = true;
            return false;
        }
        const opened =
            backend.beginSprites?.(
                this.#runX,
                this.#runY,
                this.#runW,
                this.#runH,
                this.#sprites.smooth,
            ) ?? false;
        if (opened) this.#stats.spriteRuns2D++;
        else this.#spritesRefused = true;
        this.#spriteRun = opened;
        return opened;
    }

    #renderStaticLayer(
        ctx: Context2D,
        source: CompositorSource,
        layer: BrioLayer,
        camera: BrioCamera2D,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        gameScale: number,
    ): void {
        const cache = this.#getStaticCache(layer, camera, vw, vh);
        if (!cache.ctx) {
            // No offscreen support: degrade to a per-frame redraw
            ctx.save();
            ctx.translate(vx, vy);
            this.#applyCameraTransform(ctx, camera, layer, vw, vh, gameScale);
            this.#drawLayerTileMaps(ctx, layer, camera, vw, vh, gameScale);
            this.#drawObjects(ctx, layer.getSortedObjects());
            ctx.restore();
            return;
        }

        const sf = layer.scrollFactor;
        const camX = camera.renderX * sf.x;
        const camY = camera.renderY * sf.y;
        const objects = layer.getSortedObjects();
        const stale =
            !cache.valid ||
            layer.isDirty ||
            cache.x !== camX ||
            cache.y !== camY ||
            cache.zoom !== camera.zoom ||
            cache.rotation !== camera.rotation ||
            cache.width !== vw ||
            cache.height !== vh ||
            cache.scale !== gameScale ||
            cache.pixelRatio !== this.#pixelRatio ||
            this.#hasDirtyObject(source.world, objects);

        if (stale) {
            const cctx = cache.ctx;
            const ratio = this.#pixelRatio;
            cctx.setTransform(1, 0, 0, 1, 0, 0);
            cctx.clearRect(0, 0, cache.surface.width, cache.surface.height);
            // The cache is rasterized at the canvas resolution, in logical pixels like the main context
            cctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            this.#sprites.applySmoothingTo(cctx);
            cctx.save();
            this.#applyCameraTransform(cctx, camera, layer, vw, vh, gameScale);
            this.#drawLayerTileMaps(cctx, layer, camera, vw, vh, gameScale);
            this.#drawObjects(cctx, objects);
            cctx.restore();

            this.#stats.staticRedraws++;
            this.#stats.staticRedrawsTotal++;
            cache.valid = true;
            cache.x = camX;
            cache.y = camY;
            cache.zoom = camera.zoom;
            cache.rotation = camera.rotation;
            cache.width = vw;
            cache.height = vh;
            cache.scale = gameScale;
            cache.pixelRatio = this.#pixelRatio;
        }

        ctx.drawImage(cache.surface as CanvasImageSource, vx, vy, vw, vh);
    }

    #hasDirtyObject(world: ECSWorld, objects: readonly BrioObject2D[]): boolean {
        const flags = world.storage.dirtyFlags;
        for (let i = 0; i < objects.length; i++) {
            const id = objects[i].entityId;
            if (id < 0 || (flags[id] & DirtyFlag.RENDER) !== 0) return true;
        }
        return false;
    }

    #getStaticCache(
        layer: BrioLayer,
        camera: BrioCamera2D,
        vw: number,
        vh: number,
    ): StaticLayerCache {
        let perCamera = this.#staticCaches.get(layer);
        if (!perCamera) {
            perCamera = new Map();
            this.#staticCaches.set(layer, perCamera);
        }
        let cache = perCamera.get(camera);
        if (!cache) {
            const surface = BrioCompositor.#createSurface(vw, vh);
            cache = {
                surface,
                ctx: surface.getContext("2d") as Context2D | null,
                valid: false,
                x: 0,
                y: 0,
                zoom: 1,
                rotation: 0,
                width: 0,
                height: 0,
                scale: 1,
                pixelRatio: 1,
            };
            perCamera.set(camera, cache);
        }
        const pw = Math.max(1, Math.round(vw * this.#pixelRatio));
        const ph = Math.max(1, Math.round(vh * this.#pixelRatio));
        if (cache.surface.width !== pw || cache.surface.height !== ph) {
            cache.surface.width = pw;
            cache.surface.height = ph;
            cache.valid = false;
        }
        return cache;
    }

    static #createSurface(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
        if (typeof OffscreenCanvas !== "undefined") {
            return new OffscreenCanvas(width, height);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        return canvas;
    }

    #render3DPasses(ctx: Context2D, source: CompositorSource, width: number, height: number): void {
        const backend = this.#backend3D;
        // A camera without objects still clears its viewport to its clear color
        if (!backend || source.cameras3D.length === 0) return;
        // World matrices of the source's bound 3D objects, parents first, read below without further checks (WP-08)
        const hierarchy = source.world.storage.hierarchy3D;
        hierarchy?.update();
        try {
            this.#draw3DPasses(ctx, source, width, height, backend);
        } finally {
            hierarchy?.close();
        }
    }

    #draw3DPasses(
        ctx: Context2D,
        source: CompositorSource,
        width: number,
        height: number,
        backend: RenderBackend,
    ): void {
        if (backend.setLights) {
            const lights =
                source.lights && source.lights.length > 0 ? source.lights : this.#defaultLights;
            backend.setLights(buildLightingEnvironment(lights, this.#lightEnvironment));
        }

        for (let c = 0; c < source.cameras3D.length; c++) {
            const camera = source.cameras3D[c];
            const views = camera.views;
            if (views.length === 0) {
                // Keeps the projection undistorted for any viewport shape (split-screen, minimaps)
                const viewport: BrioViewport = camera.viewport;
                const pixelH = viewport.height * height;
                if (pixelH > 0) {
                    const aspect = (viewport.width * width) / pixelH;
                    if (Math.abs(camera.aspect - aspect) > 1e-6) camera.aspect = aspect;
                }
                this.#render3DPass(ctx, source, backend, camera, viewport, false);
                continue;
            }
            // One pass per external view (the eyes of a headset), each with its own matrices and viewport
            try {
                for (let v = 0; v < views.length; v++) {
                    const view = views[v];
                    camera.useView(view);
                    // The eyes share the camera target, so the light box, its casters and the shadow map are the
                    // same for every view: only the first renders the map
                    this.#render3DPass(ctx, source, backend, camera, view.viewport, v > 0);
                }
            } finally {
                camera.useView(undefined);
            }
        }
        // One composite for every pass of the source, so the 2D content of a later source draws above them
        backend.present();
        // Drops the references so removed objects are not kept alive
        this.#submission.releaseReferences();
        this.#pass.viewProjection = NO_VIEW_PROJECTION;
        this.#boundsQueue.fill(undefined, 0, this.#boundsCount);
        this.#boundsCount = 0;
    }

    /** Renders the objects of `source` seen by `camera` (its current matrices) into `viewport`. */
    #render3DPass(
        ctx: Context2D,
        source: CompositorSource,
        backend: RenderBackend,
        camera: BrioCamera3D,
        viewport: ViewportRect,
        reuseShadowMap: boolean,
    ): void {
        this.#stats.passes3D++;
        const viewProj = camera.viewProjectionMatrix;
        const pass = this.#pass;
        pass.viewport = viewport;
        pass.clearColor = camera.clearColor;
        pass.viewProjection = viewProj;
        // Reuse only where the backend keeps the map: otherwise this view needs its own shadow-only casters
        const reuse = reuseShadowMap && backend.capabilities.shadowMapReuse;
        this.#passParameters(camera).reuseShadowMap = reuse;
        backend.beginPass(pass);

        const submission = this.#submission;
        submission.reset();
        this.#boundsCount = 0;
        this.#prepareShadowCulling(backend, camera, reuse);
        for (let i = 0; i < source.objects3D.length; i++) {
            const obj = source.objects3D[i];
            if (!obj.parent) this.#renderObject3D(obj, camera);
        }
        backend.submit(submission);
        backend.endPass();
        const stats = backend.stats;
        this.#stats.drawCalls3D += stats.drawCalls;
        this.#stats.triangles3D += stats.triangles;
        this.#stats.instances3D += stats.instances ?? 0;
        this.#stats.instancedDraws3D += stats.instancedDraws ?? 0;
        if (this.#boundsCount > 0) {
            // The outlines go above this pass, so it reaches the canvas first
            backend.present();
            this.#drawBounds3D(ctx, viewport, viewProj);
        }
    }

    /**
     * Outlines the local box of every object queued in the pass (`showBounds3D`) on top of the composited 3D image.
     * Edges with an end behind the camera are skipped rather than clipped.
     */
    #drawBounds3D(ctx: Context2D, viewport: ViewportRect, viewProj: Mat4): void {
        const canvasWidth = ctx.canvas.width;
        const canvasHeight = ctx.canvas.height;
        const px = Math.round(viewport.x * canvasWidth);
        const py = Math.round(viewport.y * canvasHeight);
        const pw = Math.round(viewport.width * canvasWidth);
        const ph = Math.round(viewport.height * canvasHeight);
        if (pw <= 0 || ph <= 0) return;
        const corners = this.#boxCorners;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(px, py, pw, ph);
        ctx.clip();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = Math.max(1, this.#pixelRatio);
        ctx.beginPath();
        for (let q = 0; q < this.#boundsCount; q++) {
            const obj = this.#boundsQueue[q];
            if (!obj) continue;
            const mesh = this.#meshes.byId(obj.meshId);
            const bounds = mesh ? this.#meshBounds.get(mesh) : undefined;
            if (!bounds || bounds.radius < 0) continue;
            const w = obj.transform.frameWorldMatrix;
            for (let c = 0; c < 8; c++) {
                const lx = c & 1 ? bounds.maxX : bounds.minX;
                const ly = c & 2 ? bounds.maxY : bounds.minY;
                const lz = c & 4 ? bounds.maxZ : bounds.minZ;
                const wx = w[0] * lx + w[4] * ly + w[8] * lz + w[12];
                const wy = w[1] * lx + w[5] * ly + w[9] * lz + w[13];
                const wz = w[2] * lx + w[6] * ly + w[10] * lz + w[14];
                const cx = viewProj[0] * wx + viewProj[4] * wy + viewProj[8] * wz + viewProj[12];
                const cy = viewProj[1] * wx + viewProj[5] * wy + viewProj[9] * wz + viewProj[13];
                const cw = viewProj[3] * wx + viewProj[7] * wy + viewProj[11] * wz + viewProj[15];
                corners[c * 3] = px + (cx / cw + 1) * 0.5 * pw;
                corners[c * 3 + 1] = py + (1 - cy / cw) * 0.5 * ph;
                corners[c * 3 + 2] = cw;
            }
            for (let e = 0; e < BOX_EDGES.length; e += 2) {
                const a = BOX_EDGES[e] * 3;
                const b = BOX_EDGES[e + 1] * 3;
                if (corners[a + 2] <= 1e-6 || corners[b + 2] <= 1e-6) continue;
                ctx.moveTo(corners[a], corners[a + 1]);
                ctx.lineTo(corners[b], corners[b + 1]);
            }
        }
        ctx.stroke();
        ctx.restore();
    }

    #renderObject3D(obj: BrioObject3D, camera: BrioCamera3D, parentOpacity: number = 1): void {
        if (!obj.transform.visibility) return;
        // Opacity multiplies down the hierarchy, so fading a model fades its parts (D-06)
        const opacity = parentOpacity * obj.transform.opacity;
        if (opacity <= 0) return;
        if (obj.mesh) {
            const mesh = this.#meshes.byId(obj.meshId);
            if (mesh) {
                const world = obj.transform.frameWorldMatrix;
                if (obj instanceof BrioInstancedMesh) {
                    this.#renderInstanced(obj, mesh, world, opacity, camera);
                } else if (this.#isMeshVisible(mesh, world, camera)) {
                    // The debug box outlines the mesh at the object
                    if (this.#debug?.showBounds3D) this.#boundsQueue[this.#boundsCount++] = obj;
                    this.#submission.add(
                        mesh,
                        this.#drawMaterial(obj),
                        world,
                        opacity,
                        (obj.castShadow ? SHADOW_CAST : 0) |
                            (obj.receiveShadow ? SHADOW_RECEIVE : 0),
                        false,
                    );
                    this.#stats.objects3DDrawn++;
                } else {
                    this.#stats.objects3DCulled++;
                    // A caster outside the view can still throw its shadow into it
                    if (obj.castShadow && this.#shadowCulling) {
                        this.#queueShadowCaster(obj, mesh, world, opacity);
                    }
                }
            }
        }
        const children = obj.children;
        for (let i = 0; i < children.length; i++) {
            this.#renderObject3D(children[i], camera, opacity);
        }
    }

    /** Material an object is drawn with: its own, or the debug wireframe material. */
    #drawMaterial(obj: BrioObject3D): BrioMaterial {
        if (this.#debug?.wireframe3D) {
            return (this.#wireframeMaterial ??= new BrioMaterial("mat_brio_debug_wireframe", {
                color: "#7dd3fc",
                shading: "unlit",
                wireframe: true,
                doubleSided: true,
            }));
        }
        return this.#materials.byId(obj.materialId) ?? this.#defaultMaterial;
    }

    /**
     * Culls an instanced mesh cell by cell (R-08 slice 4). Cells in view are packed into its instance data and drawn
     * (and cast); cells out of view whose sphere reaches the shadow light's box are packed into its second instance
     * data and only cast. A set with no cell in view casts its shadow cells from the first one. Packing happens only
     * when the choice of cells changes, so a still camera uploads nothing.
     */
    #renderInstanced(
        obj: BrioInstancedMesh,
        mesh: BrioMesh,
        world: Mat4,
        opacity: number,
        camera: BrioCamera3D,
    ): void {
        let bounds = this.#meshBounds.get(mesh);
        if (!bounds) {
            bounds = BrioCompositor.#computeMeshBounds(mesh);
            this.#meshBounds.set(mesh, bounds);
        }
        obj.updateInstances(world, bounds.x, bounds.y, bounds.z, bounds.radius);
        const cells = obj.cellCount;
        // Nothing to draw or cast
        if (cells === 0) return;
        const material = this.#drawMaterial(obj);
        // Transparent and wireframe items never cast, as in the backends
        const casts =
            obj.castShadow &&
            this.#shadowCulling &&
            !material.wireframe &&
            material.opacity * opacity >= 1;
        const flags = obj.cellFlags;
        const cellSpheres = obj.cellBounds;
        const planes = camera.frustumPlanes;
        let inView = 0;
        let shadowOnly = 0;
        // The sphere around the whole set first: a set entirely out of view and out of the shadow box skips its cells
        const whole = this.#sphere;
        whole[0] = obj.boundsX;
        whole[1] = obj.boundsY;
        whole[2] = obj.boundsZ;
        whole[3] = obj.boundsRadius;
        if (
            !BrioCompositor.#sphereInView(planes, whole, 0) &&
            !(casts && this.#reachesShadowBox(whole, 0))
        ) {
            flags.fill(0, 0, cells);
        } else {
            for (let k = 0; k < cells; k++) {
                if (BrioCompositor.#sphereInView(planes, cellSpheres, k * 4)) {
                    flags[k] = CELL_IN_VIEW;
                    inView++;
                } else if (casts && this.#reachesShadowBox(cellSpheres, k * 4)) {
                    flags[k] = CELL_SHADOW;
                    shadowOnly++;
                } else {
                    flags[k] = 0;
                }
            }
        }
        if (inView > 0) {
            this.#submission.add(
                mesh,
                material,
                world,
                opacity,
                (obj.castShadow ? SHADOW_CAST : 0) | (obj.receiveShadow ? SHADOW_RECEIVE : 0),
                false,
                obj.selectInstances(CELL_IN_VIEW),
            );
            this.#stats.objects3DDrawn++;
            if (shadowOnly > 0) {
                this.#submission.add(
                    mesh,
                    material,
                    world,
                    1,
                    SHADOW_CAST,
                    true,
                    obj.selectShadowInstances(CELL_SHADOW),
                );
                this.#stats.objects3DShadowOnly++;
            }
        } else {
            this.#stats.objects3DCulled++;
            if (shadowOnly > 0) {
                this.#submission.add(
                    mesh,
                    material,
                    world,
                    1,
                    SHADOW_CAST,
                    true,
                    obj.selectInstances(CELL_SHADOW),
                );
                this.#stats.objects3DShadowOnly++;
            }
        }
    }

    /** Fills the reused pass parameters from `camera` (position, tone mapping, exposure, fog). */
    #passParameters(camera: BrioCamera3D): RenderPassParameters {
        const p = this.#passParams;
        const position = camera.eyePosition;
        p.cameraX = position.x;
        p.cameraY = position.y;
        p.cameraZ = position.z;
        const target = camera.target;
        p.targetX = target.x;
        p.targetY = target.y;
        p.targetZ = target.z;
        p.time = this.time;
        p.toneMapping = camera.toneMapping;
        p.exposure = camera.exposure;
        const fog = camera.fog;
        if (fog) {
            p.fogMode = fog.mode === "linear" ? 1 : fog.mode === "exponential" ? 2 : 3;
            p.fogColor = fog.color ?? camera.clearColor ?? "#c8d2dc";
            p.fogNear = fog.near ?? 10;
            p.fogFar = fog.far ?? 50;
            p.fogDensity = fog.density ?? 0.04;
        } else {
            p.fogMode = 0;
        }
        return p;
    }

    /**
     * Sets up the shadow caster test of the pass: on when the backend renders shadows and a directional
     * light casts shadows. The box mirrors the one `WebGL2Backend` renders: `size` half-width around the camera
     * target, `distance` deep along the light. Its center snaps to whole texels in light space, and receivers sample
     * a 3x3 kernel, so the reach gets a margin of two texels.
     */
    #prepareShadowCulling(backend: RenderBackend, camera: BrioCamera3D, reuse: boolean): void {
        const environment = this.#lightEnvironment;
        // A pass that reuses the previous view's shadow map needs no shadow-only casters
        this.#shadowCulling =
            !reuse &&
            backend.capabilities.shadows &&
            environment.shadowLight >= 0 &&
            this.#debug?.wireframe3D !== true;
        if (!this.#shadowCulling) return;
        const settings = environment.shadowSettings;
        const size = settings[0];
        const texel = (size * 2) / Math.max(1, settings[2]);
        this.#shadowHalfDepth = settings[1] * 0.5;
        this.#shadowReach = size * Math.SQRT2 + texel * 2;
        const target = camera.target;
        this.#shadowCenter.x = target.x;
        this.#shadowCenter.y = target.y;
        this.#shadowCenter.z = target.z;
    }

    /**
     * Whether the sphere `(x, y, z, radius)` at `spheres[o]` is in front of all six frustum `planes` (a negative
     * radius is never culled). Spheres travel in arrays: fractional numbers passed as arguments to a call that is not
     * inlined are boxed, one allocation each per cell and frame.
     */
    static #sphereInView(planes: Float64Array, spheres: Float64Array, o: number): boolean {
        const r = spheres[o + 3];
        if (r < 0) return true;
        const x = spheres[o];
        const y = spheres[o + 1];
        const z = spheres[o + 2];
        for (let i = 0; i < 24; i += 4) {
            if (planes[i] * x + planes[i + 1] * y + planes[i + 2] * z + planes[i + 3] < -r) {
                return false;
            }
        }
        return true;
    }

    /** Queues a culled caster for the shadow map when its bounding sphere reaches the shadow light's box. */
    #queueShadowCaster(obj: BrioObject3D, mesh: BrioMesh, world: Mat4, opacity: number): void {
        const material = this.#materials.byId(obj.materialId) ?? this.#defaultMaterial;
        // Transparent and wireframe items never cast, as in the visible path
        if (material.wireframe || material.opacity * opacity < 1) return;
        if (!this.#worldSphere(mesh, world)) return;
        const sphere = this.#sphere;
        sphere[0] = this.#cullCenter.x;
        sphere[1] = this.#cullCenter.y;
        sphere[2] = this.#cullCenter.z;
        sphere[3] = this.#cullRadius;
        if (!this.#reachesShadowBox(sphere, 0)) return;
        this.#submission.add(mesh, material, world, 1, SHADOW_CAST, true);
        this.#stats.objects3DShadowOnly++;
    }

    /**
     * Whether the sphere `(x, y, z, radius)` at `spheres[o]` reaches the shadow light's box. The test bounds the box
     * by a cylinder around the light axis (exact along the light, slightly generous across it).
     */
    #reachesShadowBox(spheres: Float64Array, o: number): boolean {
        const radius = spheres[o + 3];
        const center = this.#shadowCenter;
        const d = this.#lightEnvironment.shadowDirection;
        const vx = spheres[o] - center.x;
        const vy = spheres[o + 1] - center.y;
        const vz = spheres[o + 2] - center.z;
        const along = vx * d[0] + vy * d[1] + vz * d[2];
        if (Math.abs(along) > this.#shadowHalfDepth + radius) return false;
        const across = this.#shadowReach + radius;
        return vx * vx + vy * vy + vz * vz - along * along <= across * across;
    }

    /** Tests the world-space bounding sphere of `mesh` (placed by `world`) against the camera frustum. */
    #isMeshVisible(mesh: BrioMesh, world: Mat4, camera: BrioCamera3D): boolean {
        if (!this.#worldSphere(mesh, world)) return true;
        return camera.isSphereInFrustum(this.#cullCenter, this.#cullRadius);
    }

    /**
     * Writes the world-space bounding sphere of `mesh` (placed by `world`) into `#cullCenter` and `#cullRadius`.
     * Returns `false` for meshes without vertices, which are never culled.
     */
    #worldSphere(mesh: BrioMesh, world: Mat4): boolean {
        let bounds = this.#meshBounds.get(mesh);
        if (!bounds) {
            bounds = BrioCompositor.#computeMeshBounds(mesh);
            this.#meshBounds.set(mesh, bounds);
        }
        if (bounds.radius < 0) return false;
        const c = this.#cullCenter;
        c.x = world[0] * bounds.x + world[4] * bounds.y + world[8] * bounds.z + world[12];
        c.y = world[1] * bounds.x + world[5] * bounds.y + world[9] * bounds.z + world[13];
        c.z = world[2] * bounds.x + world[6] * bounds.y + world[10] * bounds.z + world[14];
        // Stretch of the sphere: the largest column length when the columns are orthogonal (rotation and scale),
        // else the Frobenius norm, an upper bound under shear (a non-uniformly scaled parent over a rotated child)
        const sx = world[0] * world[0] + world[1] * world[1] + world[2] * world[2];
        const sy = world[4] * world[4] + world[5] * world[5] + world[6] * world[6];
        const sz = world[8] * world[8] + world[9] * world[9] + world[10] * world[10];
        const dxy = world[0] * world[4] + world[1] * world[5] + world[2] * world[6];
        const dxz = world[0] * world[8] + world[1] * world[9] + world[2] * world[10];
        const dyz = world[4] * world[8] + world[5] * world[9] + world[6] * world[10];
        const sum = sx + sy + sz;
        const tolerance = 1e-6 * sum * sum;
        const orthogonal =
            dxy * dxy <= tolerance && dxz * dxz <= tolerance && dyz * dyz <= tolerance;
        this.#cullRadius = bounds.radius * Math.sqrt(orthogonal ? Math.max(sx, sy, sz) : sum);
        return true;
    }

    /** Bounding sphere around the box center of `mesh` (`radius < 0` for meshes without vertices: never culled). */
    static #computeMeshBounds(mesh: BrioMesh): MeshBounds {
        const p = mesh.positions;
        if (p.length < 3) {
            return {
                x: 0,
                y: 0,
                z: 0,
                radius: -1,
                minX: 0,
                minY: 0,
                minZ: 0,
                maxX: 0,
                maxY: 0,
                maxZ: 0,
            };
        }
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        for (let i = 0; i + 2 < p.length; i += 3) {
            if (p[i] < minX) minX = p[i];
            if (p[i] > maxX) maxX = p[i];
            if (p[i + 1] < minY) minY = p[i + 1];
            if (p[i + 1] > maxY) maxY = p[i + 1];
            if (p[i + 2] < minZ) minZ = p[i + 2];
            if (p[i + 2] > maxZ) maxZ = p[i + 2];
        }
        const x = (minX + maxX) * 0.5;
        const y = (minY + maxY) * 0.5;
        const z = (minZ + maxZ) * 0.5;
        let r2 = 0;
        for (let i = 0; i + 2 < p.length; i += 3) {
            const dx = p[i] - x;
            const dy = p[i + 1] - y;
            const dz = p[i + 2] - z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > r2) r2 = d2;
        }
        return { x, y, z, radius: Math.sqrt(r2), minX, minY, minZ, maxX, maxY, maxZ };
    }
}
