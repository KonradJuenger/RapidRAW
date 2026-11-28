fn rgb_from_hex(value: u32) -> vec3f {
    return vec3f(f32((value >> 16u) & 255u), f32((value >> 8u) & 255u), f32(value & 255u)) / 255.0;
}

fn hue_rgb(hue: f32) -> vec3f {
    let offsets = vec3f(0.0, 2.0 / 3.0, 1.0 / 3.0);
    return clamp(abs(fract(vec3f(hue / 360.0) + offsets) * 6.0 - 3.0) - 1.0, vec3f(0.0), vec3f(1.0));
}

fn tone(input: f32, p: PluginParams) -> f32 {
    let bounded = clamp(input, 0.0, 1.0);
    return curve(p, 0u, bounded) + input - bounded;
}

fn effect(rgb: vec3f, p: PluginParams, pixel: vec2f, seed: u32, headroom: f32) -> vec3f {
    let luma = dot(rgb, vec3f(0.2627, 0.6780, 0.0593));
    let low = param(p, 2u);
    let high = param(p, 3u);
    let weight = smoothstep(low - 0.1, low, luma) * (1.0 - smoothstep(high, high + 0.1, luma));
    let tint = rgb_from_hex(u32(param(p, 0u)));
    let hue = hue_rgb(param(p, 4u));
    let saturation = param(p, 5u) / 100.0;
    let luminance = param(p, 6u) / 100.0;
    let mapped = vec3f(tone(rgb.r, p), tone(rgb.g, p), tone(rgb.b, p));
    let balance = (hue - vec3f(0.5)) * (0.25 * saturation) + vec3f(0.15 * luminance);
    let toned = mix(mapped, mapped * (vec3f(0.5) + tint), param(p, 1u)) + balance;
    return mix(rgb, toned, weight);
}
