import type { BrioUI } from "./BrioUI";
import type { BrioStateRegistry } from "./BrioStateRegistry";
import type { BrioStateStore, BrioStateValues } from "./BrioStateStore";
import { parseTextMarkup, type BrioParsedText } from "./BrioTextMarkup";

/**
 * When a line or a choice applies, over the dialogue's flags: a comparison of one key, a list that must all hold, or
 * a function.
 */
export type BrioDialogueCondition =
    | {
          /** Flag to read. */
          readonly key: string;
          /** Holds when the flag equals this value. */
          readonly is?: unknown;
          /** Holds when the flag differs from this value. */
          readonly not?: unknown;
          /** Holds when the flag is a number at least this. */
          readonly min?: number;
          /** Holds when the flag is a number at most this. */
          readonly max?: number;
      }
    | readonly BrioDialogueCondition[]
    | ((flags: BrioDialogueFlags) => boolean);

/** Flag writes applied when a line is shown or a choice is taken. */
export type BrioDialogueEffects = Readonly<Record<string, unknown>>;

/** One line of a node. A string is a line of the node's speaker. */
export interface BrioDialogueLine {
    /** Who speaks; the node's `speaker` when omitted. */
    readonly speaker?: string;
    /** Text key, looked up in the dialogue's `texts` (the key itself is the text when missing). May hold markup. */
    readonly text: string;
    /** The line is skipped unless this holds. */
    readonly if?: BrioDialogueCondition;
    /** Flags written when the line is shown. */
    readonly set?: BrioDialogueEffects;
}

/** One option offered after a node's lines. */
export interface BrioDialogueChoice {
    /** Text key of the option. */
    readonly text: string;
    /** Node the choice leads to; the node's `next` when omitted. */
    readonly next?: string;
    /** The option is offered only when this holds. */
    readonly if?: BrioDialogueCondition;
    /** Flags written when the option is chosen. */
    readonly set?: BrioDialogueEffects;
}

/** A node: lines shown in order, then choices, else the next node, else the end. */
export interface BrioDialogueNode {
    /** Default speaker of the node's lines. */
    readonly speaker?: string;
    /** Lines shown in order; a string is a text key spoken by the node's `speaker`. */
    readonly lines?: readonly (BrioDialogueLine | string)[];
    /** Options offered after the lines (those whose condition holds). */
    readonly choices?: readonly BrioDialogueChoice[];
    /** Node after the lines when no choice is offered. */
    readonly next?: string;
}

/** A dialogue as plain data. */
export interface BrioDialogueScript {
    /** First node of `start()` without an argument; the first node of `nodes` when omitted. */
    readonly start?: string;
    /** Nodes by name; at least one. */
    readonly nodes: Readonly<Record<string, BrioDialogueNode>>;
}

/** Reads and writes the flags that conditions and effects use: a state store, or the dialogue's own table. */
export interface BrioDialogueFlags {
    /**
     * Reads a flag.
     *
     * @param key Flag name
     * @returns The flag's value (`undefined` when never written, for the dialogue's own table)
     */
    get(key: string): unknown;
    /**
     * Writes a flag.
     *
     * @param key Flag name
     * @param value New value
     */
    set(key: string, value: unknown): void;
}

/** Payload of the `"line"` event. */
export interface BrioDialogueLineEvent {
    /** Node of the line. */
    readonly node: string;
    /** Index of the line in its node. */
    readonly index: number;
    /** Who speaks (the line's or the node's `speaker`; `""` when neither has one). */
    readonly speaker: string;
    /** The line's text key. */
    readonly key: string;
    /** The text, with markup. */
    readonly text: string;
    /** The text parsed once (`parseTextMarkup`), ready for a `BrioTextReveal`. */
    readonly parsed: BrioParsedText;
}

/** One offered option of the `"choices"` event. Pass `index` to `choose()`. */
export interface BrioDialogueOption {
    /** Index of the choice in its node's `choices` (offered options can skip indices). */
    readonly index: number;
    /** The choice's text key. */
    readonly key: string;
    /** The text, looked up in the dialogue's `texts`. */
    readonly text: string;
}

