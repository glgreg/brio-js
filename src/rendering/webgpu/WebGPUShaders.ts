import type { BrioShaderHooks } from "../../assets/BrioShader";
import {
    FEATURE_ALPHA_TEST,
    FEATURE_FLAT,
    FEATURE_LIT,
    FEATURE_MAP,
    FEATURE_PREMULTIPLIED_MAP,
    FEATURE_SHADOW,
    FEATURE_STANDARD,
} from "../gpu/MaterialFeatures";
import { MAX_DIRECTIONAL_LIGHTS, MAX_PUNCTUAL_LIGHTS } from "../lighting";

// The WGSL twins of the GLSL sources in `WebGL2Backend.ts`. Names, order and formulas follow the GLSL, and both read
// the same uniform layouts (`gpu/FrameBlocks.ts`): a change to one shading formula goes into both files, and the
// browser parity tests (`e2e/webgpu/`) compare the two images.

/** Instances carry a color tint. WebGPU draws are always instanced, so only the tint needs a variant. @internal */
export const FEATURE_TINT = 128;

/** Line replaced by the `BrioShader` vertex hook. */
const VERTEX_HOOK_MARKER = "//<brio-vertex-hook>";
/** Line replaced by the `BrioShader` fragment (surface) hook. */
const SURFACE_HOOK_MARKER = "//<brio-surface-hook>";

const PASS = `
struct BrioPass {
    cameraPosition: vec4f, // w: exposure
    fogColor: vec4f,       // w: mode
    fogParams: vec4f,      // near, far, density, tone mapping
    timeParams: vec4f,     // time, encode sRGB
    viewProj: mat4x4f,
    shadowMatrix: mat4x4f,
    shadowParams: vec4f,   // depth bias, normal bias, texel, light index
    shadowStrength: vec4f,
};
@group(0) @binding(0) var<uniform> frame: BrioPass;
var<private> TIME: f32;
var<private> CAMERA_POSITION: vec3f;
`;

const VERTEX = `${PASS}
#ifdef USE_VERTEX_HOOK
${VERTEX_HOOK_MARKER}
#ifdef VERTEX_PARAMETERS
@group(1) @binding(4) var<uniform> parameters: BrioParameters;
#endif
#endif
struct VertexIn {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
    @location(2) uv: vec2f,
    @location(3) w0: vec4f, @location(4) w1: vec4f, @location(5) w2: vec4f, @location(6) w3: vec4f,
    @location(7) n0: vec3f, @location(8) n1: vec3f, @location(9) n2: vec3f,
#ifdef USE_TINT
    @location(10) tint: vec3f,
#endif
};
struct Varyings {
    @builtin(position) clip: vec4f,
    @location(0) normal: vec3f,
    @location(1) worldPosition: vec3f,
    @location(2) uv: vec2f,
#ifdef USE_TINT
    @location(3) tint: vec3f,
#endif
};
@vertex fn vs(in: VertexIn) -> Varyings {
    TIME = frame.timeParams.x;
    CAMERA_POSITION = frame.cameraPosition.xyz;
    var position = in.position;
    var normal = in.normal;
#ifdef USE_VERTEX_HOOK
    vertex(&position, &normal);
#endif
    let world = mat4x4f(in.w0, in.w1, in.w2, in.w3) * vec4f(position, 1.0);
    var out: Varyings;
    out.worldPosition = world.xyz;
    out.normal = mat3x3f(in.n0, in.n1, in.n2) * normal;
    out.uv = in.uv;
#ifdef USE_TINT
    out.tint = in.tint;
#endif
    out.clip = frame.viewProj * world;
    return out;
}`;

