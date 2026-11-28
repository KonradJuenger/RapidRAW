// RapidRAW's finishing stage uses Rec.2020 primaries and the extended sRGB transfer.
const TO_LMS = mat3x3f(
    vec3f(0.616755788, 0.265133060, 0.100102631),
    vec3f(0.360198402, 0.635839371, 0.203906520),
    vec3f(0.023045810, 0.099027568, 0.695990848),
);
const FROM_LMS = mat3x3f(
    vec3f(2.139906720, -0.884735834, -0.048573753),
    vec3f(-1.246389496, 2.163230941, -0.454503140),
    vec3f(0.106482776, -0.278495107, 1.503076894),
);
const PALETTES = array<vec3f, 3>(vec3f(20, 140, 260), vec3f(340, 20, 60), vec3f(20, 170, 230));

fn decode(rgb: vec3f) -> vec3f {
    let c = abs(rgb);
    return sign(rgb) * select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

fn encode(rgb: vec3f) -> vec3f {
    let c = abs(rgb);
    return sign(rgb) * select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}

fn to_lab(rgb: vec3f) -> vec3f {
    let lms = TO_LMS * decode(rgb);
    let root = sign(lms) * pow(abs(lms), vec3f(1.0 / 3.0));
    return vec3f(
        dot(root, vec3f(0.2104542553, 0.7936177850, -0.0040720468)),
        dot(root, vec3f(1.9779984951, -2.4285922050, 0.4505937099)),
        dot(root, vec3f(0.0259040371, 0.7827717662, -0.8086757660)),
    );
}

fn from_lab(lab: vec3f) -> vec3f {
    let root = vec3f(
        dot(lab, vec3f(1.0, 0.3963377774, 0.2158037573)),
        dot(lab, vec3f(1.0, -0.1055613458, -0.0638541728)),
        dot(lab, vec3f(1.0, -0.0894841775, -1.2914855480)),
    );
    return encode(FROM_LMS * (root * root * root));
}

fn effect(rgb: vec3f, params: PluginParams, pixel: vec2f, seed: u32, headroom: f32) -> vec3f {
    let strength = param(params, 0u);
    if strength == 0.0 { return rgb; }
    let lab = to_lab(rgb);
    let chroma = length(lab.yz);
    if chroma < 0.001 { return rgb; }

    let hue = atan2(lab.z, lab.y);
    let palette = u32(param(params, 4u));
    var targets = vec3f(param(params, 1u), param(params, 2u), param(params, 3u));
    if palette > 0u { targets = PALETTES[palette - 1u]; }
    var nearest = 3.14159265;
    for (var i = 0u; i < 3u; i++) {
        let delta = radians(targets[i]) - hue;
        let wrapped = atan2(sin(delta), cos(delta));
        if abs(wrapped) < abs(nearest) { nearest = wrapped; }
    }
    let protection = smoothstep(0.001, 0.05, chroma);
    let influence = exp(-0.5 * pow(abs(nearest) / 0.8, 2.0));
    let shifted = hue + nearest * strength * protection * influence;
    return from_lab(vec3f(lab.x, chroma * vec2f(cos(shifted), sin(shifted))));
}
