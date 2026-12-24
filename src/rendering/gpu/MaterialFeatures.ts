import type { BrioMaterial } from "../../assets/BrioMaterial";

/** The material samples a texture. */
export const FEATURE_MAP = 1;
/** The material is lit. */
export const FEATURE_LIT = 2;
/** Flat shading: one normal per triangle, from screen-space derivatives. */
export const FEATURE_FLAT = 4;
/** Pixels under `alphaCutoff` are discarded. */
export const FEATURE_ALPHA_TEST = 8;
/** Metallic-roughness shading instead of Lambert. */
export const FEATURE_STANDARD = 16;
/** The surface reads the shadow map. */
export const FEATURE_SHADOW = 32;
/** The map is a render target attachment, which holds premultiplied color. */
export const FEATURE_PREMULTIPLIED_MAP = 64;
/** Program cache key span per custom shader, and the first bit free for a backend's own feature. */
export const FEATURE_KEY_SPAN = 256;

/**
 * Feature bits of `material` (one shader variant per combination in use), without `FEATURE_SHADOW`, which depends on
 * the pass and the object. Wireframes are always plain unlit lines.
 *
 * @internal
 * @param material Material to draw
 * @param mapFeatures `0` without a usable texture, else `FEATURE_MAP`, plus `FEATURE_PREMULTIPLIED_MAP` for the
 * texture of a render target
 * @returns `FEATURE_*` bits
 */
export function materialFeatures(material: BrioMaterial, mapFeatures: number): number {
    if (material.wireframe) return 0;
    let features = mapFeatures;
    if (material.shading !== "unlit") features |= FEATURE_LIT;
    if (material.shading === "flat") features |= FEATURE_FLAT;
    if (material.shading === "standard") features |= FEATURE_STANDARD;
    if (material.alphaCutoff > 0) features |= FEATURE_ALPHA_TEST;
    return features;
}

/** Every feature combination a GPU backend can request, below `FEATURE_KEY_SPAN` (for validation tests). @internal */
export const SHADER_FEATURE_COMBINATIONS: readonly number[] = (() => {
    const out: number[] = [0];
    for (let f = 1; f < FEATURE_KEY_SPAN; f++) {
        // Flat shading, standard shading and shadows only exist on lit programs
        if (
            (f & (FEATURE_FLAT | FEATURE_STANDARD | FEATURE_SHADOW)) !== 0 &&
            (f & FEATURE_LIT) === 0
        )
            continue;
        // A premultiplied map is a kind of map
        if ((f & FEATURE_PREMULTIPLIED_MAP) !== 0 && (f & FEATURE_MAP) === 0) continue;
        out.push(f);
    }
    return out;
})();