const FRAGMENT = `${PASS}
struct Material {
    color: vec4f,
    emissive: vec4f,  // w: alpha cutoff
    surface: vec4f,   // roughness, metalness
};
@group(1) @binding(0) var<uniform> material: Material;
#ifdef USE_MAP
@group(1) @binding(1) var map: texture_2d<f32>;
@group(1) @binding(2) var mapSampler: sampler;
#endif
#ifdef USE_LIGHTING
struct BrioLights {
    ambient: vec4f, sky: vec4f, ground: vec4f, count: vec4f,
    dirDirection: array<vec4f, ${MAX_DIRECTIONAL_LIGHTS}>, dirColor: array<vec4f, ${MAX_DIRECTIONAL_LIGHTS}>,
    punctualPosition: array<vec4f, ${MAX_PUNCTUAL_LIGHTS}>, punctualColor: array<vec4f, ${MAX_PUNCTUAL_LIGHTS}>,
    punctualDirection: array<vec4f, ${MAX_PUNCTUAL_LIGHTS}>, punctualCone: array<vec4f, ${MAX_PUNCTUAL_LIGHTS}>,
};
@group(0) @binding(1) var<uniform> lights: BrioLights;
#endif
#ifdef USE_SHADOW
@group(0) @binding(2) var shadowMap: texture_depth_2d;
@group(0) @binding(3) var shadowSampler: sampler_comparison;
#endif
const PI = 3.141592653589793;
struct BrioSurface {
    baseColor: vec3f, opacity: f32, normal: vec3f, emissive: vec3f,
    roughness: f32, metalness: f32, worldPosition: vec3f, uv: vec2f,
};
#ifdef USE_SURFACE_HOOK
${SURFACE_HOOK_MARKER}
#ifdef FRAGMENT_PARAMETERS
@group(1) @binding(3) var<uniform> parameters: BrioParameters;
#endif
#endif
fn linearToSrgb(c: vec3f) -> vec3f {
    return select(pow(c, vec3f(0.41666)) * 1.055 - vec3f(0.055), c * 12.92, c <= vec3f(0.0031308));
}
#ifdef USE_LIGHTING
// Distance falloff 1 / d^decay, windowed to zero at the range (KHR_lights_punctual), times the spot cone
fn punctualAttenuation(i: i32, dist: f32, toLight: vec3f) -> f32 {
    let range = lights.punctualPosition[i].w;
    var attenuation = 1.0 / max(pow(dist, lights.punctualCone[i].y), 1e-4);
    if (range > 0.0) {
        let ratio = dist / range;
        let window = clamp(1.0 - ratio * ratio * ratio * ratio, 0.0, 1.0);
        attenuation *= window * window;
    }
    if (lights.punctualColor[i].w > 1.5) {
        let cosAngle = dot(-toLight, lights.punctualDirection[i].xyz);
        let cosOuter = lights.punctualDirection[i].w;
        let t = clamp((cosAngle - cosOuter) / max(lights.punctualCone[i].x - cosOuter, 1e-4), 0.0, 1.0);
        attenuation *= t * t;
    }
    return attenuation;
}
#ifdef STANDARD_SHADING
fn distributionGGX(NoH: f32, alpha: f32) -> f32 {
    let a2 = alpha * alpha;
    let d = NoH * NoH * (a2 - 1.0) + 1.0;
    return a2 / (PI * d * d);
}
fn visibilitySmithGGXCorrelated(NoV: f32, NoL: f32, alpha: f32) -> f32 {
    let a2 = alpha * alpha;
    let gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
    let gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
    return 0.5 / max(gv + gl, 1e-5);
}
// Lambert diffuse plus GGX specular of one source, both scaled by PI (see the GLSL twin)
fn shadeStandard(N: vec3f, V: vec3f, L: vec3f, radiance: vec3f, diffuseColor: vec3f, f0: vec3f, alpha: f32) -> vec3f {
    let NoL = max(dot(N, L), 0.0);
    if (NoL <= 0.0) { return vec3f(0.0); }
    let H = normalize(L + V);
    let NoV = max(dot(N, V), 1e-4);
    let NoH = max(dot(N, H), 0.0);
    let VoH = max(dot(V, H), 0.0);
    let F = f0 + (1.0 - f0) * pow(1.0 - VoH, 5.0);
    let specular = F * (distributionGGX(NoH, alpha) * visibilitySmithGGXCorrelated(NoV, NoL, alpha) * PI);
    return radiance * NoL * ((1.0 - F) * diffuseColor + specular);
}
// Split-sum environment BRDF approximation (Karis, "Physically Based Shading on Mobile")
fn environmentBRDF(f0: vec3f, roughness: f32, NoV: f32) -> vec3f {
    let r = roughness * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
    let a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
    let ab = vec2f(-1.04, 1.04) * a004 + r.zw;
    return f0 * ab.x + ab.y;
}
#endif
#endif
#ifdef USE_SHADOW
// 3x3 percentage-closer filtering on top of the hardware 2x2 comparison, so edges stay soft
fn shadowFactor(normal: vec3f, worldPosition: vec3f) -> f32 {
    let coord = frame.shadowMatrix * vec4f(worldPosition + normal * frame.shadowParams.y, 1.0);
    let ndc = coord.xyz / coord.w;
    // Texture rows run top-down and clip depth is already 0..1
    let p = vec3f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5, ndc.z);
    if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) { return 1.0; }
    let depth = p.z - frame.shadowParams.x;
    var sum = 0.0;
    for (var x = -1; x <= 1; x++) {
        for (var y = -1; y <= 1; y++) {
            // Level variant: the early return above makes the control flow non-uniform
            sum += textureSampleCompareLevel(shadowMap, shadowSampler, p.xy + vec2f(f32(x), f32(y)) * frame.shadowParams.z, depth);
        }
    }
    return mix(1.0, sum / 9.0, frame.shadowStrength.x);
}
#endif
fn toneMap(input: vec3f, mode: f32) -> vec3f {
    var color = input;
    if (mode < 0.5) { return color; }
    if (mode < 1.5) { return color / (1.0 + color); }
    if (mode < 2.5) {
        // ACES filmic fitted curve (Narkowicz)
        color *= 0.6;
        return clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
    }
    if (mode < 3.5) {
        // AgX base contrast approximation (sigmoid fit of the AgX transform)
        const agxIn = mat3x3f(0.842479, 0.0423304, 0.0423738, 0.0784336, 0.878468, 0.0784336, 0.0792237, 0.0791661, 0.879142);
        const agxOut = mat3x3f(1.19688, -0.0528969, -0.0529716, -0.0980209, 1.15190, -0.0980435, -0.0990297, -0.0989612, 1.15107);
        var x = agxIn * max(color, vec3f(1e-10));
        x = clamp((log2(x) + 12.47393) / 16.5, vec3f(0.0), vec3f(1.0));
        let x2 = x * x;
        let x4 = x2 * x2;
        x = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
        return clamp(pow(max(agxOut * x, vec3f(0.0)), vec3f(2.2)), vec3f(0.0), vec3f(1.0));
    }
    // Khronos PBR Neutral
    const startCompression = 0.8 - 0.04;
    const desaturation = 0.15;
    let x = min(color.r, min(color.g, color.b));
    let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
    color -= offset;
    let peak = max(color.r, max(color.g, color.b));
    if (peak < startCompression) { return color; }
    let d = 1.0 - startCompression;
    let newPeak = 1.0 - d * d / (peak + d - startCompression);
    color *= newPeak / peak;
    let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
    return mix(color, vec3f(newPeak), g);
}
struct FragmentIn {
    @builtin(front_facing) frontFacing: bool,
    @location(0) normal: vec3f,
    @location(1) worldPosition: vec3f,
    @location(2) uv: vec2f,
#ifdef USE_TINT
    @location(3) tint: vec3f,
#endif
};
@fragment fn fs(in: FragmentIn) -> @location(0) vec4f {
    TIME = frame.timeParams.x;
    CAMERA_POSITION = frame.cameraPosition.xyz;
    var base = material.color;
#ifdef USE_TINT
    base = vec4f(base.rgb * in.tint, base.a);
#endif
#ifdef USE_MAP
#ifdef PREMULTIPLIED_MAP
    // Row 0 of a render target is its top here and its bottom in WebGL: flip V, so both show the same picture
    var texel = textureSample(map, mapSampler, vec2f(in.uv.x, 1.0 - in.uv.y));
    // Render targets hold premultiplied color; the output below multiplies by alpha, so go back to straight alpha
    texel = vec4f(texel.rgb / max(texel.a, 1e-4), texel.a);
#else
    let texel = textureSample(map, mapSampler, in.uv);
#endif
    base *= texel;
#endif
#ifdef FLAT_SHADED
    // Framebuffer Y runs down, so dpdy has the opposite sign of GLSL's dFdy: the operands swap
    var normal = normalize(cross(dpdy(in.worldPosition), dpdx(in.worldPosition)));
#else
    var normal = normalize(in.normal);
    normal = select(-normal, normal, in.frontFacing);
#endif
    var emissive = material.emissive.rgb;
    var surfaceRoughness = material.surface.x;
    var surfaceMetalness = material.surface.y;
#ifdef USE_SURFACE_HOOK
    var hook = BrioSurface(base.rgb, base.a, normal, emissive, surfaceRoughness, surfaceMetalness, in.worldPosition, in.uv);
    surface(&hook);
    base = vec4f(hook.baseColor, hook.opacity);
    normal = normalize(hook.normal);
    emissive = hook.emissive;
    surfaceRoughness = hook.roughness;
    surfaceMetalness = hook.metalness;
#endif
#ifdef USE_ALPHA_TEST
    if (base.a < material.emissive.w) { discard; }
#endif
    var color = base.rgb;
#ifdef USE_LIGHTING
    let hemisphere = normal.y * 0.5 + 0.5;
    let ambient = lights.ambient.rgb + mix(lights.ground.rgb, lights.sky.rgb, hemisphere);
    let directionalCount = i32(lights.count.x);
    let punctualCount = i32(lights.count.y);
#ifdef USE_SHADOW
    let shadow = shadowFactor(normal, in.worldPosition);
    let shadowLight = i32(frame.shadowParams.w);
#else
    let shadow = 1.0;
    let shadowLight = -1;
#endif
#ifdef STANDARD_SHADING
    let V = normalize(frame.cameraPosition.xyz - in.worldPosition);
    let roughness = clamp(surfaceRoughness, 0.03, 1.0);
    let metalness = clamp(surfaceMetalness, 0.0, 1.0);
    let alpha = roughness * roughness;
    let diffuseColor = base.rgb * (1.0 - metalness);
    let f0 = mix(vec3f(0.04), base.rgb, metalness);
    let NoV = max(dot(normal, V), 1e-4);
    let reflected = reflect(-V, normal);
    let skyReflection = mix(lights.ground.rgb, lights.sky.rgb, reflected.y * 0.5 + 0.5) + lights.ambient.rgb;
    var lit = ambient * diffuseColor + skyReflection * environmentBRDF(f0, roughness, NoV);
    for (var i = 0; i < directionalCount; i++) {
        let visibility = select(1.0, shadow, i == shadowLight);
        lit += shadeStandard(normal, V, lights.dirDirection[i].xyz, lights.dirColor[i].rgb * visibility, diffuseColor, f0, alpha);
    }
    for (var i = 0; i < punctualCount; i++) {
        var toLight = lights.punctualPosition[i].xyz - in.worldPosition;
        let dist = max(length(toLight), 1e-4);
        toLight /= dist;
        lit += shadeStandard(normal, V, toLight, lights.punctualColor[i].rgb * punctualAttenuation(i, dist, toLight), diffuseColor, f0, alpha);
    }
    color = lit;
#else
    var irradiance = ambient;
    for (var i = 0; i < directionalCount; i++) {
        let visibility = select(1.0, shadow, i == shadowLight);
        irradiance += lights.dirColor[i].rgb * (max(dot(normal, lights.dirDirection[i].xyz), 0.0) * visibility);
    }
    for (var i = 0; i < punctualCount; i++) {
        var toLight = lights.punctualPosition[i].xyz - in.worldPosition;
        let dist = max(length(toLight), 1e-4);
        toLight /= dist;
        irradiance += lights.punctualColor[i].rgb * (max(dot(normal, toLight), 0.0) * punctualAttenuation(i, dist, toLight));
    }
    color *= irradiance;
#endif
#endif
    color += emissive;
    let fogMode = frame.fogColor.w;
    if (fogMode > 0.5) {
        let dist = length(frame.cameraPosition.xyz - in.worldPosition);
        var fog: f32;
        if (fogMode < 1.5) { fog = clamp((dist - frame.fogParams.x) / max(frame.fogParams.y - frame.fogParams.x, 1e-4), 0.0, 1.0); }
        else if (fogMode < 2.5) { fog = 1.0 - exp(-frame.fogParams.z * dist); }
        else { fog = 1.0 - exp(-(frame.fogParams.z * dist) * (frame.fogParams.z * dist)); }
        color = mix(color, frame.fogColor.rgb, fog);
    }
    color = toneMap(color * frame.cameraPosition.w, frame.fogParams.w);
    // Premultiplied output: sRGB-encoded for the canvas, linear for a render target (its storage encodes)
    let outColor = select(color, linearToSrgb(color), frame.timeParams.y > 0.5);
    return vec4f(outColor * base.a, base.a);
}`;

