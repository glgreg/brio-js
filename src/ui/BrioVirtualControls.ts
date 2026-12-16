import type { BrioDOMRoot } from "./BrioDOMRoot";
import type { BrioVirtualInput } from "../input/BrioVirtualInput";

/** When on-screen controls are visible. */
export type BrioVirtualControlVisibility = "touch" | "always";

/** Options shared by `BrioVirtualStick` and `BrioVirtualButton`. */
export interface BrioVirtualControlOptions {
    /** Control name reported to `game.input.virtual` (bind it with `{ device: "virtual", control }`). */
    readonly control: string;
    /** Center x, in logical game pixels inside the root. */
    readonly x: number;
    /** Center y, in logical game pixels inside the root. */
    readonly y: number;
    /** Radius in logical pixels (stick default `60`, button default `36`). */
    readonly radius?: number;
    /**
     * `"touch"` (default): shown only on devices with a touch screen; `"always"`: shown everywhere, for testing on a
     * desktop.
     */
    readonly show?: BrioVirtualControlVisibility;
    /** CSS class added to the control's element, for styling. */
    readonly className?: string;
}

/** Options of `BrioVirtualStick`. */
export interface BrioVirtualStickOptions extends BrioVirtualControlOptions {
    /** Fraction of the radius ignored around the center (default `0.15`); the rest is rescaled to `[0, 1]`. */
    readonly deadzone?: number;
    /**
     * A rectangle of the root, in logical pixels, where a touch places the stick under the finger (a dynamic origin),
     * such as the left half of the screen. Without it the stick stays at `x`, `y`.
     */
    readonly zone?: {
        /** Left edge, in logical pixels. */
        readonly x: number;
        /** Top edge, in logical pixels. */
        readonly y: number;
        /** Width, in logical pixels. */
        readonly width: number;
        /** Height, in logical pixels. */
        readonly height: number;
    };
}

/** Options of `BrioVirtualButton`. */
export interface BrioVirtualButtonOptions extends BrioVirtualControlOptions {
    /** Text shown on the button. */
    readonly label?: string;
}

/**
 * Whether the device has a touch screen (`navigator.maxTouchPoints`, or a coarse pointer).
 *
 * @returns `true` on touch devices
 */
export function hasTouchScreen(): boolean {
    if (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) return true;
    return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
}

function circle(doc: Document, radius: number, className: string): HTMLDivElement {
    const el = doc.createElement("div");
    el.className = className;
    const style = el.style;
    style.position = "absolute";
    style.width = style.height = `${radius * 2}px`;
    style.borderRadius = "50%";
    style.boxSizing = "border-box";
    return el;
}

/**
 * Base of the virtual controls (`BrioVirtualStick`, `BrioVirtualButton`): element ownership, pointer capture and
 * visibility. Exported as a type, so code can hold "any virtual control"; create controls with `new BrioVirtualStick`
 * and `new BrioVirtualButton`.
 */
export abstract class BrioVirtualControl {
    /** Device the control reports to (`game.input.virtual`). */
    protected readonly input: BrioVirtualInput;
    /** Control name reported to `input`. */
    protected readonly control: string;
    /** The control's DOM element, appended to the root. */
    protected readonly element: HTMLDivElement;
    readonly #pointers = new Set<number>();
    /** The pointer that pressed the control first; only its moves count. */
    #primary = -1;
    #removed = false;

