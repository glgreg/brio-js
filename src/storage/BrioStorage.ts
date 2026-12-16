import { BrioFileStorage } from "./BrioFileStorage";
import { BrioOPFSStorage, DEFAULT_OPFS_FOLDER } from "./BrioOPFSStorage";
import {
    type BrioStorageQuotaPolicy,
    type BrioStorageWriteResult,
    WRITE_OK,
    getQuotaPolicy,
    handleWriteError,
    setQuotaPolicy,
} from "./BrioStorageErrors";

/** Database name of `BrioStorage.db`; namespaces append `"@" + name`. */
const DEFAULT_DB_NAME = "brio_game_db";

/**
 * Synchronous key-value storage adapter interface used by `BrioStorage.state`, `BrioStorage.session`, and `BrioStorage.local`.
 */
export interface SyncStorageAdapter {
    /**
     * Retrieves a typed value by `key`, or `undefined` if not present.
     *
     * @param key Storage key
     * @returns Stored value or `undefined`
     */
    get<T = unknown>(key: string): T | undefined;

    /**
     * Stores `value` under `key`. Storing `undefined` deletes the key, as on every tier, so `has(key)` is `false`
     * afterwards and `get(key)` returns `undefined`.
     *
     * @param key Storage key
     * @param value Value to store
     * @returns `{ ok: true }`, or `{ ok: false, reason: "quota" }` when the storage is full (see
     * `BrioStorage.quotaPolicy`)
     */
    set<T = unknown>(key: string, value: T): BrioStorageWriteResult;

    /**
     * Checks whether `key` exists in this storage tier.
     *
     * @param key Storage key
     * @returns `true` if present
     */
    has(key: string): boolean;

    /**
     * Removes `key` from this storage tier.
     *
     * @param key Storage key
     */
    delete(key: string): void;

    /**
     * Lists the keys of this storage tier (for `session` and `local`, the keys written through the adapter, without
     * their prefix).
     *
     * @returns The keys
     */
    keys(): string[];

    /**
     * Clears all keys owned by this storage tier. For `session` and `local` this removes only the keys
     * written through the adapter (with its prefix), never other entries of the origin or other namespaces.
     */
    clear(): void;
}

/**
 * Asynchronous database storage adapter backed by `IndexedDB` (with automatic in-memory fallback
 * in headless or restricted environments). Supports storing both structured values and raw binary
 * `Uint8Array` ECS snapshots without Base64 overhead.
 *
 * Writes resolve once their transaction has committed (`complete`), not when the request succeeds, so a resolved
 * `set` has reached the disk. Writes that hit the quota follow `BrioStorage.quotaPolicy`. Another tab upgrading the
 * database (`versionchange`) closes this connection; the next operation reopens it.
 *
 * The fallback does not persist across reloads; `isPersistent()` / `persistent` report which backend is in use.
 */
export class AsyncDatabaseStorage {
    readonly #dbName: string;
    readonly #storeName: string;
    readonly #fallbackMap = new Map<string, unknown>();
    #dbPromise?: Promise<IDBDatabase | null>;

    /**
     * Creates an adapter over one IndexedDB database. Prefer `BrioStorage.db` or `BrioStorage.namespace(name).db`.
     *
     * @param dbName IndexedDB database name (defaults to `"brio_game_db"`)
     * @param storeName Object store name (defaults to `"brio_kv_store"`)
     */
    constructor(dbName: string = DEFAULT_DB_NAME, storeName: string = "brio_kv_store") {
        this.#dbName = dbName;
        this.#storeName = storeName;
    }

    /** IndexedDB database name. */
    public get databaseName(): string {
        return this.#dbName;
    }

    /**
     * Whether data written through this adapter survives a page reload: `true` once IndexedDB opened,
     * `false` once the adapter fell back to its in-memory `Map` (IndexedDB missing, blocked or failing to
     * open), and `undefined` before the first operation resolved the backend. Use `isPersistent()` to
     * resolve it on demand.
     *
     * @example
     * ```ts
     * if (!(await BrioStorage.db.isPersistent())) showWarning("Progress will not be saved.");
     * ```
     */
    public get persistent(): boolean | undefined {
        return this.#persistent;
    }

