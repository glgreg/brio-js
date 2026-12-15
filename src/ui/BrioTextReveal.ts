import { parseTextMarkup, type BrioParsedText } from "./BrioTextMarkup";

/** Something with a `text` property, such as a `BrioText` or a canvas label: it receives the visible plain text. */
export interface BrioTextTarget {
    /** Receives the revealed part of the plain text (markup removed). */
    text: string | number;
}

/** Where a `BrioTextReveal` writes: a text object, a DOM element (styled from the markup), or nothing. */
export type BrioTextRevealTarget = BrioTextTarget | HTMLElement;

/** Options of `BrioTextReveal`. */
export interface BrioTextRevealOptions {
    /**
     * Characters per second.
     * @default 40
     */
    readonly speed?: number;
    /**
     * Extra seconds after a character followed by a space or a line break, by character.
     * @default { ".": 0.3, "!": 0.3, "?": 0.3, "…": 0.3, ",": 0.12, ";": 0.15, ":": 0.15 }
     */
    readonly pauses?: Readonly<Record<string, number>>;
    /** Receives the visible text each time it grows. */
    readonly target?: BrioTextRevealTarget;
    /** Runs once each time a line is fully shown, by time or by `skip()`. */
    readonly onComplete?: () => void;
}

const DEFAULT_PAUSES: Readonly<Record<string, number>> = {
    ".": 0.3,
    "!": 0.3,
    "?": 0.3,
    "…": 0.3,
    ",": 0.12,
    ";": 0.15,
    ":": 0.15,
};

const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * Reveals a line of text over game time, character by character, with longer pauses after punctuation and where the
 * markup says `[pause=seconds]`. It only moves in `update(dt)`, so it is deterministic under `game.step()` and in
 * replays. The target is a `BrioText` (or any object with `text`), which receives the plain visible text, or a DOM
 * element, which receives styled runs (`[color]`, `[b]`, `[i]`).
 *
 * @example
 * ```ts
 * const reveal = new BrioTextReveal("Hello.[pause=0.5] Who's there?", { target: label, speed: 30 });
 * game.update((updater, dt) => {
 *     reveal.update(dt);
 *     if (!game.input.isPressed("confirm")) return;
 *     if (reveal.isFinished) talk.advance();
 *     else reveal.skip();
 * });
 * ```
 */
export class BrioTextReveal {
    #parsed: BrioParsedText = parseTextMarkup("");
    /** Game time at which each UTF-16 unit of the text becomes visible. */
    #times: Float64Array = new Float64Array(0);
    #elapsed: number = 0;
    #count: number = 0;
    #done: boolean = true;
    #notified: boolean = true;
    #speed: number;
    readonly #pauses: Readonly<Record<string, number>>;
    readonly #target: BrioTextRevealTarget | undefined;
    readonly #onComplete: (() => void) | undefined;
    /** One element per span when the target is a DOM element. */
    #runs: HTMLElement[] = [];

    /**
     * Creates a reveal and starts `text` from nothing visible.
     *
     * @param text First line, with markup (or already parsed); `""` to start empty
     * @param options Speed, pauses, target and completion callback
     */
    public constructor(text: string | BrioParsedText = "", options: BrioTextRevealOptions = {}) {
        this.#speed = BrioTextReveal.#validSpeed(options.speed ?? 40);
        this.#pauses = options.pauses ?? DEFAULT_PAUSES;
        this.#target = options.target;
        this.#onComplete = options.onComplete;
        this.start(text);
    }

    /** Characters per second; a change applies from the next `start()`. */
    public get speed(): number {
        return this.#speed;
    }
    public set speed(value: number) {
        this.#speed = BrioTextReveal.#validSpeed(value);
    }

    /** The line being revealed, parsed. */
    public get parsed(): BrioParsedText {
        return this.#parsed;
    }

    /** Number of visible UTF-16 units of `parsed.text`. */
    public get visibleCount(): number {
        return this.#count;
    }

    /** The visible part of the plain text. */
    public get visibleText(): string {
        return this.#parsed.text.slice(0, this.#count);
    }

    /** Whether the whole line is visible. */
    public get isFinished(): boolean {
        return this.#done;
    }

    /** Seconds of game time since the line started. */
    public get elapsed(): number {
        return this.#elapsed;
    }

    /** Seconds the whole line takes at the current schedule. */
    public get duration(): number {
        const times = this.#times;
        return times.length > 0 ? times[times.length - 1] : 0;
    }

