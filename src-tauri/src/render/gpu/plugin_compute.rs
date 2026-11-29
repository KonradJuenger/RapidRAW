pub(super) fn dispatch(
    encoder: &mut super::compute::ComputeEncoder,
    compute: &crate::render::plugins::compute::Compute,
    pipelines: &[(wgpu::ComputePipeline, [u32; 3])],
    input: &super::compute::Slot,
    params: &[u32],
) -> Result<super::compute::Tex, String> {
    use super::compute::{IMAGE_FORMAT, Tex};
    use crate::render::plugins::compute::{Dispatch, Resource};
    use std::collections::BTreeMap;
    use wgpu::util::DeviceExt;
    enum Scratch {
        Image(Tex),
        Buffer(wgpu::Buffer),
    }
    let device = encoder.device;
    let limits = device.limits();
    let (width, height) = input.size;
    let output = encoder.texture("Plugin output", input.size, IMAGE_FORMAT);
    let params = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Plugin parameters"),
        contents: bytemuck::cast_slice(params),
        usage: wgpu::BufferUsages::STORAGE,
    });
    let mut scratch = BTreeMap::new();
    for (name, resource) in &compute.resources {
        let value = match resource {
            Resource::Image => {
                Scratch::Image(encoder.texture("Plugin scratch", input.size, IMAGE_FORMAT))
            }
            _ => {
                let words = match resource {
                    Resource::BufferWords(words) => u64::from(*words),
                    Resource::WordsPerPixel(words) => u64::from(*words)
                        .checked_mul(u64::from(width) * u64::from(height))
                        .ok_or("Plugin buffer size overflow")?,
                    Resource::Image => unreachable!(),
                };
                let size = words
                    .checked_mul(4)
                    .filter(|s| {
                        *s <= limits.max_storage_buffer_binding_size && *s <= limits.max_buffer_size
                    })
                    .ok_or_else(|| format!("Plugin buffer {name} exceeds device limits"))?;
                Scratch::Buffer(device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some(name),
                    size,
                    usage: wgpu::BufferUsages::STORAGE,
                    mapped_at_creation: false,
                }))
            }
        };
        scratch.insert(name, value);
    }
    for (pass, (pipeline, workgroup)) in compute.passes.iter().zip(pipelines) {
        let groups = match pass.dispatch {
            Dispatch::Fixed(groups) => groups,
            Dispatch::Image(_) => [
                width.div_ceil(workgroup[0]),
                height.div_ceil(workgroup[1]),
                1,
            ],
        };
        if groups
            .iter()
            .any(|&n| n > limits.max_compute_workgroups_per_dimension)
        {
            return Err(format!("Dispatch exceeds device limits for {}", pass.entry));
        }
        let entries = pass
            .bindings
            .iter()
            .map(|(&binding, name)| {
                let resource = match name.as_str() {
                    "input" => wgpu::BindingResource::TextureView(&input.view),
                    "output" => wgpu::BindingResource::TextureView(&output.view),
                    "params" => params.as_entire_binding(),
                    _ => match &scratch[name] {
                        Scratch::Image(image) => wgpu::BindingResource::TextureView(&image.view),
                        Scratch::Buffer(buffer) => buffer.as_entire_binding(),
                    },
                };
                wgpu::BindGroupEntry { binding, resource }
            })
            .collect::<Vec<_>>();
        let group = (!entries.is_empty()).then(|| {
            device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some(&pass.entry),
                layout: &pipeline.get_bind_group_layout(0),
                entries: &entries,
            })
        });
        let mut commands = encoder.encoder.begin_compute_pass(&Default::default());
        commands.set_pipeline(pipeline);
        if let Some(group) = &group {
            commands.set_bind_group(0, group, &[]);
        }
        commands.dispatch_workgroups(groups[0], groups[1], groups[2]);
    }
    Ok(output)
}
