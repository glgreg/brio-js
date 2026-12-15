import { BrioStorage } from "../storage/BrioStorage";
import type { BrioOPFSStorage } from "../storage/BrioOPFSStorage";
import type { BrioFileExportMethod } from "../storage/BrioFileStorage";
import { BrioSaveFileError, decodeSaveFile, encodeSaveFile } from "../storage/BrioSaveFile";
import type { PersistedWorld } from "../core/BrioPersistedState";
import type { BrioStateRegistry } from "../ui/BrioStateRegistry";
import type { Vec3 } from "../math/index";
import type { BrioSpatialSoundOptions } from "../audio/BrioSpatialAudio";

/** Something outside the world that takes part in saves, such as a dialogue runner or a quest log. */
export interface BrioSaveParticipant {
    /** Returns the state to save, as plain JSON data. */
    save(): unknown;
    /**
     * Restores a state returned by `save()` (after migration).
     *
     * @param value Saved state
     */
    load(value: unknown): void;
}

/**
 * The part of a save that game code owns and that migrators rewrite. World data (objects, slots, tiles) is
 * versioned by the engine and is not passed to migrators.
 */
export interface BrioSaveData {
    /** Save version of the game build that wrote it (`game.saves.configure({ version })`). */
    version: number;
    /** Free data passed to `save(slot, { data })`. */
    data: unknown;
    /** Values of every state store, by store name. */
    stores: Record<string, Record<string, unknown>>;
    /** State of every registered participant, by key. */
    participants: Record<string, unknown>;
}

/** Turns a save of version `n` into one of version `n + 1` (registered under key `n`). */
export type BrioSaveMigrator = (save: BrioSaveData) => BrioSaveData;

/** Options of `game.saves.configure()`. */
export interface BrioSavesOptions {
    /** Current save version of the game (defaults to `1`). Saves from a newer version are refused. */
    version?: number;
    /** Migrators keyed by the version they upgrade from; they run in order up to `version`. */
    migrate?: Record<number, BrioSaveMigrator>;
    /** Where slots are stored (defaults to `BrioStorage`; pass `BrioStorage.namespace(name)` to isolate a game). */
    storage?: { readonly opfs: BrioOPFSStorage };
}

/** Options of `game.saves.save()`. */
export interface BrioSaveOptions {
    /** Label shown in a load menu. */
    label?: string;
    /** Free JSON data kept with the save (and passed to migrators). */
    data?: unknown;
}

/** What a slot holds, as listed by `game.saves.list()`. */
export interface BrioSaveInfo {
    /** Slot name. */
    slot: string;
    /** Label given when saving (`""` without one). */
    label: string;
    /** When the save was made, in milliseconds since the Unix epoch. */
    savedAt: number;
    /** Save version of the game build that wrote it. */
    version: number;
    /** Scene active when the save was made, if any. */
    scene?: string;
    /** Free data given when saving. */
    data: unknown;
}

/** Result of `game.saves.load()`. */
export interface BrioSaveLoadResult extends BrioSaveInfo {
    /** What could not be restored exactly (objects recreated, stores no longer defined, ...). */
    warnings: string[];
}

/** A positional sound of a persisted game, with its audio and target named. */
export interface PersistedEmitter {
    audio: string;
    target?: string;
    position: Vec3;
    is3D: boolean;
    options: BrioSpatialSoundOptions;
    time: number;
}

/**
 * The engine-owned part of a save: the game world, the active scene's world, random state and positional sounds.
 *
 * @internal
 */
export interface PersistedGameState {
    world: PersistedWorld;
    random: number[];
    audio: PersistedEmitter[];
    scene?: { name: string; world: PersistedWorld };
}

/**
 * Live objects of a save made in this page session, so loading it again reuses the objects destroyed since
 * instead of recreating plain ones.
 *
 * @internal
 */
export type SaveReferences = unknown;

/** What `BrioSaves` needs from its game. @internal */
export interface BrioSavesHost {
    readonly state: BrioStateRegistry;
    capture(sections: Uint8Array[]): { state: PersistedGameState; references: SaveReferences };
    /** Throws when the save cannot be restored into this game (checked before anything changes). */
    check(state: PersistedGameState, sections: readonly Uint8Array[]): void;
    restore(
        state: PersistedGameState,
        sections: readonly Uint8Array[],
        references: SaveReferences | undefined,
        warnings: string[],
    ): void;
    sceneName(): string | undefined;
    /** Activates the registered scene `name` and waits until it is active; `false` when it is not registered. */
    switchScene(name: string): Promise<boolean>;
}