    #persistent: boolean | undefined = undefined;

    /**
     * Resolves the storage backend (opening IndexedDB if needed) and reports whether it persists data.
     * The fallback to memory is kept so games still run in private modes and headless tests, but it is
     * observable here instead of silent.
     *
     * @returns `true` when backed by IndexedDB, `false` when backed by the in-memory fallback
     * @example
     * ```ts
     * const persistent = await BrioStorage.db.isPersistent();
     * ```
     */
    public async isPersistent(): Promise<boolean> {
        return (await this.#getDB()) !== null;
    }

    async #getDB(): Promise<IDBDatabase | null> {
        if (typeof indexedDB === "undefined") {
            this.#persistent = false;
            return null;
        }
        if (!this.#dbPromise) {
            const opening = new Promise<IDBDatabase | null>((resolve) => {
                try {
                    const request = indexedDB.open(this.#dbName, 1);
                    request.onupgradeneeded = () => {
                        const db = request.result;
                        if (!db.objectStoreNames.contains(this.#storeName)) {
                            db.createObjectStore(this.#storeName);
                        }
                    };
                    request.onsuccess = () => {
                        const db = request.result;
                        // Another tab wants to upgrade or delete the database: let it, and reopen on next use
                        db.onversionchange = () => this.#forget(db);
                        // The browser closed the connection (storage cleared, disk error): reopen on next use
                        db.onclose = () => this.#forget(db);
                        resolve(db);
                    };
                    // `blocked` only delays `success`: another connection still holds an older version open and
                    // receives `versionchange`; ours closes on it, so engine tabs never block each other
                    request.onerror = () => resolve(null);
                } catch {
                    resolve(null);
                }
            });
            this.#dbPromise = opening.then((db) => {
                // Keep the fallback map once chosen, so data written to it stays readable in this session
                this.#persistent = this.#persistent === false ? false : db !== null;
                return this.#persistent ? db : null;
            });
        }
        return this.#dbPromise;
    }

    /** Drops a connection that was closed or asked to close, so the next operation reopens the database. */
    #forget(db: IDBDatabase): void {
        db.onversionchange = null;
        db.onclose = null;
        db.close();
        this.#dbPromise = undefined;
    }

