import type { BrioInputListener, BrioVirtualInputEvent } from "./BrioInputEvents";

interface VirtualControlState {
    x: number;
    y: number;
    down: boolean;
    pressedEdge: boolean;
    releasedEdge: boolean;
}

/** Clears the latched edges of a control. Module-level, so `endFrame()`, which runs every frame, creates no closure. */
function consumeEdges(state: VirtualControlState): void {
    state.pressedEdge = false;
    state.releasedEdge = false;
}

const clampUnit = (value: number): number => (value > 1 ? 1 : value < -1 ? -1 : value);

/**
 * Named on-screen controls as an input device (`game.input.virtual`): virtual sticks and buttons
 * (`BrioVirtualStick`, `BrioVirtualButton`) report their state here, and the input map reads it through
 * `{ device: "virtual", control }` bindings, so on-screen controls drive the same actions as keys and gamepads, are
 * rebindable, and are recorded and replayed like any input.
 *
 * Each control has a `down` state and a position `x`, `y` in `[-1, 1]` (a stick's deflection, positive `y` down
 * like gamepad sticks; `0, 0` for a button). Press and release edges are latched until `endFrame()`, so a tap shorter
 * than one frame is still seen.
 *
 * @example
 * ```ts
 * game.input.bind("jump", " ", { device: "virtual", control: "jump" });
 * game.input.bind("left", "ArrowLeft", { device: "virtual", control: "move", axis: 0, direction: -1 });
 * ```
 */
export class BrioVirtualInput {
    readonly #controls = new Map<string, VirtualControlState>();
    #inputListener: BrioInputListener | undefined = undefined;

    /**
     * Applies the state of a control, as an on-screen control does. Positions are clamped to `[-1, 1]`.
     *
     * @param event Control state
     * @example
     * ```ts
     * game.input.virtual.inject({ device: "virtual", control: "jump", down: true });
     * ```
     */
    public inject(event: BrioVirtualInputEvent): void {
        const x = clampUnit(event.x ?? 0);
        const y = clampUnit(event.y ?? 0);
        this.#inputListener?.({
            device: "virtual",
            control: event.control,
            down: event.down,
            x,
            y,
        });
        let state = this.#controls.get(event.control);
        if (state === undefined) {
            state = { x: 0, y: 0, down: false, pressedEdge: false, releasedEdge: false };
            this.#controls.set(event.control, state);
        }
        if (event.down && !state.down) state.pressedEdge = true;
        if (!event.down && state.down) state.releasedEdge = true;
        state.down = event.down;
        state.x = event.down ? x : 0;
        state.y = event.down ? y : 0;
    }

    /**
     * Whether `control` is held.
     *
     * @param control Control name
     * @returns `true` while held
     */
    public isDown(control: string): boolean {
        return this.#controls.get(control)?.down === true;
    }

    /**
     * Whether `control` was pressed during the current frame (latched until `endFrame()`).
     *
     * @param control Control name
     * @returns `true` on the frame of the press
     */
    public isPressed(control: string): boolean {
        return this.#controls.get(control)?.pressedEdge === true;
    }

    /**
     * Whether `control` was released during the current frame (latched until `endFrame()`).
     *
     * @param control Control name
     * @returns `true` on the frame of the release
     */
    public isUp(control: string): boolean {
        return this.#controls.get(control)?.releasedEdge === true;
    }

    /**
     * Position of `control` on one axis.
     *
     * @param control Control name
     * @param axis `0` for x, `1` for y (positive down)
     * @returns The position in `[-1, 1]`, `0` when released
     */
    public getAxis(control: string, axis: 0 | 1): number {
        const state = this.#controls.get(control);
        if (state === undefined) return 0;
        return axis === 0 ? state.x : state.y;
    }

    /** Names of the controls that reported a state. */
    public get controls(): string[] {
        return [...this.#controls.keys()];
    }

    /** Releases every control (as when the page loses focus). */
    public releaseAll(): void {
        this.#controls.forEach((state, control) => {
            if (state.down) this.inject({ device: "virtual", control, down: false });
        });
    }

    /**
     * Consumes the latched press and release edges. `BrioGame` calls it at the end of each frame.
     *
     * @example
     * ```ts
     * virtual.endFrame();
     * ```
     */
    public endFrame(): void {
        this.#controls.forEach(consumeEdges);
    }

    /**
     * Receives every state this controller applies, for input recording.
     *
     * @internal
     */
    public set inputListener(listener: BrioInputListener | undefined) {
        this.#inputListener = listener;
    }
}