/** Payload of the `"end"` event. */
export interface BrioDialogueEndEvent {
    /** The last node. */
    readonly node: string;
}

/** Events of `BrioDialogue`. */
export interface BrioDialogueEvents {
    /** A new line is shown. */
    line: BrioDialogueLineEvent;
    /** The current node offers options; wait for `choose()`. */
    choices: readonly BrioDialogueOption[];
    /** A node is entered (before its first line). */
    node: {
        /** Name of the entered node. */
        readonly node: string;
    };
    /** The dialogue ended. */
    end: BrioDialogueEndEvent;
}

/** Where a dialogue stands. */
export type BrioDialogueStatus = "idle" | "line" | "choices" | "ended";

/** The position of a dialogue, as plain data for saves (`save()` and `load()`). */
export interface BrioDialogueSave {
    /** Where the dialogue stood. */
    readonly status: BrioDialogueStatus;
    /** The current node (`""` before `start()`). */
    readonly node: string;
    /** Index of the current line in its node (`-1` before its first line). */
    readonly line: number;
}

/** Values of the state store a published dialogue keeps (see `BrioDialogueOptions.publish`). */
export interface BrioDialogueStateValues extends BrioStateValues {
    /** Where the dialogue stands. */
    status: BrioDialogueStatus;
    /** The current node. */
    node: string;
    /** Index of the current line in its node. */
    line: number;
    /** Who speaks the current line (`""` unless a line or its options are shown). */
    speaker: string;
    /** Text of the current line, with markup. */
    text: string;
    /** Texts of the offered options, in `choose()` order. */
    choices: string[];
}

/** Options of `BrioDialogue`. */
export interface BrioDialogueOptions {
    /** Flags for conditions and effects, usually a state store (`game.state.define`). A private table by default. */
    readonly flags?: BrioDialogueFlags | BrioStateStore;
    /** Locale table from text keys to texts, or a lookup function. Keys without a text show as they are. */
    readonly texts?: Readonly<Record<string, string>> | ((key: string) => string | undefined);
    /**
     * Publishes the dialogue to a game's interface (U-01): a state store named `name` with the current line and
     * options (`BrioDialogueStateValues`), and the requests `"<name>.advance"` and `"<name>.choose"` (payload: the
     * position of the option in the store's `choices`). A canvas widget or a React component can then present it without holding the runner.
     */
    readonly publish?: {
        /** The game (or any object with its `ui` and `state`) to publish to. */
        readonly game: {
            /** Interface that receives the requests (`game.ui`). */
            readonly ui: BrioUI;
            /** Registry that holds the store (`game.state`). */
            readonly state: BrioStateRegistry;
        };
        /**
         * Name of the store and prefix of the requests.
         * @default "dialogue"
         */
        readonly name?: string;
    };
}

/**
 * Receives the payload of one `BrioDialogue` event, registered with `dialogue.on(event, listener)`.
 *
 * @example
 * ```ts
 * const onLine: BrioDialogueListener<"line"> = (line) => console.log(line.speaker, line.text);
 * dialogue.on("line", onLine);
 * ```
 */
export type BrioDialogueListener<K extends keyof BrioDialogueEvents> = (
    payload: BrioDialogueEvents[K],
) => void;

/** Node entries in a row without a shown line or choice before the script is considered a loop. */
const MAX_HOPS = 1000;

/** A private flag table, for dialogues without a state store. */
class FlagTable implements BrioDialogueFlags {
    readonly #values = new Map<string, unknown>();
    get(key: string): unknown {
        return this.#values.get(key);
    }
    set(key: string, value: unknown): void {
        this.#values.set(key, value);
    }
}

