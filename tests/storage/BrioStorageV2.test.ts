import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AsyncDatabaseStorage, BrioStorage } from "../../src/storage/BrioStorage";
import { BrioStorageQuotaError } from "../../src/storage/BrioStorageErrors";
import { BrioOPFSStorage } from "../../src/storage/BrioOPFSStorage";
import { PlatformAdapter } from "../../src/tools/PlatformAdapter";
import { FakeIndexedDB } from "../helpers/fakeIndexedDB";
import { must } from "../helpers/fake";

const quotaError = (): DOMException =>
    new DOMException("The quota has been exceeded.", "QuotaExceededError");

/** Lets queued microtasks run (requests succeed on microtasks in the fake). */
async function flush(): Promise<void> {
    for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("AsyncDatabaseStorage over IndexedDB", () => {
    let idb: FakeIndexedDB;

    beforeEach(() => {
        idb = new FakeIndexedDB();
        vi.stubGlobal("indexedDB", idb);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        BrioStorage.quotaPolicy = "report";
    });

    it("resolves a write only once its transaction committed", async () => {
        const db = new AsyncDatabaseStorage("commit_test");
        expect(await db.isPersistent()).toBe(true);
        idb.autoCommit = false;
        let resolved = false;
        const writing = db.set("slot", { level: 3 }).then((result) => {
            resolved = true;
            return result;
        });
        await flush();
        // The put request succeeded, but nothing committed yet
        expect(idb.waitingCommits).toBe(1);
        expect(resolved).toBe(false);
        expect(must(must(idb.databases.get("commit_test")).get("brio_kv_store")).has("slot")).toBe(
            false,
        );
        idb.commit();
        expect(await writing).toEqual({ ok: true });
        expect(resolved).toBe(true);
        idb.autoCommit = true;
        expect(await db.get("slot")).toEqual({ level: 3 });
    });

    it("reports a commit aborted by the quota, or rejects with BrioStorageQuotaError by policy", async () => {
        const db = new AsyncDatabaseStorage("quota_test");
        idb.failNextCommit(quotaError());
        const result = await db.set("big", new Uint8Array(8));
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.reason).toBe("quota");
        expect(await db.get("big")).toBeUndefined();

        BrioStorage.quotaPolicy = "throw";
        idb.failNextCommit(quotaError());
        const rejection = await db.set("big", 1).catch((error: unknown) => error);
        expect(rejection).toBeInstanceOf(BrioStorageQuotaError);
        expect(rejection).toMatchObject({ tier: "db", key: "big" });

        // A quota error thrown by put() itself takes the same path
        BrioStorage.quotaPolicy = "report";
        const connection = idb.connections[idb.connections.length - 1];
        connection.throwOnPut = quotaError();
        expect((await db.set("big", 2)).ok).toBe(false);
        // Other errors still reject
        connection.throwOnPut = new DOMException("cannot clone", "DataCloneError");
        await expect(db.set("fn", 3)).rejects.toMatchObject({ name: "DataCloneError" });
        expect(() => {
            BrioStorage.quotaPolicy = "loud" as never;
        }).toThrow(TypeError);
    });

    it("lists keys and reads and writes several values in one transaction", async () => {
        const db = new AsyncDatabaseStorage("batch_test");
        expect(await db.setMany({ b: 2, a: 1 })).toEqual({ ok: true });
        await db.setMany(new Map([["c", new Uint8Array([1, 2])]]));
        expect(await db.keys()).toEqual(["a", "b", "c"]);
        const [bytes, missing, a] = await db.getMany<Uint8Array | number>(["c", "missing", "a"]);
        expect(Array.from(bytes as Uint8Array)).toEqual([1, 2]);
        expect([missing, a]).toEqual([undefined, 1]);

        // All of a batch commits, or none
        idb.failNextCommit(quotaError());
        expect((await db.setMany({ d: 4, e: 5 })).ok).toBe(false);
        expect(await db.keys()).toEqual(["a", "b", "c"]);
        await db.delete("b");
        expect(await db.keys()).toEqual(["a", "c"]);
        await db.clear();
        expect(await db.keys()).toEqual([]);
    });

    it("closes on versionchange and reopens on the next operation", async () => {
        const db = new AsyncDatabaseStorage("version_test");
        await db.set("k", 1);
        expect(idb.connections).toHaveLength(1);
        idb.upgradeElsewhere();
        expect(idb.connections[0].closed).toBe(true);
        expect(await db.get("k")).toBe(1);
        expect(idb.connections).toHaveLength(2);
    });

    it("isolates namespaces and migrates the shared database into one", async () => {
        const shared = new AsyncDatabaseStorage();
        await shared.setMany({ slot_1: "old", settings: { music: 0.5 } });
        const storage = BrioStorage.namespace("v2_test");
        expect(BrioStorage.namespace("v2_test")).toBe(storage);
        expect(storage.db.databaseName).toBe("brio_game_db@v2_test");
        await storage.db.set("slot_1", "new");

        expect(await storage.db.migrateFrom(shared, { removeFromSource: true })).toEqual([
            "settings",
        ]);
        expect(await storage.db.get("slot_1")).toBe("new");
        expect(await storage.db.get("settings")).toEqual({ music: 0.5 });
        expect(await shared.keys()).toEqual(["slot_1"]);
        expect(await storage.db.migrateFrom(storage.db)).toEqual([]);

        expect(() => BrioStorage.namespace("bad/name")).toThrow(TypeError);
        expect(() => BrioStorage.namespace("")).toThrow(TypeError);
    });

    it("keeps the same API on the in-memory fallback", async () => {
        vi.stubGlobal("indexedDB", undefined);
        const db = new AsyncDatabaseStorage("fallback_test");
        const bytes = new Uint8Array([7]);
        await db.setMany([["x", bytes]]);
        bytes[0] = 9;
        expect(await db.getMany(["x"])).toEqual([new Uint8Array([7])]);
        expect(await db.keys()).toEqual(["x"]);
        expect(db.persistent).toBe(false);
    });

    it("deletes the key when undefined is stored", async () => {
        vi.stubGlobal("indexedDB", undefined);
        const db = new AsyncDatabaseStorage("undefined_test");
        await db.set("x", 1);
        expect(await db.set("x", undefined)).toEqual({ ok: true });
        expect(await db.get("x")).toBeUndefined();
        expect(await db.keys()).toEqual([]);
    });
});