/** Depth-only vertex shader of the shadow pass. @internal */
export const DEPTH_WGSL = `
@group(0) @binding(0) var<uniform> lightViewProj: mat4x4f;
@vertex fn vs(@location(0) position: vec3f, @location(3) w0: vec4f, @location(4) w1: vec4f, @location(5) w2: vec4f, @location(6) w3: vec4f) -> @builtin(position) vec4f {
    return lightViewProj * (mat4x4f(w0, w1, w2, w3) * vec4f(position, 1.0));
}`;

/**
 * The error material: a solid, unlit magenta drawn instead of a built-in variant that failed, so a broken variant is
 * visible on screen instead of silently missing (D-07).
 *
 * @internal
 */
export const ERROR_MATERIAL_WGSL = `${PASS}
@vertex fn vs(@location(0) position: vec3f, @location(3) w0: vec4f, @location(4) w1: vec4f, @location(5) w2: vec4f, @location(6) w3: vec4f) -> @builtin(position) vec4f {
    return frame.viewProj * (mat4x4f(w0, w1, w2, w3) * vec4f(position, 1.0));
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 0.0, 1.0, 1.0); }`;

/** Fills the scissor rectangle with a color (WebGPU has no region-limited clear). @internal */
export const FILL_WGSL = `
@group(0) @binding(0) var<uniform> color: vec4f;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return color; }`;

