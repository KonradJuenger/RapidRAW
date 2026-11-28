use super::context::GpuContext;
use super::pipelines::output_shader_source;
use super::processor::RenderOutputPrecision;
use crate::render::plugins::RenderPlan;
use crate::render::uniforms::AllAdjustments;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

pub const PENDING: &str = "Render plugin pipeline pending";
pub const READY_EVENT: &str = "render-plugin-pipeline-ready";
pub const FAILED_EVENT: &str = "render-plugin-pipeline-failed";

type Key = (RenderOutputPrecision, blake3::Hash);
type ResultSlot = Arc<OnceLock<Result<wgpu::ComputePipeline, String>>>;
const CACHED_PIPELINES: usize = 16;

#[derive(Default)]
pub(super) struct PipelineCache {
    state: Mutex<CacheState>,
}

#[derive(Default)]
struct CacheState {
    entries: VecDeque<(Key, ResultSlot)>,
    preview_compiling: bool,
}

pub(super) fn adjustments_buffer_size(parameters: &[u32]) -> u64 {
    (std::mem::size_of::<AllAdjustments>() as u64 + std::mem::size_of_val(parameters) as u64)
        .next_multiple_of(16)
}

/// Returns the pipeline before the render worker acquires image or processor locks.
/// One background preview compile per device is enough. Completion requests a
/// new frame for the current edit, so intermediate effect stacks can be dropped.
pub(super) fn prepare(
    context: &GpuContext,
    plan: &RenderPlan,
    precision: RenderOutputPrecision,
    preview: bool,
    on_ready: fn(),
) -> Result<Option<wgpu::ComputePipeline>, String> {
    if plan.is_empty() {
        return Ok(None);
    }
    let size = adjustments_buffer_size(&plan.uniforms);
    if size > context.limits.max_storage_buffer_binding_size
        || size > context.limits.max_buffer_size
    {
        return Err(format!(
            "Render plugin parameters ({}) exceed this GPU's storage buffer limit",
            plan.plugin_labels(),
        ));
    }
    let background = preview && !context.shares_one_gl_context();
    let cache = &context.pipelines().plugin_pipelines;
    let key = (precision, plan.shader_key());
    let (slot, compile) = {
        let mut cache = cache.state.lock().unwrap_or_else(|err| err.into_inner());
        if let Some(index) = cache
            .entries
            .iter()
            .position(|(existing, _)| *existing == key)
        {
            let entry = cache.entries.remove(index).unwrap();
            let slot = Arc::clone(&entry.1);
            cache.entries.push_back(entry);
            (slot, false)
        } else {
            if background && cache.preview_compiling {
                return Err(PENDING.into());
            }
            let slot = Arc::new(OnceLock::new());
            cache.entries.push_back((key, Arc::clone(&slot)));
            if background {
                cache.preview_compiling = true;
            }
            (slot, true)
        }
    };

    if compile {
        if background {
            let worker_context = context.clone();
            let worker_plan = plan.clone();
            let worker_slot = Arc::clone(&slot);
            match std::thread::Builder::new()
                .name("render-plugin-compiler".into())
                .spawn(move || {
                    compile_and_publish(
                        &worker_context,
                        &worker_plan,
                        precision,
                        &worker_slot,
                        true,
                        on_ready,
                    );
                }) {
                Ok(_) => return Err(PENDING.into()),
                Err(error) => {
                    log::warn!("Could not start the render plugin compiler thread: {error}")
                }
            }
        }
        compile_and_publish(context, plan, precision, &slot, background, on_ready);
    }

    let result = if background {
        slot.get().ok_or(PENDING)?
    } else {
        slot.wait()
    };
    result.clone().map(Some).map_err(|error| {
        format!(
            "Could not compile render plugins ({}): {error}",
            plan.plugin_labels()
        )
    })
}

fn compile_and_publish(
    context: &GpuContext,
    plan: &RenderPlan,
    precision: RenderOutputPrecision,
    slot: &ResultSlot,
    background: bool,
    on_ready: fn(),
) {
    let start = Instant::now();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        compile_pipeline(context, plan, precision)
    }))
    .unwrap_or_else(|_| Err("The GPU compiler panicked".into()));
    let _ = slot.set(result);
    {
        let mut cache = context
            .pipelines()
            .plugin_pipelines
            .state
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        if background {
            cache.preview_compiling = false;
        }
        while cache.entries.len() > CACHED_PIPELINES {
            let Some(index) = cache
                .entries
                .iter()
                .position(|(_, entry)| !Arc::ptr_eq(entry, slot) && entry.get().is_some())
            else {
                break;
            };
            cache.entries.remove(index);
        }
    }
    log::debug!(
        "Render plugin pipeline {precision:?} compiled in {:?}",
        start.elapsed()
    );
    on_ready();
}

fn compile_pipeline(
    context: &GpuContext,
    plan: &RenderPlan,
    precision: RenderOutputPrecision,
) -> Result<wgpu::ComputePipeline, String> {
    let pipelines = context.pipelines();
    let device = &context.device;
    let layout = if precision.is_high() {
        &pipelines.high_precision_pipeline(device, precision).layout
    } else {
        &pipelines.main_pipeline_layout
    };
    let internal = device.push_error_scope(wgpu::ErrorFilter::Internal);
    let memory = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
    let validation = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Render Plugin Shader"),
        source: wgpu::ShaderSource::Wgsl(
            plan.shader_source(output_shader_source(precision)).into(),
        ),
    });
    let constants: &[(&str, f64)] = if precision.is_high() {
        &[("HIGH_PRECISION_OUTPUT", 1.0)]
    } else {
        &[]
    };
    let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: Some("Render Plugin Pipeline"),
        layout: Some(layout),
        module: &shader,
        entry_point: Some("main"),
        compilation_options: wgpu::PipelineCompilationOptions {
            constants,
            ..Default::default()
        },
        cache: None,
    });
    let invalid = pollster::block_on(validation.pop());
    let out_of_memory = pollster::block_on(memory.pop());
    let internal_error = pollster::block_on(internal.pop());
    invalid
        .or(out_of_memory)
        .or(internal_error)
        .map_or(Ok(pipeline), |err| Err(err.to_string()))
}
