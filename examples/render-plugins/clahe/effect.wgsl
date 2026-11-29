@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> histograms: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> maps: array<f32>;
@group(0) @binding(3) var<storage, read> params: array<u32>;
@group(0) @binding(4) var output_image: texture_storage_2d<rgba16float, write>;

const GRID = 8u;
const BINS = 64u;
const LUMA = vec3f(0.2627, 0.6780, 0.0593);
var<workgroup> local_histogram: array<atomic<u32>, 64>;

// Each tile has 8 × 8 workgroups. Merge local bins once per group.
@compute @workgroup_size(8, 8)
fn histogram(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) lane: vec3u,
             @builtin(local_invocation_index) index: u32) {
    let size = textureDimensions(source);
    let tile = group.xy / 8u;
    // Assign pixel centers to tiles even when the dimensions do not divide evenly.
    let begin = (2u * tile * size + 7u) / 16u;
    let end = (2u * (tile + 1u) * size + 7u) / 16u;
    let group_begin = begin + (group.xy % 8u) * 8u;
    if any(group_begin >= end) { return; }
    let first = group_begin + lane.xy;
    for (var y = first.y; y < end.y; y += 64u) {
        for (var x = first.x; x < end.x; x += 64u) {
            let color = textureLoad(source, vec2u(x, y), 0);
            let luma = dot(color.rgb, LUMA);
            if color.a > 0.0 && luma >= 0.0 && luma <= 1.0 {
                let bin = min(u32(luma * f32(BINS)), BINS - 1u);
                atomicAdd(&local_histogram[bin], 1u);
            }
        }
    }
    workgroupBarrier();
    let count = atomicLoad(&local_histogram[index]);
    if count > 0u {
        atomicAdd(&histograms[(tile.y * GRID + tile.x) * BINS + index], count);
    }
}

@compute @workgroup_size(1)
fn build_maps(@builtin(workgroup_id) group: vec3u) {
    let tile = group.y * GRID + group.x;
    var counts: array<f32, 64>;
    var total = 0.0;
    var occupied = 0u;
    for (var i = 0u; i < BINS; i++) {
        counts[i] = f32(atomicLoad(&histograms[tile * BINS + i]));
        total += counts[i];
        occupied += select(0u, 1u, counts[i] > 0.0);
    }
    let cap = bitcast<f32>(params[3]) * total / f32(BINS);
    var excess = 0.0;
    for (var i = 0u; i < BINS; i++) {
        excess += max(counts[i] - cap, 0.0);
    }
    let base = tile * (BINS + 1u);
    var cumulative = 0.0;
    for (var i = 0u; i < BINS; i++) {
        maps[base + i] = select(f32(i) / f32(BINS), cumulative / max(total, 1.0), occupied > 1u);
        cumulative += min(counts[i], cap) + excess / f32(BINS);
    }
    maps[base + BINS] = 1.0;
}

fn tile_value(tile: vec2u, luma: f32) -> f32 {
    let position = luma * f32(BINS);
    let bin = min(u32(position), BINS - 1u);
    let offset = (tile.y * GRID + tile.x) * (BINS + 1u) + bin;
    return mix(maps[offset], maps[offset + 1u], position - f32(bin));
}

@compute @workgroup_size(8, 8)
fn apply(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(source);
    if any(id.xy >= size) { return; }
    var color = textureLoad(source, id.xy, 0);
    let luma = dot(color.rgb, LUMA);
    if luma > 0.0 && luma < 1.0 {
        let tile_position = (vec2f(id.xy) + 0.5) / vec2f(size) * f32(GRID) - 0.5;
        let pos = clamp(tile_position, vec2f(0.0), vec2f(f32(GRID - 1u)));
        let lo = vec2u(pos);
        let hi = min(lo + 1u, vec2u(GRID - 1u));
        let w = fract(pos);
        let top = mix(tile_value(lo, luma), tile_value(vec2u(hi.x, lo.y), luma), w.x);
        let bottom = mix(tile_value(vec2u(lo.x, hi.y), luma), tile_value(hi, luma), w.x);
        let mapped = mix(top, bottom, w.y);
        let gain = mix(1.0, mapped / luma, bitcast<f32>(params[2]));
        color = vec4f(color.rgb * gain, color.a);
    }
    textureStore(output_image, id.xy, color);
}
