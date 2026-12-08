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
    readonly device: "keyboard";
    readonly type: "down" | "up";
    readonly key: string;
}

/**
 * Mouse input: `"move"` to a logical position, `"moveBy"` a relative motion (pointer lock), `"down"` or `"up"` of a
 * button (`0` left, `1` middle, `2` right), or a `"wheel"` turn.
 */
export type BrioMouseInputEvent =
    | { readonly device: "mouse"; readonly type: "move"; readonly x: number; readonly y: number }
    | {
          readonly device: "mouse";
          readonly type: "moveBy";
          readonly dx: number;
          readonly dy: number;
      }
    | { readonly device: "mouse"; readonly type: "down" | "up"; readonly button: number }
    | { readonly device: "mouse"; readonly type: "wheel"; readonly deltaY: number };

/** A touch point starts, moves or ends at a logical position. */
export interface BrioTouchInputEvent {
    readonly device: "touch";
    readonly type: "start" | "move" | "end";
    readonly id: number;
    readonly x: number;
    readonly y: number;
}

/**
 * The full state of one gamepad slot: button values in `[0, 1]` and axes in `[-1, 1]`. An injected state replaces
 * what the browser reports for that slot (`connected: false` included) until `gamepad.clearInjected()`.
 */
export interface BrioGamepadInputEvent {
    readonly device: "gamepad";
    /** Slot (0-based pad index). */
    readonly index: number;
    readonly connected: boolean;
    /** Analog value of each button. */
    readonly buttons: readonly number[];
    /** Whether each button is pressed. When omitted, a button is pressed from a value of `0.5`. */
    readonly pressed?: readonly boolean[];
    readonly axes: readonly number[];
}

/**
 * The state of an on-screen control (`game.input.virtual`): held or not, and for a stick its deflection in
 * `[-1, 1]` (positive `y` down).
 */
export interface BrioVirtualInputEvent {
    readonly device: "virtual";
    /** Control name, as in `{ device: "virtual", control }` bindings. */
    readonly control: string;
    readonly down: boolean;
    readonly x?: number;
    readonly y?: number;
}

/**
 * A request of the interface (`game.ui.send()`), recorded when the game handled it, so a replay drives menus too.
 * Injecting one queues the request for the next frame.
 */
export interface BrioRequestInputEvent {
    readonly device: "request";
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
    readonly version: 1;
    /** Seconds of each recorded frame, in order. */
    readonly deltas: number[];
    /** Events, each with the index of the frame (in `deltas`) before which it was applied. */
    readonly events: { readonly frame: number; readonly event: BrioInputEvent }[];
}
