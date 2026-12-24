import type { BrioMaterial } from "../../assets/BrioMaterial";
import type { RenderPassParameters } from "../contracts/RenderBackend";
import { MAX_DIRECTIONAL_LIGHTS, MAX_PUNCTUAL_LIGHTS, type LightingEnvironment } from "../lighting";
import type { ColorCache } from "./ColorCache";

/** Offset of the punctual light arrays in `BrioLights` (after ambient, sky, ground, counts and directional lights). */
const PUNCTUAL_OFFSET = 16 + MAX_DIRECTIONAL_LIGHTS * 8;

/**
 * Floats of the `BrioLights` uniform block (same layout in std140 and WGSL): ambient, sky, ground, counts (vec4
 * each), directional directions and colors (vec4 per light), then punctual positions, colors, directions and cones
 * (vec4 per light).
 *
 * @internal
 */
export const LIGHTS_FLOATS = PUNCTUAL_OFFSET + MAX_PUNCTUAL_LIGHTS * 16;

/**
 * Floats of the `BrioPass` uniform block (same layout in std140 and WGSL): camera position + exposure, fog color +
 * mode, fog near / far / density + tone mapping, time + output encoding, then the view-projection matrix.
 *
 * @internal
 */
export const PASS_FLOATS = 32;
/** Index of the output encoding flag in `BrioPass`: 1 for the sRGB canvas, 0 for a linear render target. @internal */
export const PASS_ENCODE = 13;
/** Offset of the view-projection matrix in `BrioPass`. @internal */
export const PASS_VIEW_PROJ = 16;

/** Fog and tone mapping codes of the shaders. */
const TONE_MAPPING_CODES: Readonly<Record<RenderPassParameters["toneMapping"], number>> = {
    none: 0,
    reinhard: 1,
    aces: 2,
    agx: 3,
    neutral: 4,
};

/**
 * Writes `environment` into a `BrioLights` block.
 *
 * @internal
 * @param data Block of `LIGHTS_FLOATS` floats, overwritten
 * @param environment Lights of the pass, in linear light
 */
export function packLights(data: Float32Array, environment: LightingEnvironment): void {
    data.fill(0);
    data.set(environment.ambient, 0);
    data.set(environment.sky, 4);
    data.set(environment.ground, 8);
    data[12] = environment.directionalCount;
    data[13] = environment.punctualCount;
    for (let i = 0; i < environment.directionalCount; i++) {
        data.set(environment.directions.subarray(i * 3, i * 3 + 3), 16 + i * 4);
        data.set(
            environment.colors.subarray(i * 3, i * 3 + 3),
            16 + MAX_DIRECTIONAL_LIGHTS * 4 + i * 4,
        );
    }
    const count = environment.punctualCount * 4;
    const stride = MAX_PUNCTUAL_LIGHTS * 4;
    data.set(environment.punctualPositions.subarray(0, count), PUNCTUAL_OFFSET);
    data.set(environment.punctualColors.subarray(0, count), PUNCTUAL_OFFSET + stride);
    data.set(environment.punctualDirections.subarray(0, count), PUNCTUAL_OFFSET + stride * 2);
    data.set(environment.punctualCones.subarray(0, count), PUNCTUAL_OFFSET + stride * 3);
}

/**
 * Writes the camera position, fog, tone mapping, exposure and time of a pass into its `BrioPass` block. The output
 * encoding flag and the view-projection matrix are left as they are.
 *
 * @internal
 * @param data Block of at least `PASS_FLOATS` floats
 * @param parameters Parameters of the pass
 * @param colors Resolves the fog color
 */
export function packPassParameters(
    data: Float32Array,
    parameters: Readonly<RenderPassParameters>,
    colors: ColorCache,
): void {
    data[0] = parameters.cameraX;
    data[1] = parameters.cameraY;
    data[2] = parameters.cameraZ;
    data[3] = parameters.exposure;
    if (parameters.fogMode > 0) {
        const fog = colors.linear(parameters.fogColor);
        data[4] = fog[0];
        data[5] = fog[1];
        data[6] = fog[2];
    }
    data[7] = parameters.fogMode;
    data[8] = parameters.fogNear;
    data[9] = parameters.fogFar;
    data[10] = parameters.fogDensity;
    data[11] = TONE_MAPPING_CODES[parameters.toneMapping] ?? 0;
    data[12] = parameters.time;
}

/**
 * Writes the base color of a material into `out[at..at + 4)`: linear RGB, and alpha times both opacities.
 *
 * @internal
 */
export function packBaseColor(
    out: Float32Array,
    at: number,
    material: BrioMaterial,
    opacity: number,
    colors: ColorCache,
): void {
    const color = colors.linear(material.color);
    out[at] = color[0];
    out[at + 1] = color[1];
    out[at + 2] = color[2];
    out[at + 3] = color[3] * material.opacity * opacity;
}

/** Writes the emitted light of a material into `out[at..at + 3)` (linear RGB times intensity). @internal */
export function packEmissive(
    out: Float32Array,
    at: number,
    material: BrioMaterial,
    colors: ColorCache,
): void {
    if (material.emissive !== "#000000" && material.emissiveIntensity > 0) {
        const e = colors.linear(material.emissive);
        const k = material.emissiveIntensity * e[3];
        out[at] = e[0] * k;
        out[at + 1] = e[1] * k;
        out[at + 2] = e[2] * k;
    } else {
        out[at] = 0;
        out[at + 1] = 0;
        out[at + 2] = 0;
    }
}