    protected constructor(
        input: BrioVirtualInput,
        root: BrioDOMRoot,
        options: BrioVirtualControlOptions,
        element: HTMLDivElement,
    ) {
        this.input = input;
        this.control = options.control;
        this.element = element;
        element.setAttribute("data-brio-interactive", "");
        element.setAttribute("data-brio-control", options.control);
        // The finger belongs to the control: no scrolling, zooming or text selection
        element.style.touchAction = "none";
        element.style.userSelect = "none";
        if (options.className !== undefined) element.classList.add(options.className);
        if ((options.show ?? "touch") === "touch" && !hasTouchScreen())
            element.style.display = "none";
        element.addEventListener("pointerdown", this.#onDown);
        element.addEventListener("pointermove", this.#onMove);
        element.addEventListener("pointerup", this.#onUp);
        element.addEventListener("pointercancel", this.#onUp);
        element.addEventListener("lostpointercapture", this.#onUp);
        root.element.appendChild(element);
    }

    /** Number of pointers (fingers) holding the control. */
    public get pointerCount(): number {
        return this.#pointers.size;
    }

    /** Whether the control is held. */
    public get isDown(): boolean {
        return this.#pointers.size > 0;
    }

    /** Whether the control's element is shown. */
    public get visible(): boolean {
        return this.element.style.display !== "none";
    }

    public set visible(value: boolean) {
        this.element.style.display = value ? "" : "none";
    }

    /** Removes the control's element and releases the control. */
    public remove(): void {
        if (this.#removed) return;
        this.#removed = true;
        this.element.remove();
        if (this.#pointers.size > 0) {
            this.#pointers.clear();
            this.released();
        }
    }

    /**
     * Called when the first pointer presses the control.
     *
     * @param event The pointer event
     */
    protected abstract pressed(event: PointerEvent): void;
    /**
     * Called when the first pointer moves while it holds the control.
     *
     * @param event The pointer event
     */
    protected abstract moved(event: PointerEvent): void;
    /** Called when the last pointer releases the control, or when it is removed while held. */
    protected abstract released(): void;

    readonly #onDown = (event: PointerEvent): void => {
        event.preventDefault();
        // Capture keeps the pointer's moves and release on this control even when the finger slides off it
        try {
            this.element.setPointerCapture(event.pointerId);
        } catch {
            // jsdom and pointers that are already gone
        }
        const first = this.#pointers.size === 0;
        this.#pointers.add(event.pointerId);
        if (first) {
            this.#primary = event.pointerId;
            this.pressed(event);
        }
    };

    readonly #onMove = (event: PointerEvent): void => {
        if (event.pointerId === this.#primary && this.#pointers.has(event.pointerId))
            this.moved(event);
    };

    readonly #onUp = (event: PointerEvent): void => {
        if (!this.#pointers.delete(event.pointerId)) return;
        if (this.#pointers.size === 0) {
            this.#primary = -1;
            this.released();
        }
    };
}

/**
 * An on-screen button in a DOM root that reports its control as held while a finger (or the mouse) is on it.
 * Several fingers on one button count once. Bind it with `{ device: "virtual", control }`.
 *
 * @example
 * ```ts
 * const controls = game.ui.mount("controls");
 * new BrioVirtualButton(game.input.virtual, controls, { control: "jump", x: 560, y: 300, label: "A" });
 * game.input.bind("jump", " ", { device: "virtual", control: "jump" });
 * ```
 */
export class BrioVirtualButton extends BrioVirtualControl {
    /**
     * Creates the button and appends its element to `root`.
     *
     * @param input Device the button reports to (`game.input.virtual`)
     * @param root DOM root that holds the button (`game.ui.mount()`)
     * @param options Control name, center, radius, label, visibility and CSS class
     */
    public constructor(
        input: BrioVirtualInput,
        root: BrioDOMRoot,
        options: BrioVirtualButtonOptions,
    ) {
        const radius = options.radius ?? 36;
        const el = circle(root.element.ownerDocument, radius, "brio-virtual-button");
        Object.assign(el.style, {
            left: `${options.x - radius}px`,
            top: `${options.y - radius}px`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(255, 255, 255, 0.25)",
            border: "2px solid rgba(255, 255, 255, 0.6)",
            color: "#fff",
            font: `bold ${Math.round(radius * 0.7)}px system-ui, sans-serif`,
        });
        if (options.label !== undefined) el.textContent = options.label;
        super(input, root, options, el);
    }

    protected pressed(): void {
        this.element.setAttribute("data-brio-down", "");
        this.input.inject({ device: "virtual", control: this.control, down: true });
    }

    protected moved(): void {}

    protected released(): void {
        this.element.removeAttribute("data-brio-down");
        this.input.inject({ device: "virtual", control: this.control, down: false });
    }
}

/**
 * An on-screen analog stick in a DOM root: its control reports the knob's deflection in `[-1, 1]` on both axes
 * (positive `y` down, as on gamepads) while held. Bind directions with
 * `{ device: "virtual", control, axis, direction }`; `game.input.axis()` and `value()` then read it as analog input.
 *
 * With `zone`, a touch anywhere in that rectangle moves the stick under the finger (a dynamic origin), and the
 * stick returns to `x`, `y` when released.
 *
 * @example
 * ```ts
 * new BrioVirtualStick(game.input.virtual, controls, {
 *     control: "move", x: 90, y: 270, zone: { x: 0, y: 0, width: 320, height: 360 },
 * });
 * game.input.bind("left", "ArrowLeft", { device: "virtual", control: "move", axis: 0, direction: -1 });
 * game.input.bind("right", "ArrowRight", { device: "virtual", control: "move", axis: 0, direction: 1 });
 * ```
 */
export class BrioVirtualStick extends BrioVirtualControl {
    readonly #radius: number;
    readonly #deadzone: number;
    readonly #home: { x: number; y: number };
    readonly #base: HTMLDivElement;
    readonly #knob: HTMLDivElement;
    readonly #zone: BrioVirtualStickOptions["zone"];
    /** Center of the stick in client pixels while held, and client pixels per logical pixel. */
    #centerX = 0;
    #centerY = 0;
    #scale = 1;
    #value = { x: 0, y: 0 };

    /**
     * Creates the stick and appends its element to `root`.
     *
     * @param input Device the stick reports to (`game.input.virtual`)
     * @param root DOM root that holds the stick (`game.ui.mount()`)
     * @param options Control name, center, radius, dead zone, touch zone, visibility and CSS class
     */
    public constructor(
        input: BrioVirtualInput,
        root: BrioDOMRoot,
        options: BrioVirtualStickOptions,
    ) {
        const doc = root.element.ownerDocument;
        const radius = options.radius ?? 60;
        const zone = options.zone;
        // The element receiving pointers: the zone when there is one, else the stick's base
        const area = doc.createElement("div");
        area.className = "brio-virtual-stick";
        area.style.position = "absolute";
        const base = circle(doc, radius, "brio-virtual-stick-base");
        Object.assign(base.style, {
            background: "rgba(255, 255, 255, 0.15)",
            border: "2px solid rgba(255, 255, 255, 0.5)",
            pointerEvents: "none",
        });
        const knob = circle(doc, radius * 0.45, "brio-virtual-stick-knob");
        Object.assign(knob.style, {
            background: "rgba(255, 255, 255, 0.5)",
            left: `${radius * 0.55}px`,
            top: `${radius * 0.55}px`,
            pointerEvents: "none",
        });
        base.appendChild(knob);
        area.appendChild(base);
        super(input, root, options, area);
        this.#radius = radius;
        this.#deadzone = Math.min(0.95, Math.max(0, options.deadzone ?? 0.15));
        this.#home = { x: options.x, y: options.y };
        this.#base = base;
        this.#knob = knob;
        this.#zone = zone;
        if (zone !== undefined) {
            Object.assign(area.style, {
                left: `${zone.x}px`,
                top: `${zone.y}px`,
                width: `${zone.width}px`,
                height: `${zone.height}px`,
            });
        } else {
            Object.assign(area.style, {
                left: `${options.x - radius}px`,
                top: `${options.y - radius}px`,
                width: `${radius * 2}px`,
                height: `${radius * 2}px`,
                borderRadius: "50%",
            });
        }
        this.#placeBase(options.x, options.y);
    }

    /**
     * Current deflection after the dead zone, each axis in `[-1, 1]` (positive `y` down); `{ x: 0, y: 0 }` when
     * released.
     */
    public get value(): {
        /** Horizontal deflection. */
        readonly x: number;
        /** Vertical deflection (positive down). */
        readonly y: number;
    } {
        return this.#value;
    }

    protected pressed(event: PointerEvent): void {
        const rect = this.element.getBoundingClientRect();
        const logicalWidth = this.element.offsetWidth;
        this.#scale = logicalWidth > 0 && rect.width > 0 ? rect.width / logicalWidth : 1;
        if (this.#zone !== undefined) {
            // Dynamic origin: the stick appears under the finger
            const x = this.#zone.x + (event.clientX - rect.left) / this.#scale;
            const y = this.#zone.y + (event.clientY - rect.top) / this.#scale;
            this.#placeBase(x, y);
            this.#centerX = event.clientX;
            this.#centerY = event.clientY;
        } else {
            this.#centerX = rect.left + rect.width / 2;
            this.#centerY = rect.top + rect.height / 2;
        }
        this.element.setAttribute("data-brio-down", "");
        this.moved(event);
    }

    protected moved(event: PointerEvent): void {
        const reach = this.#radius * this.#scale;
        let dx = (event.clientX - this.#centerX) / reach;
        let dy = (event.clientY - this.#centerY) / reach;
        const length = Math.hypot(dx, dy);
        if (length > 1) {
            dx /= length;
            dy /= length;
        }
        this.#moveKnob(dx, dy);
        // Dead zone on the length, then rescaled so the output still reaches 1
        const clamped = Math.min(1, length);
        const dead = this.#deadzone;
        const strength = clamped <= dead ? 0 : (clamped - dead) / (1 - dead);
        const k = clamped > 0 ? strength / clamped : 0;
        this.#value = { x: dx * k, y: dy * k };
        this.input.inject({
            device: "virtual",
            control: this.control,
            down: true,
            x: this.#value.x,
            y: this.#value.y,
        });
    }

    protected released(): void {
        this.element.removeAttribute("data-brio-down");
        this.#value = { x: 0, y: 0 };
        this.#moveKnob(0, 0);
        if (this.#zone !== undefined) this.#placeBase(this.#home.x, this.#home.y);
        this.input.inject({ device: "virtual", control: this.control, down: false });
    }

    /** Places the base so its center is at logical `(x, y)` of the root. */
    #placeBase(x: number, y: number): void {
        const offsetX = this.#zone !== undefined ? this.#zone.x : x - this.#radius;
        const offsetY = this.#zone !== undefined ? this.#zone.y : y - this.#radius;
        this.#base.style.left = `${x - this.#radius - offsetX}px`;
        this.#base.style.top = `${y - this.#radius - offsetY}px`;
    }

    #moveKnob(dx: number, dy: number): void {
        const r = this.#radius;
        this.#knob.style.transform =
            dx === 0 && dy === 0 ? "" : `translate(${dx * r}px, ${dy * r}px)`;
    }
}
