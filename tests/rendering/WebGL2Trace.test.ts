import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    buildShaderSources,
    ERROR_MATERIAL_SHADERS,
    SHADOW_DEPTH_INSTANCED_SHADERS,
    SHADOW_DEPTH_SHADERS,
    WebGL2Backend,
} from "../../src/rendering/WebGL2Backend";
import { SHADER_FEATURE_COMBINATIONS } from "../../src/rendering/gpu/MaterialFeatures";
import { stubCanvasContext } from "../helpers/canvas";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { createRecordingContext, type RecordedCall } from "../helpers/recordingContext";
import { RENDER_SCENES } from "../helpers/renderScenes";

// The safety net of the code shared with other GPU backends (`src/rendering/gpu/`): the ordered WebGL2 calls and the
// uploaded data of a fixed set of scenes, compared with a stored trace. A refactor must not change it. A change made
// on purpose (a new uniform, another state order) updates the files with `npx vitest run WebGL2Trace -u`, and the
// diff shows what the driver now receives.

const NAMES = new Map(Object.entries(GL).map(([name, value]) => [value, name]));

function sha(text: string): string {
    return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** One number, rounded so the last bits of `Math.sin()` and friends do not depend on the JavaScript engine. */
function round(value: number): string {
    return String(Number(value.toPrecision(5)) + 0);
}

/** One argument as text: GL constants by name, typed arrays by length and hash, objects by their handle. */
function describeArgument(value: unknown, constants: boolean): string {
    if (typeof value === "number") {
        const name = constants && value > 1 ? NAMES.get(value) : undefined;
        return name ?? round(value);
    }
    if (typeof value === "string") return value.length > 40 ? `text:${sha(value)}` : `"${value}"`;
    if (ArrayBuffer.isView(value) && "length" in value) {
        const values = Array.from(value as Float32Array, round);
        return values.length <= 9 ? `[${values}]` : `${values.length}:${sha(values.join())}`;
    }
    if (Array.isArray(value)) return `[${value.map((v) => describeArgument(v, constants))}]`;
    if (typeof value === "object" && value !== null) {
        if ("handle" in value) return `#${value.handle}`;
        if ("uniform" in value) return `${value.uniform}`;
        if ("tagName" in value) return "canvas";
        return "object";
    }
    return String(value);
}

function describeCalls(calls: readonly RecordedCall[], constants: boolean): string {
    return calls
        .map((c) => `${c.name}(${c.args.map((a) => describeArgument(a, constants)).join(", ")})`)
        .join("\n");
}

describe("WebGL2 call trace", () => {
    let gl: ReturnType<typeof createFakeWebGL2>;
    let canvas: ReturnType<typeof createRecordingContext>;

    beforeEach(() => {
        gl = createFakeWebGL2();
        canvas = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? gl.gl : canvas.ctx));
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    for (const [name, draw] of Object.entries(RENDER_SCENES)) {
        it(`draws '${name}' with the stored calls`, async () => {
            const surface = document.createElement("canvas");
            surface.width = 321;
            surface.height = 240;
            const backend = new WebGL2Backend();
            expect(await backend.init(surface)).toBe(true);
            draw(backend);
            const stats = JSON.stringify(backend.stats);
            backend.dispose();
            const text = `${describeCalls(gl.calls, true)}\n--- 2D canvas\n${describeCalls(canvas.calls, false)}\n--- stats\n${stats}\n`;
            await expect(text).toMatchFileSnapshot(`./__snapshots__/webgl2-${name}.trace.txt`);
        });
    }
});

describe("GLSL sources", () => {
    it("generates the stored source for every feature combination", async () => {
        const hooks = { vertex: "/* vertex hook */", fragment: "/* fragment hook */" };
        const lines: string[] = [];
        const add = (name: string, s: { vertex: string; fragment: string }): number =>
            lines.push(`${name} ${sha(s.vertex)} ${sha(s.fragment)}`);
        for (const features of SHADER_FEATURE_COMBINATIONS) {
            add(`${features}`, buildShaderSources(features));
            add(`${features}+hooks`, buildShaderSources(features, hooks));
        }
        add("shadow", SHADOW_DEPTH_SHADERS);
        add("shadow-instanced", SHADOW_DEPTH_INSTANCED_SHADERS);
        add("error", ERROR_MATERIAL_SHADERS);
        await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(
            "./__snapshots__/webgl2-glsl.hashes.txt",
        );
    });
});
