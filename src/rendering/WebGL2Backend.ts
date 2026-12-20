import { BrioConsole } from "../debugging/BrioConsole";
import { BrioMaterial } from "../assets/BrioMaterial";
import { packStateKey, RenderList, type RenderItem } from "./gpu/RenderList";
import { BrioMesh } from "../assets/BrioMesh";
import { BrioTexture } from "../assets/BrioTexture";
import type { BrioShader } from "../assets/BrioShader";
import { ViewportRect } from "../core/BrioViewport";
import { Mat4, Matrix4 } from "../math/index";
import { BrioLight } from "../objects/BrioLight";
import { parseCanvasColor, srgbToLinear } from "./color";
import {
    RenderBackend,
    RenderBackendStats,
    RenderBackendType,
    RenderCapabilities,
    RenderPassDescriptor,
    RenderPassParameters,
    SHADOW_CAST,
    SHADOW_RECEIVE,
    type SpriteDraw,
} from "./contracts/RenderBackend";
import {
    INSTANCE_FLOATS,
    type RenderSubmission,
    type SubmittedInstances,
} from "./gpu/RenderSubmission";
import { isRenderTarget, renderTargetAttachment, type BrioRenderTarget } from "./BrioRenderTarget";
import { WebGL2SpriteBatcher } from "./WebGL2SpriteBatcher";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    LightingEnvironment,
    MAX_DIRECTIONAL_LIGHTS,
    MAX_PUNCTUAL_LIGHTS,
} from "./lighting";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Uniform buffer binding point of the `BrioLights` block. */
const LIGHTS_BINDING = 0;
/** Uniform buffer binding point of the `BrioPass` block (camera position, fog, tone mapping, exposure). */
const PASS_BINDING = 1;
/** Offset of the punctual light arrays in `BrioLights` (after ambient, sky, ground, counts and directional lights). */
const PUNCTUAL_OFFSET = 16 + MAX_DIRECTIONAL_LIGHTS * 8;
/**
 * `BrioLights` std140 layout: ambient, sky, ground, counts (vec4 each), directional directions and colors (vec4 per
 * light), then punctual positions, colors, directions and cones (vec4 per light).
 */
const LIGHTS_FLOATS = PUNCTUAL_OFFSET + MAX_PUNCTUAL_LIGHTS * 16;
/**
 * `BrioPass` std140 layout: camera position + exposure, fog color + mode, fog near / far / density + tone mapping,
 * game time (`TIME`), then the view-projection matrix of the pass (one upload per pass instead of one per program).
 */
const PASS_FLOATS = 32;
/** Offset of the view-projection matrix in the `BrioPass` data. */
const PASS_VIEW_PROJ = 16;

/** Capabilities before `init()` reads the device limits (WebGL2 guarantees 4 color attachments). */
const WEBGL2_CAPABILITIES: RenderCapabilities = Object.freeze({
    gpu: true,
    textures: true,
    depthBuffer: true,
    shadows: true,
    shadowMapReuse: true,
    customShaders: true,
    gpuTimer: true,
    maxColorAttachments: 4,
    floatRenderTargets: false,
    sprites2D: true,
});

/** Clear value of the extra color attachments of a render target. */
const ZERO_COLOR = new Float32Array(4);

/** Internal formats of `RenderTargetColorFormat`. */
const COLOR_FORMATS = {
    srgba8: 0x8c43, // SRGB8_ALPHA8
    rgba8: 0x8058, // RGBA8
    rgba16f: 0x881a, // RGBA16F
} as const;

/** GPU copy of one `BrioRenderTarget`. */
interface GpuRenderTarget {
    framebuffer: WebGLFramebuffer;
    colors: WebGLTexture[];
    depth: WebGLTexture | null;
    /** `BrioRenderTarget.version` the copy was allocated for. */
    version: number;
    /** Every color attachment, enabled while a pass clears them (multiple attachments only). */
    drawAll: number[] | undefined;
    /** Only the first attachment, enabled while built-in programs draw (they write one output). */
    drawFirst: number[] | undefined;
}
/** `uFogParams.w` value of each tone mapping operator. */
const TONE_MAPPING_CODES: Readonly<Record<RenderPassParameters["toneMapping"], number>> = {
    none: 0,
    reinhard: 1,
    aces: 2,
    agx: 3,
    neutral: 4,
};
/** `gl.INVALID_INDEX`: returned by `getUniformBlockIndex` when a program does not use the block. */
const INVALID_INDEX = 0xffffffff;
/** Upper bound of anisotropic filtering samples requested for textures. */
const MAX_ANISOTROPY = 8;

/** Fixed attribute locations, so one VAO per mesh works with every program variant. */
const ATTR_POSITION = 0;
const ATTR_NORMAL = 1;
const ATTR_UV = 2;
/**
 * Per-instance world matrix of instanced draws: a `mat4` attribute takes locations 3 to 6 (with the normal matrix,
 * 3 to 9 are reserved for instancing, 10 for the instance tint; new mesh attributes go from 11).
 */
const ATTR_INSTANCE_WORLD = 3;
/** Per-instance normal matrix of instanced draws: a `mat3` attribute takes locations 7 to 9. */
const ATTR_INSTANCE_NORMAL = 7;
/**
 * Per-instance color tint of `BrioInstancedMesh` draws (linear RGB). Disabled in the other vertex arrays, so it reads
 * the constant white set in `#setupContext()`.
 */
const ATTR_INSTANCE_COLOR = 10;
/** Instance buffer layout (`INSTANCE_FLOATS` per instance): world matrix (16), then normal matrix (9). */
const INSTANCE_STRIDE = INSTANCE_FLOATS * 4;

/**
 * Most instances one instanced draw holds (R-08); a longer run of one mesh and material is split into several draws,
 * so the instance buffer stays at 200 KB.
 *
 * @internal
 */
export const MAX_INSTANCES_PER_DRAW = 2048;

/**
 * Shortest run of opaque items sharing mesh, material and program that `autoInstancing` draws with one instanced
 * call; shorter runs keep one draw per item. Decided by benchmark (R-08, rendering stone): pairs gained nothing,
 * runs of three and more did.
 *
 * @internal
 */
export const MIN_AUTO_INSTANCES = 3;

/** Program variant feature bits (one compiled program per combination in use). */
const FEATURE_MAP = 1;
const FEATURE_LIT = 2;
const FEATURE_FLAT = 4;
const FEATURE_ALPHA_TEST = 8;
const FEATURE_STANDARD = 16;
const FEATURE_SHADOW = 32;
/** The map is a render target attachment, which holds premultiplied color. */
const FEATURE_PREMULTIPLIED_MAP = 64;
/** Instanced draw: the world and normal matrices come from per-instance attributes (vertex shader only). */
const FEATURE_INSTANCED = 128;
/** Program cache key span per custom shader: `features + FEATURE_KEY_SPAN * shader.id`. */
const FEATURE_KEY_SPAN = 256;

/**
 * GLSL sources of the program variant with feature bits `features` (`FEATURE_*`), shared by the program cache and
 * the offline shader validation test.
 *
 * @internal
 */
export function buildShaderSources(
    features: number,
    hooks?: { readonly fragment?: string; readonly vertex?: string },
): { vertex: string; fragment: string } {
    const defines: string[] = [];
    if (features & FEATURE_MAP) defines.push("#define USE_MAP");
    if (features & FEATURE_LIT) defines.push("#define USE_LIGHTING");
    if (features & FEATURE_FLAT) defines.push("#define FLAT_SHADED");
    if (features & FEATURE_ALPHA_TEST) defines.push("#define USE_ALPHA_TEST");
    if (features & FEATURE_STANDARD) defines.push("#define STANDARD_SHADING");
    if (features & FEATURE_SHADOW) defines.push("#define USE_SHADOW");
    if (features & FEATURE_PREMULTIPLIED_MAP) defines.push("#define PREMULTIPLIED_MAP");
    let vertex = VERTEX_SHADER;
    let fragment = FRAGMENT_SHADER;
    const vertexDefines: string[] = [];
    if (features & FEATURE_INSTANCED) {
        vertexDefines.push("#define USE_INSTANCING");
        // The fragment stage multiplies the per-instance color
        defines.push("#define USE_INSTANCING");
    }
    if (hooks?.vertex) {
        vertexDefines.push("#define USE_VERTEX_HOOK");
        vertex = vertex.replace(VERTEX_HOOK_MARKER, () => `#line 1 1\n${hooks.vertex}\n#line 0 0`);
    }
    if (hooks?.fragment) {
        defines.push("#define USE_SURFACE_HOOK");
        // Source string 1 holds the hook, so driver errors report lines of the user's code
        fragment = fragment.replace(
            SURFACE_HOOK_MARKER,
            () => `#line 1 1\n${hooks.fragment}\n#line 0 0`,
        );
    }
    return {
        vertex: `#version 300 es\n${vertexDefines.join("\n")}\n${vertex}`,
        fragment: `#version 300 es\n${defines.join("\n")}\n${fragment}`,
    };
}

/** Depth-only program of the shadow pass (positions transformed into the light's clip space). @internal */
export const SHADOW_DEPTH_SHADERS = {
    vertex: `#version 300 es
layout(location = 0) in vec3 aPosition;
uniform mat4 uLightViewProj;
uniform mat4 uWorld;
void main() {
    gl_Position = uLightViewProj * (uWorld * vec4(aPosition, 1.0));
}`,
    fragment: `#version 300 es
precision mediump float;
void main() {}`,
};

/**
 * Depth-only program of the shadow pass for instanced draws (R-08): the world matrix is an instance attribute.
 *
 * @internal
 */
export const SHADOW_DEPTH_INSTANCED_SHADERS = {
    vertex: `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = ${ATTR_INSTANCE_WORLD}) in mat4 aWorld;
uniform mat4 uLightViewProj;
void main() {
    gl_Position = uLightViewProj * (aWorld * vec4(aPosition, 1.0));
}`,
    fragment: SHADOW_DEPTH_SHADERS.fragment,
};

/**
 * Program of the error material: a solid, unlit magenta drawn instead of a built-in program that failed to compile
 * or link, so a broken variant is visible on screen instead of silently missing (D-07). @internal
 */
export const ERROR_MATERIAL_SHADERS = {
    vertex: `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(std140) uniform BrioPass {
    vec4 uCameraPosition;
    vec4 uFogColor;
    vec4 uFogParams;
    vec4 uTimeParams;
    mat4 uViewProj;
};
uniform mat4 uWorld;
void main() {
    gl_Position = uViewProj * (uWorld * vec4(aPosition, 1.0));
}`,
    fragment: `#version 300 es
precision mediump float;
out vec4 fragColor;
void main() {
    fragColor = vec4(1.0, 0.0, 1.0, 1.0);
}`,
};

/** Every feature combination the backend can request (for validation tests). @internal */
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

/** Line replaced by the `BrioShader` vertex hook. */
const VERTEX_HOOK_MARKER = "// <brio-vertex-hook>";
/** Line replaced by the `BrioShader` fragment (surface) hook. */
const SURFACE_HOOK_MARKER = "// <brio-surface-hook>";

const VERTEX_SHADER = `
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
#ifdef USE_INSTANCING
// Instanced draw (R-08): one world and normal matrix per instance. Hooks that read uWorld keep working
layout(location = ${ATTR_INSTANCE_WORLD}) in mat4 aWorld;
layout(location = ${ATTR_INSTANCE_NORMAL}) in mat3 aNormalMatrix;
layout(location = ${ATTR_INSTANCE_COLOR}) in vec3 aInstanceColor;
out vec3 vInstanceColor;
#define uWorld aWorld
#define uNormalMatrix aNormalMatrix
#else
uniform mat4 uWorld;
uniform mat3 uNormalMatrix;
#endif
out vec3 vNormal;
out vec3 vWorldPosition;
out vec2 vUv;
layout(std140) uniform BrioPass {
    vec4 uCameraPosition;
    vec4 uFogColor;
    vec4 uFogParams;
    vec4 uTimeParams;
    mat4 uViewProj;
};
#ifdef USE_VERTEX_HOOK
#define TIME uTimeParams.x
#define CAMERA_POSITION uCameraPosition.xyz
${VERTEX_HOOK_MARKER}
#endif
void main() {
    vec3 position = aPosition;
    vec3 normal = aNormal;
#ifdef USE_VERTEX_HOOK
    vertex(position, normal);
#endif
    vec4 worldPosition = uWorld * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    vNormal = uNormalMatrix * normal;
    vUv = aUv;
#ifdef USE_INSTANCING
    vInstanceColor = aInstanceColor;
#endif
    gl_Position = uViewProj * worldPosition;
}`;

