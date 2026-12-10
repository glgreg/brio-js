/** Style of a run of characters in a parsed line. */
export interface BrioTextStyle {
    /** CSS color, from `[color=...]`. */
    readonly color?: string;
    /** From `[b]`. */
    readonly bold?: boolean;
    /** From `[i]`. */
    readonly italic?: boolean;
}

/** A run of characters with one style: `text.slice(start, end)`. */
export interface BrioTextSpan extends BrioTextStyle {
    /** Index in the plain text of the run's first character. */
    readonly start: number;
    /** Index in the plain text just past the run's last character. */
    readonly end: number;
}

/** A pause written in the text with `[pause=seconds]`, before the character at `at`. */
export interface BrioTextPause {
    /** Index in the plain text of the character the pause comes before. */
    readonly at: number;
    /** Length of the pause in seconds. */
    readonly seconds: number;
}

/** A line of text with its markup parsed out (`parseTextMarkup`). */
export interface BrioParsedText {
    /** The text without tags. */
    readonly text: string;
    /** Consecutive runs that cover `text`, each with one style. */
    readonly spans: readonly BrioTextSpan[];
    /** Pauses, in order of `at`. */
    readonly pauses: readonly BrioTextPause[];
}

const TAG = /\[(\/?)(color|b|i|pause)(?:=([^\]]*))?\]/y;

/**
 * Parses the inline markup of a line once: `[color=#e33]...[/color]`, `[b]...[/b]`, `[i]...[/i]` and
 * `[pause=0.5]` (seconds). `[[` writes a literal `[`. Tags nest; an unknown or malformed tag stays as text, and tags
 * left open close at the end of the line.
 *
 * @param source Text with markup
 * @returns The plain text, its styled runs and its pauses
 * @example
 * ```ts
 * const line = parseTextMarkup("It was [color=#e33]red[/color].[pause=0.4] Then [i]gone[/i].");
 * line.text; // "It was red. Then gone."
 * ```
 */
export function parseTextMarkup(source: string): BrioParsedText {
    let text = "";
    const spans: BrioTextSpan[] = [];
    const pauses: BrioTextPause[] = [];
    const colors: string[] = [];
    let bold = 0;
    let italic = 0;
    let runStart = 0;
    const style = (): BrioTextStyle => {
        const s: { color?: string; bold?: boolean; italic?: boolean } = {};
        if (colors.length > 0) s.color = colors[colors.length - 1];
        if (bold > 0) s.bold = true;
        if (italic > 0) s.italic = true;
        return s;
    };
    let current = style();
    const closeRun = (): void => {
        if (text.length > runStart) spans.push({ start: runStart, end: text.length, ...current });
        runStart = text.length;
    };
    let i = 0;
    while (i < source.length) {
        const c = source[i];
        if (c === "[" && source[i + 1] === "[") {
            text += "[";
            i += 2;
            continue;
        }
        if (c === "[") {
            TAG.lastIndex = i;
            const match = TAG.exec(source);
            if (match !== null) {
                const [whole, closing, name, value] = match;
                let handled = true;
                if (name === "pause") {
                    const seconds = Number(value);
                    if (closing || !Number.isFinite(seconds) || seconds < 0) handled = false;
                    else pauses.push({ at: text.length, seconds });
                } else {
                    closeRun();
                    if (name === "color") {
                        if (closing) colors.pop();
                        else if (value) colors.push(value.trim());
                        else handled = false;
                    } else if (name === "b") {
                        bold = closing ? Math.max(0, bold - 1) : bold + 1;
                    } else {
                        italic = closing ? Math.max(0, italic - 1) : italic + 1;
                    }
                    current = style();
                }
                if (handled) {
                    i += whole.length;
                    continue;
                }
            }
        }
        text += c;
        i++;
    }
    closeRun();
    return { text, spans, pauses };
}
