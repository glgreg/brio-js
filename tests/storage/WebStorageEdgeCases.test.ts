import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioStorage } from "../../src/storage/BrioStorage";
import { BrioStorageQuotaError } from "../../src/storage/BrioStorageErrors";
import { fake } from "../helpers/fake";

describe("Web Storage tiers with unusual stored data", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        BrioStorage.quotaPolicy = "report";
        BrioStorage.local.clear();
        BrioStorage.namespace("edge_ns").local.clear();
    });

    it("deletes the key when undefined is stored, on every synchronous tier", () => {
        for (const tier of [BrioStorage.local, BrioStorage.session, BrioStorage.state]) {
            tier.set("gone", 1);
            expect(tier.set("gone", undefined)).toEqual({ ok: true });
            expect(tier.has("gone")).toBe(false);
            expect(tier.get("gone")).toBeUndefined();
        }
        expect(window.localStorage.getItem(BrioStorage.webStoragePrefix + "gone")).toBeNull();
    });

    it("deletes the key when undefined is stored through a destructured set", () => {
        const { set, has } = BrioStorage.local;
        set("loose", 1);
        set("loose", undefined);
        expect(has("loose")).toBe(false);
    });

    it("returns a stored value that is not JSON as the raw string", () => {
        window.localStorage.setItem(BrioStorage.webStoragePrefix + "raw", "not json{");
        expect(BrioStorage.local.get("raw")).toBe("not json{");
        expect(BrioStorage.local.has("raw")).toBe(true);
    });

    it("throws the serialization error for values JSON cannot encode and keeps the old value", () => {
        BrioStorage.local.set("profile", { name: "p1" });
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        expect(() => BrioStorage.local.set("profile", circular)).toThrow(TypeError);
        expect(() => BrioStorage.local.set("profile", 10n)).toThrow(TypeError);
        expect(BrioStorage.local.get("profile")).toEqual({ name: "p1" });
    });

    it("rethrows write errors that are not quota errors, whatever the quota policy", () => {
        const failure = new Error("disk on fire");
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw failure;
        });
        expect(() => BrioStorage.local.set("k", 1)).toThrow(failure);
        BrioStorage.quotaPolicy = "throw";
        expect(() => BrioStorage.local.set("k", 1)).toThrow(failure);
        expect(() => BrioStorage.local.set("k", 1)).not.toThrow(BrioStorageQuotaError);
    });

    it("keeps working in memory when the page may not open Web Storage", () => {
        BrioStorage.local.set("before", 1);
        const denied = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
            throw new DOMException("access denied", "SecurityError");
        });

        expect(BrioStorage.local.set("score", 42)).toEqual({ ok: true });
        expect(BrioStorage.local.get("score")).toBe(42);
        expect(BrioStorage.local.has("score")).toBe(true);
        expect(BrioStorage.local.keys()).toEqual(["score"]);
        // The real storage is unreachable, so its keys are neither listed nor readable
        expect(BrioStorage.local.get("before")).toBeUndefined();
        BrioStorage.local.delete("score");
        expect(BrioStorage.local.has("score")).toBe(false);
        BrioStorage.local.set("a", 1);
        BrioStorage.local.clear();
        expect(BrioStorage.local.keys()).toEqual([]);

        denied.mockRestore();
        expect(BrioStorage.local.get("before")).toBe(1);
        expect(window.localStorage.getItem(BrioStorage.webStoragePrefix + "a")).toBeNull();
    });
});

describe("BrioStorage.namespace names and isolation", () => {
    afterEach(() => {
        BrioStorage.namespace("edge_ns").local.clear();
        window.localStorage.removeItem("legacy_key");
    });

    it("accepts 1 to 64 allowed characters and rejects everything else", () => {
        expect(BrioStorage.namespace("a".repeat(64)).name).toBe("a".repeat(64));
        expect(BrioStorage.namespace("v1.2_beta-3").name).toBe("v1.2_beta-3");
        for (const bad of ["a".repeat(65), "with space", "colon:name", "slash/x", "é"]) {
            expect(() => BrioStorage.namespace(bad)).toThrow(TypeError);
        }
        expect(() => BrioStorage.namespace(fake<string>(undefined))).toThrow(TypeError);
    });

    it("returns the same frozen object for the same name", () => {
        const first = BrioStorage.namespace("edge_ns");
        expect(BrioStorage.namespace("edge_ns")).toBe(first);
        expect(Object.isFrozen(first)).toBe(true);
    });

    it("does not read unprefixed legacy keys, which belong to the default tier only", () => {
        window.localStorage.setItem("legacy_key", JSON.stringify("old"));
        expect(BrioStorage.local.get("legacy_key")).toBe("old");
        const game = BrioStorage.namespace("edge_ns");
        expect(game.local.get("legacy_key")).toBeUndefined();
        expect(game.local.has("legacy_key")).toBe(false);
        // Deleting through a namespace leaves the legacy entry alone
        game.local.delete("legacy_key");
        expect(window.localStorage.getItem("legacy_key")).not.toBeNull();
    });

    it("keeps a key that contains the separator inside its own namespace", () => {
        const game = BrioStorage.namespace("edge_ns");
        game.local.set("slot:1", "x");
        expect(game.local.keys()).toEqual(["slot:1"]);
        expect(BrioStorage.local.keys()).not.toContain("slot:1");
        expect(window.localStorage.getItem("brio@edge_ns:slot:1")).toBe('"x"');
    });
});
