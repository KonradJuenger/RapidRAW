@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var dest: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<storage, read> params: array<u32>;

fn blur(pixel: vec2u, direction: vec2i) {
    let size = textureDimensions(source);
    if any(pixel >= size) { return; }
    let radius = i32(round(bitcast<f32>(params[2])));
    var sum = vec4f(0.0);
    for (var i = -radius; i <= radius; i++) {
        let at = clamp(vec2i(pixel) + i * direction, vec2i(0), vec2i(size) - 1);
        let color = textureLoad(source, at, 0);
        sum += vec4f(color.rgb * color.a, color.a);
    }
    textureStore(dest, pixel, vec4f(sum.rgb / max(sum.a, 1e-8), sum.a / f32(2 * radius + 1)));
}

@compute @workgroup_size(8, 8)
fn horizontal(@builtin(global_invocation_id) id: vec3u) { blur(id.xy, vec2i(1, 0)); }

@compute @workgroup_size(8, 8)
fn vertical(@builtin(global_invocation_id) id: vec3u) { blur(id.xy, vec2i(0, 1)); }