    /**
     * Starts a new line from nothing visible.
     *
     * @param text Line with markup, or already parsed
     */
    public start(text: string | BrioParsedText): void {
        const parsed = typeof text === "string" ? parseTextMarkup(text) : text;
        this.#parsed = parsed;
        this.#times = this.#schedule(parsed);
        this.#elapsed = 0;
        this.#count = 0;
        this.#done = parsed.text.length === 0;
        this.#notified = false;
        this.#buildRuns();
        this.#write();
    }

    /**
     * Advances the reveal by `dt` seconds of game time. Call it from the game's update.
     *
     * @param dt Seconds since the last update
     */
    public update(dt: number): void {
        if (!this.#done) {
            if (Number.isFinite(dt) && dt > 0) this.#elapsed += dt;
            const times = this.#times;
            let count = this.#count;
            while (count < times.length && times[count] <= this.#elapsed + 1e-9) count++;
            if (count !== this.#count) {
                this.#count = count;
                this.#write();
            }
            if (count === times.length) this.#done = true;
        }
        this.#notify();
    }

    /**
     * Jumps to `seconds` into the line, for example to restore a save made in the middle of it (`elapsed`).
     *
     * @param seconds Game time since the line started
     */
    public seek(seconds: number): void {
        this.#elapsed = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
        const times = this.#times;
        let count = 0;
        while (count < times.length && times[count] <= this.#elapsed + 1e-9) count++;
        this.#count = count;
        this.#done = count === times.length;
        this.#notified = this.#done && this.#notified;
        this.#write();
    }

    /** Shows the whole line at once. */
    public skip(): void {
        if (this.#done && this.#notified) return;
        this.#count = this.#parsed.text.length;
        this.#elapsed = Math.max(this.#elapsed, this.duration);
        this.#done = true;
        this.#write();
        this.#notify();
    }

    #notify(): void {
        if (!this.#done || this.#notified) return;
        this.#notified = true;
        this.#onComplete?.();
    }

    #schedule(parsed: BrioParsedText): Float64Array {
        const text = parsed.text;
        const times = new Float64Array(text.length);
        const step = 1 / this.#speed;
        const pauses = parsed.pauses;
        let pause = 0;
        let t = 0;
        for (let i = 0; i < text.length; i++) {
            while (pause < pauses.length && pauses[pause].at <= i) t += pauses[pause++].seconds;
            // The second half of a surrogate pair shows with the first
            if (i > 0 && isLowSurrogate(text.charCodeAt(i))) {
                times[i] = times[i - 1];
                continue;
            }
            t += step;
            times[i] = t;
            const after = this.#pauses[text[i]];
            const next = text[i + 1];
            if (after !== undefined && after > 0 && (next === " " || next === "\n")) t += after;
        }
        return times;
    }

    #buildRuns(): void {
        const target = this.#target;
        if (!BrioTextReveal.#isElement(target)) return;
        target.textContent = "";
        this.#runs = [];
        for (const span of this.#parsed.spans) {
            const run = target.ownerDocument.createElement("span");
            if (span.color !== undefined) run.style.color = span.color;
            if (span.bold) run.style.fontWeight = "bold";
            if (span.italic) run.style.fontStyle = "italic";
            target.appendChild(run);
            this.#runs.push(run);
        }
    }

    #write(): void {
        const target = this.#target;
        if (target === undefined) return;
        if (!BrioTextReveal.#isElement(target)) {
            target.text = this.visibleText;
            return;
        }
        const text = this.#parsed.text;
        const count = this.#count;
        const spans = this.#parsed.spans;
        for (let i = 0; i < spans.length; i++) {
            const span = spans[i];
            const visible =
                count <= span.start ? "" : text.slice(span.start, Math.min(span.end, count));
            const run = this.#runs[i];
            if (run !== undefined && run.textContent !== visible) run.textContent = visible;
        }
    }

    static #isElement(target: BrioTextRevealTarget | undefined): target is HTMLElement {
        return (
            target !== undefined &&
            typeof (target as Partial<HTMLElement>).appendChild === "function" &&
            (target as Partial<HTMLElement>).ownerDocument !== undefined
        );
    }

    static #validSpeed(value: number): number {
        if (!Number.isFinite(value) || value <= 0) {
            throw new RangeError(
                "BrioTextReveal: speed must be a positive number of characters per second",
            );
        }
        return value;
    }
}
