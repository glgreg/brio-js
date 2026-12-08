import {
    BrioStateStore,
    type BrioStateStoreHost,
    type BrioStateStoreOptions,
    type BrioStateValues,
} from "./BrioStateStore";

/**
 * The state stores of a game (`game.state`): named values the game publishes for its interface (ADR 0008).
 *
 * Persisted stores are written when the page is hidden or closed (`visibilitychange`, `pagehide`) and when the game
 * ends, besides their own `saveDelay`.
 *
 * @example
 * ```ts
 * const settings = game.state.define("settings", {
 *     tier: "local",
 *     version: 2,
 *     defaults: { music: 0.8, sfx: 1 },
 *     migrate: { 1: (values) => ({ ...values, sfx: 1 }) },
 * });
 * settings.subscribe("music", () => BrioAudioMixer.setVolume("bgm", settings.get("music")));
 * ```
 */
export class BrioStateRegistry {
    readonly #stores = new Map<string, BrioStateStore<BrioStateValues>>();
    /** Stores with changes to deliver after the current frame. */
    readonly #pending: BrioStateStore<BrioStateValues>[] = [];
    readonly #onChange: () => void;
    readonly #host: BrioStateStoreHost;
    #pageListening = false;

    /**
     * @internal Created by `BrioGame`.
     * @param onChange Called when a store gets changes to deliver while none were pending
     * @param report Reports an error of a listener or of storage
     */
    public constructor(onChange: () => void, report: (error: unknown, where: string) => void) {
        this.#onChange = onChange;
        this.#host = {
            changed: (store) => {
                this.#pending.push(store);
                if (this.#pending.length === 1) this.#onChange();
            },
            report,
        };
    }

    /**
     * Creates a state store. Its keys and their types come from `defaults`.
     *
     * @param name Store name, unique in the game
     * @param options Defaults, persistence tier, version and migrations
     * @returns The new store
     * @throws Error when a store with this name exists
     */
    public define<T extends BrioStateValues>(
        name: string,
        options: BrioStateStoreOptions<T>,
    ): BrioStateStore<T> {
        if (this.#stores.has(name)) {
            throw new Error(
                `BrioStateRegistry: state store '${name}' is already defined (use game.state.get)`,
            );
        }
        const store = new BrioStateStore<T>(name, options, this.#host);
        this.#stores.set(name, store as unknown as BrioStateStore<BrioStateValues>);
        if (store.tier !== "memory") this.#listenToPage();
        return store;
    }

    /**
     * Returns the store named `name`.
     *
     * @param name Store name
     * @returns The store, or `undefined`
     */
    public get<T extends BrioStateValues = BrioStateValues>(
        name: string,
    ): BrioStateStore<T> | undefined {
        return this.#stores.get(name) as unknown as BrioStateStore<T> | undefined;
    }

    /**
     * Whether a store named `name` exists.
     *
     * @param name Store name
     * @returns `true` when it exists
     */
    public has(name: string): boolean {
        return this.#stores.has(name);
    }

    /** Names of the defined stores, in definition order. */
    public get names(): string[] {
        return [...this.#stores.keys()];
    }

    /**
     * Removes a store: pending changes are written, then its listeners are dropped.
     *
     * @param name Store name
     * @returns `true` when a store was removed
     */
    public remove(name: string): boolean {
        const store = this.#stores.get(name);
        if (store === undefined) return false;
        this.#stores.delete(name);
        const i = this.#pending.indexOf(store);
        if (i >= 0) this.#pending.splice(i, 1);
        void store.dispose();
        return true;
    }

    /**
     * Writes the pending changes of every persisted store now.
     *
     * @returns Resolves when every write has completed
     */
    public async flush(): Promise<void> {
        await Promise.all([...this.#stores.values()].map((store) => store.flush()));
    }

    /**
     * Notifies the listeners of every store that changed since the last delivery. A store changed by a listener is
     * delivered with the next frame.
     *
     * @internal Called by `BrioUI` after `update()`.
     */
    public deliver(): void {
        const pending = this.#pending;
        const count = pending.length;
        if (count === 0) return;
        for (let i = 0; i < count; i++) pending[i].deliver();
        pending.splice(0, count);
        if (pending.length > 0) this.#onChange();
    }

    /** Whether changes wait for delivery. @internal */
    public get hasPending(): boolean {
        return this.#pending.length > 0;
    }

    /**
     * Writes pending changes and removes every store and the page listeners.
     *
     * @internal Called by `BrioGame.end()`.
     */
    public dispose(): Promise<void> {
        const writes = [...this.#stores.values()].map((store) => store.dispose());
        this.#stores.clear();
        this.#pending.length = 0;
        if (this.#pageListening && typeof window !== "undefined") {
            window.removeEventListener("pagehide", this.#flushOnHide);
            document.removeEventListener("visibilitychange", this.#flushOnHide);
        }
        this.#pageListening = false;
        return Promise.all(writes).then(() => undefined);
    }

    readonly #flushOnHide = (event: Event): void => {
        if (event.type === "visibilitychange" && document.visibilityState !== "hidden") return;
        void this.flush();
    };

    #listenToPage(): void {
        if (this.#pageListening || typeof window === "undefined" || typeof document === "undefined")
            return;
        this.#pageListening = true;
        window.addEventListener("pagehide", this.#flushOnHide);
        document.addEventListener("visibilitychange", this.#flushOnHide);
    }
}
