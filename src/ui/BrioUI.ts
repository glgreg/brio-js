import { BrioConsole } from "../debugging/BrioConsole";
import { BrioStateRegistry } from "./BrioStateRegistry";
import { BrioDOMRoot, type BrioDOMRootOptions, type BrioDOMRootView } from "./BrioDOMRoot";

/** Handles a request the interface sent. */
export type BrioRequestHandler<P = unknown> = (payload: P) => void;

/** Receives a notice the game sent. */
export type BrioNoticeListener<P = unknown> = (payload: P) => void;

/**
 * A registration owner whose end removes the registration, such as a `BrioScene` (removed by `game.removeScene()`).
 */
export interface BrioUIOwner {
    /**
     * Registers a callback run once when the owner ends.
     *
     * @param callback Called when the owner ends
     * @returns A function that unregisters the callback
     */
    onDestroy(callback: () => void): () => void;
}

/** Options of `game.ui.onRequest()`. */
export interface BrioRequestOptions {
    /**
     * Scene that owns the handler. A scene handler runs only while its scene is the active scene, before the game's
     * own handler for the same name, and is removed when the scene is destroyed.
     */
    readonly scene?: BrioUIOwner;
}

/**
 * What `BrioUI` needs from the game.
 *
 * @internal
 */
export interface BrioUIHost {
    /** The scene whose handlers run first. */
    activeScene(): BrioUIOwner | undefined;
    /** Records a handled request while `game.input.record()` runs. */
    recordRequest(name: string, payload: unknown): void;
}

/**
 * Input-map actions that move DOM focus between the interactive elements of the shown roots, for gamepads and
 * keyboards (`game.ui.focusNavigation`). Directions move to the nearest focusable element on that side; `accept`
 * clicks the focused element. Bind `accept` to gamepad buttons: Enter and Space already activate a focused button.
 */
export interface BrioFocusNavigation {
    /** Action that moves focus to the nearest element above. */
    readonly up?: string;
    /** Action that moves focus to the nearest element below. */
    readonly down?: string;
    /** Action that moves focus to the nearest element on the left. */
    readonly left?: string;
    /** Action that moves focus to the nearest element on the right. */
    readonly right?: string;
    /** Action that clicks the focused element. */
    readonly accept?: string;
}

/**
 * What DOM roots need from the game: the canvas to follow and the input map for focus navigation.
 *
 * @internal
 */
export interface BrioUIView extends BrioDOMRootView {
    /** Whether an input-map action was pressed this frame. */
    isPressed(action: string): boolean;
}

const FOCUSABLE =
    'a[href],button,input,select,textarea,summary,[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable="true"]';

interface QueuedMessage {
    readonly name: string;
    readonly payload: unknown;
}

/** Whether the optional focus navigation `action` was pressed this frame. */
function pressed(view: BrioUIView, action: string | undefined): boolean {
    return action !== undefined && view.isPressed(action);
}

const GAME_SCOPE: BrioUIOwner = { onDestroy: () => () => {} };

/** Copies a payload as plain data, so the sender and the receiver never share objects. */
function copyPayload(payload: unknown): unknown {
    if (payload === undefined || payload === null || typeof payload !== "object") {
        if (typeof payload === "function" || typeof payload === "symbol") {
            throw new TypeError("BrioUI: payloads are plain data (no functions or symbols)");
        }
        return payload;
    }
    if (typeof structuredClone === "function") return structuredClone(payload);
    return JSON.parse(JSON.stringify(payload));
}

function report(error: unknown, where: string): void {
    // Always visible: the game keeps running, so this is the only sign of a broken interface listener
    BrioConsole.report("error", `BrioJS: an error in ${where}.`, error);
}

