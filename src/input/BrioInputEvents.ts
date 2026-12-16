/**
 * Input events that `game.input.inject()` routes to the input controllers without DOM events, and that
 * `game.input.record()` captures. Positions are in the controllers' logical space (game pixels), the same values
 * `mouse.position` and `touch.touches` report.
 */
export type BrioInputEvent =
    | BrioKeyboardInputEvent
    | BrioMouseInputEvent
    | BrioTouchInputEvent
    | BrioGamepadInputEvent
    | BrioVirtualInputEvent
    | BrioRequestInputEvent;

/** A key goes down or up (`key` as in `KeyboardEvent.key`). */
export interface BrioKeyboardInputEvent {
    /** Routes the event to `game.input.keyboard`. */
    readonly device: "keyboard";
    /** Whether the key goes down or up. */
    readonly type: "down" | "up";
    /** Key value, as in `KeyboardEvent.key` (`"a"`, `" "`, `"ArrowLeft"`). */
    readonly key: string;
}

/**
 * Mouse input: `"move"` to a logical position, `"moveBy"` a relative motion (pointer lock), `"down"` or `"up"` of a
 * button (`0` left, `1` middle, `2` right), or a `"wheel"` turn.
 */
export type BrioMouseInputEvent =
    | {
          /** Routes the event to `game.input.mouse`. */
          readonly device: "mouse";
          /** Moves the pointer to a logical position. */
          readonly type: "move";
          /** Logical x position. */
          readonly x: number;
          /** Logical y position. */
          readonly y: number;
      }
    | {
          /** Routes the event to `game.input.mouse`. */
          readonly device: "mouse";
          /** Relative motion, as reported under pointer lock. */
          readonly type: "moveBy";
          /** Horizontal motion. */
          readonly dx: number;
          /** Vertical motion (positive down). */
          readonly dy: number;
      }
    | {
          /** Routes the event to `game.input.mouse`. */
          readonly device: "mouse";
          /** Whether the button goes down or up. */
          readonly type: "down" | "up";
          /** Button index, as in `MouseEvent.button` (`0` left, `1` middle, `2` right). */
          readonly button: number;
      }
    | {
          /** Routes the event to `game.input.mouse`. */
          readonly device: "mouse";
          /** A wheel turn. */
          readonly type: "wheel";
          /** Vertical wheel delta, as in `WheelEvent.deltaY` (positive scrolls down). */
          readonly deltaY: number;
      };

/** A touch point starts, moves or ends at a logical position. */
export interface BrioTouchInputEvent {
    /** Routes the event to `game.input.touch`. */
    readonly device: "touch";
    /** Whether the touch point starts, moves or ends. */
    readonly type: "start" | "move" | "end";
    /** Touch point identifier, as in `Touch.identifier`; the same id ties the start, moves and end together. */
    readonly id: number;
    /** Logical x position. */
    readonly x: number;
    /** Logical y position. */
    readonly y: number;
}

/**
 * The full state of one gamepad slot: button values in `[0, 1]` and axes in `[-1, 1]`. An injected state replaces
 * what the browser reports for that slot (`connected: false` included) until `gamepad.clearInjected()`.
 */
export interface BrioGamepadInputEvent {
    /** Routes the event to `game.input.gamepad`. */
    readonly device: "gamepad";
    /** Slot (0-based pad index). */
    readonly index: number;
    /** Whether a pad is connected in this slot. */
    readonly connected: boolean;
    /** Analog value of each button. */
    readonly buttons: readonly number[];
    /** Whether each button is pressed. When omitted, a button is pressed from a value of `0.5`. */
    readonly pressed?: readonly boolean[];
    /** Value of each axis in `[-1, 1]`, in the standard mapping order (left x, left y, right x, right y). */
    readonly axes: readonly number[];
}

/**
 * The state of an on-screen control (`game.input.virtual`): held or not, and for a stick its deflection in
 * `[-1, 1]` (positive `y` down).
 */
export interface BrioVirtualInputEvent {
    /** Routes the event to `game.input.virtual`. */
    readonly device: "virtual";
    /** Control name, as in `{ device: "virtual", control }` bindings. */
    readonly control: string;
    /** Whether the control is held. */
    readonly down: boolean;
    /** Horizontal deflection of a stick, clamped to `[-1, 1]` (defaults to `0`). */
    readonly x?: number;
    /** Vertical deflection of a stick, clamped to `[-1, 1]`, positive down (defaults to `0`). */
    readonly y?: number;
}

/**
 * A request of the interface (`game.ui.send()`), recorded when the game handled it, so a replay drives menus too.
 * Injecting one queues the request for the next frame.
 */
export interface BrioRequestInputEvent {
    /** Routes the event to the interface request queue (`game.ui`). */
    readonly device: "request";
    /** Request name, as passed to `game.ui.send()`. */
    readonly name: string;
    /** Plain-data payload. */
    readonly payload?: unknown;
}

/** Receives every input event a controller applies, DOM or injected. */
export type BrioInputListener = (event: BrioInputEvent) => void;

/**
 * A recorded run: the time passed to each `game.step` and the input events applied before each step. Plain JSON,
 * so it can be saved and attached to a bug report.
 */
export interface BrioInputRecording {
    /** Recording format version. */
    readonly version: 1;
    /** Seconds of each recorded frame, in order. */
    readonly deltas: number[];
    /** Events, each with the index of the frame (in `deltas`) before which it was applied. */
    readonly events: {
        /** Index in `deltas` of the frame before which the event was applied. */
        readonly frame: number;
        /** The applied event. */
        readonly event: BrioInputEvent;
    }[];
}