describe("Web Storage tiers", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        BrioStorage.quotaPolicy = "report";
        BrioStorage.local.clear();
        BrioStorage.namespace("web_test").local.clear();
    });

    it("lists keys per namespace and clears only its own", () => {
        const game = BrioStorage.namespace("web_test");
        BrioStorage.local.set("volume", 1);
        game.local.set("volume", 0.5);
        game.local.set("best", 120);
        expect(window.localStorage.getItem("brio@web_test:best")).toBe("120");
        expect(BrioStorage.local.keys()).toEqual(["volume"]);
        expect(game.local.keys().sort()).toEqual(["best", "volume"]);
        expect(game.local.get("volume")).toBe(0.5);

        game.local.clear();
        expect(game.local.keys()).toEqual([]);
        expect(BrioStorage.local.get("volume")).toBe(1);
        BrioStorage.local.clear();
        expect(BrioStorage.local.keys()).toEqual([]);
        expect(BrioStorage.state.set("k", 1)).toEqual({ ok: true });
        expect(BrioStorage.state.keys()).toContain("k");
        BrioStorage.state.clear();
    });

    it("reports a full Web Storage, or throws BrioStorageQuotaError by policy", () => {
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw quotaError();
        });
        const result = BrioStorage.local.set("big", "x");
        expect(result).toMatchObject({ ok: false, reason: "quota" });
        BrioStorage.quotaPolicy = "throw";
        expect(() => BrioStorage.session.set("big", "x")).toThrow(BrioStorageQuotaError);
        expect(() => BrioStorage.session.set("big", "x")).toThrow(
            /session: storage quota exceeded while writing "big"/,
        );
    });
});