/** Draws one mip level from the level above it. @internal */
export const MIPMAP_WGSL = `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
    let uv = vec2f(f32(i & 1u) * 2.0, f32(i >> 1u) * 2.0);
    return V(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(source, linearSampler, v.uv); }`;

/** Instanced sprite quads, placed in canvas pixels: the twin of the shaders of `WebGL2SpriteBatcher`. @internal */
export const SPRITE_WGSL = `
struct Run { invSize: vec4f };
@group(0) @binding(0) var<uniform> run: Run;
@group(1) @binding(0) var image: texture_2d<f32>;
@group(1) @binding(1) var imageSampler: sampler;
struct V {
    @builtin(position) p: vec4f, @location(0) uv: vec2f,
    @location(1) @interpolate(flat, either) uvClamp: vec4f, @location(2) opacity: f32,
};
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) origin: vec2f, @location(1) edges: vec4f, @location(2) uvRect: vec4f, @location(3) opacity: vec2f) -> V {
    let corner = vec2f(f32(i & 1u), f32(i >> 1u));
    let p = origin + edges.xy * corner.x + edges.zw * corner.y;
    let half = 0.5 / vec2f(textureDimensions(image));
    return V(vec4f(p.x * run.invSize.x - 1.0, 1.0 - p.y * run.invSize.y, 0.0, 1.0), mix(uvRect.xy, uvRect.zw, corner),
        vec4f(uvRect.xy + half, uvRect.zw - half), opacity.x);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
    return textureSample(image, imageSampler, clamp(v.uv, v.uvClamp.xy, max(v.uvClamp.xy, v.uvClamp.zw))) * v.opacity;
}`;

