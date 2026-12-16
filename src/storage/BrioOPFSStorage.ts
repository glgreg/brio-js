import type { AsyncDatabaseStorage } from "./BrioStorage";
import { type BrioStorageWriteResult, WRITE_OK, handleWriteError } from "./BrioStorageErrors";

/** OPFS folder of `BrioStorage.opfs`; namespaces append `"@" + name`. */
export const DEFAULT_OPFS_FOLDER = "brio";

/** Key prefix of files kept in the fallback database. */
const FALLBACK_PREFIX = "opfs:";

/** Data `BrioOPFSStorage.write()` accepts. Strings are written as UTF-8. */
export type BrioFileData = Uint8Array | ArrayBuffer | Blob | string;

/** Where `BrioOPFSStorage` keeps its files. */
export type BrioOPFSBackend = "opfs" | "db";

/** The parts of the File System API the adapter uses (not every TypeScript DOM library declares them all). */
interface DirectoryHandle {
    getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>;
    removeEntry(name: string): Promise<void>;
    keys(): AsyncIterableIterator<string>;
    getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandle>;
}

interface FileHandle {
    readonly kind: "file";
    getFile(): Promise<File>;
    createWritable(): Promise<{
        write(data: BufferSource | Blob | string): Promise<void>;
        close(): Promise<void>;
        abort(): Promise<void>;
    }>;
}

/**
 * Binary files in the origin private file system (OPFS): fast, quota-managed storage for large data such as
 * replays, level files and save blobs, invisible to the user. Where OPFS cannot write from the page (no
 * `navigator.storage.getDirectory`, no `createWritable`, or a refused folder), files go to an IndexedDB adapter
 * instead; `backend` reports which one is in use.
 *
 * A write goes through `createWritable()`, which writes into a temporary swap file and replaces the file only when
 * the stream closes, so a crash mid-write leaves the previous version intact.
 *
 * @example
 * ```ts
 * await BrioStorage.opfs.write("replay-12.bin", bytes);
 * const replay = await BrioStorage.opfs.read("replay-12.bin");
 * ```
 */
export class BrioOPFSStorage {
    readonly #folder: string;
    readonly #fallback: AsyncDatabaseStorage;
    #directory?: Promise<DirectoryHandle | null>;
    #backend: BrioOPFSBackend | undefined = undefined;

    /** @internal Use `BrioStorage.opfs` or `BrioStorage.namespace(name).opfs`. */
    constructor(folder: string, fallback: AsyncDatabaseStorage) {
        this.#folder = folder;
        this.#fallback = fallback;
    }

    /** OPFS folder that holds the files. */
    public get folder(): string {
        return this.#folder;
    }

    /** `"opfs"` or `"db"` once the first operation resolved the backend, `undefined` before. */
    public get backend(): BrioOPFSBackend | undefined {
        return this.#backend;
    }