    /**
     * Runs `operation` in one transaction and resolves with the result of its last request once the transaction
     * commits; rejects with the transaction's error when it aborts (a full disk aborts at commit with
     * `QuotaExceededError`, after every request succeeded).
     */
    async #transact<R>(
        db: IDBDatabase,
        mode: IDBTransactionMode,
        operation: (store: IDBObjectStore) => IDBRequest<R> | undefined,
    ): Promise<R> {
        return new Promise<R>((resolve, reject) => {
            let tx: IDBTransaction;
            try {
                tx = db.transaction(this.#storeName, mode);
            } catch (error) {
                // The connection is closing (versionchange): forget it so the caller's retry reopens
                this.#forget(db);
                reject(error);
                return;
            }
            let result: R | undefined;
            tx.oncomplete = () => resolve(result as R);
            tx.onabort = () =>
                reject(tx.error ?? new DOMException("Transaction aborted", "AbortError"));
            try {
                const request = operation(tx.objectStore(this.#storeName));
                if (request) {
                    request.onsuccess = () => {
                        result = request.result;
                    };
                }
            } catch (error) {
                // Some engines throw synchronously (a value that cannot be cloned, a quota check at `put`)
                tx.onabort = null;
                tx.oncomplete = null;
                try {
                    tx.abort();
                } catch {
                    // Already finished
                }
                reject(error);
            }
        });
    }

    /** Runs a transaction, reopening the database once if the connection was closed in between. */
    async #run<R>(
        mode: IDBTransactionMode,
        operation: (store: IDBObjectStore) => IDBRequest<R> | undefined,
    ): Promise<R> {
        const db = await this.#getDB();
        if (!db) throw new Error("BrioStorage: IndexedDB is not available.");
        try {
            return await this.#transact(db, mode, operation);
        } catch (error) {
            if ((error as { name?: string })?.name !== "InvalidStateError") throw error;
            const reopened = await this.#getDB();
            if (!reopened) throw error;
            return this.#transact(reopened, mode, operation);
        }
    }

    /**
     * Stores any structured or binary value (`Uint8Array`, `ArrayBuffer`, or object) under `key`, and resolves once
     * the write has committed.
     *
     * @param key Unique key
     * @param value Structured or binary value to persist
     * @returns `{ ok: true }`, or `{ ok: false, reason: "quota" }` when the storage is full (see
     * `BrioStorage.quotaPolicy`)
     * @example
     * ```ts
     * await BrioStorage.db.set("player_profile", { level: 5, coins: 120 });
     * ```
     */
    public async set<T = unknown>(key: string, value: T): Promise<BrioStorageWriteResult> {
        if (value === undefined) {
            await this.delete(key);
            return WRITE_OK;
        }
        const db = await this.#getDB();
        if (!db) {
            this.#fallbackMap.set(key, copyBinary(value));
            return WRITE_OK;
        }
        try {
            await this.#run("readwrite", (store) => store.put(value, key));
            return WRITE_OK;
        } catch (error) {
            return handleWriteError("db", key, error);
        }
    }

    /**
     * Stores several values in one transaction: all of them commit, or none does.
     *
     * @param entries Key-value pairs (an object, a `Map` or an iterable of pairs)
     * @returns `{ ok: true }`, or `{ ok: false, reason: "quota" }` when the storage is full
     * @example
     * ```ts
     * await BrioStorage.db.setMany({ "slot_1/meta": meta, "slot_1/world": bytes });
     * ```
     */
    public async setMany(
        entries: Record<string, unknown> | Iterable<readonly [string, unknown]>,
    ): Promise<BrioStorageWriteResult> {
        const pairs = toPairs(entries);
        const db = await this.#getDB();
        if (!db) {
            for (const [key, value] of pairs) this.#fallbackMap.set(key, copyBinary(value));
            return WRITE_OK;
        }
        try {
            await this.#run("readwrite", (store) => {
                for (const [key, value] of pairs) store.put(value, key);
                return undefined;
            });
            return WRITE_OK;
        } catch (error) {
            return handleWriteError("db", pairs.length > 0 ? pairs[0][0] : "", error);
        }
    }

    /**
     * Retrieves a previously stored value by `key`, or `undefined` if not found.
     *
     * @param key Unique key
     * @returns Promise resolving to the stored value or `undefined`
     * @example
     * ```ts
     * const profile = await BrioStorage.db.get<{ level: number }>("player_profile");
     * ```
     */
    public async get<T = unknown>(key: string): Promise<T | undefined> {
        const db = await this.#getDB();
        if (!db) return copyBinary(this.#fallbackMap.get(key)) as T | undefined;
        return this.#run("readonly", (store) => store.get(key) as IDBRequest<T | undefined>);
    }

    /**
     * Retrieves several values in one transaction, in the order of `keys` (`undefined` for missing keys).
     *
     * @param keys Keys to read
     * @returns The values
     * @example
     * ```ts
     * const [meta, world] = await BrioStorage.db.getMany(["slot_1/meta", "slot_1/world"]);
     * ```
     */
    public async getMany<T = unknown>(keys: readonly string[]): Promise<(T | undefined)[]> {
        const db = await this.#getDB();
        if (!db) return keys.map((key) => copyBinary(this.#fallbackMap.get(key)) as T | undefined);
        const values: (T | undefined)[] = new Array(keys.length);
        await this.#run("readonly", (store) => {
            keys.forEach((key, i) => {
                const request = store.get(key);
                request.onsuccess = () => {
                    values[i] = request.result as T | undefined;
                };
            });
            return undefined;
        });
        return values;
    }

    /**
     * Lists the stored keys.
     *
     * @returns Every key of the store
     * @example
     * ```ts
     * const slots = (await BrioStorage.db.keys()).filter((key) => key.startsWith("slot_"));
     * ```
     */
    public async keys(): Promise<string[]> {
        const db = await this.#getDB();
        if (!db) return [...this.#fallbackMap.keys()];
        const keys = await this.#run("readonly", (store) => store.getAllKeys());
        return keys.filter((key): key is string => typeof key === "string");
    }

    /**
     * Persists a raw binary ECS snapshot (`Uint8Array`) directly under `key`.
     *
     * @param key Checkpoint identifier
     * @param snapshot Binary `Uint8Array` produced by `BrioSerializer.captureSnapshot`
     * @returns The write result (see `set`)
     * @example
     * ```ts
     * await BrioStorage.db.saveSnapshot("slot_1", BrioSerializer.captureSnapshot(world));
     * ```
     */
    public async saveSnapshot(key: string, snapshot: Uint8Array): Promise<BrioStorageWriteResult> {
        return this.set(key, new Uint8Array(snapshot));
    }

    /**
     * Loads a raw binary ECS snapshot (`Uint8Array`) by `key`.
     *
     * @param key Checkpoint identifier
     * @returns Promise resolving to the `Uint8Array` snapshot or `undefined`
     * @example
     * ```ts
     * const snap = await BrioStorage.db.loadSnapshot("slot_1");
     * if (snap) BrioSerializer.restoreSnapshot(world, snap);
     * ```
     */
    public async loadSnapshot(key: string): Promise<Uint8Array | undefined> {
        return this.get<Uint8Array>(key);
    }

    /**
     * Deletes a key from the database (resolves once committed).
     *
     * @param key Key to remove
     */
    public async delete(key: string): Promise<void> {
        const db = await this.#getDB();
        if (!db) {
            this.#fallbackMap.delete(key);
            return;
        }
        await this.#run("readwrite", (store) => store.delete(key));
    }

    /**
     * Clears all entries in the database store (resolves once committed).
     */
    public async clear(): Promise<void> {
        const db = await this.#getDB();
        if (!db) {
            this.#fallbackMap.clear();
            return;
        }
        await this.#run("readwrite", (store) => store.clear());
    }

    /**
     * Copies every entry of `source` that this database does not have yet, in one transaction: the migration path
     * from the shared default database to a namespace. Existing keys are kept.
     *
     * @param source Database to copy from (typically `BrioStorage.db`)
     * @param options `removeFromSource` deletes the copied keys from `source` after the copy committed
     * @returns Keys copied
     * @example
     * ```ts
     * const storage = BrioStorage.namespace("star_catcher");
     * await storage.db.migrateFrom(BrioStorage.db, { removeFromSource: true });
     * ```
     */
    public async migrateFrom(
        source: AsyncDatabaseStorage,
        options: { removeFromSource?: boolean } = {},
    ): Promise<string[]> {
        if (source === this) return [];
        const [sourceKeys, ownKeys] = await Promise.all([source.keys(), this.keys()]);
        const own = new Set(ownKeys);
        const missing = sourceKeys.filter((key) => !own.has(key));
        if (missing.length === 0) return [];
        const values = await source.getMany(missing);
        const result = await this.setMany(missing.map((key, i) => [key, values[i]] as const));
        if (!result.ok) return [];
        if (options.removeFromSource) {
            for (const key of missing) await source.delete(key);
        }
        return missing;
    }
}

/** Copies `Uint8Array` values, so the fallback map never shares a buffer with the caller. */
function copyBinary<T>(value: T): T {
    return (value instanceof Uint8Array ? new Uint8Array(value) : value) as T;
}

function toPairs(
    entries: Record<string, unknown> | Iterable<readonly [string, unknown]>,
): (readonly [string, unknown])[] {
    if (typeof (entries as Iterable<unknown>)[Symbol.iterator] === "function") {
        return [...(entries as Iterable<readonly [string, unknown]>)];
    }
    return Object.entries(entries as Record<string, unknown>);
}

/**
 * Prefix prepended to every key that `BrioStorage.session` and `BrioStorage.local` write into Web Storage.
 * It scopes `clear()` to the engine's own entries, so other data stored by the page under the same origin
 * survives a reset.
 */
export const BRIO_WEB_STORAGE_PREFIX = "brio:";

function createWebStorageAdapter(
    tier: "session" | "local",
    getWebStorage: () => Storage | undefined,
    prefix: string,
): SyncStorageAdapter {
    const fallback = new Map<string, string>();
    // Only the default namespace reads values written before keys were prefixed
    const legacy = prefix === BRIO_WEB_STORAGE_PREFIX;

    const resolveStorage = (): Storage | undefined => {
        try {
            return getWebStorage();
        } catch {
            return undefined;
        }
    };

    // Values written before keys were namespaced are stored unprefixed: `get` / `has` still read them,
    // `set` migrates them under the prefix and `delete` removes both forms.
    const readRaw = (storage: Storage, key: string): string | null =>
        storage.getItem(prefix + key) ?? (legacy ? storage.getItem(key) : null);

    const ownedKeys = (storage: Storage): string[] => {
        const owned: string[] = [];
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (key !== null && key.startsWith(prefix)) owned.push(key);
        }
        return owned;
    };

    const adapter: SyncStorageAdapter = {
        get<T = unknown>(key: string): T | undefined {
            const storage = resolveStorage();
            const raw = storage ? readRaw(storage, key) : (fallback.get(key) ?? null);
            if (raw === null) return undefined;
            let value: unknown;
            try {
                value = JSON.parse(raw);
            } catch {
                // A value written by other code, not as JSON: handed back as the stored string
                value = raw;
            }
            // `T` is the type the caller stored under this key, as with the other tiers
            return value as T;
        },
        set<T = unknown>(key: string, value: T): BrioStorageWriteResult {
            // JSON has no undefined: it would be stored as the text "undefined"
            if (value === undefined) {
                adapter.delete(key);
                return WRITE_OK;
            }
            const serialized = JSON.stringify(value);
            const storage = resolveStorage();
            if (!storage) {
                fallback.set(key, serialized);
                return WRITE_OK;
            }
            try {
                storage.setItem(prefix + key, serialized);
            } catch (error) {
                return handleWriteError(tier, key, error);
            }
            if (legacy) storage.removeItem(key);
            return WRITE_OK;
        },
        has(key: string): boolean {
            const storage = resolveStorage();
            return storage ? readRaw(storage, key) !== null : fallback.has(key);
        },
        delete(key: string): void {
            const storage = resolveStorage();
            if (storage) {
                storage.removeItem(prefix + key);
                if (legacy) storage.removeItem(key);
            } else {
                fallback.delete(key);
            }
        },
        keys(): string[] {
            const storage = resolveStorage();
            if (!storage) return [...fallback.keys()];
            return ownedKeys(storage).map((key) => key.slice(prefix.length));
        },
        clear(): void {
            const storage = resolveStorage();
            if (storage) {
                // Collect first: removing while iterating shifts the indices of `Storage.key`.
                for (const key of ownedKeys(storage)) storage.removeItem(key);
            } else {
                fallback.clear();
            }
        },
    };
    return adapter;
}