const FRAGMENT_SHADER = `
precision highp float;
in vec3 vNormal;
in vec3 vWorldPosition;
in vec2 vUv;
#ifdef USE_INSTANCING
in vec3 vInstanceColor;
#endif
uniform vec4 uColor;
uniform sampler2D uMap;
uniform float uAlphaCutoff;
uniform vec3 uEmissive;
uniform vec2 uRoughnessMetalness;
#ifdef USE_SHADOW
uniform highp sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
// x: depth bias, y: normal bias (world units), z: texel size, w: index of the shadow-casting directional light
uniform vec4 uShadowParams;
uniform float uShadowStrength;
#endif
layout(std140) uniform BrioPass {
    vec4 uCameraPosition;
    vec4 uFogColor;
    vec4 uFogParams;
    vec4 uTimeParams;
    mat4 uViewProj;
};
#ifdef USE_LIGHTING
layout(std140) uniform BrioLights {
    vec4 uAmbient;
    vec4 uSkyColor;
    vec4 uGroundColor;
    vec4 uLightCount;
    vec4 uDirLightDirection[${MAX_DIRECTIONAL_LIGHTS}];
    vec4 uDirLightColor[${MAX_DIRECTIONAL_LIGHTS}];
    vec4 uPunctualPosition[${MAX_PUNCTUAL_LIGHTS}];
    vec4 uPunctualColor[${MAX_PUNCTUAL_LIGHTS}];
    vec4 uPunctualDirection[${MAX_PUNCTUAL_LIGHTS}];
    vec4 uPunctualCone[${MAX_PUNCTUAL_LIGHTS}];
};
#endif
out vec4 fragColor;

const float PI = 3.141592653589793;
#define TIME uTimeParams.x
#define CAMERA_POSITION uCameraPosition.xyz

#ifdef USE_SURFACE_HOOK
struct BrioSurface {
    vec3 baseColor;
    float opacity;
    vec3 normal;
    vec3 emissive;
    float roughness;
    float metalness;
    vec3 worldPosition;
    vec2 uv;
};
${SURFACE_HOOK_MARKER}
#endif

vec3 linearToSrgb(vec3 c) {
    return mix(pow(c, vec3(0.41666)) * 1.055 - vec3(0.055), c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
}

#ifdef USE_LIGHTING
// Distance falloff 1 / d^decay, windowed to zero at the range (KHR_lights_punctual), times the spot cone
float punctualAttenuation(int i, float dist, vec3 toLight) {
    float range = uPunctualPosition[i].w;
    float attenuation = 1.0 / max(pow(dist, uPunctualCone[i].y), 1e-4);
    if (range > 0.0) {
        float ratio = dist / range;
        float window = clamp(1.0 - ratio * ratio * ratio * ratio, 0.0, 1.0);
        attenuation *= window * window;
    }
    if (uPunctualColor[i].w > 1.5) {
        float cosAngle = dot(-toLight, uPunctualDirection[i].xyz);
        float cosOuter = uPunctualDirection[i].w;
        float t = clamp((cosAngle - cosOuter) / max(uPunctualCone[i].x - cosOuter, 1e-4), 0.0, 1.0);
        attenuation *= t * t;
    }
    return attenuation;
}

#ifdef STANDARD_SHADING
float distributionGGX(float NoH, float alpha) {
    float a2 = alpha * alpha;
    float d = NoH * NoH * (a2 - 1.0) + 1.0;
    return a2 / (PI * d * d);
}

float visibilitySmithGGXCorrelated(float NoV, float NoL, float alpha) {
    float a2 = alpha * alpha;
    float gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
    float gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
    return 0.5 / max(gv + gl, 1e-5);
}

vec3 fresnelSchlick(vec3 f0, float VoH) {
    return f0 + (1.0 - f0) * pow(1.0 - VoH, 5.0);
}

// Light of one source with radiance \`radiance\` from direction \`L\`: Lambert diffuse plus GGX specular. Light
// intensities keep the Lambert convention of the other shading models (intensity 1 lights a white surface fully),
// so both terms are scaled by PI.
vec3 shadeStandard(vec3 N, vec3 V, vec3 L, vec3 radiance, vec3 diffuseColor, vec3 f0, float alpha) {
    float NoL = max(dot(N, L), 0.0);
    if (NoL <= 0.0) return vec3(0.0);
    vec3 H = normalize(L + V);
    float NoV = max(dot(N, V), 1e-4);
    float NoH = max(dot(N, H), 0.0);
    float VoH = max(dot(V, H), 0.0);
    vec3 F = fresnelSchlick(f0, VoH);
    vec3 specular = F * (distributionGGX(NoH, alpha) * visibilitySmithGGXCorrelated(NoV, NoL, alpha) * PI);
    return radiance * NoL * ((1.0 - F) * diffuseColor + specular);
}

// Split-sum environment BRDF approximation (Karis, "Physically Based Shading on Mobile")
vec3 environmentBRDF(vec3 f0, float roughness, float NoV) {
    const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
    const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
    vec4 r = roughness * c0 + c1;
    float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
    vec2 ab = vec2(-1.04, 1.04) * a004 + r.zw;
    return f0 * ab.x + ab.y;
}
#endif
#endif

#ifdef USE_SHADOW
// Fraction of light reaching this fragment from the shadow-casting light: 3x3 percentage-closer filtering on top of
// the hardware 2x2 comparison (LINEAR + COMPARE_REF_TO_TEXTURE), so edges stay soft
float shadowFactor(vec3 normal) {
    vec4 coord = uShadowMatrix * vec4(vWorldPosition + normal * uShadowParams.y, 1.0);
    vec3 p = coord.xyz / coord.w * 0.5 + 0.5;
    if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
    float depth = p.z - uShadowParams.x;
    float texel = uShadowParams.z;
    float sum = 0.0;
    for (int x = -1; x <= 1; x++) {
        for (int y = -1; y <= 1; y++) {
            sum += texture(uShadowMap, vec3(p.xy + vec2(float(x), float(y)) * texel, depth));
        }
    }
    return mix(1.0, sum / 9.0, uShadowStrength);
}
#endif

vec3 toneMap(vec3 color, float mode) {
    if (mode < 0.5) return color;
    if (mode < 1.5) return color / (1.0 + color);
    if (mode < 2.5) {
        // ACES filmic fitted curve (Narkowicz)
        color *= 0.6;
        return clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), 0.0, 1.0);
    }
    if (mode < 3.5) {
        // AgX base contrast approximation (sigmoid fit of the AgX transform)
        const mat3 agxIn = mat3(0.842479, 0.0423304, 0.0423738, 0.0784336, 0.878468, 0.0784336, 0.0792237, 0.0791661, 0.879142);
        const mat3 agxOut = mat3(1.19688, -0.0528969, -0.0529716, -0.0980209, 1.15190, -0.0980435, -0.0990297, -0.0989612, 1.15107);
        vec3 x = agxIn * max(color, vec3(1e-10));
        x = clamp((log2(x) + 12.47393) / 16.5, 0.0, 1.0);
        vec3 x2 = x * x;
        vec3 x4 = x2 * x2;
        x = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
        return clamp(pow(max(agxOut * x, vec3(0.0)), vec3(2.2)), 0.0, 1.0);
    }
    // Khronos PBR Neutral
    const float startCompression = 0.8 - 0.04;
    const float desaturation = 0.15;
    float x = min(color.r, min(color.g, color.b));
    float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    color -= offset;
    float peak = max(color.r, max(color.g, color.b));
    if (peak < startCompression) return color;
    float d = 1.0 - startCompression;
    float newPeak = 1.0 - d * d / (peak + d - startCompression);
    color *= newPeak / peak;
    float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
    return mix(color, vec3(newPeak), g);
}

void main() {
    vec4 base = uColor;
#ifdef USE_INSTANCING
    // White (the constant attribute) unless a BrioInstancedMesh gives its instances colors
    base.rgb *= vInstanceColor;
#endif
#ifdef USE_MAP
    // SRGB8_ALPHA8 storage: the sampler already returns linear values
    vec4 texel = texture(uMap, vUv);
#ifdef PREMULTIPLIED_MAP
    // Render targets hold premultiplied color; the output below multiplies by alpha, so go back to straight alpha
    texel.rgb /= max(texel.a, 1e-4);
#endif
    base *= texel;
#endif
#ifdef FLAT_SHADED
    vec3 normal = normalize(cross(dFdx(vWorldPosition), dFdy(vWorldPosition)));
#else
    vec3 normal = normalize(vNormal);
    normal = gl_FrontFacing ? normal : -normal;
#endif
    vec3 emissive = uEmissive;
    float surfaceRoughness = uRoughnessMetalness.x;
    float surfaceMetalness = uRoughnessMetalness.y;
#ifdef USE_SURFACE_HOOK
    BrioSurface hookSurface = BrioSurface(base.rgb, base.a, normal, emissive, surfaceRoughness, surfaceMetalness, vWorldPosition, vUv);
    surface(hookSurface);
    base = vec4(hookSurface.baseColor, hookSurface.opacity);
    normal = normalize(hookSurface.normal);
    emissive = hookSurface.emissive;
    surfaceRoughness = hookSurface.roughness;
    surfaceMetalness = hookSurface.metalness;
#endif
#ifdef USE_ALPHA_TEST
    if (base.a < uAlphaCutoff) discard;
#endif
    vec3 color = base.rgb;
#ifdef USE_LIGHTING
    float hemisphere = normal.y * 0.5 + 0.5;
    vec3 ambient = uAmbient.rgb + mix(uGroundColor.rgb, uSkyColor.rgb, hemisphere);
    int directionalCount = int(uLightCount.x);
    int punctualCount = int(uLightCount.y);
#ifdef USE_SHADOW
    float shadow = shadowFactor(normal);
    int shadowLight = int(uShadowParams.w);
#else
    float shadow = 1.0;
    int shadowLight = -1;
#endif
#ifdef STANDARD_SHADING
    vec3 V = normalize(uCameraPosition.xyz - vWorldPosition);
    float roughness = clamp(surfaceRoughness, 0.03, 1.0);
    float metalness = clamp(surfaceMetalness, 0.0, 1.0);
    float alpha = roughness * roughness;
    vec3 diffuseColor = base.rgb * (1.0 - metalness);
    vec3 f0 = mix(vec3(0.04), base.rgb, metalness);
    float NoV = max(dot(normal, V), 1e-4);
    vec3 reflected = reflect(-V, normal);
    vec3 skyReflection = mix(uGroundColor.rgb, uSkyColor.rgb, reflected.y * 0.5 + 0.5) + uAmbient.rgb;
    vec3 lit = ambient * diffuseColor + skyReflection * environmentBRDF(f0, roughness, NoV);
    for (int i = 0; i < ${MAX_DIRECTIONAL_LIGHTS}; i++) {
        if (i >= directionalCount) break;
        float visibility = i == shadowLight ? shadow : 1.0;
        lit += shadeStandard(normal, V, uDirLightDirection[i].xyz, uDirLightColor[i].rgb * visibility, diffuseColor, f0, alpha);
    }
    for (int i = 0; i < ${MAX_PUNCTUAL_LIGHTS}; i++) {
        if (i >= punctualCount) break;
        vec3 toLight = uPunctualPosition[i].xyz - vWorldPosition;
        float dist = max(length(toLight), 1e-4);
        toLight /= dist;
        vec3 radiance = uPunctualColor[i].rgb * punctualAttenuation(i, dist, toLight);
        lit += shadeStandard(normal, V, toLight, radiance, diffuseColor, f0, alpha);
    }
    color = lit;
#else
    vec3 irradiance = ambient;
    for (int i = 0; i < ${MAX_DIRECTIONAL_LIGHTS}; i++) {
        if (i >= directionalCount) break;
        float visibility = i == shadowLight ? shadow : 1.0;
        irradiance += uDirLightColor[i].rgb * (max(dot(normal, uDirLightDirection[i].xyz), 0.0) * visibility);
    }
    for (int i = 0; i < ${MAX_PUNCTUAL_LIGHTS}; i++) {
        if (i >= punctualCount) break;
        vec3 toLight = uPunctualPosition[i].xyz - vWorldPosition;
        float dist = max(length(toLight), 1e-4);
        toLight /= dist;
        float lambert = max(dot(normal, toLight), 0.0);
        irradiance += uPunctualColor[i].rgb * (lambert * punctualAttenuation(i, dist, toLight));
    }
    color *= irradiance;
#endif
#endif
    color += emissive;
    // Fog blends toward its color with the distance to the camera (mode in uFogColor.w)
    float fogMode = uFogColor.w;
    if (fogMode > 0.5) {
        float dist = length(uCameraPosition.xyz - vWorldPosition);
        float fog;
        if (fogMode < 1.5) fog = clamp((dist - uFogParams.x) / max(uFogParams.y - uFogParams.x, 1e-4), 0.0, 1.0);
        else if (fogMode < 2.5) fog = 1.0 - exp(-uFogParams.z * dist);
        else fog = 1.0 - exp(-(uFogParams.z * dist) * (uFogParams.z * dist));
        color = mix(color, uFogColor.rgb, fog);
    }
    color = toneMap(color * uCameraPosition.w, uFogParams.w);
    // Premultiplied output, matching the canvas compositor and the ONE / ONE_MINUS_SRC_ALPHA blend. The canvas gets
    // sRGB-encoded values; a render target gets linear ones (its "srgba8" storage encodes them on write)
    vec3 outColor = uTimeParams.y > 0.5 ? linearToSrgb(color) : color;
    fragColor = vec4(outColor * base.a, base.a);
}`;

/** Removes `item` from `list` (swap with the last element; order is irrelevant for owned-resource lists). */
function removeItem<T>(list: T[], item: T): void {
    const index = list.indexOf(item);
    if (index < 0) return;
    list[index] = list[list.length - 1];
    list.pop();
}

/** GPU-resident buffers of one `BrioMesh`, uploaded once and reused every frame. */
interface GpuGeometry {
    vao: WebGLVertexArrayObject;
    buffers: WebGLBuffer[];
    /** Vertex attributes the mesh supplies (location, components, buffer), replayed by the instanced vertex array. */
    layout: { location: number; size: number; buffer: WebGLBuffer }[];
    indexBuffer: WebGLBuffer;
    indexType: number;
    indexCount: number;
    /** Vertex array with the shared instance buffer as matrix attributes, built on the first instanced draw. */
    instanceVao?: WebGLVertexArrayObject;
    /** Line-list edge buffer, built on the first wireframe draw. */
    wireVao?: WebGLVertexArrayObject;
    wireBuffer?: WebGLBuffer;
    wireCount: number;
}

interface ProgramInfo {
    program: WebGLProgram;
    uWorld: WebGLUniformLocation | null;
    uNormalMatrix: WebGLUniformLocation | null;
    uColor: WebGLUniformLocation | null;
    uMap: WebGLUniformLocation | null;
    uAlphaCutoff: WebGLUniformLocation | null;
    uEmissive: WebGLUniformLocation | null;
    uRoughnessMetalness: WebGLUniformLocation | null;
    uShadowMap: WebGLUniformLocation | null;
    uShadowMatrix: WebGLUniformLocation | null;
    uShadowParams: WebGLUniformLocation | null;
    uShadowStrength: WebGLUniformLocation | null;
    /** Whether the program includes `BrioShader` hooks (its parameters are uploaded per draw). */
    custom: boolean;
    /** Locations of custom parameters, looked up on first use. */
    parameters: Map<string, WebGLUniformLocation | null>;
    // Values last uploaded to this program (uniforms are program state that persists across draws and frames):
    // a draw that would upload the same value skips the call. NaN and -1 mean "never uploaded".
    /** Last `uColor` (linear RGB, alpha times opacity). */
    color: Float32Array;
    /** Last `uEmissive`. */
    emissive: Float32Array;
    /** Last `uAlphaCutoff`. */
    alphaCutoff: number;
    /** Last `uRoughnessMetalness`. */
    roughness: number;
    metalness: number;
    /** Shadow map version (`#shadowVersion`) whose matrix and parameters were last uploaded. */
    shadowVersion: number;
}

/**
 * GPU copy of the instances of one `BrioInstancedMesh` (`SubmittedInstances`), uploaded again only when their
 * version changes.
 */
interface GpuInstanceSet {
    /** Per-instance matrices (`INSTANCE_FLOATS` floats each). */
    buffer: WebGLBuffer;
    /** Per-instance colors (3 floats each), created with the first colors. */
    colorBuffer: WebGLBuffer | null;
    /** Mesh buffers plus the instance attributes from instance 0, and from the first mirrored instance. */
    vao: WebGLVertexArrayObject;
    mirroredVao: WebGLVertexArrayObject;
    /** What the vertex arrays were set up for: geometry, colors and first mirrored instance (`-1`: not set up). */
    geometry: GpuGeometry | undefined;
    hasColors: boolean;
    mirroredStart: number;
    /** `SubmittedInstances.version` last uploaded (`-1` before the first upload). */
    version: number;
}

/** Depth-only program of the shadow pass. */
interface DepthProgramInfo {
    program: WebGLProgram;
    uLightViewProj: WebGLUniformLocation | null;
    uWorld: WebGLUniformLocation | null;
}

/** One queued `renderMesh3D()` call, sorted by the render list and drawn by `endFrame()`. */
interface DrawItem extends RenderItem {
    mesh: BrioMesh;
    material: BrioMaterial;
    world: Float32Array;
    features: number;
    materialId: number;
    /** Object opacity (`transform.opacity`), multiplied with `material.opacity`. */
    opacity: number;
    /** Whether the item is drawn into the shadow map. */
    castsShadow: boolean;
    /** Whether the item only casts (queued by `renderShadowCaster3D()`): the color passes skip it. */
    shadowOnly: boolean;
    /** Custom hooks of the material (loaded `BrioShader`), if any. */
    shader: BrioShader | undefined;
    /** Instances of a `BrioInstancedMesh` draw (`SubmittedDraw.instances`); never merged with other items. */
    instances: SubmittedInstances | undefined;
}

/** The constants of `EXT_disjoint_timer_query_webgl2` the GPU timer reads (the DOM types do not declare it). */
interface TimerQueryExtension {
    readonly TIME_ELAPSED_EXT: number;
    readonly GPU_DISJOINT_EXT: number;
}

/** Whether `value` is an object holding the numeric constants `keys`. */
function hasNumbers(value: unknown, keys: readonly string[]): value is Record<string, number> {
    if (typeof value !== "object" || value === null) return false;
    for (const key of keys) {
        if (typeof Reflect.get(value, key) !== "number") return false;
    }
    return true;
}

function isTimerQueryExtension(value: unknown): value is TimerQueryExtension {
    return hasNumbers(value, ["TIME_ELAPSED_EXT", "GPU_DISJOINT_EXT"]);
}

function isAnisotropyExtension(value: unknown): value is EXT_texture_filter_anisotropic {
    return hasNumbers(value, ["TEXTURE_MAX_ANISOTROPY_EXT", "MAX_TEXTURE_MAX_ANISOTROPY_EXT"]);
}

/** Whether a program linked (`getProgramParameter` is typed `any`; the status is a boolean). */
function linked(gl: WebGL2RenderingContext, program: WebGLProgram): boolean {
    const status: unknown = gl.getProgramParameter(program, gl.LINK_STATUS);
    return status === true;
}

/** Whether a shader compiled (`getShaderParameter` is typed `any`; the status is a boolean). */
function compiled(gl: WebGL2RenderingContext, shader: WebGLShader): boolean {
    const status: unknown = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
    return status === true;
}

/** What a pooled draw item holds before its first use: an empty mesh and a default material, never drawn. */
let unusedMesh: BrioMesh | undefined;
let unusedMaterial: BrioMaterial | undefined;

function createDrawItem(): DrawItem {
    unusedMesh ??= new BrioMesh(
        "mesh_unused",
        new Float32Array(0),
        new Float32Array(0),
        new Float32Array(0),
        new Uint16Array(0),
    );
    unusedMaterial ??= new BrioMaterial("mat_unused");
    return {
        stateKey: 0,
        meshKey: 0,
        depth: 0,
        mesh: unusedMesh,
        material: unusedMaterial,
        world: new Float32Array(16),
        features: 0,
        materialId: 0,
        opacity: 1,
        castsShadow: false,
        shadowOnly: false,
        shader: undefined,
        instances: undefined,
    };
}

/**
 * A framebuffer `WebGL2Backend` draws its passes into instead of its own canvas (`setPresentationTarget()`): the
 * framebuffer of an XR layer, for example.
 */
export interface WebGL2PresentationTarget {
    /** Framebuffer to draw into, created on `WebGL2Backend.context`; `null` is the default framebuffer of its canvas. */
    readonly framebuffer: WebGLFramebuffer | null;
    /** Width of the framebuffer in pixels: the normalized viewports of the passes are taken against it. */
    readonly width: number;
    /** Height of the framebuffer in pixels. */
    readonly height: number;
}

