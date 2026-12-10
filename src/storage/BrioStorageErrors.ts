/**
 * Why a storage write failed without throwing (`BrioStorage.quotaPolicy = "report"`): `"quota"` when the origin's
 * storage is full (`QuotaExceededError`).
 */
export type BrioStorageFailureReason = "quota";

/**
 * Result of a storage write. Writes that hit the quota return `{ ok: false, reason: "quota" }` under the default
 * `"report"` policy, so a full store never throws into game code; other errors still throw.
 *
 * @example
 * ```ts
 * const result = BrioStorage.local.set("settings", settings);
 * if (!result.ok) showToast("Storage is full: settings were not saved.");
 * ```
 */
export type BrioStorageWriteResult =
    | {
          /** The value was written. */
          readonly ok: true;
      }
    | {
          /** The value was not written. */
          readonly ok: false;
          /** Why the write failed. */
          readonly reason: BrioStorageFailureReason;
          /** The error the browser raised. */
          readonly error: unknown;
      };

/**
 * What a write does when the storage is full: `"report"` returns `{ ok: false, reason: "quota" }`, `"throw"`
 * throws (or rejects with) a `BrioStorageQuotaError`.
 */
export type BrioStorageQuotaPolicy = "report" | "throw";

/**
 * Thrown (or the rejection) by a storage write that hit the quota when `BrioStorage.quotaPolicy` is `"throw"`.
 *
 * @example
 * ```ts
 * BrioStorage.quotaPolicy = "throw";
 * try {
 *     BrioStorage.local.set("replay", replay);
 * } catch (error) {
 *     if (error instanceof BrioStorageQuotaError) dropOldReplays();
 * }
 * ```
 */
export class BrioStorageQuotaError extends Error {
    /** Storage tier that was full (`"local"`, `"session"`, `"db"` or `"opfs"`). */
    public readonly tier: string;
    /** Key or file name that was being written. */
    public readonly key: string;

    /**
     * Creates the error.
     *
     * @param tier Storage tier that was full
     * @param key Key or file name that was being written
     * @param cause The error the browser raised (kept as `cause`)
     */
    constructor(tier: string, key: string, cause: unknown) {
        super(`BrioStorage.${tier}: storage quota exceeded while writing "${key}"`, { cause });
        this.name = "BrioStorageQuotaError";
        this.tier = tier;
        this.key = key;
    }
}

/** Shared write-success result (frozen, so writes allocate nothing on success). */
export const WRITE_OK: BrioStorageWriteResult = Object.freeze({ ok: true });

let quotaPolicy: BrioStorageQuotaPolicy = "report";

/** @internal Current quota policy (set through `BrioStorage.quotaPolicy`). */
export function getQuotaPolicy(): BrioStorageQuotaPolicy {
    return quotaPolicy;
}

/** @internal */
export function setQuotaPolicy(policy: BrioStorageQuotaPolicy): void {
    if (policy !== "report" && policy !== "throw") {
        throw new TypeError(
            `BrioStorage.quotaPolicy must be "report" or "throw", got ${String(policy)}`,
        );
    }
    quotaPolicy = policy;
}

/**
 * Whether `error` is a quota failure. Browsers raise a `DOMException` named `QuotaExceededError`; older Firefox
 * used `NS_ERROR_DOM_QUOTA_REACHED` and legacy WebKit code 22.
 *
 * @internal
 */
export function isQuotaError(error: unknown): boolean {
    if (error === null || typeof error !== "object") return false;
    const { name, code } = error as { name?: unknown; code?: unknown };
    return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22;
}

/**
 * Turns a write error into a result or a throw, by the quota policy. Errors that are not quota failures are
 * rethrown unchanged.
 *
 * @internal
 */
export function handleWriteError(
    tier: string,
    key: string,
    error: unknown,
): BrioStorageWriteResult {
    if (!isQuotaError(error)) throw error;
    if (quotaPolicy === "throw") throw new BrioStorageQuotaError(tier, key, error);
    return { ok: false, reason: "quota", error };
}