/** Allowed characters of a namespace name. */
const NAMESPACE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * The storage tiers of one game, isolated from other games of the same origin: Web Storage keys under
 * `"brio@" + name + ":"`, the IndexedDB database `"brio_game_db@" + name`, and the OPFS folder `"brio@" + name`.
 * Created by `BrioStorage.namespace(name)`.
 *
 * @example
 * ```ts
 * const storage = BrioStorage.namespace("star_catcher");
 * storage.local.set("volume", 0.8);
 * await storage.db.set("slot_1", save);
 * ```
 */
export interface BrioStorageNamespace {
    /** Namespace name. */
    readonly name: string;
    /** `sessionStorage` tier of the namespace. */
    readonly session: SyncStorageAdapter;
    /** `localStorage` tier of the namespace. */
    readonly local: SyncStorageAdapter;
    /** IndexedDB tier of the namespace. */
    readonly db: AsyncDatabaseStorage;
    /** Origin private file system tier of the namespace (falls back to its `db`). */
    readonly opfs: BrioOPFSStorage;
}

const namespaces = new Map<string, BrioStorageNamespace>();

const memoryStateMap = new Map<string, unknown>();

function getSessionStorage(): Storage | undefined {
    return typeof window !== "undefined" ? window.sessionStorage : undefined;
}

