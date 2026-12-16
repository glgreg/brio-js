/**
 * The only place where tests leave the type checker, so every escape is visible and named
 * (`scripts/check-type-escapes.mjs` allows double assertions in this file and nowhere else).
 */

/**
 * Treats a partial test double as the platform or engine type it stands in for (a recording canvas context, a fake
 * `AudioContext`, a canvas with only `getContext`). Use it only for doubles; build real engine objects otherwise.
 *
 * @param double The test double
 * @returns The same object, typed as `T`
 */
export function fake<T>(double: unknown): T {
    return double as unknown as T;
}

/**
 * Passes a value of the wrong type on purpose, to test how the engine handles invalid input at run time (a JSON file,
 * a JavaScript caller).
 *
 * @param value The invalid value
 * @returns The same value, typed as `T`
 */
export function invalid<T>(value: unknown): T {
    return value as unknown as T;
}

/**
 * Returns `value`, or throws when it is `null` or `undefined`, so a test fails with a clear message instead of
 * asserting the value away with `!`.
 *
 * @param value Value that the test expects to exist
 * @param what Optional description for the error message
 * @returns `value`, narrowed to exclude `null` and `undefined`
 */
export function must<T>(value: T | null | undefined, what: string = "value"): T {
    if (value === null || value === undefined)
        throw new Error(`Expected ${what} to exist, got ${value}.`);
    return value;
}
