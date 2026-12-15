/**
 * The argument at `index` of every call a spy recorded, as `unknown`: spies on `console` methods type their arguments
 * `any`, so a test reads them through this and checks what it expects.
 *
 * @param spy A Vitest spy or mock
 * @param index Argument position
 * @returns One value per recorded call
 */
export function argsOf(
    spy: { mock: { calls: readonly (readonly unknown[])[] } },
    index: number = 0,
): unknown[] {
    return spy.mock.calls.map((call) => call[index]);
}
