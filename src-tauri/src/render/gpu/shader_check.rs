use crate::app::state::GpuImageEntry;
use crate::render::gpu::context::GpuContext;
use crate::render::gpu::processor::{
    GpuProcessor, RenderOutputPrecision, RenderRequest, RenderedPixels,
};
use image::{DynamicImage, Rgb, RgbImage};
use std::sync::{Arc, Mutex};

enum CheckError {
    NoAdapter(String),
    Failed(String),
}

fn check(backend: &str, plugin_test: bool) -> Result<String, CheckError> {
    let backends = match backend.to_ascii_lowercase().as_str() {
        "vulkan" => wgpu::Backends::VULKAN,
        "gl" => wgpu::Backends::GL,
        "dx12" => wgpu::Backends::DX12,
        "metal" => wgpu::Backends::METAL,
        other => return Err(CheckError::Failed(format!("Unknown backend '{}'", other))),
    };
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle_from_env();
    descriptor.backends = backends;
    let instance = wgpu::Instance::new(descriptor);
    let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
        power_preference: wgpu::PowerPreference::HighPerformance,
        ..Default::default()
    }))
    .map_err(|e| CheckError::NoAdapter(e.to_string()))?;
    let info = adapter.get_info();

    let mut required_features = wgpu::Features::empty();
    if adapter
        .features()
        .contains(wgpu::Features::TEXTURE_ADAPTER_SPECIFIC_FORMAT_FEATURES)
    {
        required_features |= wgpu::Features::TEXTURE_ADAPTER_SPECIFIC_FORMAT_FEATURES;
    }
    let limits = adapter.limits();
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
        label: Some("Shader Check Device"),
        required_features,
        required_limits: limits.clone(),
        experimental_features: wgpu::ExperimentalFeatures::default(),
        memory_hints: wgpu::MemoryHints::Performance,
        trace: wgpu::Trace::Off,
    }))
    .map_err(|e| CheckError::Failed(format!("Could not open a {} device: {}", backend, e)))?;

    let errors = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = Arc::clone(&errors);
    device.on_uncaptured_error(Arc::new(move |error: wgpu::Error| {
        sink.lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(error.to_string());
    }));

    let device = Arc::new(device);
    let context = GpuContext {
        instance,
        adapter,
        device: Arc::clone(&device),
        queue: Arc::new(queue),
        limits,
        backend: info.backend,
        display: Default::default(),
        viewer_display: Default::default(),
        pipelines: Default::default(),
        compute: Default::default(),
        motion_blur: Default::default(),
    };

    let processor = GpuProcessor::new(context.clone(), 512, 512).map_err(CheckError::Failed)?;
    let mut decode_errors = Vec::new();
    let description = if plugin_test {
        check_plugin_output(&context, &processor).map_err(CheckError::Failed)?;
        "both plugin stages rendered at all precisions"
    } else {
        processor.warm_all_shaders();
        crate::render::gpu::compute::ComputePipelines::new(&device).warm_all(&device);
        decode_errors.extend(
            [
                crate::decode::demosaic::warm(&device),
                crate::decode::develop::warm(&device),
                crate::adjustments::capture_sharpening::warm(&device),
            ]
            .into_iter()
            .filter_map(|built| built.err().map(|e| e.to_string())),
        );
        crate::render::gpu::display::warm_display_pipelines(&device);
        "all shaders and pipelines compiled"
    };
    let _ = device.poll(wgpu::PollType::Wait {
        submission_index: None,
        timeout: None,
    });

    let mut errors = errors.lock().unwrap_or_else(|e| e.into_inner());
    errors.extend(decode_errors);
    let adapter_name = format!("{} ({:?}, {:?})", info.name, info.backend, info.device_type);
    if errors.is_empty() {
        Ok(format!("{adapter_name}: {description}"))
    } else {
        Err(CheckError::Failed(format!(
            "{}:\n{}",
            adapter_name,
            errors.join("\n\n")
        )))
    }
}