/**
 * Hardware-accelerated `WebGL2` implementation of `RenderBackend`.
 *
 * Mesh buffers are uploaded to the GPU once (cached per `BrioMesh`, one VAO each) and every frame only
 * issues one draw call per mesh, so per-frame cost no longer grows with triangle count on the CPU. Inside a
 * pass, `submit()` only queues draw items; `endPass()` sorts opaque items by program, material, and depth
 * (front-to-back) and transparent items back-to-front and draws them with redundant GL state changes skipped. The
 * camera matrix of the pass lives in the `BrioPass` uniform block, uploaded once per pass. `present()` copies every
 * pass of the frame onto the 2D canvas in one `drawImage()`, so 2D layers and UI keep compositing on top. While a
 * presentation target is set (`setPresentationTarget()`), passes draw into that framebuffer and nothing is copied.
 *
 * Shading: ambient, hemisphere, up to `MAX_DIRECTIONAL_LIGHTS` directional lights and up to
 * `MAX_PUNCTUAL_LIGHTS` point and spot lights from `setLights()`, uploaded once per change into the `BrioLights`
 * uniform buffer. Materials use Lambert diffuse with interpolated vertex normals (`"lambert"`) or derivative
 * normals (`"flat"`), metallic-roughness GGX (`"standard"`), or no lighting (`"unlit"`); the first
 * shadow-casting directional light renders a shadow map in each pass. `BrioMaterial.texture` is sampled as sRGB
 * data with mipmaps and anisotropic filtering, lighting runs in linear space, fog, exposure and tone mapping
 * come from `setPassParameters()`, and output is sRGB-encoded. Mesh geometry is treated as immutable after the
 * first draw.
 *
 * @example
 * ```ts
 * const backend = new WebGL2Backend();
 * if (await backend.init(canvas)) {
 *     const submission = new RenderSubmission();
 *     backend.beginPass({
 *         viewport: { x: 0, y: 0, width: 1, height: 1 },
 *         clearColor: "#0b1220",
 *         viewProjection: cam.viewProjectionMatrix,
 *         parameters: passParameters, // RenderPassParameters: fog, tone mapping, camera position
 *     });
 *     submission.add(mesh, material, obj.transform.worldMatrix, 1, SHADOW_CAST | SHADOW_RECEIVE, false);
 *     backend.submit(submission);
 *     backend.endPass();
 *     backend.present();
 * }
 * ```
 */
export class WebGL2Backend implements RenderBackend {
    public readonly backendType: RenderBackendType = "webgl2";
    #surface?: HTMLCanvasElement | OffscreenCanvas;
    #ctx2d: Context2D | null = null;
    #glCanvas?: HTMLCanvasElement | OffscreenCanvas;
    #gl: WebGL2RenderingContext | null = null;
    #contextLost = false;
    /** Framebuffer the passes draw into instead of the internal canvas (`setPresentationTarget()`). */
    #target: WebGL2PresentationTarget | undefined;
    #anisotropy: { ext: EXT_texture_filter_anisotropic; max: number } | null = null;
    /** `EXT_disjoint_timer_query_webgl2`, looked up on first use (`null` when unavailable). */
    #timerExt: TimerQueryExtension | null | undefined;
    /** Queries in flight, oldest first, and the one being recorded. */
    readonly #pendingQueries: WebGLQuery[] = [];
    #activeQuery: WebGLQuery | null = null;
    #gpuTime: number | undefined;

    #geometries = new WeakMap<BrioMesh, GpuGeometry>();
    #textures = new WeakMap<BrioTexture, WebGLTexture>();
    /** Every GL resource created, so `dispose()` can free them (WeakMaps are not iterable). */
    #ownedBuffers: WebGLBuffer[] = [];
    #ownedVaos: WebGLVertexArrayObject[] = [];
    #ownedTextures: WebGLTexture[] = [];
    #ownedFramebuffers: WebGLFramebuffer[] = [];
    /** GPU copies of the render targets drawn into or sampled so far. */
    #renderTargets = new WeakMap<BrioRenderTarget, GpuRenderTarget>();
    /** Targets whose framebuffer could not be completed (reported once each). */
    /** `BrioRenderTarget.version` that failed to allocate, so a resize tries again. */
    #failedTargets = new WeakMap<BrioRenderTarget, number>();
    /** Capabilities, completed with the device limits by `init()`. */
    #capabilities: RenderCapabilities = WEBGL2_CAPABILITIES;
    /** Render target of the current pass, `undefined` for the canvas or the presentation target. */
    #passTarget: BrioRenderTarget | undefined;
    /** Framebuffer of the current pass (`null` for the internal canvas). */
    #passFramebuffer: WebGLFramebuffer | null = null;
    /** Whether the current pass draws nothing (its render target could not be allocated). */
    #skipPass = false;
    /** Destination of the readback in `finish()`. */
    readonly #finishPixel = new Uint8Array(4);
    #programs = new Map<number, ProgramInfo>();
    #linearColors = new Map<string, Float32Array>();
    /**
     * Resolved clear colors (`null` when unresolvable). Resolving goes through the 2D context's `fillStyle` and
     * allocates the parsed array, so it runs once per color instead of once per pass.
     */
    readonly #clearColors = new Map<string, [number, number, number, number] | null>();
    #materialIds = new WeakMap<BrioMaterial, number>();
    #nextMaterialId = 1;
    /** Mesh ids for the render list's mesh grouping (`RenderItem.meshKey`). */
    #meshIds = new WeakMap<BrioMesh, number>();
    #nextMeshId = 1;
    /**
     * Whether consecutive opaque items sharing mesh, material and program are drawn with one instanced call (R-08).
     * The image is the same either way; turn it off to compare.
     */
    public autoInstancing = true;
    /** Whether a shader's fragment hook reads the object matrices, by shader source version (`#instanceable()`). */
    #hookReadsMatrices = new WeakMap<BrioShader, { version: number; reads: boolean }>();
    /** Shared per-instance attribute buffer, re-specified for every instanced draw (orphaning). */
    #instanceBuffer: WebGLBuffer | null = null;
    /** CPU copy of one instanced draw, allocated on the first one. */
    #instanceData: Float32Array | undefined;
    /** Instances drawn by instanced calls in the last pass, and those calls. */
    #instances = 0;
    #instancedDraws = 0;
    /** GPU copies of `BrioInstancedMesh` instances, by their submitted data. */
    #instanceSets = new WeakMap<SubmittedInstances, GpuInstanceSet>();
    /** Frees the GPU copy of instances whose object was garbage-collected. */
    readonly #instanceFinalizer =
        typeof FinalizationRegistry !== "undefined"
            ? new FinalizationRegistry<GpuInstanceSet>((set) => this.#freeInstanceSet(set))
            : undefined;
    /** Whether the current pass queued items with instance data (cleared from the pool after the pass). */
    #instanceItems = false;
    /** Shadow map version (`#shadowVersion`) whose light matrix the instanced depth program holds. */
    #depthInstancedVersion = -1;

    /** Draws queued in the current pass (shared, API-free list: `src/rendering/gpu/RenderList.ts`). */
    readonly #list = new RenderList<DrawItem>(createDrawItem);

    // Pixel rect of the current pass (top-left origin, as on the 2D canvas)
    #px = 0;
    #py = 0;
    #pw = 0;
    #ph = 0;
    #clearOn2D = false;
    /**
     * Union of the pixel rects of the passes ended since the last `present()` (`#presentRight < 0` when none), and
     * the rects that erase the 2D content under them (passes without an opaque clear color), four numbers each.
     */
    #presentLeft = 0;
    #presentTop = 0;
    #presentRight = -1;
    #presentBottom = -1;
    readonly #eraseRects: number[] = [];
    #eraseCount = 0;
    /**
     * Whether the internal canvas must be cleared whole before the next pass: after a composite it may still hold
     * the earlier image, and the union composite copies the space between viewports too.
     */
    #canvasStale = true;
    /** Set by the deprecated `beginFrame()`: the first `renderMesh3D()` of the pass supplies its view-projection. */
    #viewProjPending = false;

    // Cached GL state (mirrors three.js WebGLState: skip calls that would not change anything)
    #currentProgram: WebGLProgram | null = null;
    #currentVao: WebGLVertexArrayObject | null = null;
    #cullEnabled: boolean | null = null;
    #blendEnabled: boolean | null = null;
    #depthMask: boolean | null = null;
    #frontFaceCW: boolean | null = null;
    /** Texture unit selected by `activeTexture` (0 or 1), and the 2D texture bound to units 0 and 1. */
    #activeUnit = -1;
    #boundTexture0: WebGLTexture | null | undefined = undefined;
    #boundTexture1: WebGLTexture | null | undefined = undefined;
    /** Bumped each time the shadow map is rendered (its matrix may have moved), see `ProgramInfo.shadowVersion`. */
    #shadowVersion = 0;

    /** `BrioLights` uniform buffer and its CPU copy (std140). */
    #lightsUbo: WebGLBuffer | null = null;
    readonly #lightData = new Float32Array(LIGHTS_FLOATS);
    /** `BrioPass` uniform buffer and its CPU copy (std140), rewritten by `setPassParameters()`. */
    #passUbo: WebGLBuffer | null = null;
    readonly #passData = new Float32Array(PASS_FLOATS);
    #passDirty = true;
    /** Contents of the `BrioPass` buffer on the GPU: a pass with the same camera and values skips the upload. */
    readonly #passUploaded = new Float32Array(PASS_FLOATS);
    /** `BrioShader.version` each custom shader's cached programs were built from. */
    readonly #shaderVersions = new Map<number, number>();
    /** Programs that failed to compile or link: logged once, then their draws are skipped (D-07). */
    readonly #failedPrograms = new Set<number>();
    readonly #emissiveScratch = new Float32Array(3);

    // Directional shadow (one map per pass, from the first shadow-casting directional light)
    #shadowLight = -1;
    readonly #shadowDirection = new Float32Array(3);
    /** size, distance, resolution, bias, normal bias, strength */
    readonly #shadowSettings = new Float32Array(6);
    #shadowTexture: WebGLTexture | null = null;
    #shadowFramebuffer: WebGLFramebuffer | null = null;
    #shadowResolution = 0;
    #depthProgram: DepthProgramInfo | null = null;
    /** Instanced variant of the depth program; `null` until shadows first draw, `false` when it failed. */
    #depthInstancedProgram: DepthProgramInfo | null | false = null;
    /** The error material's program, linked on first need; `false` once it failed (then the draws are skipped). */
    #errorProgram: ProgramInfo | null | false = null;
    /** Set once the depth program or framebuffer failed: shadows stay off instead of failing every frame. */
    #shadowsUnsupported = false;
    /** Whether the shadow map of the current pass was rendered (shadow variants sample it). */
    #shadowReady = false;
    /** Whether the shadow map holds a complete render from an earlier pass (`reuseShadowMap` may keep it). */
    #shadowMapValid = false;
    /** `reuseShadowMap` of the current pass. */
    #reuseShadowMap = false;
    readonly #shadowView = Matrix4.create();
    readonly #shadowProjection = Matrix4.create();
    readonly #shadowMatrix = Matrix4.create();
    readonly #shadowEye = { x: 0, y: 0, z: 0 };
    readonly #shadowCenter = { x: 0, y: 0, z: 0 };
    readonly #shadowUp = { x: 0, y: 1, z: 0 };
    /** GL (bottom-left) Y of the current pass viewport. */
    #glY = 0;
    #lightsVersion = -1;
    #lightsDirty = true;

    readonly #normalMatrix = new Float32Array(9);
    readonly #colorScratch = new Float32Array(4);
    #drawCalls = 0;
    /** GPU 2D renderer (T-01): instanced sprites, drawn between `beginSprites()` and `endSprites()`. */
    readonly #sprites = new WebGL2SpriteBatcher();
    /** Canvas rectangle of the open sprite run (`#spriteRunOpen`), copied onto the 2D canvas by `endSprites()`. */
    #spriteX = 0;
    #spriteY = 0;
    #spriteW = 0;
    #spriteH = 0;
    #spriteRunOpen = false;
    /** Bounding box of the sprites drawn in the open run (canvas pixels): `endSprites()` copies only that. */
    #inkLeft = Infinity;
    #inkTop = Infinity;
    #inkRight = -Infinity;
    #inkBottom = -Infinity;
    #trianglesRendered = 0;
    /** Counters of the last ended pass, returned by `stats` (one object, updated in place). */
    readonly #stats = {
        drawCalls: 0,
        triangles: 0,
        programs: 0,
        instances: 0,
        instancedDraws: 0,
    };

    constructor() {
        // Exposure 1 until a pass sets its parameters
        this.#passData[3] = 1;
        // Output encoding flag (uTimeParams.y): the canvas takes sRGB-encoded values
        this.#passData[13] = 1;
        this.setLights(
            buildLightingEnvironment(BrioLight.createDefaultRig(), createLightingEnvironment()),
        );
    }