function getLocalStorage(): Storage | undefined {
    return typeof window !== "undefined" ? window.localStorage : undefined;
}

function getStorageManager(): StorageManager | undefined {
    return typeof navigator !== "undefined" ? navigator.storage : undefined;
}

/**
 * Multi-platform persistence and state management subsystem for BrioJS.
 * Provides these storage tiers:
 * - `BrioStorage.state`: Fast in-memory runtime state (`Map`)
 * - `BrioStorage.session`: Tab-scoped `sessionStorage` with JSON serialization
 * - `BrioStorage.local`: Persistent `localStorage` with JSON serialization (about 5 MiB per origin in practice)
 * - `BrioStorage.db`: Asynchronous `IndexedDB` store supporting binary `BrioSerializer` snapshots
 * - `BrioStorage.opfs`: Binary files in the origin private file system, falling back to `db`
 * - `BrioStorage.file`: Export to and import from user-visible files
 *
 * `BrioStorage.namespace(name)` gives a game its own `session`, `local`, `db` and `opfs`, isolated from other games
 * of the origin. Writes that hit the quota follow `BrioStorage.quotaPolicy`.
 *
 * @example
 * ```ts
 * BrioStorage.state.set("score", 1500);
 * BrioStorage.local.set("highScore", 9999);
 * await BrioStorage.db.saveSnapshot("autosave", BrioSerializer.captureSnapshot(world));
 * ```
 */
