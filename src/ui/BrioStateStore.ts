import { BrioStorage, type BrioStorageNamespace } from "../storage/BrioStorage";
import type { BrioStorageWriteResult } from "../storage/BrioStorageErrors";

/**
 * Where a state store keeps its values between page loads: `"memory"` (not kept, the default), `"session"`
 * (`sessionStorage`), `"local"` (`localStorage`), `"db"` (IndexedDB) or `"opfs"` (a JSON file in the origin private
 * file system).
 */
export type BrioStateTier = "memory" | "session" | "local" | "db" | "opfs";

/** The values of a state store: plain data (numbers, strings, booleans, arrays and plain objects). */
export type BrioStateValues = Record<string, unknown>;

/**
 * Upgrades stored values by one version: the function under key `n` turns version `n` into version `n + 1`.
 * Missing steps leave the values as they are.
 */
export type BrioStateMigrations = Readonly<
    Record<number, (values: BrioStateValues) => BrioStateValues>
>;

/** Options of `game.state.define()`. */
export interface BrioStateStoreOptions<T extends BrioStateValues> {
    /** Every key of the store with its initial value. Keys outside `defaults` cannot be set or loaded. */
    readonly defaults: T;
    /** Where the values persist (default `"memory"`, not persisted). */
    readonly tier?: BrioStateTier;
    /** Version of the value shape, stored with the values (default `1`). */
    readonly version?: number;
    /** Migrations from older stored versions, applied in order on load. */
    readonly migrate?: BrioStateMigrations;
    /** Storage tiers to use (default: the shared `BrioStorage` tiers). Pass `BrioStorage.namespace(name)` to isolate a game. */
    readonly storage?: BrioStorageNamespace;
    /** Seconds a change waits before it is written, so frequent changes write once (default `0.25`). */
    readonly saveDelay?: number;
}

/** Called when a state store or one of its keys changed during a frame. */
export type BrioStateListener = () => void;

/** Called with the new value of a key that changed during a frame. */
export type BrioStateFrameListener<V> = (value: V) => void;

/** Stored form of a persisted state store. */
interface StoredState {
    readonly version: number;
    readonly values: BrioStateValues;
}

/**
 * What a state store needs from its registry: a call when it has changes to deliver or to write.
 *
 * @internal
 */
export interface BrioStateStoreHost {
    changed(store: BrioStateStoreLifecycle): void;
    report(error: unknown, where: string): void;
}

/**
 * What the registry drives on every store, whatever its values: the parts of `BrioStateStore` that do not depend on
 * the value types (a `BrioStateStore<T>` is not a `BrioStateStore<BrioStateValues>`, since its listeners take `T`).
 *
 * @internal
 */
export interface BrioStateStoreLifecycle {
    readonly tier: BrioStateTier;
    deliver(): void;
    flush(): Promise<void>;
    dispose(): Promise<void>;
}

const EMPTY: readonly never[] = [];

/**
 * Named values the game publishes for its interface, read as immutable snapshots (ADR 0008). Created by
 * `game.state.define(name, options)`.
 *
 * - `set()` stores a value and does nothing when it is unchanged (`Object.is`), without allocating.
 * - `getSnapshot()` returns a frozen copy that keeps its identity until a value changes, as React's
 *   `useSyncExternalStore` requires.
 * - Listeners run at most once per frame, after `update()`, through `BrioGame`; a value that changes several times
 *   in a frame notifies once.
 * - With a `tier` other than `"memory"`, values are written `saveDelay` seconds after a change, when the page
 *   is hidden or closed, and on `flush()`. Stored values are migrated to `version`, and keys missing from them keep
 *   their defaults.
 *
 * Values are plain data: replace an array or an object instead of changing it in place, or the change is not seen.
 *
 * @example
 * ```ts
 * const hud = game.state.define("hud", { defaults: { score: 0, hp: 100 } });
 * hud.set("score", hud.get("score") + 10);
 * hud.subscribe(() => render(hud.getSnapshot()));
 * ```
 */
