import { vi } from "vitest";
import { RecordedCall } from "./recordingContext";

/** WebGL2 enum values used by `WebGL2Backend` (real values, so assertions read like the spec). */
const CONSTANTS: Record<string, number> = {
    DEPTH_BUFFER_BIT: 0x0100,
    COLOR_BUFFER_BIT: 0x4000,
    LINES: 0x0001,
    TRIANGLES: 0x0004,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    CW: 0x0900,
    CCW: 0x0901,
    BACK: 0x0405,
    CULL_FACE: 0x0b44,
    DEPTH_TEST: 0x0b71,
    SCISSOR_TEST: 0x0c11,
    BLEND: 0x0be2,
    LEQUAL: 0x0203,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    UNIFORM_BUFFER: 0x8a11,
    FLOAT: 0x1406,
    UNSIGNED_BYTE: 0x1401,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    RGBA: 0x1908,
    SRGB8_ALPHA8: 0x8c43,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    REPEAT: 0x2901,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
    NONE: 0,
    FRAMEBUFFER: 0x8d40,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    DEPTH_ATTACHMENT: 0x8d00,
    DEPTH_COMPONENT24: 0x81a6,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_COMPARE_MODE: 0x884c,
    TEXTURE_COMPARE_FUNC: 0x884d,
    COMPARE_REF_TO_TEXTURE: 0x884e,
    POLYGON_OFFSET_FILL: 0x8037,
    TEXTURE1: 0x84c1,
    QUERY_RESULT: 0x8866,
    QUERY_RESULT_AVAILABLE: 0x8867,
    COLOR_ATTACHMENT0: 0x8ce0,
    MAX_COLOR_ATTACHMENTS: 0x8cdf,
    MAX_DRAW_BUFFERS: 0x8824,
    COLOR: 0x1800,
    RGBA8: 0x8058,
    RGBA16F: 0x881a,
    TRIANGLE_STRIP: 0x0005,
    STREAM_DRAW: 0x88e0,
    BROWSER_DEFAULT_WEBGL: 0x9244,
    MAX_TEXTURE_SIZE: 0x0d33,
};

/** A copy of the typed arrays, as the driver makes one: the backend writes new values into the same arrays. */
function snapshot(arg: unknown): unknown {
    if (arg instanceof Float32Array) return arg.slice();
    if (arg instanceof Uint16Array) return arg.slice();
    if (arg instanceof Uint32Array) return arg.slice();
    return arg instanceof Uint8Array ? arg.slice() : arg;
}

/**
 * Creates a fake `WebGL2RenderingContext` that records every call in order. Object-creating calls return
 * unique handles, shader/program status queries succeed, and extensions are unavailable.
 *
 * @returns The fake context, its call log, and helpers to count / filter calls
 */
export function createFakeWebGL2(): {
    gl: WebGL2RenderingContext;
    calls: RecordedCall[];
    count: (name: string) => number;
    callsOf: (name: string) => unknown[][];
    /** Replaces what `gl[name]` returns (calls are still recorded). */
    stub: (name: string, implementation: (...args: unknown[]) => unknown) => void;
    clear: () => void;
} {
    const calls: RecordedCall[] = [];
    let nextHandle = 1;
    const returns: Record<string, (...args: unknown[]) => unknown> = {
        getShaderParameter: () => true,
        getProgramParameter: () => true,
        getUniformLocation: (_program, name) => ({ uniform: name }),
        getUniformBlockIndex: () => 0,
        getExtension: () => null,
        getParameter: (name) => (name === CONSTANTS.MAX_TEXTURE_SIZE ? 4096 : 16),
        getShaderInfoLog: () => "",
        getProgramInfoLog: () => "",
        checkFramebufferStatus: () => CONSTANTS.FRAMEBUFFER_COMPLETE,
    };
    const methods = new Map<string, ReturnType<typeof vi.fn>>();

    const gl = new Proxy(
        {},
        {
            get(_target, prop) {
                if (typeof prop !== "string") return undefined;
                if (prop in CONSTANTS) return CONSTANTS[prop];
                let method = methods.get(prop);
                if (!method) {
                    method = vi.fn((...args: unknown[]) => {
                        calls.push({ name: prop, args: args.map(snapshot) });
                        if (returns[prop]) return returns[prop](...args);
                        if (prop.startsWith("create")) return { handle: nextHandle++, kind: prop };
                        return undefined;
                    });
                    methods.set(prop, method);
                }
                return method;
            },
        },
    ) as WebGL2RenderingContext;

    return {
        gl,
        calls,
        count: (name) => calls.filter((c) => c.name === name).length,
        callsOf: (name) => calls.filter((c) => c.name === name).map((c) => c.args),
        stub: (name, implementation) => {
            returns[name] = implementation;
        },
        clear: () => {
            calls.length = 0;
        },
    };
}

export { CONSTANTS as GL };
