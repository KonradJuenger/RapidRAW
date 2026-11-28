fn effect(rgb: vec3f, params: PluginParams, pixel: vec2f, seed: u32, headroom: f32) -> vec3f {
    let amount = param(params, 0u);
    return rgb + vec3f((random(pixel, seed) - 0.5) * amount);
}