/** JSON section of a `.briosave` written by `BrioSaves`. */
interface SaveDocument extends BrioSaveData {
    brio: "save";
    format: number;
    id: string;
    slot: string;
    label: string;
    savedAt: number;
    scene?: string;
    game: PersistedGameState;
}

/** Format of the JSON section; bumped when its engine-owned shape changes. */
const SAVE_DOCUMENT_FORMAT = 1;
const SLOT_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const FILE_PREFIX = "save_";
const FILE_SUFFIX = ".briosave";

/** A deep copy of `value` through JSON, so a save never shares objects with the running game. */
function plain(value: unknown): unknown {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * Save slots of a game (`game.saves`): versioned saves of the world, the state stores and registered participants,
 * stored as `.briosave` files that survive a page reload, plus export and import as user-visible files.
 *
 * A save made in another page session is restored by name: the game's `load()` (and the saved scene's) recreates
 * its objects, and each saved object is matched to the live object with the same name. Objects that no longer exist
 * come back as plain `BrioObject2D` / `BrioObject3D` with their saved assets, and the load result lists them in
 * `warnings`. Saves are not encrypted: a checksum detects corruption, not cheating.
 *
 * @example
 * ```ts
 * game.saves.configure({ version: 2, migrate: { 1: (save) => ({ ...save, version: 2 }) } });
 * await game.saves.save("slot1", { label: "Forest" });
 * const loaded = await game.saves.load("slot1");
 * ```
 */
export class BrioSaves {
    readonly #host: BrioSavesHost;
    #version = 1;
    #migrate: Record<number, BrioSaveMigrator> = {};
    #storage: { readonly opfs: BrioOPFSStorage } = BrioStorage;
    readonly #participants = new Map<string, BrioSaveParticipant>();
    /** Live objects of the saves made in this page session, by save id. */
    readonly #references = new Map<string, SaveReferences>();

    /** @internal Created by `BrioGame` (`game.saves`). */
    constructor(host: BrioSavesHost) {
        this.#host = host;
    }

    /** Current save version of the game (see `configure()`). */
    public get version(): number {
        return this.#version;
    }

    /**
     * Sets the save version, the migrators and the storage. Options not given keep their current value.
     *
     * @param options Version, migrators and storage
     * @returns This `BrioSaves`
     * @throws {Error} When `version` is not a positive integer
     */
    public configure(options: BrioSavesOptions): this {
        if (options.version !== undefined) {
            if (!Number.isInteger(options.version) || options.version < 1) {
                throw new Error(`Save version must be a positive integer, got ${options.version}.`);
            }
            this.#version = options.version;
        }
        if (options.migrate) this.#migrate = { ...options.migrate };
        if (options.storage) this.#storage = options.storage;
        return this;
    }