    /**
     * Sets the lights of the following draws; the uniform buffer is only re-uploaded when they changed.
     *
     * @param environment Lights reduced by `buildLightingEnvironment()`
     */
    public setLights(environment: LightingEnvironment): void {
        if (environment.version === this.#lightsVersion) return;
        this.#lightsVersion = environment.version;
        // A changed light may move the shadow box: the next pass renders its own map
        this.#shadowMapValid = false;
        const data = this.#lightData;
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
        this.#shadowLight = environment.shadowLight;
        this.#shadowDirection.set(environment.shadowDirection);
        this.#shadowSettings.set(environment.shadowSettings);
        this.#lightsDirty = true;
    }

    /**
     * Sets the camera position, fog, tone mapping and exposure of the current pass (`BrioPass` block).
     *
     * @param parameters Values of the pass
     */
    public setPassParameters(parameters: Readonly<RenderPassParameters>): void {
        const data = this.#passData;
        data[0] = parameters.cameraX;
        data[1] = parameters.cameraY;
        data[2] = parameters.cameraZ;
        data[3] = parameters.exposure;
        if (parameters.fogMode > 0) {
            const fog = this.#linearColor(parameters.fogColor);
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
        this.#passDirty = true;
        this.#shadowCenter.x = parameters.targetX;
        this.#shadowCenter.y = parameters.targetY;
        this.#shadowCenter.z = parameters.targetZ;
        this.#reuseShadowMap = parameters.reuseShadowMap === true;
    }

    /** Values currently uploaded (or pending upload) to the `BrioPass` block (std140 layout). */
    public get passData(): Readonly<Float32Array> {
        return this.#passData;
    }

    /** Light values currently uploaded (or pending upload) to the `BrioLights` block (std140 layout). */
    public get lightData(): Readonly<Float32Array> {
        return this.#lightData;
    }

    /**
     * Creates an internal WebGL2 canvas matching `surface`; each pass is composited onto `surface`'s 2D context.
     *
     * @param surface Target canvas (its 2D context receives the rendered viewports)
     * @returns `true` if a WebGL2 context and a 2D target context were acquired
     */
    public async init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean> {
        this.#surface = surface;
        this.#ctx2d = surface.getContext("2d") as Context2D | null;
        if (!this.#ctx2d) return false;

        let glCanvas: HTMLCanvasElement | OffscreenCanvas;
        if (typeof document !== "undefined") {
            glCanvas = document.createElement("canvas");
        } else if (typeof OffscreenCanvas !== "undefined") {
            glCanvas = new OffscreenCanvas(1, 1);
        } else {
            return false;
        }
        glCanvas.width = Math.max(1, surface.width);
        glCanvas.height = Math.max(1, surface.height);

        const gl = glCanvas.getContext("webgl2", {
            alpha: true,
            antialias: true,
            depth: true,
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
            powerPreference: "high-performance",
        }) as WebGL2RenderingContext | null;
        // Duck-typed check: test doubles and non-WebGL2 contexts lack VAO support
        if (
            !gl ||
            typeof (gl as Partial<WebGL2RenderingContext>).createVertexArray !== "function"
        ) {
            return false;
        }

        this.#glCanvas = glCanvas;
        this.#gl = gl;
        (glCanvas as HTMLCanvasElement).addEventListener?.("webglcontextlost", (event: Event) => {
            event.preventDefault();
            this.#contextLost = true;
        });
        (glCanvas as HTMLCanvasElement).addEventListener?.("webglcontextrestored", () => {
            this.#resetResources();
            this.#setupContext();
            this.#contextLost = false;
        });

        this.#setupContext();
        return true;
    }

    /**
     * The WebGL2 context the backend draws with (`null` before `init()` or after `dispose()`). Integrations that
     * share it, such as an XR layer (`XRWebGLLayer`), create their resources on it; they must leave its state as they
     * found it between passes.
     */
    public get context(): WebGL2RenderingContext | null {
        return this.#gl;
    }

    /**
     * Makes the following passes draw into `target` (a framebuffer created on `context`, such as the framebuffer of
     * an XR layer), with their normalized viewports taken against its size, instead of drawing into the internal
     * canvas and copying it onto the 2D canvas. `undefined` returns to the internal canvas.
     *
     * @param target Framebuffer and its size, or `undefined`
     * @example
     * ```ts
     * backend.setPresentationTarget({
     *     framebuffer: layer.framebuffer,
     *     width: layer.framebufferWidth,
     *     height: layer.framebufferHeight,
     * });
     * ```
     */
    public setPresentationTarget(target: WebGL2PresentationTarget | undefined): void {
        this.#target = target;
    }

    /** The presentation target set with `setPresentationTarget()`, if any. */
    public get presentationTarget(): WebGL2PresentationTarget | undefined {
        return this.#target;
    }

    /** What this backend supports: everything, including the GPU timer when the extension exists. */
    public get capabilities(): RenderCapabilities {
        return this.#capabilities;
    }

    /**
     * Counters of the last ended pass: draw calls, triangles submitted (back faces are culled later on the GPU) and
     * programs compiled so far. The same object is returned each time and updated in place.
     */
    public get stats(): Readonly<RenderBackendStats> {
        this.#stats.programs = this.#programs.size;
        return this.#stats;
    }

    /**
     * Number of draw calls issued by the last ended pass.
     *
     * @deprecated Since 0.3: read `stats.drawCalls`.
     */
    public get drawCalls(): number {
        return this.#drawCalls;
    }

    /**
     * Number of triangles submitted by the last ended pass (back faces are culled later on the GPU).
     *
     * @deprecated Since 0.3: read `stats.triangles`.
     */
    public get trianglesRendered(): number {
        return this.#trianglesRendered;
    }

    /**
     * GPU milliseconds of the latest frame measured between `beginGpuTimer()` and `endGpuTimer()` whose result has
     * arrived; `undefined` without `EXT_disjoint_timer_query_webgl2` or before the first result.
     */
    public get gpuTime(): number | undefined {
        return this.#gpuTime;
    }

    /**
     * Starts a GPU time query around the following passes. Results are read without stalling, a few frames later;
     * at most four queries are in flight, so frames past that are not measured.
     */
    public beginGpuTimer(): void {
        const gl = this.#gl;
        if (!gl || this.#contextLost || this.#activeQuery) return;
        if (this.#timerExt === undefined) {
            const timer: unknown = gl.getExtension("EXT_disjoint_timer_query_webgl2");
            this.#timerExt = isTimerQueryExtension(timer) ? timer : null;
        }
        const ext = this.#timerExt;
        if (!ext) return;
        this.#collectGpuQueries(gl, ext);
        if (this.#pendingQueries.length >= 4) return;
        const query = gl.createQuery();
        if (!query) return;
        gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        this.#activeQuery = query;
    }

    /** Ends the query started by `beginGpuTimer()`. */
    public endGpuTimer(): void {
        const gl = this.#gl;
        const query = this.#activeQuery;
        if (!gl || !query || !this.#timerExt) return;
        this.#activeQuery = null;
        if (this.#contextLost) return;
        gl.endQuery(this.#timerExt.TIME_ELAPSED_EXT);
        this.#pendingQueries.push(query);
    }

    /** Reads the queries whose results arrived, oldest first; a disjoint event (GPU reset, throttling) drops them all. */
    #collectGpuQueries(gl: WebGL2RenderingContext, ext: TimerQueryExtension): void {
        const pending = this.#pendingQueries;
        if (pending.length === 0) return;
        const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) === true;
        let read = 0;
        while (read < pending.length) {
            const query = pending[read];
            const available: unknown = gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE);
            if (!disjoint && available !== true) break;
            if (!disjoint) {
                const nanoseconds: unknown = gl.getQueryParameter(query, gl.QUERY_RESULT);
                if (typeof nanoseconds === "number") this.#gpuTime = nanoseconds / 1e6;
            }
            gl.deleteQuery(query);
            read++;
        }
        if (read > 0) pending.splice(0, read);
    }

    /**
     * Begins a pass: restricts drawing to its viewport, clears its color (or transparency) and depth, and writes its
     * view-projection and parameters into the `BrioPass` block. Draws queued by `submit()` are drawn by `endPass()`.
     *
     * @param pass Viewport, clear color, camera matrix and parameters of the pass
     */
    public beginPass(pass: Readonly<RenderPassDescriptor>): void {
        this.#beginPassCore(pass.viewport, pass.clearColor, pass.target);
        this.setPassParameters(pass.parameters);
        this.#passData.set(pass.viewProjection, PASS_VIEW_PROJ);
        this.#viewProjPending = false;
        this.#passDirty = true;
    }

    /**
     * Queues the draws of `submission` for the current pass: color draws (with their shadow casting) and, while a
     * directional light casts shadows, the draws that only cast. The view-projection of the pass orders them.
     *
     * @param submission Draws recorded for this pass; read now, so it can be reset right after
     */
    public submit(submission: RenderSubmission): void {
        const draws = submission.draws;
        for (let i = 0; i < submission.count; i++) {
            const draw = draws[i];
            if (draw.shadowOnly) {
                this.#queueShadowCaster(draw.mesh, draw.material, draw.world, draw.instances);
            } else {
                this.#queue(
                    draw.mesh,
                    draw.material,
                    draw.world,
                    draw.opacity,
                    draw.shadowFlags,
                    draw.instances,
                );
            }
        }
    }

    /**
     * Draws the queued items (shadow map, opaque, then transparent) and updates `stats`. Without a presentation
     * target, the viewport is copied onto the 2D canvas by the next `present()`.
     */
    public endPass(): void {
        const gl = this.#gl;
        if (!gl || this.#contextLost) return;
        if (this.#skipPass) {
            this.#skipPass = false;
            this.#list.reset();
            this.#drawCalls = 0;
            this.#trianglesRendered = 0;
            this.#stats.drawCalls = 0;
            this.#stats.triangles = 0;
            this.#stats.instances = 0;
            this.#stats.instancedDraws = 0;
            return;
        }
        this.#drawPass(gl);
        if (!this.#target && !this.#passTarget) this.#recordComposite();
    }

    /**
     * Blocks until the GPU has finished the submitted commands; for benchmarks and tools only. A one-pixel readback
     * of the canvas framebuffer waits in every browser, where `gl.finish()` may return before the GPU is done.
     */
    public finish(): void {
        const gl = this.#gl;
        if (!gl || this.#contextLost) return;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.#finishPixel);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
    }

    /**
     * Starts a run of 2D sprites in a rectangle of the canvas (canvas pixels): clears it on the WebGL2 canvas and
     * sets the 2D state (no depth test, premultiplied blending). `endSprites()` blends it over the 2D canvas.
     *
     * @returns `false` without a usable context or with a presentation target (sprites then draw through the 2D
     * canvas)
     */
    public beginSprites(
        x: number,
        y: number,
        width: number,
        height: number,
        smooth: boolean,
    ): boolean {
        const gl = this.#gl;
        const surface = this.#surface;
        const glCanvas = this.#glCanvas;
        if (!gl || !surface || !glCanvas || this.#contextLost || this.#target) return false;
        // A run never ended (an exception mid-frame): its sprites are dropped, not blended over newer 2D draws
        if (this.#spriteRunOpen) this.#abandonSprites();
        const w = Math.max(1, surface.width);
        const h = Math.max(1, surface.height);
        if (glCanvas.width !== w || glCanvas.height !== h) {
            glCanvas.width = w;
            glCanvas.height = h;
        }
        const left = Math.max(0, Math.round(x));
        const top = Math.max(0, Math.round(y));
        const right = Math.min(w, Math.round(x + width));
        const bottom = Math.min(h, Math.round(y + height));
        if (right <= left || bottom <= top) return false;
        if (!this.#sprites.begin(gl, w, h, smooth)) {
            this.#forgetBindings();
            return false;
        }
        // The sprites leave pixels on the WebGL2 canvas: the next 3D pass clears it whole
        this.#canvasStale = true;
        this.#passFramebuffer = null;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, w, h);
        gl.scissor(left, h - bottom, right - left, bottom - top);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.disable(gl.DEPTH_TEST);
        this.#setBlend(true);
        this.#setCull(false);
        this.#spriteX = left;
        this.#spriteY = top;
        this.#spriteW = right - left;
        this.#spriteH = bottom - top;
        this.#inkLeft = Infinity;
        this.#inkTop = Infinity;
        this.#inkRight = -Infinity;
        this.#inkBottom = -Infinity;
        this.#spriteRunOpen = true;
        return true;
    }

    /**
     * Adds one sprite to the open run.
     *
     * @returns `false` when no run is open or the image cannot be drawn on the GPU (larger than the context's
     * `MAX_TEXTURE_SIZE`): the caller draws the sprite through the 2D canvas
     */
    public drawSprite(sprite: Readonly<SpriteDraw>): boolean {
        const gl = this.#gl;
        if (!this.#spriteRunOpen || !gl) return false;
        if (!this.#sprites.add(gl, sprite)) return false;
        const x0 = sprite.x;
        const x1 = x0 + sprite.ux;
        const x2 = x0 + sprite.vx;
        const x3 = x1 + sprite.vx;
        const y0 = sprite.y;
        const y1 = y0 + sprite.uy;
        const y2 = y0 + sprite.vy;
        const y3 = y1 + sprite.vy;
        this.#inkLeft = Math.min(this.#inkLeft, x0, x1, x2, x3);
        this.#inkRight = Math.max(this.#inkRight, x0, x1, x2, x3);
        this.#inkTop = Math.min(this.#inkTop, y0, y1, y2, y3);
        this.#inkBottom = Math.max(this.#inkBottom, y0, y1, y2, y3);
        return true;
    }

    /** Closes the open run without drawing or compositing it. */
    #abandonSprites(): void {
        this.#spriteRunOpen = false;
        this.#sprites.discard();
        const gl = this.#gl;
        if (gl && !this.#contextLost) gl.enable(gl.DEPTH_TEST);
        this.#forgetBindings();
    }

    /**
     * Draws the sprites of the run and blends what they cover (their bounding box, clipped to the run's rectangle)
     * over the 2D canvas.
     */
    public endSprites(): void {
        if (!this.#spriteRunOpen) return;
        this.#spriteRunOpen = false;
        const gl = this.#gl;
        if (!gl || this.#contextLost) return;
        this.#sprites.flush(gl);
        gl.enable(gl.DEPTH_TEST);
        this.#forgetBindings();
        const drawCalls = this.#sprites.drawCalls;
        this.#drawCalls = drawCalls;
        this.#trianglesRendered = 0;
        this.#stats.drawCalls = drawCalls;
        this.#stats.triangles = 0;
        const ctx = this.#ctx2d;
        if (drawCalls === 0 || !ctx || !this.#glCanvas) return;
        // Only the pixels the sprites can cover: a sparse run copies a small part of the canvas
        const x = Math.max(this.#spriteX, Math.floor(this.#inkLeft));
        const y = Math.max(this.#spriteY, Math.floor(this.#inkTop));
        const w = Math.min(this.#spriteX + this.#spriteW, Math.ceil(this.#inkRight)) - x;
        const h = Math.min(this.#spriteY + this.#spriteH, Math.ceil(this.#inkBottom)) - y;
        if (!(w > 0 && h > 0)) return;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.#glCanvas as CanvasImageSource, x, y, w, h, x, y, w, h);
        ctx.restore();
    }

    /** Drops the cached program, vertex array and texture bindings after another class bound its own. */
    #forgetBindings(): void {
        this.#currentProgram = null;
        this.#currentVao = null;
        this.#activeUnit = -1;
        this.#boundTexture0 = undefined;
        this.#boundTexture1 = undefined;
    }

    /**
     * Copies every pass ended since the last call onto the 2D canvas in one `drawImage()`, after erasing the 2D
     * content under the passes that have no opaque clear color. Does nothing with a presentation target.
     */
    public present(): void {
        if (this.#presentRight >= 0) this.#composite();
        this.#presentRight = -1;
        this.#presentBottom = -1;
        this.#eraseCount = 0;
    }

    /**
     * Frees the GPU copy of `resource` (it is uploaded again if drawn later).
     *
     * @param resource Mesh, texture, render target or instance data whose GPU buffers are released
     */
    public release(resource: BrioMesh | BrioTexture | BrioRenderTarget | SubmittedInstances): void {
        // Duck-typed, so resources from another copy of the module are still recognized: only meshes have indices
        if (isRenderTarget(resource)) this.#releaseRenderTarget(resource);
        else if ("mirroredStart" in resource) this.#releaseInstanceSet(resource);
        else if ("indices" in resource) this.releaseMesh(resource);
        else this.releaseTexture(resource);
    }

    /** Frees the framebuffer and attachments allocated for `target`. */
    #releaseRenderTarget(target: BrioRenderTarget): void {
        const gpu = this.#renderTargets.get(target);
        if (!gpu) return;
        this.#renderTargets.delete(target);
        this.#deleteRenderTarget(gpu);
    }

    #deleteRenderTarget(gpu: GpuRenderTarget): void {
        const gl = this.#gl;
        const live = gl !== null && !this.#contextLost;
        removeItem(this.#ownedFramebuffers, gpu.framebuffer);
        if (live) gl.deleteFramebuffer(gpu.framebuffer);
        // Never bind a deleted framebuffer again (finish(), the next allocation)
        if (this.#passFramebuffer === gpu.framebuffer) {
            this.#passFramebuffer = this.#target ? this.#target.framebuffer : null;
        }
        const textures = gpu.depth ? [...gpu.colors, gpu.depth] : gpu.colors;
        for (const texture of textures) {
            removeItem(this.#ownedTextures, texture);
            if (live) gl.deleteTexture(texture);
            if (this.#boundTexture0 === texture) this.#boundTexture0 = undefined;
            if (this.#boundTexture1 === texture) this.#boundTexture1 = undefined;
        }
    }

    /**
     * The GPU copy of `target`, allocated (or reallocated after `resize()`) on first use; `undefined` when its
     * framebuffer cannot be completed (unsupported format, too many attachments), reported once per target.
     */
    #renderTargetFor(
        gl: WebGL2RenderingContext,
        target: BrioRenderTarget,
    ): GpuRenderTarget | undefined {
        const cached = this.#renderTargets.get(target);
        if (cached && cached.version === target.version) return cached;
        if (this.#failedTargets.get(target) === target.version) return undefined;
        if (cached) {
            this.#renderTargets.delete(target);
            this.#deleteRenderTarget(cached);
        }
        const capabilities = this.#capabilities;
        let problem: string | undefined;
        if (target.colors.length > capabilities.maxColorAttachments) {
            problem = `${target.colors.length} color attachments, the device allows ${capabilities.maxColorAttachments}`;
        } else if (!capabilities.floatRenderTargets && target.colors.includes("rgba16f")) {
            problem = `"rgba16f" needs EXT_color_buffer_float, which this device lacks`;
        }
        if (problem) {
            this.#failedTargets.set(target, target.version);
            BrioConsole.report(
                "error",
                `BrioJS WebGL2Backend: render target '${target.name}' cannot be used (${problem}); passes into it draw nothing.`,
            );
            return undefined;
        }

        const width = target.width;
        const height = target.height;
        const framebuffer = gl.createFramebuffer();
        this.#ownedFramebuffers.push(framebuffer);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        const filter = target.filter === "nearest" ? gl.NEAREST : gl.LINEAR;
        const colors: WebGLTexture[] = [];
        const drawBuffers: number[] = [];
        for (let i = 0; i < target.colors.length; i++) {
            const texture = gl.createTexture();
            this.#ownedTextures.push(texture);
            this.#bindTexture(gl, 0, texture);
            gl.texStorage2D(gl.TEXTURE_2D, 1, COLOR_FORMATS[target.colors[i]], width, height);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.framebufferTexture2D(
                gl.FRAMEBUFFER,
                gl.COLOR_ATTACHMENT0 + i,
                gl.TEXTURE_2D,
                texture,
                0,
            );
            colors.push(texture);
            drawBuffers.push(gl.COLOR_ATTACHMENT0 + i);
        }
        let depth: WebGLTexture | null = null;
        if (target.depth) {
            depth = gl.createTexture();
            this.#ownedTextures.push(depth);
            this.#bindTexture(gl, 0, depth);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
        }
        gl.drawBuffers(drawBuffers);
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
        const gpu: GpuRenderTarget = {
            framebuffer,
            colors,
            depth,
            version: target.version,
            drawAll: drawBuffers.length > 1 ? drawBuffers : undefined,
            drawFirst: drawBuffers.length > 1 ? [gl.COLOR_ATTACHMENT0] : undefined,
        };
        if (!complete) {
            this.#deleteRenderTarget(gpu);
            this.#failedTargets.set(target, target.version);
            BrioConsole.report(
                "error",
                `BrioJS WebGL2Backend: the framebuffer of render target '${target.name}' is incomplete; passes into it draw nothing.`,
            );
            return undefined;
        }
        this.#renderTargets.set(target, gpu);
        return gpu;
    }

    /**
     * Begins a pass whose view-projection comes from its first `renderMesh3D()` call.
     *
     * @param viewport Normalized viewport `[0..1]`
     * @param clearColor Optional CSS clear color; without it the viewport stays transparent
     * @deprecated Since 0.3: use `beginPass()`.
     */
    public beginFrame(viewport: ViewportRect, clearColor?: string): void {
        this.#beginPassCore(viewport, clearColor);
        this.#viewProjPending = true;
    }

    /**
     * Queues `mesh` for this pass. The first call after `beginFrame()` sets the view-projection of the pass; later
     * calls in the same pass use it whatever `viewProjMatrix` they pass.
     *
     * @param mesh 3D `BrioMesh` geometry
     * @param material `BrioMaterial` appearance
     * @param worldMatrix Object 4x4 world matrix
     * @param viewProjMatrix Camera 4x4 view-projection matrix
     * @param opacity Object opacity (`transform.opacity`), multiplied with `material.opacity`
     * @param shadowFlags `SHADOW_CAST` and `SHADOW_RECEIVE` bits
     * @deprecated Since 0.3: record the draw in a `RenderSubmission` and call `submit()`.
     */
    public renderMesh3D(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        viewProjMatrix: Mat4,
        opacity: number = 1,
        shadowFlags: number = SHADOW_CAST | SHADOW_RECEIVE,
    ): void {
        if (this.#viewProjPending) {
            this.#passData.set(viewProjMatrix, PASS_VIEW_PROJ);
            this.#passDirty = true;
            this.#viewProjPending = false;
        }
        this.#queue(mesh, material, worldMatrix, opacity, shadowFlags);
    }

    /**
     * Queues `mesh` for the shadow map of the pass only. Ignored while no directional light casts shadows.
     *
     * @param mesh Geometry drawn into the shadow map
     * @param material Surface of the mesh (wireframe materials do not cast)
     * @param worldMatrix Object 4x4 world matrix
     * @deprecated Since 0.3: record the draw with `shadowOnly` in a `RenderSubmission` and call `submit()`.
     */
    public renderShadowCaster3D(mesh: BrioMesh, material: BrioMaterial, worldMatrix: Mat4): void {
        this.#queueShadowCaster(mesh, material, worldMatrix);
    }

    /**
     * Ends the pass and composites it onto the 2D canvas at once.
     *
     * @deprecated Since 0.3: use `endPass()`, then `present()` once after the last pass.
     */
    public endFrame(): void {
        this.endPass();
        this.present();
    }

    /** Body of `beginPass()` and `beginFrame()`: framebuffer, viewport, scissor and clears. */
    #beginPassCore(
        viewport: ViewportRect,
        clearColor: string | undefined,
        renderTarget?: BrioRenderTarget,
    ): void {
        this.#list.reset();
        this.#skipPass = false;
        this.#passTarget = renderTarget;
        const gl = this.#gl;
        if (!gl || !this.#surface || !this.#glCanvas || this.#contextLost) return;

        const offscreen = renderTarget ? this.#renderTargetFor(gl, renderTarget) : undefined;
        if (renderTarget && !offscreen) {
            this.#skipPass = true;
            return;
        }
        const target = this.#target;
        let w: number;
        let h: number;
        if (renderTarget && offscreen) {
            w = renderTarget.width;
            h = renderTarget.height;
            this.#passFramebuffer = offscreen.framebuffer;
        } else {
            w = target ? target.width : this.#surface.width;
            h = target ? target.height : this.#surface.height;
            if (!target && (this.#glCanvas.width !== w || this.#glCanvas.height !== h)) {
                this.#glCanvas.width = Math.max(1, w);
                this.#glCanvas.height = Math.max(1, h);
                this.#canvasStale = true;
            }
            this.#passFramebuffer = target ? target.framebuffer : null;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
        // Shaders encode sRGB for the canvas and write linear values into render targets
        const encode = renderTarget ? 0 : 1;
        if (this.#passData[13] !== encode) {
            this.#passData[13] = encode;
            this.#passDirty = true;
        }

        this.#px = Math.round(viewport.x * w);
        this.#py = Math.round(viewport.y * h);
        this.#pw = Math.round(viewport.width * w);
        this.#ph = Math.round(viewport.height * h);
        // GL window coordinates start at the bottom-left corner
        const glY = h - this.#py - this.#ph;
        this.#glY = glY;
        this.#shadowReady = false;

        if (!target && !renderTarget && this.#canvasStale) {
            // The union composite of present() also copies the space between viewports: keep it transparent
            this.#canvasStale = false;
            if (this.#px > 0 || this.#py > 0 || this.#pw < w || this.#ph < h) {
                gl.scissor(0, 0, w, h);
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
        }
        gl.viewport(this.#px, glY, this.#pw, this.#ph);
        gl.scissor(this.#px, glY, this.#pw, this.#ph);

        const rgba = clearColor ? this.#clearColorOf(clearColor) : undefined;
        if (rgba && renderTarget) {
            // A render target holds linear values (its "srgba8" storage encodes them), like the shader output
            gl.clearColor(
                srgbToLinear(rgba[0] / 255) * rgba[3],
                srgbToLinear(rgba[1] / 255) * rgba[3],
                srgbToLinear(rgba[2] / 255) * rgba[3],
                rgba[3],
            );
        } else if (rgba) {
            // Clear values are written as-is to the sRGB canvas, premultiplied like the shader output
            gl.clearColor(
                (rgba[0] / 255) * rgba[3],
                (rgba[1] / 255) * rgba[3],
                (rgba[2] / 255) * rgba[3],
                rgba[3],
            );
        } else {
            gl.clearColor(0, 0, 0, 0);
        }
        this.#setDepthMask(true);
        if (offscreen?.drawAll) gl.drawBuffers(offscreen.drawAll);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        if (offscreen?.drawAll && offscreen.drawFirst) {
            // Extra attachments hold data, not color: they start each pass at zero. Built-in programs write one
            // output, and attachments a program does not write are undefined, so only the first stays enabled
            for (let i = 1; i < offscreen.drawAll.length; i++) {
                gl.clearBufferfv(gl.COLOR, i, ZERO_COLOR);
            }
            gl.drawBuffers(offscreen.drawFirst);
        }
        // Without an opaque clear color the 2D content under the viewport is erased, like Canvas2DBackend
        this.#clearOn2D = !rgba || rgba[3] < 1;
    }

    /** Queues one color draw; its depth for sorting comes from the view-projection of the pass. */
    #queue(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        opacity: number,
        shadowFlags: number,
        instances?: SubmittedInstances,
    ): void {
        if (!this.#gl || this.#contextLost || this.#skipPass) return;
        if (mesh.indices.length === 0 || opacity <= 0) return;
        if (instances && instances.count === 0) return;

        const item = this.#list.next();
        item.mesh = mesh;
        item.material = material;
        item.world.set(worldMatrix);
        item.features = this.#featuresOf(material);
        item.materialId = this.#materialId(material);
        // Without instancing the list keeps its former order (state, then front-to-back across meshes). A set of
        // instances (key 0) sorts ahead of the single items of its state, so it never splits their runs
        item.meshKey = this.autoInstancing && !instances ? this.#meshId(mesh) : 0;
        const vp = this.#passData;
        const x = worldMatrix[12];
        const y = worldMatrix[13];
        const z = worldMatrix[14];
        item.depth =
            vp[PASS_VIEW_PROJ + 3] * x +
            vp[PASS_VIEW_PROJ + 7] * y +
            vp[PASS_VIEW_PROJ + 11] * z +
            vp[PASS_VIEW_PROJ + 15];
        item.opacity = opacity;
        item.castsShadow = (shadowFlags & SHADOW_CAST) !== 0;
        item.shadowOnly = false;
        item.instances = instances;
        if (instances) this.#instanceItems = true;
        const shader = material.shader;
        item.shader =
            typeof shader === "object" && shader.isLoaded && (shader.fragment || shader.vertex)
                ? shader
                : undefined;
        if (
            this.#shadowLight >= 0 &&
            (shadowFlags & SHADOW_RECEIVE) !== 0 &&
            (item.features & FEATURE_LIT) !== 0
        ) {
            item.features |= FEATURE_SHADOW;
        }
        // Grouped by program (features), then material: the order of the former two-field comparison
        item.stateKey = packStateKey(item.features, item.materialId);

        this.#list.push(item, material.opacity * opacity < 1);
    }

    /** Queues one draw for the shadow map only. */
    #queueShadowCaster(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        instances?: SubmittedInstances,
    ): void {
        if (!this.#gl || this.#contextLost || this.#skipPass || mesh.indices.length === 0) return;
        if (this.#shadowLight < 0 || material.wireframe) return;
        if (instances && instances.count === 0) return;
        const item = this.#list.next();
        item.mesh = mesh;
        item.material = material;
        item.world.set(worldMatrix);
        item.features = 0;
        item.materialId = 0;
        item.meshKey = this.autoInstancing && !instances ? this.#meshId(mesh) : 0;
        item.depth = 0;
        item.opacity = 1;
        item.castsShadow = true;
        item.shadowOnly = true;
        item.shader = undefined;
        item.instances = instances;
        if (instances) this.#instanceItems = true;
        item.stateKey = 0;
        this.#list.push(item, false);
    }

    /** Uploads the dirty blocks, then draws the shadow map, the opaque items and the transparent items. */
    #drawPass(gl: WebGL2RenderingContext): void {
        this.#drawCalls = 0;
        this.#trianglesRendered = 0;
        this.#instances = 0;
        this.#instancedDraws = 0;
        if (this.#lightsDirty && this.#lightsUbo) {
            gl.bindBuffer(gl.UNIFORM_BUFFER, this.#lightsUbo);
            gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.#lightData);
            this.#lightsDirty = false;
        }
        if (this.#passDirty && this.#passUbo) {
            this.#passDirty = false;
            const data = this.#passData;
            const uploaded = this.#passUploaded;
            let i = 0;
            while (i < PASS_FLOATS && data[i] === uploaded[i]) i++;
            if (i < PASS_FLOATS) {
                gl.bindBuffer(gl.UNIFORM_BUFFER, this.#passUbo);
                gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data);
                uploaded.set(data);
            }
        }
        // Unlike Array.prototype.sort, allocates no work buffer per frame
        const list = this.#list;
        list.sort();

        if (this.#shadowLight >= 0) {
            // Another view of the same camera this frame: same light box, same casters, same map
            if (this.#reuseShadowMap && this.#shadowMapValid) this.#shadowReady = true;
            else this.#renderShadowMap(gl);
        }
        this.#reuseShadowMap = false;

        this.#setBlend(false);
        this.#setDepthMask(true);
        const opaque = list.opaque;
        const opaqueCount = list.opaqueCount;
        const instancing = this.autoInstancing;
        for (let i = 0; i < opaqueCount; ) {
            const item = opaque[i];
            if (item.shadowOnly) {
                i++;
                continue;
            }
            if (item.instances) {
                this.#drawInstanceSet(gl, item);
                i++;
                continue;
            }
            // The list groups items by program, material, then mesh: a run of one mesh is consecutive
            let end = i + 1;
            if (instancing && !item.material.wireframe && this.#instanceable(item.shader)) {
                const limit = Math.min(opaqueCount, i + MAX_INSTANCES_PER_DRAW);
                while (end < limit) {
                    const next = opaque[end];
                    // The state key already implies program and material; the material and opacity are compared
                    // too, because the first item's values are uploaded for the whole run
                    if (
                        next.shadowOnly ||
                        next.instances ||
                        next.stateKey !== item.stateKey ||
                        next.mesh !== item.mesh ||
                        next.material !== item.material ||
                        next.opacity !== item.opacity ||
                        next.shader !== item.shader
                    ) {
                        break;
                    }
                    end++;
                }
            }
            if (end - i >= MIN_AUTO_INSTANCES) this.#drawInstanced(gl, opaque, i, end);
            else for (let k = i; k < end; k++) this.#draw(gl, opaque[k]);
            i = end;
        }

        if (list.transparentCount > 0) {
            this.#setBlend(true);
            this.#setDepthMask(false);
            const transparent = list.transparent;
            for (let i = 0; i < list.transparentCount; i++) {
                const item = transparent[i];
                if (item.instances) this.#drawInstanceSet(gl, item);
                else this.#draw(gl, item);
            }
            this.#setDepthMask(true);
        }

        // Pooled items must not keep instance data alive (its GPU copy is freed when the object is collected)
        if (this.#instanceItems) {
            this.#instanceItems = false;
            for (let i = 0; i < opaqueCount; i++) opaque[i].instances = undefined;
            const transparent = list.transparent;
            for (let i = 0; i < list.transparentCount; i++) transparent[i].instances = undefined;
        }
        list.reset();
        this.#stats.drawCalls = this.#drawCalls;
        this.#stats.triangles = this.#trianglesRendered;
        this.#stats.instances = this.#instances;
        this.#stats.instancedDraws = this.#instancedDraws;
    }

    /** Adds the pass rect to the union copied by `present()`, and to the rects it erases first when needed. */
    #recordComposite(): void {
        const x = this.#px;
        const y = this.#py;
        const right = x + this.#pw;
        const bottom = y + this.#ph;
        if (this.#pw <= 0 || this.#ph <= 0) return;
        if (this.#presentRight < 0) {
            this.#presentLeft = x;
            this.#presentTop = y;
            this.#presentRight = right;
            this.#presentBottom = bottom;
        } else {
            this.#presentLeft = Math.min(this.#presentLeft, x);
            this.#presentTop = Math.min(this.#presentTop, y);
            this.#presentRight = Math.max(this.#presentRight, right);
            this.#presentBottom = Math.max(this.#presentBottom, bottom);
        }
        if (this.#clearOn2D) {
            const rects = this.#eraseRects;
            const at = this.#eraseCount * 4;
            rects[at] = x;
            rects[at + 1] = y;
            rects[at + 2] = this.#pw;
            rects[at + 3] = this.#ph;
            this.#eraseCount++;
        }
    }

    /**
     * Frees the GPU buffers uploaded for `mesh` (they are uploaded again if the mesh is drawn later).
     *
     * @param mesh Mesh whose geometry is released
     */
    public releaseMesh(mesh: BrioMesh): void {
        const geometry = this.#geometries.get(mesh);
        if (!geometry) return;
        this.#geometries.delete(mesh);
        const gl = this.#gl;
        const buffers = geometry.wireBuffer
            ? [...geometry.buffers, geometry.wireBuffer]
            : geometry.buffers;
        const vaos = [geometry.vao];
        if (geometry.wireVao) vaos.push(geometry.wireVao);
        if (geometry.instanceVao) vaos.push(geometry.instanceVao);
        for (const buffer of buffers) {
            removeItem(this.#ownedBuffers, buffer);
            if (gl && !this.#contextLost) gl.deleteBuffer(buffer);
        }
        for (const vao of vaos) {
            removeItem(this.#ownedVaos, vao);
            if (gl && !this.#contextLost) gl.deleteVertexArray(vao);
        }
    }

    /**
     * Frees the GPU texture uploaded for `texture`.
     *
     * @param texture Texture whose GPU copy is released
     */
    public releaseTexture(texture: BrioTexture): void {
        const handle = this.#textures.get(texture);
        if (!handle) return;
        this.#textures.delete(texture);
        removeItem(this.#ownedTextures, handle);
        if (this.#gl && !this.#contextLost) this.#gl.deleteTexture(handle);
        // A deleted texture no longer counts as bound: the next draw binds again
        if (this.#boundTexture0 === handle) this.#boundTexture0 = undefined;
        if (this.#boundTexture1 === handle) this.#boundTexture1 = undefined;
    }

    /**
     * Frees every GPU resource, the program cache, and the internal WebGL2 canvas.
     */
    public dispose(): void {
        const gl = this.#gl;
        if (gl && !this.#contextLost) {
            for (const buffer of this.#ownedBuffers) gl.deleteBuffer(buffer);
            for (const vao of this.#ownedVaos) gl.deleteVertexArray(vao);
            for (const texture of this.#ownedTextures) gl.deleteTexture(texture);
            for (const framebuffer of this.#ownedFramebuffers) gl.deleteFramebuffer(framebuffer);
            for (const info of this.#programs.values()) gl.deleteProgram(info.program);
            if (this.#lightsUbo) gl.deleteBuffer(this.#lightsUbo);
            if (this.#passUbo) gl.deleteBuffer(this.#passUbo);
            if (this.#shadowTexture) gl.deleteTexture(this.#shadowTexture);
            if (this.#shadowFramebuffer) gl.deleteFramebuffer(this.#shadowFramebuffer);
            if (this.#depthProgram) gl.deleteProgram(this.#depthProgram.program);
            if (this.#depthInstancedProgram) gl.deleteProgram(this.#depthInstancedProgram.program);
            if (this.#errorProgram) gl.deleteProgram(this.#errorProgram.program);
            for (const query of this.#pendingQueries) gl.deleteQuery(query);
            if (this.#activeQuery) gl.deleteQuery(this.#activeQuery);
            this.#sprites.dispose(gl);
        }
        this.#resetResources();
        this.#gl = null;
        this.#glCanvas = undefined;
        this.#ctx2d = null;
        this.#surface = undefined;
    }

    #setupContext(): void {
        const gl = this.#gl;
        if (!gl) return;
        const attachments: unknown = gl.getParameter(gl.MAX_COLOR_ATTACHMENTS);
        const drawBuffers: unknown = gl.getParameter(gl.MAX_DRAW_BUFFERS);
        this.#capabilities = Object.freeze({
            ...WEBGL2_CAPABILITIES,
            maxColorAttachments: Math.max(
                4,
                Math.min(
                    typeof attachments === "number" ? attachments : 4,
                    typeof drawBuffers === "number" ? drawBuffers : 4,
                ),
            ),
            floatRenderTargets: gl.getExtension("EXT_color_buffer_float") !== null,
        });
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.enable(gl.SCISSOR_TEST);
        gl.cullFace(gl.BACK);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        // Constant values used when a mesh has no normals / UVs (that attribute array stays disabled)
        gl.vertexAttrib3f(ATTR_NORMAL, 0, 1, 0);
        gl.vertexAttrib2f(ATTR_UV, 0, 0);
        // White tint for instanced draws without per-instance colors
        gl.vertexAttrib3f(ATTR_INSTANCE_COLOR, 1, 1, 1);
        this.#lightsUbo = gl.createBuffer();
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#lightsUbo);
        gl.bufferData(gl.UNIFORM_BUFFER, this.#lightData, gl.DYNAMIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, LIGHTS_BINDING, this.#lightsUbo);
        this.#lightsDirty = false;
        this.#passUbo = gl.createBuffer();
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#passUbo);
        gl.bufferData(gl.UNIFORM_BUFFER, this.#passData, gl.DYNAMIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, PASS_BINDING, this.#passUbo);
        this.#passUploaded.set(this.#passData);
        this.#passDirty = false;
        // The prefixed name has no typed overload; it exposes the same constants as the standard one
        const prefixed: unknown = gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
        const ext: EXT_texture_filter_anisotropic | null =
            gl.getExtension("EXT_texture_filter_anisotropic") ??
            (isAnisotropyExtension(prefixed) ? prefixed : null);
        this.#anisotropy = ext
            ? {
                  ext,
                  max: Math.min(
                      MAX_ANISOTROPY,
                      gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number,
                  ),
              }
            : null;
    }

    #resetResources(): void {
        // Queries of a lost context are gone; the extension is looked up again on the new one
        this.#pendingQueries.length = 0;
        this.#activeQuery = null;
        this.#timerExt = undefined;
        this.#gpuTime = undefined;
        this.#geometries = new WeakMap();
        this.#textures = new WeakMap();
        this.#ownedBuffers = [];
        this.#ownedVaos = [];
        this.#ownedTextures = [];
        this.#ownedFramebuffers = [];
        this.#renderTargets = new WeakMap();
        this.#failedTargets = new WeakMap();
        this.#passFramebuffer = null;
        this.#sprites.reset();
        this.#spriteRunOpen = false;
        this.#programs.clear();
        this.#lightsUbo = null;
        this.#lightsDirty = true;
        this.#passUbo = null;
        this.#passDirty = true;
        this.#failedPrograms.clear();
        this.#shaderVersions.clear();
        this.#shadowTexture = null;
        this.#shadowFramebuffer = null;
        this.#shadowResolution = 0;
        this.#depthProgram = null;
        this.#depthInstancedProgram = null;
        this.#instanceBuffer = null;
        this.#instanceSets = new WeakMap();
        this.#depthInstancedVersion = -1;
        this.#errorProgram = null;
        this.#shadowReady = false;
        this.#shadowMapValid = false;
        this.#shadowsUnsupported = false;
        this.#currentProgram = null;
        this.#currentVao = null;
        this.#cullEnabled = null;
        this.#blendEnabled = null;
        this.#depthMask = null;
        this.#frontFaceCW = null;
        this.#activeUnit = -1;
        this.#boundTexture0 = undefined;
        this.#boundTexture1 = undefined;
    }

    #featuresOf(material: BrioMaterial): number {
        if (material.wireframe) return 0;
        let features = 0;
        const texture = material.texture;
        // A pass never samples the render target it draws into (a feedback loop): the texture is left out
        const attachment = texture ? renderTargetAttachment(texture) : undefined;
        if (
            texture &&
            (!attachment || attachment.target !== this.#passTarget) &&
            this.#textureFor(texture)
        ) {
            features |= attachment ? FEATURE_MAP | FEATURE_PREMULTIPLIED_MAP : FEATURE_MAP;
        }
        if (material.shading !== "unlit") features |= FEATURE_LIT;
        if (material.shading === "flat") features |= FEATURE_FLAT;
        if (material.shading === "standard") features |= FEATURE_STANDARD;
        if (material.alphaCutoff > 0) features |= FEATURE_ALPHA_TEST;
        return features;
    }

    /**
     * Whether items drawn with `shader` can be instanced: not when its fragment hook reads `uWorld` or
     * `uNormalMatrix`, which the instanced variant only provides to the vertex stage (checked once per source).
     */
    #instanceable(shader: BrioShader | undefined): boolean {
        if (!shader?.fragment) return true;
        const cached = this.#hookReadsMatrices.get(shader);
        if (cached && cached.version === shader.version) return !cached.reads;
        const reads = /\bu(World|NormalMatrix)\b/.test(shader.fragment);
        this.#hookReadsMatrices.set(shader, { version: shader.version, reads });
        return !reads;
    }

    #meshId(mesh: BrioMesh): number {
        let id = this.#meshIds.get(mesh);
        if (id === undefined) {
            id = this.#nextMeshId++;
            this.#meshIds.set(mesh, id);
        }
        return id;
    }

    #materialId(material: BrioMaterial): number {
        let id = this.#materialIds.get(material);
        if (id === undefined) {
            id = this.#nextMaterialId++;
            this.#materialIds.set(material, id);
        }
        return id;
    }

    #draw(gl: WebGL2RenderingContext, item: DrawItem): void {
        const material = item.material;
        const geometry = this.#geometryFor(gl, item.mesh);
        const info = this.#prepareDraw(gl, item, 0);
        if (!info) return;

        // Per-draw uniforms; the material's were skipped by #prepareDraw() when this program already holds them
        gl.uniformMatrix4fv(info.uWorld, false, item.world);
        const mirrored = this.#computeNormalMatrix(item.world);
        gl.uniformMatrix3fv(info.uNormalMatrix, false, this.#normalMatrix);
        // A mirroring transform flips the winding, so front faces become clockwise (as in three.js)
        this.#setFrontFaceCW(mirrored);

        if (material.wireframe) {
            const vao = this.#wireVaoFor(gl, item.mesh, geometry);
            this.#bindVao(gl, vao);
            gl.drawElements(gl.LINES, geometry.wireCount, geometry.indexType, 0);
        } else {
            this.#bindVao(gl, geometry.vao);
            gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
        }
        this.#drawCalls++;
        this.#trianglesRendered += item.mesh.triangleCount;
    }

    /**
     * Draws `items[start..end)` (at most `MAX_INSTANCES_PER_DRAW`), which share mesh, material and program, with
     * instanced calls (R-08): one, or two when some transforms mirror. Falls back to one draw per item when the
     * instanced program is unavailable.
     */
    #drawInstanced(
        gl: WebGL2RenderingContext,
        items: readonly DrawItem[],
        start: number,
        end: number,
    ): void {
        const first = items[start];
        const info = this.#prepareDraw(gl, first, FEATURE_INSTANCED);
        if (!info) return;
        if (info === this.#errorProgram) {
            // The error material has no instanced variant: it would draw every instance at one place
            for (let i = start; i < end; i++) this.#draw(gl, items[i]);
            return;
        }
        const geometry = this.#geometryFor(gl, first.mesh);
        this.#bindVao(gl, this.#instanceVaoFor(gl, geometry));
        this.#drawInstances(gl, items, start, end, geometry);
    }

    /**
     * Fills the instance buffer with the matrices of `items[start..end)` (at most `MAX_INSTANCES_PER_DRAW`) and draws
     * them with the bound program and the mesh's instanced vertex array (bound by the caller). Instances whose
     * transform mirrors wind the other way: they fill the buffer from its end and get a second draw, so a run costs
     * at most two calls whatever the order of its mirrored items.
     */
    #drawInstances(
        gl: WebGL2RenderingContext,
        items: readonly DrawItem[],
        start: number,
        end: number,
        geometry: GpuGeometry,
    ): void {
        const data = (this.#instanceData ??= new Float32Array(
            MAX_INSTANCES_PER_DRAW * INSTANCE_FLOATS,
        ));
        const normal = this.#normalMatrix;
        const triangles = items[start].mesh.triangleCount;
        let front = 0;
        let back = 0;
        for (let i = start; i < end; i++) {
            const world = items[i].world;
            const o = this.#computeNormalMatrix(world)
                ? (MAX_INSTANCES_PER_DRAW - ++back) * INSTANCE_FLOATS
                : front++ * INSTANCE_FLOATS;
            data.set(world, o);
            for (let k = 0; k < 9; k++) data[o + 16 + k] = normal[k];
        }
        if (front > 0) this.#flushInstances(gl, geometry, data, 0, front, false, triangles);
        if (back > 0) {
            this.#flushInstances(
                gl,
                geometry,
                data,
                MAX_INSTANCES_PER_DRAW - back,
                back,
                true,
                triangles,
            );
        }
    }

    /** Uploads `count` instances of `data` from instance `first` and draws them. */
    #flushInstances(
        gl: WebGL2RenderingContext,
        geometry: GpuGeometry,
        data: Float32Array,
        first: number,
        count: number,
        mirrored: boolean,
        triangles: number,
    ): void {
        this.#setFrontFaceCW(mirrored);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#instanceBuffer);
        // A new store per draw: the driver never waits for an earlier draw still reading the previous one
        gl.bufferData(
            gl.ARRAY_BUFFER,
            data,
            gl.STREAM_DRAW,
            first * INSTANCE_FLOATS,
            count * INSTANCE_FLOATS,
        );
        gl.drawElementsInstanced(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0, count);
        this.#drawCalls++;
        this.#trianglesRendered += triangles * count;
        this.#instances += count;
        this.#instancedDraws++;
    }

    /**
     * Draws the instances of a `BrioInstancedMesh` item from their GPU copy: one instanced call, two when some
     * transforms mirror. Falls back to one draw per instance (without color tints) when the instanced variant cannot
     * draw it: wireframe, a fragment hook that reads the object matrices, or the error material.
     */
    #drawInstanceSet(gl: WebGL2RenderingContext, item: DrawItem): void {
        const instances = item.instances;
        if (!instances) return;
        if (item.material.wireframe || !this.#instanceable(item.shader)) {
            this.#drawEachInstance(gl, item, instances);
            return;
        }
        const info = this.#prepareDraw(gl, item, FEATURE_INSTANCED);
        if (!info) return;
        if (info === this.#errorProgram) {
            this.#drawEachInstance(gl, item, instances);
            return;
        }
        this.#drawSetRanges(gl, item, instances);
    }

    /** Draws the front-facing, then the mirrored instances of `instances` with the bound program. */
    #drawSetRanges(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        instances: SubmittedInstances,
    ): void {
        const geometry = this.#geometryFor(gl, item.mesh);
        const set = this.#instanceSetFor(gl, instances, geometry);
        const triangles = item.mesh.triangleCount;
        const split = instances.mirroredStart;
        if (split > 0) {
            this.#bindVao(gl, set.vao);
            this.#drawInstanceRange(gl, geometry, split, false, triangles);
        }
        if (instances.count > split) {
            this.#bindVao(gl, set.mirroredVao);
            this.#drawInstanceRange(gl, geometry, instances.count - split, true, triangles);
        }
    }

    /** One instanced call for `count` instances of the bound vertex array. */
    #drawInstanceRange(
        gl: WebGL2RenderingContext,
        geometry: GpuGeometry,
        count: number,
        mirrored: boolean,
        triangles: number,
    ): void {
        this.#setFrontFaceCW(mirrored);
        gl.drawElementsInstanced(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0, count);
        this.#drawCalls++;
        this.#trianglesRendered += triangles * count;
        this.#instances += count;
        this.#instancedDraws++;
    }

    /** Draws each instance of `instances` with the per-object program, its matrices read from the instance data. */
    #drawEachInstance(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        instances: SubmittedInstances,
    ): void {
        const info = this.#prepareDraw(gl, item, 0);
        if (!info) return;
        const geometry = this.#geometryFor(gl, item.mesh);
        const wireframe = item.material.wireframe;
        this.#bindVao(gl, wireframe ? this.#wireVaoFor(gl, item.mesh, geometry) : geometry.vao);
        const data = instances.data;
        for (let k = 0; k < instances.count; k++) {
            const o = k * INSTANCE_FLOATS;
            gl.uniformMatrix4fv(info.uWorld, false, data, o, 16);
            gl.uniformMatrix3fv(info.uNormalMatrix, false, data, o + 16, 9);
            this.#setFrontFaceCW(k >= instances.mirroredStart);
            if (wireframe) gl.drawElements(gl.LINES, geometry.wireCount, geometry.indexType, 0);
            else gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
            this.#drawCalls++;
            this.#trianglesRendered += item.mesh.triangleCount;
        }
    }

    /**
     * The GPU copy of `instances` drawn with `geometry`: buffers created on first use, data uploaded again when its
     * version changed, vertex arrays set up again when the geometry, the colors or the mirrored split changed.
     */
    #instanceSetFor(
        gl: WebGL2RenderingContext,
        instances: SubmittedInstances,
        geometry: GpuGeometry,
    ): GpuInstanceSet {
        let set = this.#instanceSets.get(instances);
        if (!set) {
            set = {
                buffer: gl.createBuffer(),
                colorBuffer: null,
                vao: gl.createVertexArray(),
                mirroredVao: gl.createVertexArray(),
                geometry: undefined,
                hasColors: false,
                mirroredStart: -1,
                version: -1,
            };
            this.#ownedBuffers.push(set.buffer);
            this.#ownedVaos.push(set.vao, set.mirroredVao);
            this.#instanceSets.set(instances, set);
            this.#instanceFinalizer?.register(instances, set, set);
        }
        if (set.version !== instances.version) {
            set.version = instances.version;
            gl.bindBuffer(gl.ARRAY_BUFFER, set.buffer);
            gl.bufferData(
                gl.ARRAY_BUFFER,
                instances.data,
                gl.DYNAMIC_DRAW,
                0,
                instances.count * INSTANCE_FLOATS,
            );
            const colors = instances.colors;
            if (colors) {
                if (!set.colorBuffer) {
                    set.colorBuffer = gl.createBuffer();
                    this.#ownedBuffers.push(set.colorBuffer);
                }
                gl.bindBuffer(gl.ARRAY_BUFFER, set.colorBuffer);
                gl.bufferData(gl.ARRAY_BUFFER, colors, gl.DYNAMIC_DRAW, 0, instances.count * 3);
            }
        }
        const hasColors = instances.colors !== undefined;
        if (set.geometry !== geometry || set.hasColors !== hasColors) {
            set.geometry = geometry;
            set.hasColors = hasColors;
            set.mirroredStart = -1;
            this.#setUpInstanceVao(gl, set.vao, geometry, set, 0);
        }
        // The mirrored range starts where the front-facing one ends, which moves whenever grid culling packs other
        // cells: point its vertex array there only when it is drawn (some instance is mirrored)
        const split = instances.mirroredStart;
        if (instances.count > split && set.mirroredStart !== split) {
            set.mirroredStart = split;
            this.#setUpInstanceVao(gl, set.mirroredVao, geometry, set, split);
        }
        return set;
    }

    /** Points `vao` at the mesh buffers and at the instances of `set` from instance `first`. */
    #setUpInstanceVao(
        gl: WebGL2RenderingContext,
        vao: WebGLVertexArrayObject,
        geometry: GpuGeometry,
        set: GpuInstanceSet,
        first: number,
    ): void {
        this.#bindVao(gl, vao);
        const layout = geometry.layout;
        for (let i = 0; i < layout.length; i++) {
            const attribute = layout[i];
            gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
            gl.enableVertexAttribArray(attribute.location);
            gl.vertexAttribPointer(attribute.location, attribute.size, gl.FLOAT, false, 0, 0);
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geometry.indexBuffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, set.buffer);
        const base = first * INSTANCE_STRIDE;
        for (let column = 0; column < 4; column++) {
            const location = ATTR_INSTANCE_WORLD + column;
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(
                location,
                4,
                gl.FLOAT,
                false,
                INSTANCE_STRIDE,
                base + column * 16,
            );
            gl.vertexAttribDivisor(location, 1);
        }
        for (let column = 0; column < 3; column++) {
            const location = ATTR_INSTANCE_NORMAL + column;
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(
                location,
                3,
                gl.FLOAT,
                false,
                INSTANCE_STRIDE,
                base + 64 + column * 12,
            );
            gl.vertexAttribDivisor(location, 1);
        }
        if (set.hasColors && set.colorBuffer) {
            gl.bindBuffer(gl.ARRAY_BUFFER, set.colorBuffer);
            gl.enableVertexAttribArray(ATTR_INSTANCE_COLOR);
            gl.vertexAttribPointer(ATTR_INSTANCE_COLOR, 3, gl.FLOAT, false, 12, first * 12);
            gl.vertexAttribDivisor(ATTR_INSTANCE_COLOR, 1);
        } else {
            gl.disableVertexAttribArray(ATTR_INSTANCE_COLOR);
        }
    }

    /** Frees the GPU copy of `instances` now, instead of when the object is collected. */
    #releaseInstanceSet(instances: SubmittedInstances): void {
        const set = this.#instanceSets.get(instances);
        if (!set) return;
        this.#instanceSets.delete(instances);
        this.#instanceFinalizer?.unregister(set);
        this.#freeInstanceSet(set);
    }

    /** Deletes the buffers and vertex arrays of an instance set, unless the context was replaced since. */
    #freeInstanceSet(set: GpuInstanceSet): void {
        const gl = this.#gl;
        const buffers = set.colorBuffer ? [set.buffer, set.colorBuffer] : [set.buffer];
        for (const buffer of buffers) {
            // Not owned: a buffer of a context replaced since, already gone
            if (!this.#ownedBuffers.includes(buffer)) continue;
            removeItem(this.#ownedBuffers, buffer);
            if (gl && !this.#contextLost) gl.deleteBuffer(buffer);
        }
        for (const vao of [set.vao, set.mirroredVao]) {
            if (!this.#ownedVaos.includes(vao)) continue;
            removeItem(this.#ownedVaos, vao);
            if (gl && !this.#contextLost) gl.deleteVertexArray(vao);
            if (this.#currentVao === vao) this.#currentVao = null;
        }
    }

    /**
     * Binds the program of `item` (with `extraFeatures`, such as `FEATURE_INSTANCED`) and uploads its material
     * state: color, textures, alpha cutoff, emissive, roughness and metalness, shadow map, custom parameters and
     * culling. Values the program already holds are skipped (items are grouped by program, then material, so a run
     * of one material uploads them once).
     *
     * @returns The bound program, `undefined` when nothing can draw the item
     */
    #prepareDraw(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        extraFeatures: number,
    ): ProgramInfo | undefined {
        const material = item.material;
        // Without a shadow map this pass (no depth texture support, nothing cast), draw the unshadowed variant
        const features =
            (item.features & FEATURE_SHADOW) !== 0 && !this.#shadowReady
                ? item.features & ~FEATURE_SHADOW
                : item.features;
        const info = this.#programFor(gl, features | extraFeatures, item.shader);
        if (!info) return undefined;

        if (this.#currentProgram !== info.program) {
            gl.useProgram(info.program);
            this.#currentProgram = info.program;
        }

        const color = this.#linearColor(material.color);
        const rgba = this.#colorScratch;
        rgba[0] = color[0];
        rgba[1] = color[1];
        rgba[2] = color[2];
        rgba[3] = color[3] * material.opacity * item.opacity;
        const lastColor = info.color;
        if (
            lastColor[0] !== rgba[0] ||
            lastColor[1] !== rgba[1] ||
            lastColor[2] !== rgba[2] ||
            lastColor[3] !== rgba[3]
        ) {
            lastColor.set(rgba);
            gl.uniform4fv(info.uColor, rgba);
        }

        const map = (item.features & FEATURE_MAP) !== 0 && material.texture;
        const handle = map ? this.#textureFor(map) : undefined;
        if (handle) this.#bindTexture(gl, 0, handle);
        if (
            (item.features & FEATURE_ALPHA_TEST) !== 0 &&
            info.alphaCutoff !== material.alphaCutoff
        ) {
            gl.uniform1f(info.uAlphaCutoff, material.alphaCutoff);
            info.alphaCutoff = material.alphaCutoff;
        }
        const emissive = this.#emissiveScratch;
        if (material.emissive !== "#000000" && material.emissiveIntensity > 0) {
            const e = this.#linearColor(material.emissive);
            const k = material.emissiveIntensity * e[3];
            emissive[0] = e[0] * k;
            emissive[1] = e[1] * k;
            emissive[2] = e[2] * k;
        } else {
            emissive[0] = 0;
            emissive[1] = 0;
            emissive[2] = 0;
        }
        const lastEmissive = info.emissive;
        if (
            lastEmissive[0] !== emissive[0] ||
            lastEmissive[1] !== emissive[1] ||
            lastEmissive[2] !== emissive[2]
        ) {
            lastEmissive.set(emissive);
            gl.uniform3fv(info.uEmissive, emissive);
        }
        if (
            (features & FEATURE_STANDARD) !== 0 &&
            (info.roughness !== material.roughness || info.metalness !== material.metalness)
        ) {
            gl.uniform2f(info.uRoughnessMetalness, material.roughness, material.metalness);
            info.roughness = material.roughness;
            info.metalness = material.metalness;
        }
        if ((features & FEATURE_SHADOW) !== 0) {
            this.#bindTexture(gl, 1, this.#shadowTexture);
            if (info.shadowVersion !== this.#shadowVersion) {
                const settings = this.#shadowSettings;
                gl.uniformMatrix4fv(info.uShadowMatrix, false, this.#shadowMatrix);
                gl.uniform4f(
                    info.uShadowParams,
                    settings[3],
                    settings[4],
                    1 / this.#shadowResolution,
                    this.#shadowLight,
                );
                gl.uniform1f(info.uShadowStrength, settings[5]);
                info.shadowVersion = this.#shadowVersion;
            }
        }
        if (info.custom) this.#uploadParameters(gl, info, material);

        this.#setCull(!material.doubleSided && !material.wireframe);
        return info;
    }

    /**
     * Writes the inverse-transpose of the upper 3x3 of `m` to `#normalMatrix` and returns whether `m` mirrors
     * (negative determinant, so the front faces wind clockwise). A boolean, not the determinant: a floating-point
     * return value of a call that is not inlined is boxed, once per draw.
     */
    #computeNormalMatrix(m: Float32Array): boolean {
        const a00 = m[0],
            a01 = m[1],
            a02 = m[2];
        const a10 = m[4],
            a11 = m[5],
            a12 = m[6];
        const a20 = m[8],
            a21 = m[9],
            a22 = m[10];
        const c00 = a11 * a22 - a12 * a21;
        const c01 = a12 * a20 - a10 * a22;
        const c02 = a10 * a21 - a11 * a20;
        const det = a00 * c00 + a01 * c01 + a02 * c02;
        const inv = det !== 0 ? 1 / det : 0;
        // Cofactor matrix / det = (M^-1)^T, laid out column-major like `m`
        const n = this.#normalMatrix;
        n[0] = c00 * inv;
        n[1] = c01 * inv;
        n[2] = c02 * inv;
        n[3] = (a02 * a21 - a01 * a22) * inv;
        n[4] = (a00 * a22 - a02 * a20) * inv;
        n[5] = (a01 * a20 - a00 * a21) * inv;
        n[6] = (a01 * a12 - a02 * a11) * inv;
        n[7] = (a02 * a10 - a00 * a12) * inv;
        n[8] = (a00 * a11 - a01 * a10) * inv;
        return det < 0;
    }

    #geometryFor(gl: WebGL2RenderingContext, mesh: BrioMesh): GpuGeometry {
        // The upload lives in its own method: its closure captures `gl`, which makes V8 allocate a context on every
        // call of the function that holds it, cache hits included
        return this.#geometries.get(mesh) ?? this.#uploadGeometry(gl, mesh);
    }

    /** Uploads the buffers and VAO of `mesh` and caches them (first draw of the mesh). */
    #uploadGeometry(gl: WebGL2RenderingContext, mesh: BrioMesh): GpuGeometry {
        const vao = gl.createVertexArray();
        this.#ownedVaos.push(vao);
        this.#bindVao(gl, vao);
        const buffers: WebGLBuffer[] = [];
        const layout: GpuGeometry["layout"] = [];
        const vertexCount = mesh.vertexCount;
        const upload = (location: number, data: Float32Array, size: number): void => {
            if (data.length < vertexCount * size) return;
            const buffer = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
            buffers.push(buffer);
            layout.push({ location, size, buffer });
        };
        upload(ATTR_POSITION, mesh.positions, 3);
        upload(ATTR_NORMAL, mesh.normals, 3);
        upload(ATTR_UV, mesh.uvs, 2);

        const indexBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
        buffers.push(indexBuffer);
        this.#ownedBuffers.push(...buffers);

        const geometry: GpuGeometry = {
            vao,
            buffers,
            layout,
            indexBuffer,
            indexType: mesh.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
            indexCount: mesh.indices.length,
            wireCount: 0,
        };
        this.#geometries.set(mesh, geometry);
        return geometry;
    }

    /**
     * Builds (once) the instanced VAO of a mesh: its vertex buffers and index buffer, plus the shared instance buffer
     * as a per-instance world matrix (locations 3 to 6) and normal matrix (7 to 9).
     */
    #instanceVaoFor(gl: WebGL2RenderingContext, geometry: GpuGeometry): WebGLVertexArrayObject {
        if (geometry.instanceVao) return geometry.instanceVao;
        if (!this.#instanceBuffer) {
            this.#instanceBuffer = gl.createBuffer();
            this.#ownedBuffers.push(this.#instanceBuffer);
        }
        const vao = gl.createVertexArray();
        this.#ownedVaos.push(vao);
        this.#bindVao(gl, vao);
        for (const attribute of geometry.layout) {
            gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
            gl.enableVertexAttribArray(attribute.location);
            gl.vertexAttribPointer(attribute.location, attribute.size, gl.FLOAT, false, 0, 0);
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geometry.indexBuffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#instanceBuffer);
        for (let column = 0; column < 4; column++) {
            const location = ATTR_INSTANCE_WORLD + column;
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, 4, gl.FLOAT, false, INSTANCE_STRIDE, column * 16);
            gl.vertexAttribDivisor(location, 1);
        }
        for (let column = 0; column < 3; column++) {
            const location = ATTR_INSTANCE_NORMAL + column;
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, 3, gl.FLOAT, false, INSTANCE_STRIDE, 64 + column * 12);
            gl.vertexAttribDivisor(location, 1);
        }
        geometry.instanceVao = vao;
        return vao;
    }

    /** Builds (once) a VAO sharing the mesh vertex buffers with a line-list index buffer of triangle edges. */
    #wireVaoFor(
        gl: WebGL2RenderingContext,
        mesh: BrioMesh,
        geometry: GpuGeometry,
    ): WebGLVertexArrayObject {
        if (geometry.wireVao) return geometry.wireVao;
        const tri = mesh.indices;
        const lines =
            tri instanceof Uint32Array
                ? new Uint32Array(tri.length * 2)
                : new Uint16Array(tri.length * 2);
        for (let i = 0, o = 0; i + 2 < tri.length; i += 3) {
            lines[o++] = tri[i];
            lines[o++] = tri[i + 1];
            lines[o++] = tri[i + 1];
            lines[o++] = tri[i + 2];
            lines[o++] = tri[i + 2];
            lines[o++] = tri[i];
        }

        const vao = gl.createVertexArray();
        this.#ownedVaos.push(vao);
        this.#bindVao(gl, vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, geometry.buffers[0]);
        gl.enableVertexAttribArray(ATTR_POSITION);
        gl.vertexAttribPointer(ATTR_POSITION, 3, gl.FLOAT, false, 0, 0);
        const lineBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lines, gl.STATIC_DRAW);
        this.#ownedBuffers.push(lineBuffer);

        geometry.wireVao = vao;
        geometry.wireBuffer = lineBuffer;
        geometry.wireCount = lines.length;
        return vao;
    }

    /** Uploads (once) a decoded `BrioTexture` as sRGB with mipmaps; `undefined` while it is still decoding. */
    #textureFor(texture: BrioTexture): WebGLTexture | undefined {
        const cached = this.#textures.get(texture);
        if (cached) return cached;
        const gl = this.#gl;
        if (!gl) return undefined;
        const attachment = renderTargetAttachment(texture);
        if (attachment)
            return this.#renderTargetFor(gl, attachment.target)?.colors[attachment.index];
        const source: TexImageSource | undefined =
            texture.bitmap ??
            (texture.isDecoded || (texture.element.complete && texture.element.naturalWidth > 0)
                ? texture.element
                : undefined);
        if (!source || texture.width === 0 || texture.height === 0) return undefined;

        const handle = gl.createTexture();
        this.#ownedTextures.push(handle);
        this.#bindTexture(gl, 0, handle);
        // glTF UVs put the image origin at the top-left, which is how WebGL reads unflipped rows
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        // "nearest" textures (pixel art) keep a single level: mipmaps would blur them when minified
        const nearest = texture.filter === "nearest";
        const levels = nearest
            ? 1
            : Math.floor(Math.log2(Math.max(texture.width, texture.height))) + 1;
        gl.texStorage2D(gl.TEXTURE_2D, levels, gl.SRGB8_ALPHA8, texture.width, texture.height);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
        if (!nearest) gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_MIN_FILTER,
            nearest ? gl.NEAREST : gl.LINEAR_MIPMAP_LINEAR,
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
        const wrap = texture.wrap === "clamp" ? gl.CLAMP_TO_EDGE : gl.REPEAT;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
        if (this.#anisotropy && !nearest) {
            gl.texParameterf(
                gl.TEXTURE_2D,
                this.#anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT,
                this.#anisotropy.max,
            );
        }
        this.#textures.set(texture, handle);
        return handle;
    }

    #programFor(
        gl: WebGL2RenderingContext,
        features: number,
        shader?: BrioShader,
    ): ProgramInfo | undefined {
        if (shader) {
            // A new source (hot reload) drops the programs built from the previous one
            if (this.#shaderVersions.get(shader.id) !== shader.version) {
                this.#forgetShaderPrograms(gl, shader);
                this.#shaderVersions.set(shader.id, shader.version);
            }
        }
        const key = shader ? features + FEATURE_KEY_SPAN * shader.id : features;
        const cached = this.#programs.get(key);
        if (cached) return cached;
        // A failed custom shader falls back to the built-in program of the same features, and a failed built-in
        // program to the error material
        if (this.#failedPrograms.has(key))
            return shader ? this.#programFor(gl, features) : this.#errorProgramFor(gl);

        // A shader error must never throw from a draw (D-07): log it once with the driver's message and draw that
        // variant with the built-in shader (custom shaders) or the error material, so the rest of the frame renders
        let program: WebGLProgram | undefined;
        try {
            program = this.#linkProgram(gl, features, shader);
        } catch (err) {
            this.#failedPrograms.add(key);
            BrioConsole.report(
                "error",
                shader
                    ? `BrioJS WebGL2Backend: BrioShader '${shader.name}' failed to compile; its materials use the built-in shader. In the driver message, line numbers of source 1 are lines of the hook.`
                    : `BrioJS WebGL2Backend: shader program (features ${features}) failed; its meshes are drawn with the magenta error material.`,
                err,
            );
            return shader ? this.#programFor(gl, features) : this.#errorProgramFor(gl);
        }

        const info = this.#programInfo(gl, program, shader !== undefined);
        this.#programs.set(key, info);
        return info;
    }

    /** The error material's program, linked once; `undefined` when even it fails (logged once). */
    #errorProgramFor(gl: WebGL2RenderingContext): ProgramInfo | undefined {
        if (this.#errorProgram === false) return undefined;
        if (this.#errorProgram) return this.#errorProgram;
        let vs: WebGLShader | undefined;
        let fs: WebGLShader | undefined;
        try {
            vs = this.#compile(gl, gl.VERTEX_SHADER, ERROR_MATERIAL_SHADERS.vertex);
            fs = this.#compile(gl, gl.FRAGMENT_SHADER, ERROR_MATERIAL_SHADERS.fragment);
            const program = gl.createProgram();
            gl.attachShader(program, vs);
            gl.attachShader(program, fs);
            gl.linkProgram(program);
            if (!linked(gl, program)) {
                const log = gl.getProgramInfoLog(program);
                gl.deleteProgram(program);
                throw new Error(log ?? "link failed");
            }
            this.#errorProgram = this.#programInfo(gl, program, false);
            return this.#errorProgram;
        } catch (err) {
            this.#errorProgram = false;
            BrioConsole.report(
                "error",
                "BrioJS WebGL2Backend: the error material failed too; meshes of failed programs are not drawn.",
                err,
            );
            return undefined;
        } finally {
            if (vs) gl.deleteShader(vs);
            if (fs) gl.deleteShader(fs);
        }
    }

    /** Uniform locations and uniform block bindings of a linked program. */
    #programInfo(gl: WebGL2RenderingContext, program: WebGLProgram, custom: boolean): ProgramInfo {
        const info: ProgramInfo = {
            program,
            uWorld: gl.getUniformLocation(program, "uWorld"),
            uNormalMatrix: gl.getUniformLocation(program, "uNormalMatrix"),
            uColor: gl.getUniformLocation(program, "uColor"),
            uMap: gl.getUniformLocation(program, "uMap"),
            uAlphaCutoff: gl.getUniformLocation(program, "uAlphaCutoff"),
            uEmissive: gl.getUniformLocation(program, "uEmissive"),
            uRoughnessMetalness: gl.getUniformLocation(program, "uRoughnessMetalness"),
            uShadowMap: gl.getUniformLocation(program, "uShadowMap"),
            uShadowMatrix: gl.getUniformLocation(program, "uShadowMatrix"),
            uShadowParams: gl.getUniformLocation(program, "uShadowParams"),
            uShadowStrength: gl.getUniformLocation(program, "uShadowStrength"),
            custom,
            parameters: new Map(),
            color: new Float32Array(4).fill(Number.NaN),
            emissive: new Float32Array(3).fill(Number.NaN),
            alphaCutoff: Number.NaN,
            roughness: Number.NaN,
            metalness: Number.NaN,
            shadowVersion: -1,
        };
        // Programs read the shared BrioLights (lit variants) and BrioPass uniform buffers
        const lightsIndex = gl.getUniformBlockIndex(program, "BrioLights");
        if (typeof lightsIndex === "number" && lightsIndex !== INVALID_INDEX) {
            gl.uniformBlockBinding(program, lightsIndex, LIGHTS_BINDING);
        }
        const passIndex = gl.getUniformBlockIndex(program, "BrioPass");
        if (typeof passIndex === "number" && passIndex !== INVALID_INDEX) {
            gl.uniformBlockBinding(program, passIndex, PASS_BINDING);
        }
        // Sampler units never change, so they are set once per program instead of once per draw
        gl.useProgram(program);
        this.#currentProgram = program;
        gl.uniform1i(info.uMap, 0);
        gl.uniform1i(info.uShadowMap, 1);
        return info;
    }

    /** Deletes the cached programs of `shader` (every feature combination) and forgets its failures. */
    #forgetShaderPrograms(gl: WebGL2RenderingContext, shader: BrioShader): void {
        for (const [key, info] of this.#programs) {
            if (Math.floor(key / FEATURE_KEY_SPAN) !== shader.id) continue;
            if (!this.#contextLost) gl.deleteProgram(info.program);
            if (this.#currentProgram === info.program) this.#currentProgram = null;
            this.#programs.delete(key);
        }
        for (const key of this.#failedPrograms) {
            if (Math.floor(key / FEATURE_KEY_SPAN) === shader.id) this.#failedPrograms.delete(key);
        }
    }

    /** Uploads `material.parameters` to the uniforms of the same name (numbers, 2-4 vectors, CSS colors). */
    #uploadParameters(gl: WebGL2RenderingContext, info: ProgramInfo, material: BrioMaterial): void {
        const parameters = material.parameters;
        for (const name in parameters) {
            let location = info.parameters.get(name);
            if (location === undefined) {
                location = gl.getUniformLocation(info.program, name);
                info.parameters.set(name, location);
            }
            if (location === null) continue;
            const value = parameters[name];
            if (typeof value === "number") {
                gl.uniform1f(location, value);
            } else if (typeof value === "string") {
                const c = this.#linearColor(value);
                gl.uniform3f(location, c[0], c[1], c[2]);
            } else if (value.length === 2) {
                gl.uniform2f(location, value[0], value[1]);
            } else if (value.length === 3) {
                gl.uniform3f(location, value[0], value[1], value[2]);
            } else if (value.length >= 4) {
                gl.uniform4f(location, value[0], value[1], value[2], value[3]);
            }
        }
    }

    /**
     * Renders the depth of every shadow-casting opaque item of the pass, seen from the shadow-casting light, into
     * the shadow map. The light's orthographic box (`size` half-width, `distance` deep) is centered on the camera
     * target and snapped to whole texels in light space, so shadow edges do not shimmer when the camera moves.
     */
    #renderShadowMap(gl: WebGL2RenderingContext): void {
        this.#shadowMapValid = false;
        let casters = 0;
        const list = this.#list;
        for (let i = 0; i < list.opaqueCount; i++) if (list.opaque[i].castsShadow) casters++;
        if (casters === 0 || this.#shadowsUnsupported || !this.#ensureShadowResources(gl)) return;

        const settings = this.#shadowSettings;
        const size = settings[0];
        const distance = settings[1];
        const resolution = this.#shadowResolution;
        const d = this.#shadowDirection;
        const center = this.#shadowCenter;
        const eye = this.#shadowEye;
        eye.x = center.x - d[0] * distance * 0.5;
        eye.y = center.y - d[1] * distance * 0.5;
        eye.z = center.z - d[2] * distance * 0.5;
        const up = this.#shadowUp;
        const vertical = Math.abs(d[1]) > 0.99;
        up.x = 0;
        up.y = vertical ? 0 : 1;
        up.z = vertical ? 1 : 0;
        const view = this.#shadowView;
        Matrix4.lookAt(view, eye, center, up);
        const texel = (size * 2) / resolution;
        const vx = view[0] * center.x + view[4] * center.y + view[8] * center.z + view[12];
        const vy = view[1] * center.x + view[5] * center.y + view[9] * center.z + view[13];
        view[12] -= vx - Math.round(vx / texel) * texel;
        view[13] -= vy - Math.round(vy / texel) * texel;
        Matrix4.orthographic(this.#shadowProjection, -size, size, -size, size, 0, distance);
        Matrix4.multiply(this.#shadowMatrix, this.#shadowProjection, view);

        const depth = this.#depthProgram;
        if (!depth) return;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#shadowFramebuffer);
        gl.viewport(0, 0, resolution, resolution);
        gl.scissor(0, 0, resolution, resolution);
        this.#setDepthMask(true);
        this.#setBlend(false);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        const instancing = this.autoInstancing;
        gl.useProgram(depth.program);
        this.#currentProgram = depth.program;
        gl.uniformMatrix4fv(depth.uLightViewProj, false, this.#shadowMatrix);
        this.#shadowVersion++;
        // Slope-scaled depth offset against shadow acne
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(1.5, 2);
        const opaque = list.opaque;
        const opaqueCount = list.opaqueCount;
        for (let i = 0; i < opaqueCount; ) {
            const item = opaque[i];
            if (!item.castsShadow || item.material.wireframe) {
                i++;
                continue;
            }
            const doubleSided = item.material.doubleSided;
            if (item.instances) {
                this.#setCull(!doubleSided);
                this.#castInstanceSet(gl, item, item.instances, depth);
                i++;
                continue;
            }
            // Casters are grouped by mesh within a material (the color order): a run of one mesh casts at once
            let end = i + 1;
            if (instancing) {
                const limit = Math.min(opaqueCount, i + MAX_INSTANCES_PER_DRAW);
                while (end < limit) {
                    const next = opaque[end];
                    if (
                        !next.castsShadow ||
                        next.instances ||
                        next.mesh !== item.mesh ||
                        next.material.wireframe ||
                        next.material.doubleSided !== doubleSided
                    ) {
                        break;
                    }
                    end++;
                }
            }
            const geometry = this.#geometryFor(gl, item.mesh);
            this.#setCull(!doubleSided);
            if (end - i >= MIN_AUTO_INSTANCES && this.#bindDepthInstanced(gl)) {
                this.#bindVao(gl, this.#instanceVaoFor(gl, geometry));
                this.#drawInstances(gl, opaque, i, end, geometry);
            } else {
                if (this.#currentProgram !== depth.program) {
                    gl.useProgram(depth.program);
                    this.#currentProgram = depth.program;
                }
                this.#bindVao(gl, geometry.vao);
                for (let k = i; k < end; k++) {
                    const world = opaque[k].world;
                    this.#setFrontFaceCW(this.#computeNormalMatrix(world));
                    gl.uniformMatrix4fv(depth.uWorld, false, world);
                    gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
                    this.#drawCalls++;
                }
            }
            i = end;
        }
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
        gl.viewport(this.#px, this.#glY, this.#pw, this.#ph);
        gl.scissor(this.#px, this.#glY, this.#pw, this.#ph);
        this.#shadowReady = true;
        this.#shadowMapValid = true;
    }

    /**
     * Casts the instances of a `BrioInstancedMesh` item into the shadow map: instanced from their GPU copy, or one
     * by one with the depth program when the instanced one failed to link.
     */
    #castInstanceSet(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        instances: SubmittedInstances,
        depth: DepthProgramInfo,
    ): void {
        const geometry = this.#geometryFor(gl, item.mesh);
        if (this.#bindDepthInstanced(gl)) {
            this.#drawSetRanges(gl, item, instances);
            return;
        }
        if (this.#currentProgram !== depth.program) {
            gl.useProgram(depth.program);
            this.#currentProgram = depth.program;
        }
        this.#bindVao(gl, geometry.vao);
        const data = instances.data;
        for (let k = 0; k < instances.count; k++) {
            this.#setFrontFaceCW(k >= instances.mirroredStart);
            gl.uniformMatrix4fv(depth.uWorld, false, data, k * INSTANCE_FLOATS, 16);
            gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
            this.#drawCalls++;
        }
    }

    /**
     * Binds the instanced depth program, linking it on first use and giving it the light matrix of this shadow map
     * once; returns `false` when it failed to link.
     */
    #bindDepthInstanced(gl: WebGL2RenderingContext): boolean {
        const instanced = this.#depthInstancedProgramFor(gl);
        if (!instanced) return false;
        if (this.#currentProgram !== instanced.program) {
            gl.useProgram(instanced.program);
            this.#currentProgram = instanced.program;
        }
        if (this.#depthInstancedVersion !== this.#shadowVersion) {
            gl.uniformMatrix4fv(instanced.uLightViewProj, false, this.#shadowMatrix);
            this.#depthInstancedVersion = this.#shadowVersion;
        }
        return true;
    }

    /** The instanced depth program, linked on first use; `undefined` when it failed (casters then draw one by one). */
    #depthInstancedProgramFor(gl: WebGL2RenderingContext): DepthProgramInfo | undefined {
        if (this.#depthInstancedProgram === false) return undefined;
        if (this.#depthInstancedProgram) return this.#depthInstancedProgram;
        let vs: WebGLShader | undefined;
        let fs: WebGLShader | undefined;
        try {
            vs = this.#compile(gl, gl.VERTEX_SHADER, SHADOW_DEPTH_INSTANCED_SHADERS.vertex);
            fs = this.#compile(gl, gl.FRAGMENT_SHADER, SHADOW_DEPTH_INSTANCED_SHADERS.fragment);
            const program = gl.createProgram();
            gl.attachShader(program, vs);
            gl.attachShader(program, fs);
            gl.linkProgram(program);
            if (!linked(gl, program)) {
                const log = gl.getProgramInfoLog(program);
                gl.deleteProgram(program);
                throw new Error(log ?? "link failed");
            }
            this.#depthInstancedProgram = {
                program,
                uLightViewProj: gl.getUniformLocation(program, "uLightViewProj"),
                uWorld: null,
            };
            return this.#depthInstancedProgram;
        } catch (err) {
            this.#depthInstancedProgram = false;
            BrioConsole.report(
                "error",
                "BrioJS WebGL2Backend: instanced shadow depth program failed; casters draw one by one.",
                err,
            );
            return undefined;
        } finally {
            if (vs) gl.deleteShader(vs);
            if (fs) gl.deleteShader(fs);
        }
    }

    /** Creates (or resizes) the depth texture, framebuffer and depth program; `false` when unsupported. */
    #ensureShadowResources(gl: WebGL2RenderingContext): boolean {
        const resolution = this.#shadowSettings[2];
        if (!this.#depthProgram) {
            try {
                const vs = this.#compile(gl, gl.VERTEX_SHADER, SHADOW_DEPTH_SHADERS.vertex);
                const fs = this.#compile(gl, gl.FRAGMENT_SHADER, SHADOW_DEPTH_SHADERS.fragment);
                const program = gl.createProgram();
                gl.attachShader(program, vs);
                gl.attachShader(program, fs);
                gl.linkProgram(program);
                gl.deleteShader(vs);
                gl.deleteShader(fs);
                if (!linked(gl, program)) {
                    throw new Error(gl.getProgramInfoLog(program) ?? "link failed");
                }
                this.#depthProgram = {
                    program,
                    uLightViewProj: gl.getUniformLocation(program, "uLightViewProj"),
                    uWorld: gl.getUniformLocation(program, "uWorld"),
                };
            } catch (err) {
                BrioConsole.report(
                    "error",
                    "BrioJS WebGL2Backend: shadow depth program failed; shadows are off.",
                    err,
                );
                this.#shadowLight = -1;
                return false;
            }
        }
        if (this.#shadowTexture && this.#shadowResolution === resolution) return true;

        if (this.#shadowTexture) gl.deleteTexture(this.#shadowTexture);
        if (this.#shadowFramebuffer) gl.deleteFramebuffer(this.#shadowFramebuffer);
        const texture = gl.createTexture();
        this.#bindTexture(gl, 1, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, resolution, resolution);
        // LINEAR + comparison mode: the hardware returns a 2x2 filtered visibility (percentage-closer filtering)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
        gl.drawBuffers([gl.NONE]);
        gl.readBuffer(gl.NONE);
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
        this.#shadowTexture = texture;
        this.#shadowFramebuffer = framebuffer;
        this.#shadowResolution = resolution;
        if (!complete) {
            BrioConsole.report(
                "error",
                "BrioJS WebGL2Backend: the shadow framebuffer is incomplete; shadows are off.",
            );
            this.#shadowLight = -1;
            return false;
        }
        return true;
    }

    /** Compiles and links the program of `features`; throws with the info log when it fails. */
    #linkProgram(gl: WebGL2RenderingContext, features: number, shader?: BrioShader): WebGLProgram {
        const sources = buildShaderSources(features, shader);
        const vs = this.#compile(gl, gl.VERTEX_SHADER, sources.vertex);
        let fs: WebGLShader;
        try {
            fs = this.#compile(gl, gl.FRAGMENT_SHADER, sources.fragment);
        } catch (err) {
            gl.deleteShader(vs);
            throw err;
        }
        const program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!linked(gl, program)) {
            const log = gl.getProgramInfoLog(program);
            gl.deleteProgram(program);
            throw new Error(`WebGL2Backend: program link failed (features ${features}): ${log}`);
        }
        return program;
    }

    #compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
        const shader = gl.createShader(type);
        if (!shader)
            throw new Error("WebGL2Backend: the context could not create a shader (was it lost?).");
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!compiled(gl, shader)) {
            const log = gl.getShaderInfoLog(shader);
            gl.deleteShader(shader);
            throw new Error(`WebGL2Backend: shader compilation failed: ${log}`);
        }
        return shader;
    }

    /** Cached `#resolveColor()` of a clear color; `undefined` when it cannot be resolved. */
    #clearColorOf(color: string): [number, number, number, number] | undefined {
        let rgba = this.#clearColors.get(color);
        if (rgba === undefined) {
            rgba = this.#resolveColor(color) ?? null;
            this.#clearColors.set(color, rgba);
        }
        return rgba ?? undefined;
    }

    /** Resolves any CSS color to `[r, g, b, a]` through the 2D context (`r, g, b` in `0..255`). */
    #resolveColor(color: string): [number, number, number, number] | undefined {
        const ctx = this.#ctx2d;
        if (!ctx) return parseCanvasColor(color);
        const previous = ctx.fillStyle;
        ctx.fillStyle = "#000000";
        ctx.fillStyle = color;
        const normalized = ctx.fillStyle;
        ctx.fillStyle = previous;
        return typeof normalized === "string" ? parseCanvasColor(normalized) : undefined;
    }

    /** Cached linear-light `[r, g, b, a]` of a CSS color (white when it cannot be resolved). */
    #linearColor(color: string): Float32Array {
        let linear = this.#linearColors.get(color);
        if (!linear) {
            const rgba = this.#resolveColor(color) ?? [255, 255, 255, 1];
            linear = new Float32Array([
                srgbToLinear(rgba[0] / 255),
                srgbToLinear(rgba[1] / 255),
                srgbToLinear(rgba[2] / 255),
                rgba[3],
            ]);
            this.#linearColors.set(color, linear);
        }
        return linear;
    }

    /**
     * Copies the union of the passes recorded since the last `present()` from the WebGL2 canvas onto the 2D canvas,
     * after erasing the 2D content under the passes without an opaque clear color. The space between viewports is
     * transparent on the WebGL2 canvas, so the single copy leaves the 2D content there as it was.
     */
    #composite(): void {
        this.#canvasStale = true;
        const ctx = this.#ctx2d;
        if (!ctx || !this.#glCanvas) return;
        const x = this.#presentLeft;
        const y = this.#presentTop;
        const w = this.#presentRight - x;
        const h = this.#presentBottom - y;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
        ctx.imageSmoothingEnabled = false;
        const rects = this.#eraseRects;
        for (let i = 0; i < this.#eraseCount * 4; i += 4) {
            ctx.clearRect(rects[i], rects[i + 1], rects[i + 2], rects[i + 3]);
        }
        ctx.drawImage(this.#glCanvas as CanvasImageSource, x, y, w, h, x, y, w, h);
        ctx.restore();
    }

    /** Binds `texture` to texture unit `unit` (0 or 1), skipping the unit switch and the bind when already set. */
    #bindTexture(gl: WebGL2RenderingContext, unit: 0 | 1, texture: WebGLTexture | null): void {
        if ((unit === 0 ? this.#boundTexture0 : this.#boundTexture1) === texture) return;
        if (this.#activeUnit !== unit) {
            gl.activeTexture(unit === 0 ? gl.TEXTURE0 : gl.TEXTURE1);
            this.#activeUnit = unit;
        }
        gl.bindTexture(gl.TEXTURE_2D, texture);
        if (unit === 0) this.#boundTexture0 = texture;
        else this.#boundTexture1 = texture;
    }

    #bindVao(gl: WebGL2RenderingContext, vao: WebGLVertexArrayObject): void {
        if (this.#currentVao !== vao) {
            gl.bindVertexArray(vao);
            this.#currentVao = vao;
        }
    }

    #setCull(enabled: boolean): void {
        if (this.#cullEnabled === enabled) return;
        const gl = this.#gl;
        if (!gl) return;
        if (enabled) gl.enable(gl.CULL_FACE);
        else gl.disable(gl.CULL_FACE);
        this.#cullEnabled = enabled;
    }

    #setBlend(enabled: boolean): void {
        if (this.#blendEnabled === enabled) return;
        const gl = this.#gl;
        if (!gl) return;
        if (enabled) gl.enable(gl.BLEND);
        else gl.disable(gl.BLEND);
        this.#blendEnabled = enabled;
    }

    #setDepthMask(enabled: boolean): void {
        if (this.#depthMask === enabled) return;
        this.#gl?.depthMask(enabled);
        this.#depthMask = enabled;
    }

    #setFrontFaceCW(cw: boolean): void {
        if (this.#frontFaceCW === cw) return;
        const gl = this.#gl;
        if (!gl) return;
        gl.frontFace(cw ? gl.CW : gl.CCW);
        this.#frontFaceCW = cw;
    }
}
