import { describe, expect, it } from "vitest";
import { SHADER_FEATURE_COMBINATIONS } from "../../src/rendering/gpu/MaterialFeatures";
import {
    buildWgslSources,
    FEATURE_TINT,
    MAX_PARAMETER_FLOATS,
    parameterLayout,
    preprocessWgsl,
} from "../../src/rendering/webgpu/WebGPUShaders";

describe("preprocessWgsl()", () => {
    it("keeps the lines of the defined names, nested ones included", () => {
        const source =
            "a\n#ifdef X\nb\n#ifdef Y\nc\n#else\nd\n#endif\n#endif\n#ifndef X\ne\n#endif\nf";
        expect(preprocessWgsl(source, new Set())).toBe("a\ne\nf");
        expect(preprocessWgsl(source, new Set(["X"]))).toBe("a\nb\nd\nf");
        expect(preprocessWgsl(source, new Set(["X", "Y"]))).toBe("a\nb\nc\nf");
        expect(preprocessWgsl(source, new Set(["Y"]))).toBe("a\ne\nf");
    });
});

describe("buildWgslSources()", () => {
    it("leaves no directive and no hook marker in any variant", () => {
        for (const combination of SHADER_FEATURE_COMBINATIONS) {
            for (const features of [combination, combination | FEATURE_TINT]) {
                const { vertex, fragment } = buildWgslSources(features);
                expect(vertex + fragment).not.toMatch(/^\s*#/m);
                expect(vertex).toContain("@vertex");
                expect(fragment).toContain("@fragment");
            }
        }
    });

    it("inserts the hooks after the reported number of lines", () => {
        const sources = buildWgslSources(0, { vertex: "// VERTEX", fragment: "// $& SURFACE" });
        expect(sources.vertex.split("\n")[sources.vertexHookOffset]).toBe("// VERTEX");
        expect(sources.fragment.split("\n")[sources.fragmentHookOffset]).toBe("// $& SURFACE");
    });
});

describe("parameterLayout()", () => {
    it("places fields by the WGSL uniform rules", () => {
        const source = `
            // struct BrioParameters { commented: f32 }
            struct BrioParameters {
                a: f32, // one
                b: vec3f,
                c: f32, /* fills
                the fourth component */
                d: vec2<f32>,
                e: vec4f,
            };`;
        expect(parameterLayout(source)).toEqual([
            { name: "a", size: 1, offset: 0 },
            { name: "b", size: 3, offset: 4 },
            { name: "c", size: 1, offset: 7 },
            { name: "d", size: 2, offset: 8 },
            { name: "e", size: 4, offset: 12 },
        ]);
    });

    it("is empty without a struct", () => {
        expect(parameterLayout(undefined)).toEqual([]);
        expect(parameterLayout("fn surface(s: ptr<function, BrioSurface>) {}")).toEqual([]);
    });

    it("rejects other types and structs that are too large", () => {
        expect(() => parameterLayout("struct BrioParameters { m: mat4x4f }")).toThrow("mat4x4f");
        const fields = Array.from(
            { length: MAX_PARAMETER_FLOATS / 4 + 1 },
            (_, i) => `f${i}: vec4f`,
        );
        expect(() => parameterLayout(`struct BrioParameters { ${fields.join()} }`)).toThrow(
            "limit",
        );
    });
});