export class BrioStorage {
    /**
     * In-memory runtime state storage cleared when the page or process reloads.
     */
    public static readonly state: SyncStorageAdapter = {
        get<T = unknown>(key: string): T | undefined {
            return memoryStateMap.get(key) as T | undefined;
        },
        set<T = unknown>(key: string, value: T): BrioStorageWriteResult {
            if (value === undefined) memoryStateMap.delete(key);
            else memoryStateMap.set(key, value);
            return WRITE_OK;
        },
        has(key: string): boolean {
            return memoryStateMap.has(key);
        },
        delete(key: string): void {
            memoryStateMap.delete(key);
        },
        keys(): string[] {
            return [...memoryStateMap.keys()];
        },
        clear(): void {
            memoryStateMap.clear();
        },
    };

    /**
     * Prefix of every key that `session` and `local` write into Web Storage (`"brio:"`); `clear()` removes
     * only keys with this prefix.
     */
    public static readonly webStoragePrefix: string = BRIO_WEB_STORAGE_PREFIX;

    /**
     * Session-scoped storage backed by `window.sessionStorage` (with automatic in-memory fallback).
     * Keys are stored as `"brio:" + key`; `clear()` removes only those keys.
     */
    public static readonly session: SyncStorageAdapter = createWebStorageAdapter(
        "session",
        getSessionStorage,
        BRIO_WEB_STORAGE_PREFIX,
    );

    /**
     * Persistent key-value storage backed by `window.localStorage` (with automatic in-memory fallback).
     * Keys are stored as `"brio:" + key`; `clear()` removes only those keys.
     */
    public static readonly local: SyncStorageAdapter = createWebStorageAdapter(
        "local",
        getLocalStorage,
        BRIO_WEB_STORAGE_PREFIX,
    );

    /**
     * Asynchronous `IndexedDB` storage supporting structured objects and raw binary `Uint8Array` ECS snapshots.
     */
    public static readonly db: AsyncDatabaseStorage = new AsyncDatabaseStorage();

