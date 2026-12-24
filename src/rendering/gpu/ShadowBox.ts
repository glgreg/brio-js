import { Matrix4 } from "../../math/index";
import type { LightingEnvironment } from "../lighting";

/**
 * The directional shadow of a pass: the settings of the shadow-casting light and the light-space box that its map
 * covers. The orthographic box (`size` half-width, `distance` deep) is centered on the camera target and snapped to
 * whole texels in light space, so shadow edges do not shimmer when the camera moves.
 *
 * @internal
 */
export class ShadowBox {
    /** Index of the shadow-casting directional light, `-1` when none casts. */
    public light: number = -1;
    /** Point the box is centered on (the camera target). */
    public readonly center = { x: 0, y: 0, z: 0 };
    /** World to light clip space, written by `fit()`. */
    public readonly matrix = Matrix4.create();
    /** Size, distance, resolution, bias, normal bias, strength. */
    readonly #settings = new Float32Array(6);
    readonly #direction = new Float32Array(3);
    readonly #view = Matrix4.create();
    readonly #projection = Matrix4.create();
    readonly #eye = { x: 0, y: 0, z: 0 };
    readonly #up = { x: 0, y: 1, z: 0 };

    /** Width and height of the map in texels. */
    public get resolution(): number {
        return this.#settings[2];
    }

    /** Reads the shadow-casting light of `environment`. */
    public configure(environment: LightingEnvironment): void {
        this.light = environment.shadowLight;
        this.#direction.set(environment.shadowDirection);
        this.#settings.set(environment.shadowSettings);
    }

    /**
     * Computes `matrix` for the current center.
     *
     * @param zeroToOne Clip depth range of the graphics API: `[0, 1]` (WebGPU) instead of `[-1, 1]` (WebGL)
     */
    public fit(zeroToOne: boolean): void {
        const size = this.#settings[0];
        const distance = this.#settings[1];
        const resolution = this.#settings[2];
        const d = this.#direction;
        const center = this.center;
        const eye = this.#eye;
        eye.x = center.x - d[0] * distance * 0.5;
        eye.y = center.y - d[1] * distance * 0.5;
        eye.z = center.z - d[2] * distance * 0.5;
        const up = this.#up;
        const vertical = Math.abs(d[1]) > 0.99;
        up.x = 0;
        up.y = vertical ? 0 : 1;
        up.z = vertical ? 1 : 0;
        const view = this.#view;
        Matrix4.lookAt(view, eye, center, up);
        const texel = (size * 2) / resolution;
        const vx = view[0] * center.x + view[4] * center.y + view[8] * center.z + view[12];
        const vy = view[1] * center.x + view[5] * center.y + view[9] * center.z + view[13];
        view[12] -= vx - Math.round(vx / texel) * texel;
        view[13] -= vy - Math.round(vy / texel) * texel;
        const projection = this.#projection;
        if (zeroToOne) Matrix4.orthographicZO(projection, -size, size, -size, size, 0, distance);
        else Matrix4.orthographic(projection, -size, size, -size, size, 0, distance);
        Matrix4.multiply(this.matrix, projection, view);
    }

    /**
     * Writes what the shaders read besides the matrix into `out[at..at + 5)`: depth bias, normal bias (world units),
     * texel size, index of the light, strength.
     */
    public packParameters(out: Float32Array, at: number): void {
        const settings = this.#settings;
        out[at] = settings[3];
        out[at + 1] = settings[4];
        out[at + 2] = 1 / settings[2];
        out[at + 3] = this.light;
        out[at + 4] = settings[5];
    }
}