    /**
     * Resolves the backend: `"opfs"` when the origin private file system can write here, `"db"` otherwise.
     *
     * @returns The backend in use
     * @example
     * ```ts
     * if ((await BrioStorage.opfs.resolveBackend()) === "db") console.info("OPFS unavailable, using IndexedDB");
     * ```
     */
    public async resolveBackend(): Promise<BrioOPFSBackend> {
        return (await this.#getDirectory()) ? "opfs" : "db";
    }

    /**
     * Writes a file, replacing any previous content once the write completed.
     *
     * @param name File name (no `/` or `\`)
     * @param data Bytes, a `Blob`, or a string written as UTF-8
     * @returns `{ ok: true }`, or `{ ok: false, reason: "quota" }` when the storage is full (see
     * `BrioStorage.quotaPolicy`)
     * @example
     * ```ts
     * await BrioStorage.opfs.write("level-3.json", JSON.stringify(level));
     * ```
     */
    public async write(name: string, data: BrioFileData): Promise<BrioStorageWriteResult> {
        checkName(name);
        const directory = await this.#getDirectory();
        if (!directory) return this.#fallback.set(FALLBACK_PREFIX + name, await toBytes(data));
        let writable: Awaited<ReturnType<FileHandle["createWritable"]>> | undefined;
        try {
            const handle = await directory.getFileHandle(name, { create: true });
            writable = await handle.createWritable();
            await writable.write(data instanceof Uint8Array ? copyToArrayBuffer(data) : data);
            await writable.close();
            return WRITE_OK;
        } catch (error) {
            // Discards the swap file; the previous version of the file stays as it was
            await writable?.abort().catch(() => undefined);
            return handleWriteError("opfs", name, error);
        }
    }

    /**
     * Reads a file.
     *
     * @param name File name
     * @returns Its bytes, or `undefined` when it does not exist
     * @example
     * ```ts
     * const bytes = await BrioStorage.opfs.read("replay-12.bin");
     * ```
     */
    public async read(name: string): Promise<Uint8Array | undefined> {
        checkName(name);
        const directory = await this.#getDirectory();
        if (!directory) return this.#fallback.get<Uint8Array>(FALLBACK_PREFIX + name);
        try {
            const file = await (await directory.getFileHandle(name)).getFile();
            return new Uint8Array(await file.arrayBuffer());
        } catch (error) {
            if (isNotFound(error)) return undefined;
            throw error;
        }
    }

    /**
     * Reads a file as UTF-8 text.
     *
     * @param name File name
     * @returns Its text, or `undefined` when it does not exist
     * @example
     * ```ts
     * const level = JSON.parse((await BrioStorage.opfs.readText("level-3.json")) ?? "{}");
     * ```
     */
    public async readText(name: string): Promise<string | undefined> {
        const bytes = await this.read(name);
        return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
    }

    /**
     * Deletes a file. Does nothing when it does not exist.
     *
     * @param name File name
     */
    public async delete(name: string): Promise<void> {
        checkName(name);
        const directory = await this.#getDirectory();
        if (!directory) {
            await this.#fallback.delete(FALLBACK_PREFIX + name);
            return;
        }
        try {
            await directory.removeEntry(name);
        } catch (error) {
            if (!isNotFound(error)) throw error;
        }
    }

    /**
     * Lists the files of the folder.
     *
     * @returns File names, sorted
     * @example
     * ```ts
     * const replays = (await BrioStorage.opfs.list()).filter((name) => name.startsWith("replay-"));
     * ```
     */
    public async list(): Promise<string[]> {
        const directory = await this.#getDirectory();
        const names: string[] = [];
        if (!directory) {
            for (const key of await this.#fallback.keys()) {
                if (key.startsWith(FALLBACK_PREFIX)) names.push(key.slice(FALLBACK_PREFIX.length));
            }
        } else {
            for await (const name of directory.keys()) names.push(name);
        }
        return names.sort();
    }

    #getDirectory(): Promise<DirectoryHandle | null> {
        if (!this.#directory) {
            this.#directory = openDirectory(this.#folder).then((directory) => {
                this.#backend = directory ? "opfs" : "db";
                return directory;
            });
        }
        return this.#directory;
    }
}

/** Opens (creating it) the folder, or `null` where the page cannot write OPFS files. */
async function openDirectory(folder: string): Promise<DirectoryHandle | null> {
    const storage = typeof navigator !== "undefined" ? navigator.storage : undefined;
    if (!storage || typeof storage.getDirectory !== "function") return null;
    // Some Safari versions only write OPFS files from workers (sync access handles)
    const fileHandle = (globalThis as { FileSystemFileHandle?: { prototype: object } })
        .FileSystemFileHandle;
    if (!fileHandle || !("createWritable" in fileHandle.prototype)) return null;
    try {
        const root = await storage.getDirectory();
        const directory: DirectoryHandle = await root.getDirectoryHandle(folder, { create: true });
        return directory;
    } catch {
        // Private modes and some embedded views refuse the file system
        return null;
    }
}

function checkName(name: string): void {
    if (
        typeof name !== "string" ||
        name === "" ||
        name === "." ||
        name === ".." ||
        /[/\\]/.test(name)
    ) {
        throw new TypeError(`BrioStorage.opfs: invalid file name "${String(name)}"`);
    }
}

function isNotFound(error: unknown): boolean {
    const name = (error as { name?: unknown } | null)?.name;
    return name === "NotFoundError" || name === "TypeMismatchError";
}

/** Copies the viewed bytes into their own `ArrayBuffer` (a view of a larger or shared buffer would write all of it). */
function copyToArrayBuffer(data: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    return copy.buffer;
}

async function toBytes(data: BrioFileData): Promise<Uint8Array> {
    if (typeof data === "string") return new TextEncoder().encode(data);
    if (data instanceof Uint8Array) return new Uint8Array(data);
    if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
    return new Uint8Array(await data.arrayBuffer());
}