    /**
     * Binary files in the origin private file system (OPFS), falling back to `db` where OPFS cannot write
     * (older Safari, headless runs). For large data such as replays and level files.
     */
    public static readonly opfs: BrioOPFSStorage = new BrioOPFSStorage(
        DEFAULT_OPFS_FOLDER,
        BrioStorage.db,
    );

    /** File export (save dialog or download) and import (file picker) for user-visible save files. */
    public static readonly file: BrioFileStorage = new BrioFileStorage();

    /**
     * What writes do when the storage is full: `"report"` (default) returns `{ ok: false, reason: "quota" }`;
     * `"throw"` throws a `BrioStorageQuotaError` (async writes reject with it). Other errors always throw.
     */
    public static get quotaPolicy(): BrioStorageQuotaPolicy {
        return getQuotaPolicy();
    }
    public static set quotaPolicy(policy: BrioStorageQuotaPolicy) {
        setQuotaPolicy(policy);
    }

    /**
     * The storage tiers of one game, isolated from other games on the same origin (the default tiers are shared
     * by every BrioJS game of the origin). Returns the same object for the same name. Move existing data with
     * `namespace(name).db.migrateFrom(BrioStorage.db)`.
     *
     * @param name Namespace name: 1 to 64 letters, digits, `_`, `.` or `-`
     * @returns The namespace's tiers
     * @throws TypeError when `name` is not valid
     * @example
     * ```ts
     * const storage = BrioStorage.namespace("star_catcher");
     * storage.local.set("best", 120);
     * ```
     */
    public static namespace(name: string): BrioStorageNamespace {
        if (typeof name !== "string" || !NAMESPACE_PATTERN.test(name)) {
            throw new TypeError(
                `BrioStorage.namespace: "${String(name)}" must be 1 to 64 letters, digits, "_", "." or "-"`,
            );
        }
        let namespace = namespaces.get(name);
        if (!namespace) {
            const prefix = `brio@${name}:`;
            const db = new AsyncDatabaseStorage(`${DEFAULT_DB_NAME}@${name}`);
            namespace = Object.freeze({
                name,
                session: createWebStorageAdapter("session", getSessionStorage, prefix),
                local: createWebStorageAdapter("local", getLocalStorage, prefix),
                db,
                opfs: new BrioOPFSStorage(`${DEFAULT_OPFS_FOLDER}@${name}`, db),
            });
            namespaces.set(name, namespace);
        }
        return namespace;
    }

    /**
     * Asks the browser to keep this origin's storage under storage pressure instead of evicting it
     * (`navigator.storage.persist()`). Browsers may grant it silently, prompt, or refuse.
     *
     * @returns `true` when storage is (now) persistent, `false` when refused or unsupported
     * @example
     * ```ts
     * button.onclick = async () => (persisted = await BrioStorage.requestPersistence());
     * ```
     */
    public static async requestPersistence(): Promise<boolean> {
        const manager = getStorageManager();
        if (!manager || typeof manager.persist !== "function") return false;
        try {
            return await manager.persist();
        } catch {
            return false;
        }
    }

    /**
     * Usage and quota of this origin's storage in bytes (`navigator.storage.estimate()`), or `undefined` where
     * the browser does not report them. Both are estimates; Web Storage has its own limit of about 5 MiB per
     * origin that this does not cover.
     *
     * @returns `{ usage, quota }` or `undefined`
     * @example
     * ```ts
     * const space = await BrioStorage.estimate();
     * if (space && space.quota - space.usage < replaySize) dropOldReplays();
     * ```
     */
    public static async estimate(): Promise<
        | {
              /** Bytes used by this origin. */
              usage: number;
              /** Bytes this origin may use. */
              quota: number;
          }
        | undefined
    > {
        const manager = getStorageManager();
        if (!manager || typeof manager.estimate !== "function") return undefined;
        try {
            const { usage, quota } = await manager.estimate();
            return { usage: usage ?? 0, quota: quota ?? 0 };
        } catch {
            return undefined;
        }
    }
}