export class BrioStateStore<T extends BrioStateValues = BrioStateValues> {
    readonly #name: string;
    readonly #defaults: T;
    readonly #tier: BrioStateTier;
    readonly #version: number;
    readonly #migrate: BrioStateMigrations | undefined;
    readonly #storage: BrioStorageNamespace | undefined;
    readonly #saveDelayMs: number;
    readonly #host: BrioStateStoreHost;
    readonly #values: T;
    readonly #keys: readonly (keyof T & string)[];
    readonly #index = new Map<string, number>();
    /** Keys changed since the last delivery, by index. */
    readonly #changedKeys: Uint8Array;
    #anyChanged = false;
    #snapshot: Readonly<T> | undefined = undefined;
    #listeners: readonly BrioStateListener[] = EMPTY;
    readonly #keyListeners: (readonly BrioStateListener[])[];
    readonly #frameListeners: (readonly BrioStateFrameListener<unknown>[])[];
    /** Keys set before an asynchronous load finished; the loaded values do not overwrite them. */
    #touched: Set<string> | undefined = undefined;
    #dirty = false;
    #saveTimer: ReturnType<typeof setTimeout> | undefined = undefined;
    #writing: Promise<void> = Promise.resolve();
    #disposed = false;
    readonly #ready: Promise<void>;

    /** @internal Created by `BrioStateRegistry.define()`. */
    public constructor(name: string, options: BrioStateStoreOptions<T>, host: BrioStateStoreHost) {
        const defaults = options.defaults;
        if (defaults === null || typeof defaults !== "object" || Array.isArray(defaults)) {
            throw new TypeError(`BrioStateStore '${name}': defaults must be a plain object`);
        }
        const version = options.version ?? 1;
        if (!Number.isInteger(version) || version < 1) {
            throw new RangeError(`BrioStateStore '${name}': version must be an integer from 1`);
        }
        this.#name = name;
        this.#defaults = { ...defaults };
        this.#tier = options.tier ?? "memory";
        this.#version = version;
        this.#migrate = options.migrate;
        this.#storage = options.storage;
        this.#saveDelayMs = Math.max(0, options.saveDelay ?? 0.25) * 1000;
        this.#host = host;
        this.#values = { ...defaults };
        this.#keys = Object.keys(defaults) as (keyof T & string)[];
        this.#keys.forEach((key, i) => this.#index.set(key, i));
        this.#changedKeys = new Uint8Array(this.#keys.length);
        this.#keyListeners = this.#keys.map(() => EMPTY);
        this.#frameListeners = this.#keys.map(() => EMPTY);

        switch (this.#tier) {
            case "memory":
                this.#ready = Promise.resolve();
                break;
            case "session":
            case "local":
                this.#apply(this.#syncTier().get<StoredState>(this.#storageKey));
                this.#ready = Promise.resolve();
                break;
            case "db":
            case "opfs":
                this.#touched = new Set();
                this.#ready = this.#loadAsync();
                break;
            default:
                throw new RangeError(
                    `BrioStateStore '${name}': unknown tier '${String(this.#tier)}'`,
                );
        }
    }

    /** Store name, unique in its game. */
    public get name(): string {
        return this.#name;
    }

    /** Where the values persist. */
    public get tier(): BrioStateTier {
        return this.#tier;
    }

    /** Version of the value shape. */
    public get version(): number {
        return this.#version;
    }

    /** The keys of the store, from `defaults`. */
    public get keys(): readonly (keyof T & string)[] {
        return this.#keys;
    }

    /**
     * Resolves once the stored values are loaded: at once for `"memory"`, `"session"` and `"local"`, after reading
     * IndexedDB or the file for `"db"` and `"opfs"`. Until then the store holds its defaults; values set meanwhile
     * win over the loaded ones.
     */
    public get ready(): Promise<void> {
        return this.#ready;
    }

    /**
     * Reads the current value of `key`.
     *
     * @param key Store key
     * @returns The value
     */
    public get<K extends keyof T & string>(key: K): T[K] {
        return this.#values[key];
    }