/**
 * Selects the lines of `source` for a set of names: `#ifdef X`, `#ifndef X`, `#else` and `#endif`, each on its own line
 * (GLSL variants use the driver's preprocessor, and WGSL has none).
 *
 * @internal
 * @param source WGSL with directives
 * @param defines Names that are defined
 * @returns The WGSL that is left
 */
export function preprocessWgsl(source: string, defines: ReadonlySet<string>): string {
    const out: string[] = [];
    const stack: boolean[] = [];
    for (const line of source.split("\n")) {
        const directive = /^\s*#(ifdef|ifndef|else|endif)\b\s*(\w*)/.exec(line);
        if (!directive) {
            if (!stack.includes(false)) out.push(line);
        } else if (directive[1] === "else") stack.push(!stack.pop());
        else if (directive[1] === "endif") stack.pop();
        else stack.push(defines.has(directive[2]) === (directive[1] === "ifdef"));
    }
    return out.join("\n");
}

/** WGSL modules of one shader variant, and where the user's hooks start in them. @internal */
export interface WgslSources {
    vertex: string;
    fragment: string;
    /** Lines before the hook in the vertex module (compiler messages minus this are lines of the hook). */
    vertexHookOffset: number;
    /** Lines before the hook in the fragment module. */
    fragmentHookOffset: number;
}

