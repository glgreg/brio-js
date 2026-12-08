import type { BrioUIOwner } from "./BrioUI";

/** Options of `game.ui.mount()`. */
export interface BrioDOMRootOptions {
    /** Stacking order among the roots (CSS `z-index`; default `0`). Roots are always above the canvas. */
    readonly order?: number;
    /**
     * Scene that owns the root: the root is shown only while that scene is active, and removed when the scene is
     * destroyed.
     */
    readonly scene?: BrioUIOwner;
    /** Name of an adopted element (default: its `data-brio-ui` attribute, its `id`, or `"root"` plus a number). */
    readonly name?: string;
}

/**
 * What a DOM root reads from the game to follow the canvas.
 *
 * @internal
 */
export interface BrioDOMRootView {
    readonly container: HTMLElement;
    readonly canvas: HTMLCanvasElement;
    /** Logical size in game pixels. */
    width(): number;
    height(): number;
    /** CSS pixels per logical pixel (`useFullScreen("fit")`; `1` otherwise). */
    displayScale(): number;
}

/** Attribute naming a root; the scoped reset style targets it. */
export const BRIO_UI_ATTRIBUTE = "data-brio-ui";
/** Attribute present on every root while the game is paused, for CSS. */
export const BRIO_PAUSED_ATTRIBUTE = "data-brio-paused";

const STYLE_ID = "brio-ui-reset";

/**
 * A small reset scoped to the roots, at zero specificity (`:where`), so the page's CSS and any framework win:
 * border-box sizing, and common controls opting back into pointer events.
 */
const RESET_CSS = `:where([${BRIO_UI_ATTRIBUTE}]),:where([${BRIO_UI_ATTRIBUTE}]) *{box-sizing:border-box}
:where([${BRIO_UI_ATTRIBUTE}]) :where(a[href],button,input,select,textarea,label,summary,[tabindex],[contenteditable=""],[contenteditable="true"],[data-brio-interactive]){pointer-events:auto}`;

function installResetStyle(doc: Document): void {
    if (doc.getElementById(STYLE_ID) !== null) return;
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = RESET_CSS;
    (doc.head ?? doc.documentElement).appendChild(style);
}

/**
 * An HTML element over the canvas where the game's interface is built: plain markup, a framework or a React tree
 * (`@brio-js/react`). Created by `game.ui.mount(name)`, or adopted with `game.ui.mount(element)`.
 *
 * - One CSS pixel inside the root is one logical game pixel: the root is `game.width` by `game.height` pixels and
 *   is scaled with the canvas (`useFullScreen("fit")`), whatever the device pixel ratio.
 * - The root lets pointer events through (`pointer-events: none`); interactive elements opt in (`pointer-events:
 *   auto`, set for links, buttons, form fields and `[data-brio-interactive]` by a reset scoped to the roots). A
 *   pointer event on such an element never reaches the game, and key presses into a text field are ignored by
 *   `game.keyboard` and the input map.
 * - It is above the canvas, so it cannot sit between canvas layers, and it is not part of `captureFrame()`,
 *   post-processing or golden frames. Use canvas widgets for that.
 *
 * Talk to the game only through `game.ui` (requests, notices) and `game.state`.
 *
 * @example
 * ```ts
 * const hud = game.ui.mount("hud", { order: 10 });
 * hud.element.innerHTML = `<button>Pause</button><p class="score"></p>`;
 * hud.element.querySelector("button")!.onclick = () => game.ui.send("pause");
 * ```
 */
export class BrioDOMRoot {
    readonly #name: string;
    readonly #element: HTMLElement;
    readonly #scene: BrioUIOwner | undefined;
    readonly #onRemove: (root: BrioDOMRoot) => void;
    #order: number;
    #visible = true;
    #sceneActive = true;
    #removed = false;
    #unbindScene: (() => void) | undefined;

    /** @internal Created by `BrioUI.mount()`. */
    public constructor(
        name: string,
        element: HTMLElement,
        options: BrioDOMRootOptions,
        onRemove: (root: BrioDOMRoot) => void,
    ) {
        this.#name = name;
        this.#element = element;
        this.#scene = options.scene;
        this.#order = options.order ?? 0;
        this.#onRemove = onRemove;
        installResetStyle(element.ownerDocument);
        element.setAttribute(BRIO_UI_ATTRIBUTE, name);
        const style = element.style;
        style.position = "absolute";
        style.pointerEvents = "none";
        style.transformOrigin = "0 0";
        style.margin = "0";
        style.zIndex = String(this.#order);
        if (this.#scene !== undefined)
            this.#unbindScene = this.#scene.onDestroy(() => this.remove());
    }

    /** Root name (also its `data-brio-ui` attribute). */
    public get name(): string {
        return this.#name;
    }

    /** The root element: put markup or a framework root inside it. */
    public get element(): HTMLElement {
        return this.#element;
    }

    /** Scene that owns the root, if any. */
    public get scene(): BrioUIOwner | undefined {
        return this.#scene;
    }

    /** Stacking order among roots (CSS `z-index`). */
    public get order(): number {
        return this.#order;
    }

    public set order(value: number) {
        this.#order = value;
        this.#element.style.zIndex = String(value);
    }

    /** Whether the root is shown (a root owned by a scene is also hidden while another scene is active). */
    public get visible(): boolean {
        return this.#visible;
    }

    public set visible(value: boolean) {
        this.#visible = value;
        this.#applyDisplay();
    }

    /** Whether the root has been removed (`remove()`, its scene destroyed, or `game.end()`). */
    public get isRemoved(): boolean {
        return this.#removed;
    }

    /** Removes the root and its element from the page. */
    public remove(): void {
        if (this.#removed) return;
        this.#removed = true;
        this.#unbindScene?.();
        this.#unbindScene = undefined;
        this.#element.remove();
        this.#onRemove(this);
    }

    /**
     * Places and scales the root over the canvas.
     *
     * @internal Called by `BrioUI` when the canvas size, scale or position may have changed.
     */
    public layout(view: BrioDOMRootView): void {
        const style = this.#element.style;
        const canvas = view.canvas;
        const container = view.container;
        // The root is positioned in the container's padding box (mount() made it the containing block). Bounding
        // rectangles keep the fractional offset of a centered canvas, which offsetLeft/offsetTop round away
        const c = canvas.getBoundingClientRect();
        const box = container.getBoundingClientRect();
        style.left = `${c.left - box.left - container.clientLeft + container.scrollLeft + canvas.clientLeft}px`;
        style.top = `${c.top - box.top - container.clientTop + container.scrollTop + canvas.clientTop}px`;
        style.width = `${view.width()}px`;
        style.height = `${view.height()}px`;
        const scale = view.displayScale();
        style.transform = scale === 1 ? "" : `scale(${scale})`;
    }

    /** @internal Shows or hides the root as its scene becomes active or inactive. */
    public setSceneActive(active: boolean): void {
        this.#sceneActive = active;
        this.#applyDisplay();
    }

    /** @internal Sets the pause attribute. */
    public setPaused(paused: boolean): void {
        if (paused) this.#element.setAttribute(BRIO_PAUSED_ATTRIBUTE, "");
        else this.#element.removeAttribute(BRIO_PAUSED_ATTRIBUTE);
    }

    /** Whether the root takes part in focus navigation now. @internal */
    public get isShown(): boolean {
        return !this.#removed && this.#visible && this.#sceneActive;
    }

    #applyDisplay(): void {
        this.#element.style.display = this.#visible && this.#sceneActive ? "" : "none";
    }
}