    /**
     * Stores `value` under `key`. An unchanged value (`Object.is`) does nothing. The interface is notified after the
     * current `update()`, and a persisted store schedules a write.
     *
     * @param key Store key (one of the `defaults` keys)
     * @param value New value (plain data)
     * @throws Error when `key` is not a key of the store
     */
    public set<K extends keyof T & string>(key: K, value: T[K]): void {
        const i = this.#index.get(key);
        if (i === undefined) {
            throw new Error(
                `BrioStateStore '${this.#name}': unknown key '${key}' (keys come from defaults)`,
            );
        }
        if (Object.is(this.#values[key], value)) return;
        this.#values[key] = value;
        this.#touched?.add(key);
        this.#markChanged(i);
    }

    /** Restores every key to its default value (and persists that). */
    public reset(): void {
        for (const key of this.#keys) this.set(key, this.#defaults[key]);
    }

    /**
     * Returns the values as a frozen object. The same object is returned until a value changes, so comparing
     * snapshots by identity tells whether anything changed.
     *
     * @returns Immutable snapshot of the values
     */
    public getSnapshot(): Readonly<T> {
        return (this.#snapshot ??= Object.freeze({ ...this.#values }));
    }

    /**
     * Registers a listener called after each `update()` in which the store changed. It takes no argument: read
     * `getSnapshot()` or `get()`. This is the shape React's `useSyncExternalStore` expects.
     *
     * @param listener Called once per frame in which any key changed
     * @returns A function that removes the listener
     * @example
     * ```ts
     * const off = hud.subscribe(() => render(hud.getSnapshot()));
     * ```
     */
    public subscribe(listener: BrioStateListener): () => void;
    /**
     * Registers a listener called after each `update()` in which `key` changed. It takes no argument: read `get()`.
     *
     * @param key Store key
     * @param listener Called once per frame in which `key` changed
     * @returns A function that removes the listener
     * @throws Error when `key` is not a key of the store (TypeError when `listener` is not a function)
     * @example
     * ```ts
     * const off = hud.subscribe("score", () => (scoreLabel.textContent = String(hud.get("score"))));
     * ```
     */
    public subscribe(key: keyof T & string, listener: BrioStateListener): () => void;
    public subscribe(
        keyOrListener: (keyof T & string) | BrioStateListener,
        listener?: BrioStateListener,
    ): () => void {
        if (typeof keyOrListener === "function") {
            this.#listeners = [...this.#listeners, keyOrListener];
            return () => {
                this.#listeners = this.#listeners.filter((l) => l !== keyOrListener);
            };
        }
        if (typeof listener !== "function") {
            throw new TypeError(
                `BrioStateStore '${this.#name}': subscribe(key, listener) needs a listener`,
            );
        }
        return this.#addKeyListener(this.#keyListeners, keyOrListener, listener);
    }

    /**
     * Registers a listener called with the new value after each `update()` in which `key` changed, without making a
     * snapshot. Meant for values that change every frame (a draining health bar) and are written straight to a style
     * or a canvas widget instead of rendering a component each frame.
     *
     * @param key Store key
     * @param listener Called with the new value
     * @returns A function that removes the listener
     * @throws Error when `key` is not a key of the store
     * @example
     * ```ts
     * hud.subscribeFrame("hp", (hp) => (bar.style.width = `${hp}%`));
     * ```
     */
    public subscribeFrame<K extends keyof T & string>(
        key: K,
        listener: BrioStateFrameListener<T[K]>,
    ): () => void {
        return this.#addKeyListener(
            this.#frameListeners,
            key,
            listener as BrioStateFrameListener<unknown>,
        );
    }

    /**
     * Writes pending changes of a persisted store now, instead of after `saveDelay`.
     *
     * @returns Resolves when the write has completed (at once for `"memory"`)
     */
    public flush(): Promise<void> {
        if (this.#saveTimer !== undefined) {
            clearTimeout(this.#saveTimer);
            this.#saveTimer = undefined;
        }
        if (this.#dirty && this.#tier !== "memory") {
            this.#dirty = false;
            const stored: StoredState = { version: this.#version, values: { ...this.#values } };
            if (this.#tier === "session" || this.#tier === "local") {
                // Synchronous, so a flush from a pagehide handler completes before the page goes away
                try {
                    this.#check(this.#syncTier().set(this.#storageKey, stored));
                } catch (error) {
                    this.#host.report(error, `writing state store '${this.#name}'`);
                }
            } else {
                this.#writing = this.#writing
                    .then(() => this.#writeAsync(stored))
                    .catch((error) => {
                        this.#host.report(error, `writing state store '${this.#name}'`);
                    });
            }
        }
        return this.#writing;
    }

    /**
     * Calls the listeners of the keys changed since the last delivery, then the store listeners once.
     *
     * @internal Called by `BrioStateRegistry` after `update()`.
     */
    public deliver(): void {
        if (!this.#anyChanged) return;
        this.#anyChanged = false;
        const changed = this.#changedKeys;
        let any = false;
        for (let i = 0; i < changed.length; i++) {
            if (changed[i] === 0) continue;
            changed[i] = 0;
            any = true;
            const frame = this.#frameListeners[i];
            if (frame.length > 0) {
                const value = this.#values[this.#keys[i]];
                for (let j = 0; j < frame.length; j++) this.#call(frame[j], value);
            }
            const keyed = this.#keyListeners[i];
            for (let j = 0; j < keyed.length; j++) this.#call(keyed[j]);
        }
        if (!any) return;
        const listeners = this.#listeners;
        for (let j = 0; j < listeners.length; j++) this.#call(listeners[j]);
    }

    /**
     * Stops timers and drops listeners; pending changes are written first.
     *
     * @internal Called by `BrioStateRegistry`.
     */
    public dispose(): Promise<void> {
        const written = this.flush();
        this.#disposed = true;
        this.#listeners = EMPTY;
        this.#keyListeners.fill(EMPTY);
        this.#frameListeners.fill(EMPTY);
        return written;
    }

    #markChanged(i: number): void {
        this.#snapshot = undefined;
        this.#changedKeys[i] = 1;
        if (this.#tier !== "memory" && !this.#disposed) {
            this.#dirty = true;
            if (this.#saveTimer === undefined) {
                this.#saveTimer = setTimeout(() => {
                    this.#saveTimer = undefined;
                    void this.flush();
                }, this.#saveDelayMs);
            }
        }
        if (this.#anyChanged) return;
        this.#anyChanged = true;
        this.#host.changed(this);
    }

    #addKeyListener<L>(lists: (readonly L[])[], key: string, listener: L): () => void {
        const i = this.#index.get(key);
        if (i === undefined)
            throw new Error(`BrioStateStore '${this.#name}': unknown key '${key}'`);
        lists[i] = [...lists[i], listener];
        return () => {
            lists[i] = lists[i].filter((l) => l !== listener);
        };
    }

    #call(listener: (value?: unknown) => void, value?: unknown): void {
        try {
            listener(value);
        } catch (error) {
            this.#host.report(error, `a listener of state store '${this.#name}'`);
        }
    }

    get #storageKey(): string {
        return `state:${this.#name}`;
    }

    get #fileName(): string {
        return `state-${this.#name}.json`;
    }

    #syncTier() {
        const storage = this.#storage ?? BrioStorage;
        return this.#tier === "session" ? storage.session : storage.local;
    }

    async #writeAsync(stored: StoredState): Promise<void> {
        const storage = this.#storage ?? BrioStorage;
        this.#check(
            this.#tier === "db"
                ? await storage.db.set(this.#storageKey, stored)
                : await storage.opfs.write(this.#fileName, JSON.stringify(stored)),
        );
    }

    #check(result: BrioStorageWriteResult): void {
        if (!result.ok) throw new Error(`storage refused the write (${result.reason})`);
    }

