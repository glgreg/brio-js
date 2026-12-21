/** Version of `@brio-js/xr` (kept equal to `packages/xr/package.json` by a test). */
export const BRIO_XR_VERSION = "0.1.0-beta.0";

/** Versions of `@brio-js/core` this package works with (its `peerDependencies` range, checked by a test). */
export const BRIO_XR_CORE_RANGE = ">=0.4.0 <0.5.0";

/** The message of a core without the hooks this package drives, naming both packages. */
export function incompatibleCoreMessage(missing: string): string {
    return (
        `BrioXR: @brio-js/xr ${BRIO_XR_VERSION} needs @brio-js/core ${BRIO_XR_CORE_RANGE}, and the installed ` +
        `core has no ${missing}. Update @brio-js/core to a version in that range.`
    );
}
