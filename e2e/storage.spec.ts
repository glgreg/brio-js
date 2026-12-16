import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures";
import { must } from "../tests/helpers/fake";

// Storage v2 (C-04) in a real browser: each adapter against the real API, with the quota hit for real (Web
// Storage) or simulated by making the browser API raise `QuotaExceededError` (IndexedDB, OPFS).

test.beforeEach(async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
});

test("local storage reports a real quota failure instead of throwing", async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { BrioStorage } = (await import(
            "/dist/index.js" as string
        )) as typeof import("../src/index");
        const storage = BrioStorage.namespace("e2e_local");
        const small = storage.local.set("small", { ok: 1 });
        // Web Storage holds about 5 MiB per origin: 6 MiB of text does not fit
        const big = storage.local.set("big", "x".repeat(6 * 1024 * 1024));
        const keys = storage.local.keys();
        storage.local.clear();
        return { small, big: { ok: big.ok, reason: big.ok ? undefined : big.reason }, keys };
    });
    expect(result.small).toEqual({ ok: true });
    expect(result.big).toEqual({ ok: false, reason: "quota" });
    expect(result.keys).toEqual(["small"]);
});

test("db commits, survives a reload, and reports a quota failure", async ({ page }) => {
    const written = await page.evaluate(async () => {
        const { BrioStorage } = (await import(
            "/dist/index.js" as string
        )) as typeof import("../src/index");
        const db = BrioStorage.namespace("e2e_db").db;
        await db.clear();
        const result = await db.setMany({
            "slot_1/meta": { level: 4 },
            "slot_1/world": new Uint8Array([1, 2, 3]),
        });
        return { result, persistent: await db.isPersistent() };
    });
    expect(written).toEqual({ result: { ok: true }, persistent: true });

    await page.reload();
    const read = await page.evaluate(async () => {
        const { BrioStorage } = (await import(
            "/dist/index.js" as string
        )) as typeof import("../src/index");
        const db = BrioStorage.namespace("e2e_db").db;
        const [meta, world] = await db.getMany(["slot_1/meta", "slot_1/world"]);
        const keys = await db.keys();
        // Simulated full disk: put() raises QuotaExceededError
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function () {
            throw new DOMException("full", "QuotaExceededError");
        };
        const full = await db.set("slot_2", { level: 1 });
        IDBObjectStore.prototype.put = put;
        const shared = await BrioStorage.db.keys();
        await db.clear();
        return {
            meta,
            world: Array.from(world as Uint8Array),
            keys,
            full,
            sharedHasSlot: shared.includes("slot_1/meta"),
        };
    });
    expect(read.meta).toEqual({ level: 4 });
    expect(read.world).toEqual([1, 2, 3]);
    expect(read.keys).toEqual(["slot_1/meta", "slot_1/world"]);
    expect(read.full).toMatchObject({ ok: false, reason: "quota" });
    expect(read.sharedHasSlot).toBe(false);
});

test("opfs writes files, keeps the previous version when a write fails, and lists them", async ({
    page,
}) => {
    const result = await page.evaluate(async () => {
        const { BrioStorage } = (await import(
            "/dist/index.js" as string
        )) as typeof import("../src/index");
        const opfs = BrioStorage.namespace("e2e_opfs").opfs;
        const backend = await opfs.resolveBackend();
        for (const name of await opfs.list()) await opfs.delete(name);
        await opfs.write("replay.bin", new Uint8Array([9, 8, 7]));
        await opfs.write("level.json", JSON.stringify({ n: 3 }));

        // Simulated full disk in the middle of a rewrite
        const proto = FileSystemWritableFileStream.prototype;
        const write = proto.write;
        proto.write = () => Promise.reject(new DOMException("full", "QuotaExceededError"));
        const full = await opfs.write("replay.bin", new Uint8Array(1024));
        proto.write = write;

        const replay = Array.from(
            window.__must(await opfs.read("replay.bin"), '(await opfs.read("replay.bin"))'),
        );
        const level = await opfs.readText("level.json");
        const list = await opfs.list();
        await opfs.delete("replay.bin");
        const after = await opfs.list();
        await opfs.delete("level.json");
        return { backend, full, replay, level, list, after };
    });
    expect(result.backend).toBe("opfs");
    expect(result.full).toMatchObject({ ok: false, reason: "quota" });
    expect(result.replay).toEqual([9, 8, 7]);
    expect(result.level).toBe('{"n":3}');
    expect(result.list).toEqual(["level.json", "replay.bin"]);
    expect(result.after).toEqual(["level.json"]);
});

test("file exports as a download and imports through the file chooser", async ({
    page,
}, testInfo) => {
    await page.evaluate(async () => {
        const { BrioStorage } = (await import(
            "/dist/index.js" as string
        )) as typeof import("../src/index");
        window.BrioStorage = BrioStorage;
    });
    const downloading = page.waitForEvent("download");
    const method = await page.evaluate(() =>
        window
            .__must(window.BrioStorage, "window.BrioStorage")
            .file.exportFile("run.briosave", new Uint8Array([66, 82, 73, 79]), {
                picker: false,
            }),
    );
    const download = await downloading;
    expect(method).toBe("download");
    expect(download.suggestedFilename()).toBe("run.briosave");
    const path = testInfo.outputPath("run.briosave");
    await download.saveAs(path);
    expect([...(await readFile(path))]).toEqual([66, 82, 73, 79]);

    const choosing = page.waitForEvent("filechooser");
    const importing = page.evaluate(async () => {
        const file: File | undefined = await window
            .__must(window.BrioStorage, "window.BrioStorage")
            .file.importFile({
                accept: ".briosave",
            });
        return file ? { name: file.name, text: await file.text() } : undefined;
    });
    const chooser = await choosing;
    await chooser.setFiles({
        name: "save.briosave",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("BRIO"),
    });
    expect(await importing).toEqual({ name: "save.briosave", text: "BRIO" });
});

test("estimate reports usage and quota", async ({ page }) => {
    const estimate = await page.evaluate(async () => {
        const { BrioStorage } = (await import(
            "/dist/index.js" as string
        )) as typeof import("../src/index");
        return BrioStorage.estimate();
    });
    expect(must(estimate).quota).toBeGreaterThan(0);
    expect(must(estimate).usage).toBeGreaterThanOrEqual(0);
});