    async #loadAsync(): Promise<void> {
        const storage = this.#storage ?? BrioStorage;
        try {
            let stored: unknown;
            if (this.#tier === "db") {
                stored = await storage.db.get<StoredState>(this.#storageKey);
            } else {
                const text = await storage.opfs.readText(this.#fileName);
                stored = text === undefined ? undefined : JSON.parse(text);
            }
            if (!this.#disposed) this.#apply(stored);
        } catch (error) {
            this.#host.report(error, `loading state store '${this.#name}'`);
        } finally {
            this.#touched = undefined;
        }
    }

    /** Merges stored values over the current ones, after migrating them; keys set meanwhile are kept. */
    #apply(stored: unknown): void {
        if (stored === undefined || stored === null) return;
        const loaded = this.#migrateStored(stored);
        if (loaded === undefined) return;
        for (let i = 0; i < this.#keys.length; i++) {
            const key = this.#keys[i];
            if (!Object.prototype.hasOwnProperty.call(loaded, key) || this.#touched?.has(key))
                continue;
            const value = loaded[key] as T[typeof key];
            if (Object.is(this.#values[key], value)) continue;
            this.#values[key] = value;
            this.#snapshot = undefined;
            this.#changedKeys[i] = 1;
            if (!this.#anyChanged) {
                this.#anyChanged = true;
                this.#host.changed(this);
            }
        }
    }

    #migrateStored(stored: unknown): BrioStateValues | undefined {
        const record = stored as Partial<StoredState>;
        if (
            typeof record !== "object" ||
            typeof record.version !== "number" ||
            record.values === null ||
            typeof record.values !== "object"
        ) {
            this.#host.report(
                new Error("not a stored state store"),
                `loading state store '${this.#name}'`,
            );
            return undefined;
        }
        if (record.version > this.#version) {
            this.#host.report(
                new Error(
                    `stored version ${record.version} is newer than ${this.#version}; keeping the defaults`,
                ),
                `loading state store '${this.#name}'`,
            );
            return undefined;
        }
        let values = record.values;
        for (let v = record.version; v < this.#version; v++) {
            const step = this.#migrate?.[v];
            if (step !== undefined) values = step({ ...values });
        }
        return values;
    }
}