describe("BrioStorage.opfs", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("falls back to IndexedDB where OPFS cannot write", async () => {
        vi.stubGlobal("indexedDB", new FakeIndexedDB());
        const db = new AsyncDatabaseStorage("opfs_fallback");
        const opfs = new BrioOPFSStorage("brio@test", db);
        expect(opfs.backend).toBeUndefined();
        expect(await opfs.resolveBackend()).toBe("db");
        expect(opfs.backend).toBe("db");

        expect(await opfs.write("replay.bin", new Uint8Array([1, 2, 3]).subarray(1))).toEqual({
            ok: true,
        });
        await opfs.write("level.json", '{"n":1}');
        expect(Array.from(must(await opfs.read("replay.bin")))).toEqual([2, 3]);
        expect(await opfs.readText("level.json")).toBe('{"n":1}');
        expect(await opfs.read("missing")).toBeUndefined();
        await db.set("unrelated", 1);
        expect(await opfs.list()).toEqual(["level.json", "replay.bin"]);
        await opfs.delete("replay.bin");
        expect(await opfs.list()).toEqual(["level.json"]);
        await expect(opfs.write("../escape", "x")).rejects.toThrow(TypeError);
    });
});

describe("BrioStorage.file", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        PlatformAdapter.fileHooks = undefined;
    });

    it("downloads without a save dialog and imports through a hidden input", async () => {
        const createURL = vi.fn(() => "blob:fake");
        vi.stubGlobal(
            "URL",
            Object.assign(URL, { createObjectURL: createURL, revokeObjectURL: vi.fn() }),
        );
        const clicks: HTMLAnchorElement[] = [];
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
            this: HTMLAnchorElement,
        ) {
            clicks.push(this);
        });
        expect(await BrioStorage.file.exportFile("run.briosave", new Uint8Array([1]))).toBe(
            "download",
        );
        expect(clicks[0].download).toBe("run.briosave");
        expect(clicks[0].isConnected).toBe(false);

        let input: HTMLInputElement | undefined;
        vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
            this: HTMLInputElement,
        ) {
            input = this;
        });
        const picking = BrioStorage.file.importFile({ accept: ".briosave" });
        expect(must(input).accept).toBe(".briosave");
        const file = new File(["data"], "run.briosave");
        Object.defineProperty(input, "files", { value: [file] });
        must(input).dispatchEvent(new Event("change"));
        expect(await picking).toBe(file);
        expect(must(input).isConnected).toBe(false);

        const cancelled = BrioStorage.file.importFile();
        must(input).dispatchEvent(new Event("cancel"));
        expect(await cancelled).toBeUndefined();
        vi.unstubAllGlobals();
    });

    it("lets a platform shell handle both dialogs", async () => {
        const saved: [string, Blob][] = [];
        const file = new File(["x"], "native.briosave");
        PlatformAdapter.fileHooks = {
            exportFile: async (name, data) => {
                saved.push([name, data]);
                return name !== "cancel.bin";
            },
            importFile: async () => file,
        };
        expect(
            await BrioStorage.file.exportFile("a.json", "{}", { type: "application/json" }),
        ).toBe("hook");
        expect(saved[0][1].type).toBe("application/json");
        expect(await BrioStorage.file.exportFile("cancel.bin", "x")).toBe("cancelled");
        expect(await BrioStorage.file.importFile()).toBe(file);
    });
});

describe("persistence and estimate", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("report the StorageManager answers, and safe values without it", async () => {
        vi.stubGlobal("navigator", {
            storage: {
                persist: async () => true,
                estimate: async () => ({ usage: 10, quota: 100 }),
            },
        });
        expect(await BrioStorage.requestPersistence()).toBe(true);
        expect(await BrioStorage.estimate()).toEqual({ usage: 10, quota: 100 });
        vi.stubGlobal("navigator", {});
        expect(await BrioStorage.requestPersistence()).toBe(false);
        expect(await BrioStorage.estimate()).toBeUndefined();
    });
});