/**
 * The contract between a game and its interface (ADR 0008), as `game.ui`. Three channels cross it, each at one
 * point of the frame:
 *
 * - **State stores** (`game.state`, also `game.ui.state`): values the game publishes; listeners run after `update()`.
 * - **Requests**, interface to game: `send(name, payload)` queues a message that the game's `onRequest` handler runs
 *   at the start of the next frame, in arrival order. A request sent while a frame runs waits for the next one.
 * - **Notices**, game to interface: `notify(name, payload)` queues a transient message (a toast, a hit) delivered to
 *   `onNotice` listeners after `update()`, with the store notifications. A notice without a listener is dropped.
 *
 * While the game is paused there are no frames, so requests, store changes and notices are handled at the end of
 * the current task (a microtask) instead; a pause menu keeps working. Payloads are plain data and are copied.
 * Handled requests are part of `game.input.record()` and `replay()`.
 *
 * @example
 * ```ts
 * game.ui.onRequest("startGame", ({ slot }: { slot: number }) => startLevel(slot));
 * game.ui.notify("toast", { text: "Saved" });
 *
 * // interface side, in any framework
 * game.ui.send("startGame", { slot: 1 });
 * game.ui.onNotice("toast", ({ text }: { text: string }) => showToast(text));
 * ```
 */
export class BrioUI {
    readonly #state: BrioStateRegistry;
    readonly #host: BrioUIHost;
    /** Handlers by request name, then by owner (`GAME_SCOPE` for the game's own). */
    readonly #handlers = new Map<string, Map<BrioUIOwner, BrioRequestHandler>>();
    readonly #listeners = new Map<string, readonly BrioNoticeListener[]>();
    #requests: QueuedMessage[] = [];
    #notices: QueuedMessage[] = [];
    readonly #warned = new Set<string>();
    readonly #roots: BrioDOMRoot[] = [];
    #view: BrioUIView | undefined = undefined;
    #resizeObserver: ResizeObserver | undefined = undefined;
    #paused = false;
    #rootCount = 0;
    /** Focus navigation actions, or `undefined` (the default) to leave focus to the browser. */
    public focusNavigation: BrioFocusNavigation | undefined = undefined;
    #inFrame = false;
    #idle = false;
    #pumpScheduled = false;

    /** @internal Created by `BrioGame`. */
    public constructor(host: BrioUIHost) {
        this.#host = host;
        this.#state = new BrioStateRegistry(() => this.#schedule(), report);
    }

    /** The game's state stores (the same object as `game.state`). */
    public get state(): BrioStateRegistry {
        return this.#state;
    }