/**
 * Runs a dialogue script: plain data in, events out, no rendering. Nodes hold lines (with a speaker and a text key)
 * and then choices; lines and choices can depend on conditions over flags and write flags. The runner moves only
 * on `start()`, `advance()` and `choose()`, so the same calls in the same order replay the same dialogue, and its
 * position is plain data (`save()`, `load()`).
 *
 * @example
 * ```ts
 * const talk = new BrioDialogue(script, { flags: game.state.define("story", { defaults: { trust: 0 } }) });
 * talk.on("line", ({ speaker, parsed }) => box.show(speaker, parsed));
 * talk.on("choices", (options) => box.ask(options));
 * talk.start("intro");
 * talk.advance();
 * talk.choose(1);
 * ```
 */
export class BrioDialogue {
    readonly #script: BrioDialogueScript;
    readonly #flags: BrioDialogueFlags;
    #texts: BrioDialogueOptions["texts"];
    readonly #listeners: { [K in keyof BrioDialogueEvents]: BrioDialogueListener<K>[] } = {
        line: [],
        choices: [],
        node: [],
        end: [],
    };
    #status: BrioDialogueStatus = "idle";
    #node: string = "";
    #line: number = -1;
    #options: BrioDialogueOption[] = [];
    /** Speaker and text of the last shown line, kept while its options are offered. */
    #speaker: string = "";
    #text: string = "";
    #store: BrioStateStore<BrioDialogueStateValues> | undefined;
    #unpublish: (() => void) | undefined;

    /**
     * Creates a dialogue runner, idle until `start()`.
     *
     * @param script Nodes as plain data
     * @param options Flags, locale table and publishing
     * @throws Error when the script has no nodes or `start` names a missing node
     */
    public constructor(script: BrioDialogueScript, options: BrioDialogueOptions = {}) {
        const names = Object.keys(script.nodes);
        if (names.length === 0) throw new Error("BrioDialogue: the script has no nodes");
        if (script.start !== undefined && !(script.start in script.nodes)) {
            throw new Error(`BrioDialogue: start node '${script.start}' does not exist`);
        }
        this.#script = script;
        this.#flags = (options.flags as BrioDialogueFlags | undefined) ?? new FlagTable();
        this.#texts = options.texts;
        if (options.publish)
            this.#publish(options.publish.game, options.publish.name ?? "dialogue");
    }

    /** Where the dialogue stands. */
    public get status(): BrioDialogueStatus {
        return this.#status;
    }

    /** The current node (`""` before `start()`). */
    public get node(): string {
        return this.#node;
    }

    /** Index of the current line in its node (`-1` before its first line). */
    public get line(): number {
        return this.#line;
    }

    /** The options offered now (empty unless `status` is `"choices"`). */
    public get options(): readonly BrioDialogueOption[] {
        return this.#options;
    }

    /** The flags that conditions read and effects write. */
    public get flags(): BrioDialogueFlags {
        return this.#flags;
    }

    /** The state store of a published dialogue. */
    public get store(): BrioStateStore<BrioDialogueStateValues> | undefined {
        return this.#store;
    }

    /** Locale table or lookup; a change applies from the next line or options. */
    public get texts(): BrioDialogueOptions["texts"] {
        return this.#texts;
    }
    public set texts(value: BrioDialogueOptions["texts"]) {
        this.#texts = value;
    }

    /**
     * Listens to an event.
     *
     * @param event `"line"`, `"choices"`, `"node"` or `"end"`
     * @param listener Receives the payload
     * @returns A function that removes the listener
     */
    public on<K extends keyof BrioDialogueEvents>(
        event: K,
        listener: BrioDialogueListener<K>,
    ): () => void {
        const list = this.#listeners[event] as BrioDialogueListener<K>[];
        list.push(listener);
        return () => {
            const index = list.indexOf(listener);
            if (index !== -1) list.splice(index, 1);
        };
    }

    /**
     * Starts (or restarts) at a node and shows its first line.
     *
     * @param node Node name; the script's `start`, else its first node
     * @throws Error when the node does not exist
     */
    public start(node: string = this.#script.start ?? Object.keys(this.#script.nodes)[0]): void {
        this.#enter(node, 0);
    }

    /**
     * Moves past the current line: to the next line that applies, else the options, else the next node, else the end.
     *
     * @returns `false` when there is no line to move past (waiting for a choice, ended or not started)
     */
    public advance(): boolean {
        if (this.#status !== "line") return false;
        this.#continue(0);
        return true;
    }

    /**
     * Takes an offered option: writes its flags and goes to its node (or the node's `next`, or the end).
     *
     * @param index `index` of an option of the `"choices"` event
     * @returns `false` when no options are offered or the index is not one of them
     */
    public choose(index: number): boolean {
        if (this.#status !== "choices") return false;
        const option = this.#options.find((o) => o.index === index);
        if (option === undefined) return false;
        const node = this.#current();
        const choice = node.choices?.[index];
        if (choice === undefined) return false;
        this.#apply(choice.set);
        this.#options = [];
        const next = choice.next ?? node.next;
        if (next === undefined) this.#finish();
        else this.#enter(next, 0);
        return true;
    }

    /** The position, as plain data. */
    public save(): BrioDialogueSave {
        return { status: this.#status, node: this.#node, line: this.#line };
    }

    /**
     * Goes back to a saved position and shows its line or options again, without writing flags again (restore the
     * flags with their store).
     *
     * @param save A position from `save()`
     * @throws Error when the saved node or line does not exist
     */
    public load(save: BrioDialogueSave): void {
        if (save.status === "idle" || save.status === "ended") {
            this.#speaker = "";
            this.#text = "";
            this.#status = save.status;
            this.#node = save.node;
            this.#line = save.line;
            this.#options = [];
            this.#sync();
            return;
        }
        const node = this.#nodeNamed(save.node);
        this.#node = save.node;
        this.#line = save.line;
        if (save.status === "line") {
            const line = node.lines?.[save.line];
            if (line === undefined) {
                throw new Error(`BrioDialogue: node '${save.node}' has no line ${save.line}`);
            }
            this.#show(node, save.line);
        } else {
            this.#offer(node);
        }
    }

    /** Ends the dialogue now (`"end"` runs). */
    public stop(): void {
        if (this.#status === "line" || this.#status === "choices") this.#finish();
    }

    /** Removes the published store and requests and every listener. */
    public dispose(): void {
        this.#unpublish?.();
        this.#unpublish = undefined;
        for (const list of Object.values(this.#listeners)) list.length = 0;
    }

    /** Whether `condition` holds over the flags. */
    public test(condition: BrioDialogueCondition | undefined): boolean {
        if (condition === undefined) return true;
        if (typeof condition === "function") return condition(this.#flags);
        if (Array.isArray(condition)) {
            return condition.every((c: BrioDialogueCondition) => this.test(c));
        }
        const c = condition as Exclude<
            BrioDialogueCondition,
            readonly unknown[] | ((f: never) => boolean)
        >;
        const value = this.#flags.get(c.key);
        if ("is" in c && value !== c.is) return false;
        if ("not" in c && value === c.not) return false;
        if (c.min !== undefined && !(typeof value === "number" && value >= c.min)) return false;
        if (c.max !== undefined && !(typeof value === "number" && value <= c.max)) return false;
        return true;
    }

    #enter(name: string, hops: number): void {
        if (hops > MAX_HOPS) {
            throw new Error(`BrioDialogue: node '${name}' is part of a loop that shows nothing`);
        }
        this.#nodeNamed(name);
        this.#node = name;
        this.#line = -1;
        this.#options = [];
        this.#emit("node", { node: name });
        this.#continue(hops);
    }

    /** Shows the next line that applies after the current one, else the options, else the next node or the end. */
    #continue(hops: number): void {
        const node = this.#current();
        const lines = node.lines ?? [];
        for (let i = this.#line + 1; i < lines.length; i++) {
            const line = lines[i];
            if (typeof line !== "string" && !this.test(line.if)) continue;
            if (typeof line !== "string") this.#apply(line.set);
            this.#show(node, i);
            return;
        }
        if (this.#offer(node)) return;
        if (node.next !== undefined) this.#enter(node.next, hops + 1);
        else this.#finish();
    }

    #show(node: BrioDialogueNode, index: number): void {
        const line = node.lines?.[index];
        if (line === undefined) return;
        const key = typeof line === "string" ? line : line.text;
        const speaker = (typeof line === "string" ? undefined : line.speaker) ?? node.speaker ?? "";
        const text = this.#resolve(key);
        this.#status = "line";
        this.#line = index;
        this.#options = [];
        this.#speaker = speaker;
        this.#text = text;
        this.#sync();
        this.#emit("line", {
            node: this.#node,
            index,
            speaker,
            key,
            text,
            parsed: parseTextMarkup(text),
        });
    }

    /** Offers the node's options that hold; `false` when none does. */
    #offer(node: BrioDialogueNode): boolean {
        const options: BrioDialogueOption[] = [];
        const choices = node.choices ?? [];
        for (let i = 0; i < choices.length; i++) {
            if (!this.test(choices[i].if)) continue;
            options.push({ index: i, key: choices[i].text, text: this.#resolve(choices[i].text) });
        }
        if (options.length === 0) return false;
        this.#status = "choices";
        this.#options = options;
        this.#sync();
        this.#emit("choices", options);
        return true;
    }

    #finish(): void {
        this.#status = "ended";
        this.#options = [];
        this.#sync();
        this.#emit("end", { node: this.#node });
    }

    #apply(effects: BrioDialogueEffects | undefined): void {
        if (effects === undefined) return;
        for (const key of Object.keys(effects)) this.#flags.set(key, effects[key]);
    }

    #resolve(key: string): string {
        const texts = this.#texts;
        const text = typeof texts === "function" ? texts(key) : texts?.[key];
        return text ?? key;
    }

    #current(): BrioDialogueNode {
        return this.#nodeNamed(this.#node);
    }

    #nodeNamed(name: string): BrioDialogueNode {
        const node = Object.prototype.hasOwnProperty.call(this.#script.nodes, name)
            ? this.#script.nodes[name]
            : undefined;
        if (node === undefined) throw new Error(`BrioDialogue: node '${name}' does not exist`);
        return node;
    }

    #emit<K extends keyof BrioDialogueEvents>(event: K, payload: BrioDialogueEvents[K]): void {
        // A copy, so a listener that removes itself or adds another does not skip one
        for (const listener of [...(this.#listeners[event] as BrioDialogueListener<K>[])])
            listener(payload);
    }

    #publish(game: { readonly ui: BrioUI; readonly state: BrioStateRegistry }, name: string): void {
        const store = game.state.define<BrioDialogueStateValues>(name, {
            defaults: { status: "idle", node: "", line: -1, speaker: "", text: "", choices: [] },
        });
        this.#store = store;
        const offAdvance = game.ui.onRequest(`${name}.advance`, () => this.advance());
        // The interface sees only the offered texts, so it chooses by position in that list
        const offChoose = game.ui.onRequest<number>(`${name}.choose`, (position) => {
            const option = this.#options[position];
            if (option !== undefined) this.choose(option.index);
        });
        this.#unpublish = () => {
            offAdvance();
            offChoose();
            game.state.remove(name);
            this.#store = undefined;
        };
    }

    /** Writes the position to the published store (the last line stays while its options are offered). */
    #sync(): void {
        const store = this.#store;
        if (store === undefined) return;
        const showing = this.#status === "line" || this.#status === "choices";
        store.set("status", this.#status);
        store.set("node", this.#node);
        store.set("line", this.#line);
        store.set("speaker", showing ? this.#speaker : "");
        store.set("text", showing ? this.#text : "");
        const current = store.get("choices");
        const options = this.#options;
        if (current.length !== options.length || options.some((o, i) => o.text !== current[i])) {
            store.set(
                "choices",
                options.map((o) => o.text),
            );
        }
    }
}