fn check_plugin_output(context: &GpuContext, processor: &GpuProcessor) -> Result<(), String> {
    let size = 32;
    let image = DynamicImage::ImageRgb8(RgbImage::from_pixel(size, size, Rgb([128; 3])));
    let slot = crate::render::gpu::compute::upload_image(context, &image);
    let guided = processor.build_guided_coeffs(&slot.view, size, size, 0, false);
    let input = GpuImageEntry {
        footage: false,
        id: 0,
        texture: slot.texture,
        texture_view: slot.view,
        gf_coeffs_view: guided.coeffs,
        tone_base_view: guided.tone_base,
        haze_view: guided.haze,
        airlight_view: guided.airlight,
        is_raw: 0,
        width: size,
        height: size,
        transform_key: 0,
        source_identity: 0,
    };
    let mask = processor.mask_view(&[], size, size, None);
    let clean = crate::render::plugins::resolve(&serde_json::Value::Null, false)?;
    let noise = crate::render::plugins::sample_plan();
    let plugins = crate::render::plugins::sample_cross_stage_plan();
    for precision in [
        RenderOutputPrecision::EightBit,
        RenderOutputPrecision::SixteenBit,
        RenderOutputPrecision::Float,
    ] {
        let render = |plan: &crate::render::plugins::RenderPlan| {
            let adjustment_values = serde_json::json!({});
            let pipeline = super::plugin_pipeline::prepare(context, plan, precision, false, || {})?;
            let (pixels, ..) = processor.run(
                &input,
                &mask,
                RenderRequest {
                    adjustments: crate::render::uniforms::get_all_adjustments_from_json(
                        &adjustment_values,
                        false,
                        crate::decode::as_shot::AsShot::reference(),
                        Default::default(),
                    ),
                    mask_bitmaps: &[],
                    mask_cache_key: None,
                    lut: None,
                    roi: None,
                    hsl_probe: false,
                    motion_blur: Default::default(),
                },
                pipeline.map(|pipeline| (plan.uniforms.as_slice(), pipeline)),
                false,
                precision,
            )?;
            Ok::<Vec<u16>, String>(match pixels {
                RenderedPixels::U8(data) => data.into_iter().map(u16::from).collect(),
                RenderedPixels::U16(data) => data,
            })
        };
        let base = render(&clean)?;
        let noisy = render(&noise)?;
        let effect = render(&plugins)?;
        if noisy == base || noisy == effect || effect != render(&plugins)? {
            return Err("Both plugin stages should change the rendered pixels reproducibly".into());
        }
    }
    Ok(())
}

fn default_backend() -> &'static str {
    if cfg!(any(target_os = "macos", target_os = "ios")) {
        "metal"
    } else if cfg!(target_os = "windows") {
        "dx12"
    } else {
        "vulkan"
    }
}

#[test]
fn shaders_compile_on_gpu_backends() {
    check_backends(false);
}

#[test]
fn plugin_effects_render_on_gpu_backends() {
    check_backends(true);
}

fn check_backends(plugin_test: bool) {
    let requested = std::env::var("RAPIDRAW_SHADER_BACKENDS").ok();
    let backends = requested
        .clone()
        .unwrap_or_else(|| default_backend().to_string());
    let mut failures = Vec::new();
    for backend in backends.split_whitespace() {
        match check(backend, plugin_test) {
            Ok(report) => println!("[{}] {}", backend, report),
            Err(CheckError::NoAdapter(reason)) if requested.is_none() => {
                println!("[{}] skipped, no adapter: {}", backend, reason);
            }
            Err(CheckError::NoAdapter(reason)) => {
                failures.push(format!("[{}] no adapter: {}", backend, reason));
            }
            Err(CheckError::Failed(reason)) => failures.push(format!("[{}] {}", backend, reason)),
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}