/**
 * WGSL sources of the variant with feature bits `features` (`FEATURE_*`), shared by the pipeline cache and the browser
 * test that compiles every variant.
 *
 * @internal
 * @param features `FEATURE_*` bits, with `FEATURE_TINT`
 * @param hooks WGSL hooks of a `BrioShader`
 */
export function buildWgslSources(features: number, hooks?: BrioShaderHooks): WgslSources {
    const defines = new Set<string>();
    if (features & FEATURE_MAP) defines.add("USE_MAP");
    if (features & FEATURE_LIT) defines.add("USE_LIGHTING");
    if (features & FEATURE_FLAT) defines.add("FLAT_SHADED");
    if (features & FEATURE_ALPHA_TEST) defines.add("USE_ALPHA_TEST");
    if (features & FEATURE_STANDARD) defines.add("STANDARD_SHADING");
    if (features & FEATURE_SHADOW) defines.add("USE_SHADOW");
    if (features & FEATURE_PREMULTIPLIED_MAP) defines.add("PREMULTIPLIED_MAP");
    if (features & FEATURE_TINT) defines.add("USE_TINT");
    if (hooks?.vertex) defines.add("USE_VERTEX_HOOK");
    if (hooks?.fragment) defines.add("USE_SURFACE_HOOK");
    if (hooks?.vertex && PARAMETERS_STRUCT.test(hooks.vertex)) defines.add("VERTEX_PARAMETERS");
    if (hooks?.fragment && PARAMETERS_STRUCT.test(hooks.fragment))
        defines.add("FRAGMENT_PARAMETERS");
    const vertex = preprocessWgsl(VERTEX, defines);
    const fragment = preprocessWgsl(FRAGMENT, defines);
    return {
        vertex: vertex.replace(VERTEX_HOOK_MARKER, () => hooks?.vertex ?? ""),
        fragment: fragment.replace(SURFACE_HOOK_MARKER, () => hooks?.fragment ?? ""),
        vertexHookOffset: vertex.split("\n").indexOf(VERTEX_HOOK_MARKER),
        fragmentHookOffset: fragment.split("\n").indexOf(SURFACE_HOOK_MARKER),
    };
}

const PARAMETERS_STRUCT = /\bstruct\s+BrioParameters\s*\{([^}]*)\}/;

/** One field of a hook's `BrioParameters` struct. @internal */
export interface ParameterField {
    /** Name of the field, and of the `material.parameters` entry written into it. */
    readonly name: string;
    /** Floats it holds (1 to 4). */
    readonly size: number;
    /** Offset in floats, by the WGSL uniform layout rules. */
    readonly offset: number;
}

/** Floats of the uniform range that holds the custom parameters of one hook. @internal */
export const MAX_PARAMETER_FLOATS = 64;

/**
 * Fields of the `struct BrioParameters { ... }` that a WGSL hook declares, laid out as the WGSL compiler does.
 *
 * @internal
 * @param source WGSL hook
 * @returns The fields, empty when the hook declares no parameters
 * @throws {Error} When a field has a type that `material.parameters` cannot fill, or the struct is too large
 */
export function parameterLayout(source: string | undefined): readonly ParameterField[] {
    const fields: ParameterField[] = [];
    const code = (source ?? "").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    const body = PARAMETERS_STRUCT.exec(code)?.[1];
    if (body === undefined) return fields;
    let offset = 0;
    for (const field of body.split(",")) {
        const text = field.trim();
        if (text === "") continue;
        const match = /^(\w+)\s*:\s*(?:(f32)|vec([234])(?:f|\s*<\s*f32\s*>))$/.exec(text);
        if (!match) {
            throw new Error(
                `BrioParameters field '${text}' is not supported: use f32, vec2f, vec3f or vec4f.`,
            );
        }
        const size = match[2] ? 1 : Number(match[3]);
        // A vec3f aligns like a vec4f, and the next f32 may use its fourth component
        const align = size === 3 ? 4 : size;
        offset = Math.ceil(offset / align) * align;
        fields.push({ name: match[1], size, offset });
        offset += size;
    }
    if (offset > MAX_PARAMETER_FLOATS) {
        throw new Error(
            `BrioParameters holds ${offset} floats, more than the limit of ${MAX_PARAMETER_FLOATS}.`,
        );
    }
    return fields;
}
