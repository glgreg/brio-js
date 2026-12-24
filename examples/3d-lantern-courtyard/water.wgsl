// Water surface for the BrioJS "Lantern Courtyard" example: the WGSL variant of water.glsl, for the WebGPU backend.
// A BrioShader file holds the fragment hook first, then the vertex hook after the "// @vertex" line. Each hook declares
// the material parameters it reads in a struct named BrioParameters.

struct BrioParameters {
    uDeepColor: vec3f,
    uFoamColor: vec3f,
    uLevel: f32,
};

// Changes the surface before lighting: darker where the water faces the camera (looking down into it), lighter and
// more transparent at grazing angles, with soft glowing foam on the wave crests.
fn surface(s: ptr<function, BrioSurface>) {
    let toCamera = normalize(CAMERA_POSITION - (*s).worldPosition);
    let facing = clamp(dot(toCamera, (*s).normal), 0.0, 1.0);
    (*s).baseColor = mix((*s).baseColor, parameters.uDeepColor, facing * 0.75);
    let crest = smoothstep(0.05, 0.12, (*s).worldPosition.y - parameters.uLevel);
    (*s).emissive += parameters.uFoamColor * crest * 0.35;
    (*s).roughness = 0.06;
    (*s).opacity = mix(0.95, 0.7, facing);
}

// @vertex
struct BrioParameters {
    uWaveHeight: f32,
    uWaveScale: f32,
};

fn waveAt(p: vec2f) -> f32 {
    return sin(p.x * parameters.uWaveScale + TIME * 1.7) * 0.6
        + sin((p.x * 0.6 + p.y) * parameters.uWaveScale * 1.3 + TIME * 1.1) * 0.4;
}

// Moves the vertices of the subdivided plane (object space) into waves and recomputes the normal from the slope.
fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) {
    const e = 0.05;
    let p = (*position).xz;
    let h = waveAt(p) * parameters.uWaveHeight;
    let hx = waveAt(p + vec2f(e, 0.0)) * parameters.uWaveHeight;
    let hz = waveAt(p + vec2f(0.0, e)) * parameters.uWaveHeight;
    (*position).y += h;
    *normal = normalize(vec3f(-(hx - h) / e, 1.0, -(hz - h) / e));
}
