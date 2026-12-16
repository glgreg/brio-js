/**
 * Parses JSON text a test expects to hold an object, failing the test when it does not. Its members are `unknown`, as
 * in a file the engine reads, so a test checks them with matchers instead of reading them as `any`.
 *
 * @param text JSON text
 * @returns A copy of the parsed object
 */
export function jsonObject(text: string): Record<string, unknown> {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`Expected a JSON object, got ${text.slice(0, 40)}`);
    }
    return { ...value };
}