    /**
     * Adds a participant whose state is saved under `key` and restored after the world.
     *
     * @param key Unique key of the participant
     * @param participant Saves and loads its state
     * @returns A function that removes the participant
     * @example
     * ```ts
     * game.saves.register("dialogue", { save: () => dialogue.save(), load: (s) => dialogue.load(s as never) });
     * ```
     */
    public register(key: string, participant: BrioSaveParticipant): () => void {
        this.#participants.set(key, participant);
        return () => {
            if (this.#participants.get(key) === participant) this.#participants.delete(key);
        };
    }

    /**
     * Saves the game into `slot`, replacing what it held.
     *
     * @param slot Slot name (1 to 64 of `A-Z a-z 0-9 _ . -`)
     * @param options Label and free data
     * @returns What the slot now holds
     * @throws {Error} When the slot name is invalid or the storage refused the write (quota)
     */
    public async save(slot: string, options: BrioSaveOptions = {}): Promise<BrioSaveInfo> {
        const { bytes, document } = this.#encode(slot, options);
        const result = await this.#storage.opfs.write(fileName(slot), bytes);
        if (!result.ok) {
            throw new Error(`Save '${slot}' was not written: the storage quota is full.`);
        }
        return infoOf(document);
    }

    /**
     * Restores the save in `slot`. The file is decoded, checked and migrated before anything changes; then the saved
     * scene is activated (and loaded) if another one is active, the world is restored, and the state stores and
     * participants receive their values.
     *
     * @param slot Slot name
     * @returns What was loaded, with warnings, or `undefined` when the slot is empty
     * @throws {BrioSaveFileError} When the file is corrupt or not a save
     * @throws {Error} When the save comes from a newer game version or does not fit this game's world
     */
    public async load(slot: string): Promise<BrioSaveLoadResult | undefined> {
        const bytes = await this.#storage.opfs.read(fileName(slot));
        return bytes ? this.#apply(bytes) : undefined;
    }

    /**
     * Restores a save from bytes (a `.briosave` file) without storing it in a slot.
     *
     * @param bytes File bytes
     * @returns What was loaded, with warnings
     * @throws {BrioSaveFileError} When the bytes are corrupt or not a save
     */
    public async loadBytes(bytes: Uint8Array | ArrayBuffer): Promise<BrioSaveLoadResult> {
        return this.#apply(bytes);
    }

    /**
     * Whether `slot` holds a save.
     *
     * @param slot Slot name
     */
    public async has(slot: string): Promise<boolean> {
        return (await this.#storage.opfs.read(fileName(slot))) !== undefined;
    }

    /**
     * Removes the save in `slot` (nothing happens when it is empty).
     *
     * @param slot Slot name
     */
    public async delete(slot: string): Promise<void> {
        await this.#storage.opfs.delete(fileName(slot));
    }

    /**
     * Lists the readable saves, most recent first. Corrupt files are left out.
     *
     * @returns The saves in every slot
     */
    public async list(): Promise<BrioSaveInfo[]> {
        const infos: BrioSaveInfo[] = [];
        for (const name of await this.#storage.opfs.list()) {
            if (!name.startsWith(FILE_PREFIX) || !name.endsWith(FILE_SUFFIX)) continue;
            const bytes = await this.#storage.opfs.read(name);
            if (!bytes) continue;
            try {
                infos.push(infoOf(readDocument(bytes).document));
            } catch {
                // An unreadable file is not a save the player can load
            }
        }
        return infos.sort((a, b) => b.savedAt - a.savedAt);
    }

    /**
     * The `.briosave` bytes of `slot`, for an own export path or cloud sync.
     *
     * @param slot Slot name
     * @returns The file bytes, or `undefined` when the slot is empty
     */
    public async readBytes(slot: string): Promise<Uint8Array | undefined> {
        return this.#storage.opfs.read(fileName(slot));
    }

    /**
     * Saves the `.briosave` file of `slot` where the player can see it (see `BrioStorage.file.exportFile`).
     *
     * @param slot Slot name
     * @param name Suggested file name (defaults to `"<slot>.briosave"`)
     * @returns How the file was delivered
     * @throws {Error} When the slot is empty
     */
    public async export(slot: string, name?: string): Promise<BrioFileExportMethod> {
        const bytes = await this.readBytes(slot);
        if (!bytes) throw new Error(`Save slot '${slot}' is empty.`);
        return BrioStorage.file.exportFile(name ?? `${slot}${FILE_SUFFIX}`, bytes, {
            type: "application/octet-stream",
        });
    }

    /**
     * Checks a `.briosave` file and stores it in a slot. Without `source`, asks the player to pick a file (call it
     * from a user gesture).
     *
     * @param source File, bytes, or nothing to open a file picker
     * @param slot Slot to store it in (defaults to the slot it was saved from)
     * @returns What the slot now holds, or `undefined` when the player cancelled
     * @throws {BrioSaveFileError} When the file is corrupt or not a save
     */
    public async import(
        source?: Blob | Uint8Array | ArrayBuffer,
        slot?: string,
    ): Promise<BrioSaveInfo | undefined> {
        const file = source ?? (await BrioStorage.file.importFile({ accept: FILE_SUFFIX }));
        if (!file) return undefined;
        const bytes =
            file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array(file);
        const { document } = readDocument(bytes);
        const target = slot ?? document.slot;
        const result = await this.#storage.opfs.write(fileName(target), bytes);
        if (!result.ok) {
            throw new Error(`Save '${target}' was not written: the storage quota is full.`);
        }
        return { ...infoOf(document), slot: target };
    }

    #encode(slot: string, options: BrioSaveOptions): { bytes: Uint8Array; document: SaveDocument } {
        checkSlot(slot);
        const sections: Uint8Array[] = [];
        const { state, references } = this.#host.capture(sections);
        const stores: Record<string, Record<string, unknown>> = {};
        for (const name of this.#host.state.names) {
            const store = this.#host.state.get(name);
            if (!store) continue;
            stores[name] = plain(store.getSnapshot()) as Record<string, unknown>;
        }
        const participants: Record<string, unknown> = {};
        for (const [key, participant] of this.#participants) {
            participants[key] = plain(participant.save());
        }
        const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        const scene = this.#host.sceneName();
        const document: SaveDocument = {
            brio: "save",
            format: SAVE_DOCUMENT_FORMAT,
            id,
            slot,
            label: options.label ?? "",
            savedAt: Date.now(),
            ...(scene !== undefined ? { scene } : {}),
            version: this.#version,
            data: plain(options.data) ?? null,
            stores,
            participants,
            game: state,
        };
        this.#references.set(id, references);
        return { bytes: encodeSaveFile(document, sections), document };
    }

    async #apply(bytes: Uint8Array | ArrayBuffer): Promise<BrioSaveLoadResult> {
        const { document, sections } = readDocument(bytes);
        if (document.version > this.#version) {
            throw new Error(
                `Save '${document.slot}' was written by save version ${document.version}; this game reads up to ${this.#version}.`,
            );
        }
        let data: BrioSaveData = {
            version: document.version,
            data: document.data,
            stores: document.stores,
            participants: document.participants,
        };
        for (let v = data.version; v < this.#version; v++) {
            const migrator = this.#migrate[v];
            if (migrator) data = migrator(data);
            data = { ...data, version: v + 1 };
        }

        const warnings: string[] = [];
        this.#host.check(document.game, sections);
        const scene = document.game.scene?.name;
        if (scene !== undefined && scene !== this.#host.sceneName()) {
            if (!(await this.#host.switchScene(scene))) {
                warnings.push(`Scene '${scene}' is not registered; its objects are not restored.`);
            }
        }
        this.#host.restore(document.game, sections, this.#references.get(document.id), warnings);

        const state = this.#host.state;
        for (const [name, values] of Object.entries(data.stores ?? {})) {
            const store = state.get(name);
            if (!store) {
                warnings.push(`State store '${name}' is not defined; its values are not restored.`);
                continue;
            }
            for (const key of store.keys) {
                if (values && Object.hasOwn(values, key)) store.set(key, values[key] as never);
            }
        }
        for (const [key, participant] of this.#participants) {
            if (data.participants && Object.hasOwn(data.participants, key)) {
                participant.load(data.participants[key]);
            }
        }
        return { ...infoOf(document), version: data.version, data: data.data, warnings };
    }
}

/** Throws unless `slot` is a valid slot name. */
function checkSlot(slot: string): void {
    if (typeof slot !== "string" || !SLOT_PATTERN.test(slot)) {
        throw new Error(
            `Invalid save slot '${String(slot)}': use 1 to 64 letters, digits, '_', '.' or '-'.`,
        );
    }
}

/** File name of `slot` in the storage. */
function fileName(slot: string): string {
    checkSlot(slot);
    return `${FILE_PREFIX}${slot}${FILE_SUFFIX}`;
}

/** Decodes a `.briosave` and checks that its JSON is a save document this engine reads. */
function readDocument(bytes: Uint8Array | ArrayBuffer): {
    document: SaveDocument;
    sections: Uint8Array[];
} {
    const { json, sections } = decodeSaveFile(bytes);
    const document = json as SaveDocument;
    if (typeof document !== "object" || document === null || document.brio !== "save") {
        throw new BrioSaveFileError("Not a BrioJS game save: the file holds other data.");
    }
    if (document.format !== SAVE_DOCUMENT_FORMAT) {
        throw new BrioSaveFileError(
            `Save format ${String(document.format)} is not supported (this engine reads ${SAVE_DOCUMENT_FORMAT}).`,
        );
    }
    if (
        typeof document.slot !== "string" ||
        !Number.isInteger(document.version) ||
        typeof document.game !== "object" ||
        document.game === null
    ) {
        throw new BrioSaveFileError("Save is malformed: its header fields are missing.");
    }
    return { document, sections };
}

/** Public facts of a save document. */
function infoOf(document: SaveDocument): BrioSaveInfo {
    return {
        slot: document.slot,
        label: typeof document.label === "string" ? document.label : "",
        savedAt: typeof document.savedAt === "number" ? document.savedAt : 0,
        version: document.version,
        ...(document.scene !== undefined ? { scene: document.scene } : {}),
        data: document.data,
    };
}