    /**
     * Declares the handler of the request `name`. One handler per name for the game and one per scene; a scene
     * handler runs while its scene is active, else the game's.
     *
     * @param name Request name
     * @param handler Receives the payload (a copy) at the start of a frame
     * @param options `scene` makes the handler belong to a scene
     * @returns A function that removes the handler
     * @throws Error when the name already has a handler for the same owner
     * @example
     * ```ts
     * game.ui.onRequest<{ bus: AudioBusName; volume: number }>("setVolume", ({ bus, volume }) =>
     *     BrioAudioMixer.setVolume(bus, volume),
     * );
     * ```
     */
    public onRequest<P = unknown>(
        name: string,
        handler: BrioRequestHandler<P>,
        options: BrioRequestOptions = {},
    ): () => void {
        const owner = options.scene ?? GAME_SCOPE;
        let owners = this.#handlers.get(name);
        if (owners === undefined) {
            owners = new Map();
            this.#handlers.set(name, owners);
        }
        if (owners.has(owner)) {
            throw new Error(
                `BrioUI: request '${name}' already has a handler${owner === GAME_SCOPE ? "" : " for this scene"}`,
            );
        }
        const entry = handler as BrioRequestHandler;
        owners.set(owner, entry);
        let removeOwner: (() => void) | undefined;
        const remove = (): void => {
            if (owners.get(owner) === entry) owners.delete(owner);
            if (owners.size === 0 && this.#handlers.get(name) === owners)
                this.#handlers.delete(name);
            removeOwner?.();
            removeOwner = undefined;
        };
        if (owner !== GAME_SCOPE) removeOwner = owner.onDestroy(remove);
        return remove;
    }

    /**
     * Sends the request `name` to the game. It is handled at the start of the next frame (or, while the game is
     * paused, at the end of the current task). A request without a handler then warns once per name.
     *
     * @param name Request name
     * @param payload Plain data, copied now
     * @throws TypeError when the payload holds functions or other values that cannot be copied
     * @example
     * ```ts
     * button.onclick = () => game.ui.send("startGame", { slot: 1 });
     * ```
     */
    public send<P = unknown>(name: string, payload?: P): void {
        this.#requests.push({ name, payload: copyPayload(payload) });
        this.#schedule();
    }

    /**
     * Sends the notice `name` to the interface, delivered after the current `update()` (or, while the game is
     * paused, at the end of the current task).
     *
     * @param name Notice name
     * @param payload Plain data, copied now
     * @example
     * ```ts
     * game.ui.notify("toast", { text: "Checkpoint reached" });
     * ```
     */
    public notify<P = unknown>(name: string, payload?: P): void {
        if (!this.#listeners.has(name)) return;
        this.#notices.push({ name, payload: copyPayload(payload) });
        this.#schedule();
    }

    /**
     * Registers a listener of the notice `name`.
     *
     * @param name Notice name
     * @param listener Receives the payload (a copy)
     * @returns A function that removes the listener
     */
    public onNotice<P = unknown>(name: string, listener: BrioNoticeListener<P>): () => void {
        const entry = listener as BrioNoticeListener;
        this.#listeners.set(name, [...(this.#listeners.get(name) ?? []), entry]);
        return () => {
            const list = this.#listeners.get(name);
            if (list === undefined) return;
            const next = list.filter((l) => l !== entry);
            if (next.length > 0) this.#listeners.set(name, next);
            else this.#listeners.delete(name);
        };
    }

    /** Requests waiting for the next frame. */
    public get pendingRequests(): number {
        return this.#requests.length;
    }

    /**
     * Whether the game is paused: messages are then handled in a microtask instead of with frames.
     *
     * @internal Set by `BrioGame.pause()` and `resume()`.
     */
    public set idle(value: boolean) {
        this.#idle = value;
        this.#paused = value;
        for (const root of this.#roots) root.setPaused(value);
        if (value) this.#schedule();
    }

    // #region --> DOM ROOTS

    /**
     * Creates a DOM root over the canvas (`<div data-brio-ui="name">`), or adopts an existing element as one. The
     * root is sized and scaled so that one CSS pixel is one logical game pixel, follows the canvas when it resizes,
     * gets `data-brio-paused` while the game is paused, and is removed by `game.end()`. The game container becomes
     * the positioning parent of its roots (`position: relative` when it was static).
     *
     * @param nameOrElement Root name, or an element to adopt (moved into the game container)
     * @param options Stacking order, owning scene, and the name of an adopted element
     * @returns The root
     * @throws Error without a document (headless runs, workers) or when a root with that name exists
     * @example
     * ```ts
     * const menu = game.ui.mount("menu", { order: 10, scene: titleScene });
     * menu.element.innerHTML = `<button>Play</button>`;
     * menu.element.querySelector("button")!.onclick = () => game.ui.send("play");
     * ```
     */
    public mount(
        nameOrElement: string | HTMLElement,
        options: BrioDOMRootOptions = {},
    ): BrioDOMRoot {
        const view = this.#view;
        if (view === undefined || typeof document === "undefined") {
            throw new Error("BrioUI.mount: DOM roots need a document and a game canvas");
        }
        let element: HTMLElement;
        let name: string;
        if (typeof nameOrElement === "string") {
            name = nameOrElement;
            element = view.container.ownerDocument.createElement("div");
        } else {
            element = nameOrElement;
            name =
                options.name ??
                element.getAttribute("data-brio-ui") ??
                (element.id !== "" ? element.id : `root${++this.#rootCount}`);
        }
        if (this.getRoot(name) !== undefined) {
            throw new Error(`BrioUI.mount: a root named '${name}' is already mounted`);
        }
        const container = view.container;
        if (getComputedStyle(container).position === "static")
            container.style.position = "relative";
        const root = new BrioDOMRoot(name, element, options, (removed) => {
            const i = this.#roots.indexOf(removed);
            if (i >= 0) this.#roots.splice(i, 1);
        });
        container.appendChild(element);
        this.#roots.push(root);
        root.layout(view);
        root.setPaused(this.#paused);
        if (options.scene !== undefined)
            root.setSceneActive(options.scene === this.#host.activeScene());
        this.#observeContainer();
        return root;
    }

    /**
     * Returns the mounted root named `name`.
     *
     * @param name Root name
     * @returns The root, or `undefined`
     */
    public getRoot(name: string): BrioDOMRoot | undefined {
        return this.#roots.find((root) => root.name === name);
    }

    /** The mounted roots, in mount order. */
    public get roots(): readonly BrioDOMRoot[] {
        return this.#roots;
    }

    /**
     * Connects the game canvas, so roots can be mounted.
     *
     * @internal Called by `BrioGame` once its canvas exists.
     */
    public attachView(view: BrioUIView): void {
        this.#view = view;
    }

    /**
     * Places every root over the canvas again.
     *
     * @internal Called by `BrioGame` when the canvas size or display scale changes.
     */
    public layout(): void {
        const view = this.#view;
        if (view === undefined) return;
        for (const root of this.#roots) root.layout(view);
    }

    /**
     * Shows the roots of the active scene and hides those of other scenes.
     *
     * @internal Called by `BrioGame` when the active scene changes.
     */
    public sceneChanged(): void {
        const active = this.#host.activeScene();
        for (const root of this.#roots) {
            if (root.scene !== undefined) root.setSceneActive(root.scene === active);
        }
    }

    #observeContainer(): void {
        const view = this.#view;
        if (!view || this.#resizeObserver !== undefined || typeof ResizeObserver === "undefined")
            return;
        // The canvas moves inside the container when the page lays out again (a centered "fit" canvas, a resized
        // window), without the game resizing it
        this.#resizeObserver = new ResizeObserver(() => this.layout());
        this.#resizeObserver.observe(view.container);
    }

    #navigateFocus(): void {
        const nav = this.focusNavigation;
        const view = this.#view;
        if (nav === undefined || view === undefined || this.#roots.length === 0) return;
        // Runs every frame while navigation is on: a helper function instead of a closure created per frame
        if (pressed(view, nav.accept)) {
            const focused = this.#focusedInRoots();
            if (focused !== undefined) focused.click();
        }
        const dx = (pressed(view, nav.right) ? 1 : 0) - (pressed(view, nav.left) ? 1 : 0);
        const dy = (pressed(view, nav.down) ? 1 : 0) - (pressed(view, nav.up) ? 1 : 0);
        if (dx === 0 && dy === 0) return;
        const candidates: HTMLElement[] = [];
        for (const root of this.#roots) {
            if (!root.isShown) continue;
            root.element.querySelectorAll<HTMLElement>(FOCUSABLE).forEach((el) => {
                if (!(el as HTMLButtonElement).disabled && !el.closest("[hidden],[inert]"))
                    candidates.push(el);
            });
        }
        if (candidates.length === 0) return;
        const current = this.#focusedInRoots();
        if (current === undefined) {
            candidates[0].focus();
            return;
        }
        const from = current.getBoundingClientRect();
        const cx = from.left + from.width / 2;
        const cy = from.top + from.height / 2;
        let best: HTMLElement | undefined;
        let bestScore = Infinity;
        for (const el of candidates) {
            if (el === current) continue;
            const r = el.getBoundingClientRect();
            const ox = r.left + r.width / 2 - cx;
            const oy = r.top + r.height / 2 - cy;
            // Distance along the direction, plus twice the sideways offset, as in spatial navigation
            const along = ox * dx + oy * dy;
            if (along <= 0.5) continue;
            const score = along + 2 * Math.abs(ox * dy - oy * dx);
            if (score < bestScore) {
                bestScore = score;
                best = el;
            }
        }
        best?.focus();
    }

    #focusedInRoots(): HTMLElement | undefined {
        const active = typeof document !== "undefined" ? document.activeElement : null;
        if (!(active instanceof HTMLElement)) return undefined;
        for (const root of this.#roots) {
            if (root.isShown && root.element.contains(active) && active !== root.element)
                return active;
        }
        return undefined;
    }

    // #endregion

    /**
     * Runs the handlers of the requests queued before this frame. Requests sent by the handlers wait for the next
     * frame.
     *
     * @internal Called by `BrioGame` at the start of a frame, after the input frame opens.
     */
    public beginFrame(): void {
        this.#inFrame = true;
        this.#handleRequests();
        this.#navigateFocus();
    }

    /**
     * Delivers store changes, then notices.
     *
     * @internal Called by `BrioGame` at the end of a frame.
     */
    public endFrame(): void {
        this.#inFrame = false;
        this.#deliver();
    }

    /**
     * Drops handlers, listeners and queued messages, and writes and removes the state stores.
     *
     * @internal Called by `BrioGame.end()`.
     */
    public dispose(): Promise<void> {
        this.#handlers.clear();
        this.#listeners.clear();
        this.#requests = [];
        this.#notices = [];
        this.#warned.clear();
        for (const root of [...this.#roots]) root.remove();
        this.#resizeObserver?.disconnect();
        this.#resizeObserver = undefined;
        this.focusNavigation = undefined;
        return this.#state.dispose();
    }

    #handleRequests(): void {
        const requests = this.#requests;
        if (requests.length === 0) return;
        this.#requests = [];
        let failure: unknown;
        let failed = false;
        const scene = this.#host.activeScene();
        for (let i = 0; i < requests.length; i++) {
            const { name, payload } = requests[i];
            const owners = this.#handlers.get(name);
            const handler =
                (scene !== undefined ? owners?.get(scene) : undefined) ?? owners?.get(GAME_SCOPE);
            if (handler === undefined) {
                if (!this.#warned.has(name)) {
                    this.#warned.add(name);
                    BrioConsole.report(
                        "warn",
                        `BrioJS: request '${name}' has no handler (game.ui.onRequest).`,
                    );
                }
                continue;
            }
            this.#host.recordRequest(name, payload);
            try {
                handler(payload);
            } catch (error) {
                // The other requests still run; the first error is rethrown like an update() error
                if (!failed) failure = error;
                failed = true;
            }
        }
        if (failed) throw failure;
    }

    #deliver(): void {
        this.#state.deliver();
        const notices = this.#notices;
        if (notices.length === 0) return;
        this.#notices = [];
        for (let i = 0; i < notices.length; i++) {
            const { name, payload } = notices[i];
            const listeners = this.#listeners.get(name);
            if (listeners === undefined) continue;
            for (let j = 0; j < listeners.length; j++) {
                try {
                    listeners[j](payload);
                } catch (error) {
                    report(error, `a listener of notice '${name}'`);
                }
            }
        }
    }

    /** While paused, handles what is queued at the end of the current task. */
    #schedule(): void {
        if (!this.#idle || this.#inFrame || this.#pumpScheduled) return;
        this.#pumpScheduled = true;
        queueMicrotask(() => {
            this.#pumpScheduled = false;
            if (!this.#idle || this.#inFrame) return;
            this.#inFrame = true;
            try {
                this.#handleRequests();
            } finally {
                this.#deliver();
                this.#inFrame = false;
                // Messages sent by handlers and listeners get their own turn; store changes made by listeners wait
                // for the next message or frame, so a listener that writes its own store cannot spin forever
                if (this.#requests.length > 0 || this.#notices.length > 0) this.#schedule();
            }
        });
    }
}
