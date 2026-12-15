import { must } from "./fake"; /**
 * Minimal IndexedDB double for the storage tests. Requests succeed on a microtask, but a transaction only commits
 * (`complete`) when the test calls `commit()` (or at once with `autoCommit`), so tests can tell "request succeeded"
 * from "committed". `failNextCommit(error)` aborts the next commit with that error after its requests succeeded,
 * as a full disk does. Writes become visible only at commit.
 */

type Listener = (() => void) | null;

class FakeRequest<T = unknown> {
    result: T | undefined = undefined;
    error: unknown = null;
    onsuccess: Listener = null;
    onerror: Listener = null;
    onupgradeneeded: Listener = null;
    onblocked: Listener = null;
}

class FakeStore {
    constructor(
        private readonly tx: FakeTransaction,
        private readonly data: Map<string, unknown>,
    ) {}

    #request<T>(compute: () => T): FakeRequest<T> {
        const request = new FakeRequest<T>();
        this.tx.pending++;
        queueMicrotask(() => {
            request.result = compute();
            request.onsuccess?.();
            this.tx.pending--;
            this.tx.settle();
        });
        return request;
    }

    #view(): Map<string, unknown> {
        const view = new Map(this.data);
        for (const write of this.tx.writes) write(view);
        return view;
    }

    put(value: unknown, key: string): FakeRequest<string> {
        if (this.tx.mode !== "readwrite") throw new DOMException("read-only", "ReadOnlyError");
        if (this.tx.db.throwOnPut) {
            const error = this.tx.db.throwOnPut;
            this.tx.db.throwOnPut = undefined;
            throw error;
        }
        const copy = structuredClone(value);
        this.tx.writes.push((map) => map.set(key, copy));
        return this.#request(() => key);
    }

    get(key: string): FakeRequest<unknown> {
        return this.#request(() => structuredClone(this.#view().get(key)));
    }

    delete(key: string): FakeRequest<undefined> {
        this.tx.writes.push((map) => map.delete(key));
        return this.#request(() => undefined);
    }

    clear(): FakeRequest<undefined> {
        this.tx.writes.push((map) => map.clear());
        return this.#request(() => undefined);
    }

    getAllKeys(): FakeRequest<string[]> {
        return this.#request(() => [...this.#view().keys()].sort());
    }
}

class FakeTransaction {
    oncomplete: Listener = null;
    onabort: Listener = null;
    error: unknown = null;
    pending = 0;
    readonly writes: ((map: Map<string, unknown>) => void)[] = [];
    #done = false;
    #queued = false;

    constructor(
        readonly db: FakeDatabase,
        readonly mode: "readonly" | "readwrite",
        private readonly data: Map<string, unknown>,
    ) {
        // A transaction with no request still finishes
        queueMicrotask(() => this.settle());
    }

    objectStore(): FakeStore {
        return new FakeStore(this, this.data);
    }

    settle(): void {
        if (this.#done || this.pending > 0 || this.#queued) return;
        this.#queued = true;
        this.db.factory.queueCommit(() => this.#commit());
    }

    #commit(): void {
        if (this.#done) return;
        this.#done = true;
        const failure = this.db.factory.takeCommitFailure(this.mode);
        if (failure) {
            this.error = failure;
            this.onabort?.();
            return;
        }
        for (const write of this.writes) write(this.data);
        this.oncomplete?.();
    }

    abort(): void {
        if (this.#done) throw new DOMException("finished", "InvalidStateError");
        this.#done = true;
        this.error = new DOMException("aborted", "AbortError");
        this.onabort?.();
    }
}

export class FakeDatabase {
    onversionchange: Listener = null;
    onclose: Listener = null;
    closed = false;
    throwOnPut: unknown = undefined;
    readonly objectStoreNames = { contains: (name: string) => this.stores.has(name) };

    constructor(
        readonly factory: FakeIndexedDB,
        readonly name: string,
        readonly version: number,
        readonly stores: Map<string, Map<string, unknown>>,
    ) {}

    createObjectStore(name: string): void {
        this.stores.set(name, new Map());
    }

    transaction(store: string, mode: "readonly" | "readwrite" = "readonly"): FakeTransaction {
        if (this.closed)
            throw new DOMException("The database connection is closing.", "InvalidStateError");
        return new FakeTransaction(this, mode, must(this.stores.get(store)));
    }

    close(): void {
        this.closed = true;
    }
}

export class FakeIndexedDB {
    /** Committed data of every database, by name then store. */
    readonly databases = new Map<string, Map<string, Map<string, unknown>>>();
    readonly connections: FakeDatabase[] = [];
    autoCommit = true;
    readonly #commits: (() => void)[] = [];
    #failure: unknown = undefined;

    open(name: string, version = 1): FakeRequest<FakeDatabase> {
        const request = new FakeRequest<FakeDatabase>();
        queueMicrotask(() => {
            const isNew = !this.databases.has(name);
            const stores = this.databases.get(name) ?? new Map<string, Map<string, unknown>>();
            this.databases.set(name, stores);
            const db = new FakeDatabase(this, name, version, stores);
            request.result = db;
            if (isNew) request.onupgradeneeded?.();
            this.connections.push(db);
            request.onsuccess?.();
        });
        return request;
    }

    /** Runs the commits waiting while `autoCommit` is off. */
    commit(): void {
        const commits = this.#commits.splice(0);
        for (const run of commits) run();
    }

    /** Number of transactions whose requests all succeeded and that wait to commit. */
    get waitingCommits(): number {
        return this.#commits.length;
    }

    /** Aborts the next read-write commit with `error`, as a full disk does. */
    failNextCommit(error: unknown): void {
        this.#failure = error;
    }

    /** Fires `versionchange` on every open connection, as another tab upgrading the database does. */
    upgradeElsewhere(): void {
        for (const db of this.connections) if (!db.closed) db.onversionchange?.();
    }

    /** @internal */
    queueCommit(run: () => void): void {
        if (this.autoCommit) setTimeout(run, 0);
        else this.#commits.push(run);
    }

    /** @internal */
    takeCommitFailure(mode: string): unknown {
        if (mode !== "readwrite" || this.#failure === undefined) return undefined;
        const failure = this.#failure;
        this.#failure = undefined;
        return failure;
    }
}
