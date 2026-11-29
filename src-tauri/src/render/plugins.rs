use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{Emitter, Manager};

use crate::render::gpu::pipelines::output_shader_source;
use crate::render::gpu::processor::RenderOutputPrecision;

pub(crate) mod compute;
use compute::Compute;

type PluginKey = (String, u32);
type Registry = BTreeMap<PluginKey, Arc<InstalledPlugin>>;
static INSTALLED: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);
const PACKAGES_CHANGED_EVENT: &str = "render-plugin-packages-changed";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    api_version: u32,
    id: String,
    version: u32,
    name: String,
    stage: Stage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    compute: Option<Compute>,
    parameters: Vec<Parameter>,
    #[serde(default)]
    uses_seed: bool,
    shader: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    panel: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    controls: Vec<ControlGroup>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    id: String,
    version: u32,
    name: String,
    stage: Stage,
    parameters: Vec<Parameter>,
    uses_seed: bool,
    digest: String,
    has_panel: bool,
    enabled: bool,
    controls: Vec<ControlGroup>,
}

impl From<&InstalledPlugin> for PluginInfo {
    fn from(plugin: &InstalledPlugin) -> Self {
        let manifest = &plugin.manifest;
        Self {
            id: manifest.id.clone(),
            version: manifest.version,
            name: manifest.name.clone(),
            stage: manifest.stage,
            parameters: manifest.parameters.clone(),
            uses_seed: manifest.uses_seed,
            digest: plugin.digest.to_hex().to_string(),
            has_panel: manifest.panel.is_some(),
            enabled: plugin.is_enabled(),
            controls: manifest.controls.clone(),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Stage {
    SceneLinear,
    Finishing,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Parameter {
    id: String,
    label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    min: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    max: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    step: Option<f32>,
    default: f32,
    #[serde(rename = "type")]
    control: ParameterControl,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    options: Vec<ParameterOption>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum ParameterControl {
    Slider,
    Dropdown,
    Segmented,
    Toggle,
    Color,
    Hidden,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ParameterOption {
    label: String,
    value: f32,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum ControlGroup {
    Range {
        label: String,
        parameters: [String; 2],
    },
    ColorWheel {
        label: String,
        parameters: [String; 3],
    },
    Curve {
        id: String,
        label: String,
        default_points: Vec<CurvePoint>,
    },
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CurvePoint {
    x: f32,
    y: f32,
}

const RGB_MAX: f32 = 16_777_215.0;

impl Parameter {
    fn has_choice(&self, value: f32) -> bool {
        match self.control {
            ParameterControl::Dropdown | ParameterControl::Segmented => {
                self.options.iter().any(|option| option.value == value)
            }
            ParameterControl::Toggle => value == 0.0 || value == 1.0,
            _ => false,
        }
    }

    fn is_valid(&self) -> bool {
        if !self.default.is_finite() {
            return false;
        }
        let has_range = self.min.is_some() || self.max.is_some() || self.step.is_some();
        match self.control {
            ParameterControl::Dropdown | ParameterControl::Segmented => {
                let mut values = BTreeSet::new();
                !has_range
                    && self.has_choice(self.default)
                    && self.options.iter().all(|option| {
                        option.value.is_finite()
                            && valid_label(&option.label)
                            && values.insert(if option.value == 0.0 {
                                0
                            } else {
                                option.value.to_bits()
                            })
                    })
            }
            ParameterControl::Toggle => {
                !has_range && self.options.is_empty() && self.has_choice(self.default)
            }
            ParameterControl::Color => {
                !has_range
                    && self.options.is_empty()
                    && (0.0..=RGB_MAX).contains(&self.default)
                    && self.default.fract() == 0.0
            }
            ParameterControl::Slider | ParameterControl::Hidden => {
                let (Some(min), Some(max), Some(step)) = (self.min, self.max, self.step) else {
                    return false;
                };
                self.options.is_empty()
                    && [min, max, step].iter().all(|value| value.is_finite())
                    && min < max
                    && step > 0.0
                    && step <= max - min
                    && (min..=max).contains(&self.default)
            }
        }
    }

    fn normalize(&self, value: f32) -> f32 {
        if matches!(self.control, ParameterControl::Color) {
            return value.clamp(0.0, RGB_MAX).round();
        }
        match (self.min, self.max) {
            (Some(min), Some(max)) => value.clamp(min, max),
            _ if self.has_choice(value) => value,
            _ => self.default,
        }
    }
}

struct InstalledPlugin {
    manifest: Manifest,
    digest: blake3::Hash,
    shader_digest: blake3::Hash,
    symbols: BTreeSet<String>,
    enabled: AtomicBool,
    range_pairs: Vec<(usize, usize)>,
    curve_count: usize,
}

impl InstalledPlugin {
    fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EffectInstance {
    plugin_id: String,
    version: u32,
    digest: Option<String>,
    #[serde(default)]
    parameters: BTreeMap<String, f32>,
    #[serde(default)]
    curves: BTreeMap<String, Vec<CurvePoint>>,
    #[serde(default)]
    seed: u32,
}

impl EffectInstance {
    fn matches_digest(&self, plugin: &InstalledPlugin) -> bool {
        self.digest
            .as_deref()
            .is_none_or(|digest| digest == plugin.digest.to_hex().as_str())
    }
}

#[derive(Clone, Default)]
pub struct RenderPlan {
    plugins: Vec<EffectPass>,
    pub uniforms: Vec<u32>,
}

#[derive(Clone)]
struct EffectPass {
    plugin: Arc<InstalledPlugin>,
    param_offset: usize,
    seed_offset: usize,
}

const SHADER_ENV: &str = r#"
struct PluginParams {
    offset: u32,
    count: u32,
    curve_count: u32,
}

fn random(pixel: vec2f, seed: u32) -> f32 {
    let p = vec2u(pixel);
    var n = (p.x * 1597334677u) ^ (p.y * 3812015801u) ^ seed;
    n = (n ^ (n >> 16u)) * 2246822519u;
    n = (n ^ (n >> 13u)) * 3266489917u;
    return f32((n ^ (n >> 16u)) >> 8u) / 16777216.0;
}
"#;

#[derive(PartialEq, Eq)]
enum TokenKind {
    Identifier,
    Trivia,
    Other,
}

fn tokens(mut source: &str) -> impl Iterator<Item = (TokenKind, &str)> {
    std::iter::from_fn(move || {
        let first = source.chars().next()?;
        let is_identifier = |ch: char| ch.is_ascii_alphanumeric() || ch == '_' || !ch.is_ascii();
        let (kind, end) = if source.starts_with("//") {
            (TokenKind::Trivia, source.find('\n').unwrap_or(source.len()))
        } else if source.starts_with("/*") {
            let mut depth = 1;
            let mut end = 2;
            while depth > 0 && end < source.len() {
                let remaining = &source.as_bytes()[end..];
                if remaining.starts_with(b"/*") {
                    depth += 1;
                    end += 2;
                } else if remaining.starts_with(b"*/") {
                    depth -= 1;
                    end += 2;
                } else {
                    end += 1;
                }
            }
            (TokenKind::Trivia, end)
        } else if first.is_whitespace() {
            (TokenKind::Trivia, first.len_utf8())
        } else if is_identifier(first) {
            (
                TokenKind::Identifier,
                source.find(|ch| !is_identifier(ch)).unwrap_or(source.len()),
            )
        } else {
            (TokenKind::Other, first.len_utf8())
        };
        let (token, remaining) = source.split_at(end);
        source = remaining;
        Some((kind, token))
    })
}

fn validate_shader(shader: &str) -> Result<BTreeSet<String>, String> {
    // Parse the module against only the public API before it sees the host shader.
    let source = format!(
        "{SHADER_ENV}\nfn param(params: PluginParams, index: u32) -> f32 {{ return 0.0; }}\n\
         fn curve(params: PluginParams, index: u32, input: f32) -> f32 {{ return input; }}\n\
         {shader}\n\
         @compute @workgroup_size(1) fn rr_validate_signature() {{\n\
             let color: vec3f = effect(vec3f(0.0), PluginParams(0u, 0u, 0u), vec2f(0.0), 0u, 1.0);\n\
         }}"
    );
    let module =
        wgpu::naga::front::wgsl::parse_str(&source).map_err(|err| err.emit_to_string(&source))?;
    if module.entry_points.len() != 1
        || !module.global_variables.is_empty()
        || !module.overrides.is_empty()
    {
        return Err(
            "Effects declare an effect function. RapidRAW manages GPU bindings and entry points."
                .into(),
        );
    }
    wgpu::naga::valid::Validator::new(
        wgpu::naga::valid::ValidationFlags::all(),
        wgpu::naga::valid::Capabilities::empty(),
    )
    .validate(&module)
    .map_err(|err| err.emit_to_string(&source))?;
    let mut symbols = BTreeSet::new();
    let mut declaration = false;
    let mut braces = 0;
    for (kind, token) in tokens(shader).filter(|(kind, _)| *kind != TokenKind::Trivia) {
        if declaration && kind == TokenKind::Identifier {
            symbols.insert(token.to_owned());
            declaration = false;
        }
        match token {
            "{" => braces += 1,
            "}" => braces -= 1,
            "fn" | "const" | "struct" | "alias" if braces == 0 => declaration = true,
            _ => {}
        }
    }
    if !symbols.contains("effect") {
        return Err("Declare an effect function".into());
    }
    Ok(symbols)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'_')
        })
}

fn valid_label(label: &str) -> bool {
    !label.trim().is_empty() && !label.chars().any(char::is_control)
}

fn parse_package(bytes: &[u8]) -> Result<InstalledPlugin, String> {
    validate_package(serde_json::from_slice(bytes).map_err(|err| err.to_string())?)
}

fn valid_curve(points: &[CurvePoint]) -> bool {
    points.len() >= 2
        && points
            .iter()
            .all(|p| (0.0..=255.0).contains(&p.x) && (0.0..=255.0).contains(&p.y))
        && points.windows(2).all(|pair| pair[0].x < pair[1].x)
}

fn validate_controls(manifest: &Manifest) -> Result<(Vec<(usize, usize)>, usize), String> {
    let parameters: BTreeMap<_, _> = manifest
        .parameters
        .iter()
        .enumerate()
        .map(|(index, parameter)| (parameter.id.as_str(), (index, parameter)))
        .collect();
    let mut bound = BTreeSet::new();
    let mut curves = BTreeSet::new();
    let mut range_pairs = Vec::new();
    for control in &manifest.controls {
        let mut bindings = |ids: &[String]| -> Option<Vec<_>> {
            ids.iter()
                .map(|id| {
                    let binding = *parameters.get(id.as_str())?;
                    (matches!(binding.1.control, ParameterControl::Hidden)
                        && bound.insert(id.clone()))
                    .then_some(binding)
                })
                .collect()
        };
        let label = match control {
            ControlGroup::Range { label, .. }
            | ControlGroup::ColorWheel { label, .. }
            | ControlGroup::Curve { label, .. } => label,
        };
        let invalid = || format!("Invalid plugin control: {label}");
        if !valid_label(label) {
            return Err(invalid());
        }
        match control {
            ControlGroup::Range { parameters, .. } => {
                let pairs = bindings(parameters).ok_or_else(invalid)?;
                let [(lo, lower), (hi, upper)] = pairs.as_slice() else {
                    unreachable!()
                };
                if lower.min != upper.min
                    || lower.max != upper.max
                    || lower.step != upper.step
                    || lower.default > upper.default
                {
                    return Err(invalid());
                }
                range_pairs.push((*lo, *hi));
            }
            ControlGroup::ColorWheel { parameters, .. } => {
                let values = bindings(parameters).ok_or_else(invalid)?;
                if !values
                    .iter()
                    .zip([(0.0, 360.0), (0.0, 100.0), (-100.0, 100.0)])
                    .all(|((_, parameter), (min, max))| {
                        parameter.min == Some(min) && parameter.max == Some(max)
                    })
                {
                    return Err(invalid());
                }
            }
            ControlGroup::Curve {
                id, default_points, ..
            } => {
                if !valid_id(id) || !curves.insert(id) || !valid_curve(default_points) {
                    return Err(invalid());
                }
            }
        }
    }
    Ok((range_pairs, curves.len()))
}

fn validate_package(mut manifest: Manifest) -> Result<InstalledPlugin, String> {
    if manifest.api_version != (if manifest.compute.is_some() { 2 } else { 1 })
        || manifest.version == 0
    {
        return Err("Unsupported render plugin version".into());
    }
    if !valid_id(&manifest.id) || !valid_label(&manifest.name) {
        return Err("Invalid plugin ID or name".into());
    }
    if manifest
        .panel
        .as_ref()
        .is_some_and(|html| html.trim().is_empty())
    {
        return Err("The plugin panel is empty".into());
    }
    let mut ids = BTreeSet::new();
    for parameter in &manifest.parameters {
        if !valid_id(&parameter.id)
            || !ids.insert(&parameter.id)
            || !valid_label(&parameter.label)
            || !parameter.is_valid()
        {
            return Err(format!("Invalid plugin parameter: {}", parameter.id));
        }
    }
    let (range_pairs, curve_count) = validate_controls(&manifest)?;
    manifest.shader = manifest.shader.replace("\r\n", "\n");
    manifest.shader.truncate(manifest.shader.trim_end().len());
    let symbols = if let Some(compute) = &manifest.compute {
        compute.validate(&manifest.shader)?;
        BTreeSet::new()
    } else {
        validate_shader(&manifest.shader)?
    };
    let canonical = serde_json::to_vec(&manifest).map_err(|err| err.to_string())?;
    let mut shader_hash = blake3::Hasher::new();
    shader_hash.update(&[manifest.stage as u8]);
    shader_hash.update(&(curve_count as u64).to_le_bytes());
    shader_hash.update(&(manifest.parameters.len() as u64).to_le_bytes());
    if let Some(compute) = &manifest.compute {
        shader_hash.update(&serde_json::to_vec(compute).map_err(|e| e.to_string())?);
    }
    shader_hash.update(manifest.shader.as_bytes());
    Ok(InstalledPlugin {
        manifest,
        digest: blake3::hash(&canonical),
        shader_digest: shader_hash.finalize(),
        symbols,
        enabled: AtomicBool::new(true),
        range_pairs,
        curve_count,
    })
}

fn plugin_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("render-plugins"))
        .map_err(|err| err.to_string())
}

fn package_filename(key: &PluginKey) -> String {
    format!(
        "{}.json",
        blake3::hash(format!("{}:{}", key.0, key.1).as_bytes())
    )
}

pub fn load_installed(app: &tauri::AppHandle) {
    let Ok(dir) = plugin_dir(app) else { return };
    let Ok(files) = fs::read_dir(dir) else { return };
    let mut installed = INSTALLED.lock().unwrap_or_else(|err| err.into_inner());
    for entry in files
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
    {
        let result = fs::read(entry.path())
            .map_err(|err| err.to_string())
            .and_then(|bytes| parse_package(&bytes));
        match result {
            Ok(plugin) => {
                let key = (plugin.manifest.id.clone(), plugin.manifest.version);
                if entry.file_name() == std::ffi::OsStr::new(&package_filename(&key)) {
                    plugin.enabled.store(
                        !entry.path().with_extension("disabled").exists(),
                        Ordering::Relaxed,
                    );
                    installed.insert(key, Arc::new(plugin));
                }
            }
            Err(err) => log::warn!("Ignoring render plugin {}: {err}", entry.path().display()),
        }
    }
}

#[tauri::command]
pub fn list_render_plugins() -> Vec<PluginInfo> {
    INSTALLED
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .values()
        .map(|plugin| PluginInfo::from(plugin.as_ref()))
        .collect()
}

fn parse_install_package(
    contents: String,
    shader: Option<String>,
    panel: Option<String>,
) -> Result<InstalledPlugin, String> {
    let manifest = serde_json::from_str(&contents).map_err(|err| err.to_string())?;
    validate_install_package(manifest, shader, panel)
}

fn read_plugin_package(manifest_path: &Path) -> Result<InstalledPlugin, String> {
    let contents = fs::read_to_string(manifest_path).map_err(|err| {
        format!(
            "Could not read plugin manifest {}. {err}",
            manifest_path.display()
        )
    })?;
    let manifest: Value = serde_json::from_str(&contents).map_err(|err| err.to_string())?;
    if manifest.get("shader").is_some() || !manifest.is_object() {
        return validate_install_package(manifest, None, None);
    }

    let shader =
        fs::read_to_string(manifest_path.with_file_name("effect.wgsl")).map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                "Missing effect.wgsl. Put it next to plugin.json and try again.".into()
            } else {
                format!("Could not read effect.wgsl. {err}")
            }
        })?;
    let panel = match fs::read_to_string(manifest_path.with_file_name("panel.html")) {
        Ok(html) => Some(html),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("Could not read panel.html. {err}")),
    };
    validate_install_package(manifest, Some(shader), panel)
}

fn validate_install_package(
    mut manifest: Value,
    shader: Option<String>,
    panel: Option<String>,
) -> Result<InstalledPlugin, String> {
    let fields = manifest
        .as_object_mut()
        .ok_or("Plugin manifest must be an object")?;
    if let Some(shader) = shader {
        if fields.contains_key("shader") || fields.contains_key("panel") {
            return Err(
                "A split plugin manifest cannot contain inline shader or panel fields".into(),
            );
        }
        fields.insert("shader".into(), Value::String(shader));
        if let Some(panel) = panel {
            fields.insert("panel".into(), Value::String(panel));
        }
    } else if !fields.contains_key("shader") || panel.is_some() {
        return Err("Missing effect.wgsl. Select it with plugin.json and any panel.html.".into());
    }
    validate_package(serde_json::from_value(manifest).map_err(|err| err.to_string())?)
}

#[tauri::command]
pub async fn install_render_plugin(
    app: tauri::AppHandle,
    contents: Option<String>,
    shader: Option<String>,
    panel: Option<String>,
    manifest_path: Option<PathBuf>,
) -> Result<PluginInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let plugin = Arc::new(match (manifest_path, contents, shader, panel) {
            (Some(path), None, None, None) => read_plugin_package(&path)?,
            (None, Some(contents), shader, panel) => parse_install_package(contents, shader, panel)?,
            _ => return Err("Select a plugin manifest to install".into()),
        });
        validate_composed_shader(Arc::clone(&plugin))?;
        let key = (plugin.manifest.id.clone(), plugin.manifest.version);
        let mut installed = INSTALLED.lock().unwrap_or_else(|err| err.into_inner());
        if let Some(previous) = installed.get(&key) {
            if previous.digest != plugin.digest {
                return Err("This plugin version is already installed with different content. Increase the version number.".into());
            }
            return Ok(PluginInfo::from(previous.as_ref()));
        }
        let dir = plugin_dir(&app)?;
        fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
        let path = dir.join(package_filename(&key));
        match fs::read(path.with_extension("digest")) {
            Ok(digest) if digest.as_slice() != plugin.digest.as_bytes() => {
                return Err("This plugin version was previously installed with different content. Increase the version number.".into());
            }
            Ok(_) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.to_string()),
        }
        remove_package_file(&path.with_extension("disabled"))?;
        crate::library::file_ops::write_file_atomic(
            &path,
            &serde_json::to_vec(&plugin.manifest).map_err(|err| err.to_string())?,
        )
        .map_err(|err| err.to_string())?;
        let info = PluginInfo::from(plugin.as_ref());
        installed.insert(key, plugin);
        drop(installed);
        let _ = app.emit(PACKAGES_CHANGED_EVENT, ());
        Ok(info)
    })
    .await
    .map_err(|err| err.to_string())?
}

fn remove_package_file(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
pub fn uninstall_render_plugin(
    app: tauri::AppHandle,
    id: String,
    version: u32,
) -> Result<(), String> {
    let key = (id, version);
    let mut installed = INSTALLED.lock().unwrap_or_else(|err| err.into_inner());
    let Some(plugin) = installed.get(&key) else {
        return Ok(());
    };
    let path = plugin_dir(&app)?.join(package_filename(&key));
    // Keep version identity for sidecars that still refer to this package.
    crate::library::file_ops::write_file_atomic(
        &path.with_extension("digest"),
        plugin.digest.as_bytes(),
    )
    .map_err(|err| err.to_string())?;
    remove_package_file(&path)?;
    installed.remove(&key);
    drop(installed);
    let _ = app.emit(PACKAGES_CHANGED_EVENT, ());
    Ok(())
}

#[tauri::command]
pub fn set_render_plugin_enabled(
    app: tauri::AppHandle,
    id: String,
    version: u32,
    enabled: bool,
) -> Result<PluginInfo, String> {
    let key = (id, version);
    let installed = INSTALLED.lock().unwrap_or_else(|err| err.into_inner());
    let plugin = installed
        .get(&key)
        .ok_or("The plugin version is not installed")?;
    let marker = plugin_dir(&app)?
        .join(package_filename(&key))
        .with_extension("disabled");
    if enabled {
        remove_package_file(&marker)?;
    } else {
        crate::library::file_ops::write_file_atomic(&marker, b"").map_err(|err| err.to_string())?;
    }
    plugin.enabled.store(enabled, Ordering::Relaxed);
    let info = PluginInfo::from(plugin.as_ref());
    drop(installed);
    let _ = app.emit(PACKAGES_CHANGED_EVENT, ());
    Ok(info)
}

#[tauri::command]
pub fn get_render_plugin_panel(id: String, version: u32) -> Result<String, String> {
    INSTALLED
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .get(&(id, version))
        .filter(|plugin| plugin.is_enabled())
        .and_then(|plugin| plugin.manifest.panel.clone())
        .ok_or_else(|| "Render plugin panel is unavailable".into())
}

fn active(adjustments: &Value) -> impl Iterator<Item = &Value> {
    adjustments["pluginEffects"]
        .as_array()
        .filter(|_| super::adjustment_utils::is_tool_active(adjustments, "renderPlugins"))
        .into_iter()
        .flatten()
        .filter(|effect| effect["enabled"].as_bool().unwrap_or(true))
}

pub fn has_active(adjustments: &Value) -> bool {
    active(adjustments).next().is_some()
}

pub fn fingerprints(adjustments: &Value) -> Vec<Option<blake3::Hash>> {
    if !has_active(adjustments) {
        return Vec::new();
    }
    let installed = INSTALLED.lock().unwrap_or_else(|err| err.into_inner());
    active(adjustments)
        .map(|value| {
            let instance: EffectInstance = serde_json::from_value(value.clone()).ok()?;
            installed
                .get(&(instance.plugin_id.clone(), instance.version))
                .filter(|plugin| plugin.is_enabled() && instance.matches_digest(plugin))
                .map(|plugin| plugin.digest)
        })
        .collect()
}

pub fn resolve(adjustments: &Value, strict: bool) -> Result<RenderPlan, String> {
    if strict
        && super::adjustment_utils::is_tool_active(adjustments, "renderPlugins")
        && adjustments
            .get("pluginEffects")
            .is_some_and(|value| !value.is_null() && !value.is_array())
    {
        return Err("The saved render plugin stack is invalid".into());
    }
    if !has_active(adjustments) {
        return Ok(RenderPlan::default());
    }
    let installed = INSTALLED.lock().unwrap_or_else(|err| err.into_inner());
    build_render_plan(adjustments, strict, &installed)
}

fn build_render_plan(
    adjustments: &Value,
    strict: bool,
    installed: &Registry,
) -> Result<RenderPlan, String> {
    let mut plan = RenderPlan::default();
    let mut curve_offsets = Vec::new();
    let mut curve_data = Vec::new();
    for value in active(adjustments) {
        let instance: EffectInstance = match serde_json::from_value(value.clone()) {
            Ok(instance) => instance,
            Err(err) if strict => return Err(format!("Invalid saved plugin effect: {err}")),
            Err(_) => continue,
        };
        let Some(plugin) = installed
            .get(&(instance.plugin_id.clone(), instance.version))
            .filter(|plugin| instance.matches_digest(plugin))
        else {
            if strict {
                return Err(format!(
                    "Install the matching package for render plugin {} v{} or disable its effect before exporting",
                    instance.plugin_id, instance.version
                ));
            }
            continue;
        };
        if !plugin.is_enabled() {
            if strict {
                return Err(format!(
                    "Enable render plugin {} v{} or turn off its effect before exporting",
                    instance.plugin_id, instance.version
                ));
            }
            continue;
        }
        let param_offset = plan.uniforms.len();
        for parameter in &plugin.manifest.parameters {
            let value = instance
                .parameters
                .get(&parameter.id)
                .copied()
                .unwrap_or(parameter.default);
            plan.uniforms.push(parameter.normalize(value).to_bits());
        }
        for &(lower, upper) in &plugin.range_pairs {
            let lower = param_offset + lower;
            let upper = param_offset + upper;
            if f32::from_bits(plan.uniforms[lower]) > f32::from_bits(plan.uniforms[upper]) {
                plan.uniforms.swap(lower, upper);
            }
        }
        let seed_offset = plan.uniforms.len();
        plan.uniforms.push(if plugin.manifest.uses_seed {
            instance.seed
        } else {
            0
        });
        for control in &plugin.manifest.controls {
            let ControlGroup::Curve {
                id, default_points, ..
            } = control
            else {
                continue;
            };
            let points = instance
                .curves
                .get(id)
                .filter(|points| valid_curve(points))
                .unwrap_or(default_points);
            curve_offsets.push((plan.uniforms.len(), curve_data.len()));
            plan.uniforms.push(0);
            curve_data.push(points.len() as u32);
            curve_data.extend(
                points
                    .iter()
                    .flat_map(|point| [point.x.to_bits(), point.y.to_bits()]),
            );
        }
        plan.plugins.push(EffectPass {
            plugin: Arc::clone(plugin),
            param_offset,
            seed_offset,
        });
    }
    // Keep shader offsets stable when editing a curve changes its point count.
    let payload_offset = plan.uniforms.len();
    for (slot, offset) in curve_offsets {
        plan.uniforms[slot] = (payload_offset + offset) as u32;
    }
    plan.uniforms.extend(curve_data);
    Ok(plan)
}

#[cfg(test)]
fn sample_registry() -> Registry {
    let plugin = parse_install_package(
        include_str!("../../../examples/render-plugins/noise/plugin.json").into(),
        Some(include_str!("../../../examples/render-plugins/noise/effect.wgsl").into()),
        None,
    )
    .unwrap();
    BTreeMap::from([(
        (plugin.manifest.id.clone(), plugin.manifest.version),
        Arc::new(plugin),
    )])
}

#[cfg(test)]
pub fn sample_plan() -> RenderPlan {
    build_render_plan(
        &serde_json::json!({"pluginEffects": [{"pluginId": "rapidraw.example.noise", "version": 2, "seed": 42}]}),
        true,
        &sample_registry(),
    ).unwrap()
}

#[cfg(test)]
pub fn sample_compute_plan(effects: Value) -> RenderPlan {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/render-plugins");
    let mut registry = sample_registry();
    for folder in ["clahe", "box-blur"] {
        let plugin = read_plugin_package(&root.join(folder).join("plugin.json")).unwrap();
        registry.insert(
            (plugin.manifest.id.clone(), plugin.manifest.version),
            Arc::new(plugin),
        );
    }
    build_render_plan(
        &serde_json::json!({"pluginEffects": effects}),
        true,
        &registry,
    )
    .unwrap()
}

#[cfg(test)]
pub fn sample_cross_stage_plan() -> RenderPlan {
    let mut registry = sample_registry();
    let mut manifest = registry.values().next().unwrap().manifest.clone();
    manifest.id = "rapidraw.example.exposure".into();
    manifest.version = 1;
    manifest.stage = Stage::SceneLinear;
    manifest.shader = "
        struct Sample { x: f32 }
        fn x(value: f32) -> f32 { return value * 2.0; }
        fn effect(rgb: vec3f, p: PluginParams, pixel: vec2f, seed: u32, hdr: f32) -> vec3f {
            let sample = Sample(param(p, 0u));
            return vec3f(rgb.x + x(sample.x), rgb.yz);
        }
    "
    .into();
    let plugin = parse_package(&serde_json::to_vec(&manifest).unwrap()).unwrap();
    registry.insert((manifest.id, manifest.version), Arc::new(plugin));
    let manifest_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../examples/render-plugins/color-tone/plugin.json");
    let color_tone = read_plugin_package(&manifest_path).unwrap();
    let color_tone_key = (color_tone.manifest.id.clone(), color_tone.manifest.version);
    registry.insert(color_tone_key, Arc::new(color_tone));
    build_render_plan(
        &serde_json::json!({"pluginEffects": [
            {"pluginId": "rapidraw.example.color-tone", "version": 2, "curves": {"tone": [
                {"x": 0, "y": 0}, {"x": 110, "y": 180}, {"x": 254, "y": 230}
            ]}},
            {"pluginId": "rapidraw.example.noise", "version": 2, "seed": 42},
            {"pluginId": "rapidraw.example.exposure", "version": 1},
        ]}),
        true,
        &registry,
    )
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compute_manifest_rejects_invalid_dispatch_and_bindings() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/render-plugins/box-blur/plugin.json");
        let manifest = read_plugin_package(&path).unwrap().manifest;
        let mut json = serde_json::to_value(manifest).unwrap();
        json["compute"]["passes"][0]["dispatch"] = json!([0, 1, 1]);
        assert!(parse_package(&serde_json::to_vec(&json).unwrap()).is_err());
        json["compute"]["passes"][0]["dispatch"] = json!("image");
        json["compute"]["passes"][0]["bindings"]["1"] = json!("input");
        assert!(parse_package(&serde_json::to_vec(&json).unwrap()).is_err());
    }

    #[test]
    fn desktop_installs_each_example_from_its_manifest() {
        let examples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/render-plugins");
        for (folder, has_panel) in [
            ("noise", false),
            ("harmonizer", true),
            ("color-tone", false),
            ("clahe", false),
            ("box-blur", false),
        ] {
            let plugin =
                Arc::new(read_plugin_package(&examples.join(folder).join("plugin.json")).unwrap());
            assert_eq!(plugin.manifest.panel.is_some(), has_panel);
            validate_composed_shader(plugin).unwrap();
        }
    }

    #[test]
    fn grouped_controls_keep_shader_parameter_order_and_sort_range_values() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/render-plugins/color-tone/plugin.json");
        let plugin = read_plugin_package(&manifest).unwrap();
        let mut invalid = plugin.manifest.clone();
        if let ControlGroup::Range { parameters, .. } = &mut invalid.controls[0] {
            parameters[1] = "tint".into();
        }
        assert!(
            validate_package(invalid)
                .err()
                .unwrap()
                .contains("Tonal range")
        );

        let mut invalid = plugin.manifest.clone();
        if let ControlGroup::ColorWheel { parameters, .. } = &mut invalid.controls[1] {
            parameters[2] = "hue".into();
        }
        assert!(
            validate_package(invalid)
                .err()
                .unwrap()
                .contains("Color balance")
        );

        let mut invalid = plugin.manifest.clone();
        if let ControlGroup::Curve { default_points, .. } = &mut invalid.controls[2] {
            default_points.reverse();
        }
        assert!(
            validate_package(invalid)
                .err()
                .unwrap()
                .contains("Tone curve")
        );

        let mut registry = sample_registry();
        registry.insert(
            (plugin.manifest.id.clone(), plugin.manifest.version),
            Arc::new(plugin),
        );
        let mut adjustments = json!({"pluginEffects": [
            {
                "pluginId": "rapidraw.example.color-tone",
                "version": 2,
                "parameters": {"tint": 16777216, "mix": 0.45, "low": 0.8, "high": 0.2, "hue": 540}
            },
            {"pluginId": "rapidraw.example.noise", "version": 2, "seed": 42}
        ]});
        let defaults = build_render_plan(&adjustments, true, &registry).unwrap();
        adjustments["pluginEffects"][0]["curves"] = json!({"tone": [
            {"x": 0, "y": 0}, {"x": 110, "y": 180}, {"x": 254, "y": 230}
        ]});
        let edited = build_render_plan(&adjustments, true, &registry).unwrap();
        assert_eq!(defaults.shader_key(), edited.shader_key());
        assert_eq!(
            defaults.shader_source(String::new()),
            edited.shader_source(String::new())
        );
        let values: Vec<_> = edited.uniforms[..7]
            .iter()
            .copied()
            .map(f32::from_bits)
            .collect();
        assert_eq!(values, [16_777_215.0, 0.45, 0.2, 0.8, 360.0, 0.0, 0.0]);
        assert_eq!(&edited.uniforms[7..12], [0, 11, 0.035f32.to_bits(), 42, 3]);
        let points: Vec<_> = edited.uniforms[12..]
            .iter()
            .copied()
            .map(f32::from_bits)
            .collect();
        assert_eq!(points, [0.0, 0.0, 110.0, 180.0, 254.0, 230.0]);
    }

    #[test]
    fn missing_shader_names_the_companion_file() {
        let manifest = include_str!("../../../examples/render-plugins/harmonizer/plugin.json");
        let error = parse_install_package(manifest.into(), None, None)
            .err()
            .unwrap();
        assert!(error.contains("Missing effect.wgsl"));
    }

    #[test]
    fn split_harmonizer_package_round_trips_and_renders_with_saved_parameters() {
        let package = parse_install_package(
            include_str!("../../../examples/render-plugins/harmonizer/plugin.json").into(),
            Some(include_str!("../../../examples/render-plugins/harmonizer/effect.wgsl").into()),
            Some(include_str!("../../../examples/render-plugins/harmonizer/panel.html").into()),
        )
        .unwrap();
        let restored = parse_package(&serde_json::to_vec(&package.manifest).unwrap()).unwrap();
        assert_eq!(package.digest, restored.digest);
        assert!(restored.manifest.panel.is_some());
        let restored = Arc::new(restored);
        validate_composed_shader(Arc::clone(&restored)).unwrap();
        let registry = BTreeMap::from([(
            (restored.manifest.id.clone(), restored.manifest.version),
            restored,
        )]);
        let plan = build_render_plan(
            &json!({"pluginEffects": [{"pluginId": "rapidraw.example.harmonizer", "version": 2, "parameters": {"hue2": 190, "palette": 2}}]}),
            true,
            &registry,
        ).unwrap();
        assert_eq!(
            plan.uniforms,
            [
                0.35f32.to_bits(),
                20f32.to_bits(),
                190f32.to_bits(),
                260f32.to_bits(),
                2f32.to_bits(),
                0
            ]
        );
    }

    #[test]
    fn manifest_controls_validate_and_normalize_saved_values() {
        let parse = |value| serde_json::from_value::<Parameter>(value).unwrap();
        let untyped =
            json!({"id":"amount","label":"Amount","min":0,"max":1,"step":0.1,"default":0.5});
        assert!(serde_json::from_value::<Parameter>(untyped).is_err());
        let dropdown = parse(json!({
            "id":"mode","label":"Mode","type":"dropdown","default":0.1,
            "options":[{"label":"Soft","value":0.1},{"label":"Strong","value":2}]
        }));
        assert!(dropdown.is_valid());
        assert_eq!(dropdown.normalize(2.0), 2.0);
        assert_eq!(dropdown.normalize(1.0), 0.1);
        let mut duplicate = dropdown.clone();
        duplicate.options[1].value = 0.1;
        assert!(!duplicate.is_valid());
        let mut missing_default = dropdown;
        missing_default.default = 1.0;
        assert!(!missing_default.is_valid());
        let mut toggle =
            parse(json!({"id":"protect","label":"Protect","type":"toggle","default":1}));
        assert!(toggle.is_valid());
        assert_eq!(toggle.normalize(0.0), 0.0);
        assert_eq!(toggle.normalize(0.5), 1.0);
        toggle.default = 0.5;
        assert!(!toggle.is_valid());
    }

    #[test]
    fn shader_namespacing_preserves_attributes_and_renames_constant_arguments() {
        let registry = sample_registry();
        let mut manifest = registry.values().next().unwrap().manifest.clone();
        manifest.shader = "
            const align = 16;
            struct Aligned { @align(align) gray: f32 }
            fn effect(rgb: vec3f, params: PluginParams, pixel: vec2f, seed: u32, hdr: f32) -> vec3f {
                let data = Aligned(f32(align));
                return rgb + vec3f(data.gray);
            }
        ".into();
        validate_composed_shader(Arc::new(validate_package(manifest).unwrap())).unwrap();
    }

    #[test]
    fn shaders_can_define_helpers_but_cannot_reference_host_private_resources() {
        let signature =
            "fn effect(rgb: vec3f, p: PluginParams, pixel: vec2f, seed: u32, hdr: f32) -> vec3f";
        let shader = format!(
            "fn helper(v: vec3f) -> vec3f {{ return v * 2.0; }} {signature} {{ return helper(rgb); }}"
        );
        assert_eq!(
            validate_shader(&shader).unwrap(),
            BTreeSet::from(["effect".into(), "helper".into()])
        );
        for shader in [
            format!("{signature} {{ return vec3f(adjustments.global.hdr_headroom); }}"),
            format!(
                "@group(0) @binding(0) var rogue: texture_2d<f32>; {signature} {{ return rgb; }}"
            ),
            format!("{signature} {{ return seed; }}"),
        ] {
            assert!(validate_shader(&shader).is_err(), "{shader}");
        }
    }

    #[test]
    fn changing_parameters_updates_uniforms_without_changing_the_pipeline_key() {
        let baseline = sample_plan();
        let updated = build_render_plan(
            &json!({"pluginEffects": [{"pluginId": "rapidraw.example.noise", "version": 2, "seed": 8, "parameters": {"amount": 10}}]}),
            true,
            &sample_registry(),
        ).unwrap();
        assert_eq!(baseline.shader_key(), updated.shader_key());
        assert_eq!(updated.uniforms, [0.2f32.to_bits(), 8]);
    }

    #[test]
    fn accepts_large_modules_and_parameter_lists() {
        let registry = sample_registry();
        let mut manifest = registry.values().next().unwrap().manifest.clone();
        manifest
            .shader
            .push_str(&format!("\n// {}", "shader source ".repeat(2048)));
        let parameter = manifest.parameters[0].clone();
        manifest.parameters = (0..20)
            .map(|index| Parameter {
                id: format!("parameter_{index}"),
                ..parameter.clone()
            })
            .collect();
        let bytes = serde_json::to_vec(&manifest).unwrap();
        assert!(parse_package(&bytes).is_ok());
    }

    #[test]
    fn unavailable_versions_are_bypassed_for_preview_and_rejected_for_export() {
        let mut adjustments =
            json!({"pluginEffects": [{"pluginId": "rapidraw.example.noise", "version": 1}]});
        let registry = sample_registry();
        assert!(
            build_render_plan(&adjustments, false, &registry)
                .unwrap()
                .is_empty()
        );
        assert!(
            build_render_plan(&adjustments, true, &registry)
                .err()
                .unwrap()
                .contains("v1")
        );
        adjustments["pluginEffects"][0]["enabled"] = json!(false);
        assert!(
            build_render_plan(&adjustments, true, &registry)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn saved_digest_must_match_the_installed_package() {
        let registry = sample_registry();
        let plugin = registry.values().next().unwrap();
        let mut edit = json!({"pluginEffects": [{
            "pluginId": plugin.manifest.id,
            "version": plugin.manifest.version,
            "digest": plugin.digest.to_hex().as_str(),
        }]});
        assert!(
            !build_render_plan(&edit, true, &registry)
                .unwrap()
                .is_empty()
        );
        edit["pluginEffects"][0]["digest"] = json!("different package");
        assert!(
            build_render_plan(&edit, false, &registry)
                .unwrap()
                .is_empty()
        );
        assert!(build_render_plan(&edit, true, &registry).is_err());
    }

    #[test]
    fn disabled_packages_preserve_effects_and_fail_strict_rendering() {
        let registry = sample_registry();
        let plugin = registry.values().next().unwrap();
        let edit = json!({"pluginEffects": [{"pluginId": "rapidraw.example.noise", "version": 2, "seed": 83}]});
        let enabled_snapshot = build_render_plan(&edit, true, &registry).unwrap();
        let fingerprint = enabled_snapshot.fingerprints().next().unwrap();
        plugin.enabled.store(false, Ordering::Relaxed);
        assert!(
            build_render_plan(&edit, false, &registry)
                .unwrap()
                .is_empty()
        );
        assert!(
            build_render_plan(&edit, true, &registry)
                .err()
                .unwrap()
                .contains("Enable render plugin")
        );
        assert_eq!(enabled_snapshot.fingerprints().next(), Some(fingerprint));
        assert_eq!(enabled_snapshot.uniforms[1], 83);
        plugin.enabled.store(true, Ordering::Relaxed);
        assert_eq!(
            build_render_plan(&edit, true, &registry).unwrap().uniforms[1],
            83
        );
    }

    #[test]
    fn hidden_plugin_tool_bypasses_preview_export_and_fingerprints() {
        for visibility in [
            json!({"activeTools": {"renderPlugins": false}}),
            json!({"sectionVisibility": {"effects": false}}),
        ] {
            let mut edit = visibility;
            edit["pluginEffects"] = json!([{"pluginId": "missing", "version": 1, "enabled": true}]);
            assert!(!has_active(&edit));
            assert!(resolve(&edit, false).unwrap().is_empty());
            assert!(resolve(&edit, true).unwrap().is_empty());
            assert!(fingerprints(&edit).is_empty());
            assert_eq!(edit["pluginEffects"][0]["enabled"], true);
        }
    }
}

impl RenderPlan {
    pub fn is_empty(&self) -> bool {
        self.plugins.is_empty()
    }

    pub fn fingerprints(&self) -> impl Iterator<Item = blake3::Hash> + '_ {
        self.plugins.iter().map(|pass| pass.plugin.digest)
    }

    pub fn shader_key(&self) -> blake3::Hash {
        let mut hasher = blake3::Hasher::new();
        for pass in &self.plugins {
            hasher.update(pass.plugin.shader_digest.as_bytes());
        }
        hasher.finalize()
    }

    pub fn plugin_labels(&self) -> String {
        self.plugins
            .iter()
            .map(|pass| {
                format!(
                    "{} v{}",
                    pass.plugin.manifest.name, pass.plugin.manifest.version
                )
            })
            .collect::<Vec<_>>()
            .join(", ")
    }

    pub(crate) fn segments(&self) -> Vec<(RenderPlan, Option<usize>)> {
        let mut segments = Vec::new();
        let mut segment = RenderPlan::default();
        for stage in [Stage::SceneLinear, Stage::Finishing] {
            for (index, pass) in self
                .plugins
                .iter()
                .enumerate()
                .filter(|(_, p)| p.plugin.manifest.stage == stage)
            {
                if pass.plugin.manifest.compute.is_some() {
                    segments.push((std::mem::take(&mut segment), Some(index)));
                } else {
                    segment.plugins.push(pass.clone());
                }
            }
        }
        segments.push((segment, None));
        segments
    }

    pub(crate) fn compute_effect(&self, index: usize) -> (&Compute, &str, Stage) {
        let manifest = &self.plugins[index].plugin.manifest;
        (
            manifest.compute.as_ref().unwrap(),
            &manifest.shader,
            manifest.stage,
        )
    }

    pub(crate) fn compute_parameters(&self, index: usize, headroom: f32) -> Vec<u32> {
        let pass = &self.plugins[index];
        let mut words = vec![self.uniforms[pass.seed_offset], headroom.to_bits()];
        words.extend_from_slice(&self.uniforms[pass.param_offset..pass.seed_offset]);
        for curve in 0..pass.plugin.curve_count {
            let offset = self.uniforms[pass.seed_offset + 1 + curve] as usize;
            let end = offset + 1 + 2 * self.uniforms[offset] as usize;
            words.extend_from_slice(&self.uniforms[offset..end]);
        }
        words
    }

    pub fn shader_source(&self, host: String) -> String {
        let mut functions = format!(
            "{SHADER_ENV}\n\
             fn param(params: PluginParams, index: u32) -> f32 {{\n\
                 if index >= params.count {{ return 0.0; }}\n\
                 return bitcast<f32>(adjustments.plugin_parameters[params.offset + index]);\n\
             }}\n\
             fn plugin_curve_point(offset: u32, index: u32) -> Point {{\n\
                 let word = offset + 1u + index * 2u;\n\
                 return Point(bitcast<f32>(adjustments.plugin_parameters[word]), bitcast<f32>(adjustments.plugin_parameters[word + 1u]), 0.0, 0.0);\n\
             }}\n\
             fn curve(params: PluginParams, index: u32, input: f32) -> f32 {{\n\
                 if index >= params.curve_count {{ return input; }}\n\
                 let offset = adjustments.plugin_parameters[params.offset + params.count + 1u + index];\n\
                 let count = adjustments.plugin_parameters[offset];\n\
                 let x = input * 255.0;\n\
                 let first = plugin_curve_point(offset, 0u);\n\
                 let last = plugin_curve_point(offset, count - 1u);\n\
                 if x <= first.x {{ return first.y / 255.0; }}\n\
                 if x >= last.x {{ return last.y / 255.0; }}\n\
                 var lo = 0u;\n\
                 var hi = count - 1u;\n\
                 while hi - lo > 1u {{\n\
                     let mid = lo + (hi - lo) / 2u;\n\
                     if x <= plugin_curve_point(offset, mid).x {{ hi = mid; }} else {{ lo = mid; }}\n\
                 }}\n\
                 return evaluate_curve_segment(x, plugin_curve_point(offset, select(lo - 1u, 0u, lo == 0u)), plugin_curve_point(offset, lo), plugin_curve_point(offset, hi), plugin_curve_point(offset, min(hi + 1u, count - 1u)), lo == 0u, hi == count - 1u);\n\
             }}\n"
        );
        let mut scene = String::new();
        let mut finishing = String::new();
        for (index, pass) in self.plugins.iter().enumerate() {
            let plugin = &pass.plugin;
            let prefix = format!("rr_plugin_{index}_");
            append_namespaced_shader(&mut functions, plugin, &prefix);
            functions.push('\n');
            let (calls, color) = match plugin.manifest.stage {
                Stage::SceneLinear => (&mut scene, "composite_rgb_linear"),
                Stage::Finishing => (&mut finishing, "final_rgb"),
            };
            let EffectPass {
                param_offset,
                seed_offset,
                ..
            } = pass;
            let param_count = plugin.manifest.parameters.len();
            let curve_count = plugin.curve_count;
            calls.push_str(&format!(
                "let plugin_result_{index} = {prefix}effect({color}, PluginParams({param_offset}u, {param_count}u, {curve_count}u), plugin_pixel, adjustments.plugin_parameters[{seed_offset}u], adjustments.global.hdr_headroom);\n\
                 let plugin_finite_{index} = (bitcast<vec3u>(plugin_result_{index}) & vec3u(0x7f800000u)) != vec3u(0x7f800000u);\n\
                 {color} = select({color}, plugin_result_{index}, plugin_finite_{index});\n"
            ));
        }
        format!(
            "{functions}{}",
            host.replace("// RENDER_PLUGIN_PARAMETERS", "plugin_parameters: array<u32>,")
                .replace("// RENDER_PLUGIN_COORDINATE", "let plugin_pixel = (vec2f(absolute_coord) + 0.5) * (4096.0 / max(full_dims.x, full_dims.y));")
                .replace("// RENDER_PLUGIN_SCENE_LINEAR", &scene)
                .replace("// RENDER_PLUGIN_FINISHING", &finishing)
        )
    }
}

fn validate_composed_shader(plugin: Arc<InstalledPlugin>) -> Result<(), String> {
    if plugin.manifest.compute.is_some() {
        return Ok(());
    }
    let seed_offset = plugin.manifest.parameters.len();
    let plan = RenderPlan {
        plugins: vec![EffectPass {
            plugin,
            param_offset: 0,
            seed_offset,
        }],
        uniforms: Vec::new(),
    };
    for precision in [
        RenderOutputPrecision::EightBit,
        RenderOutputPrecision::SixteenBit,
        RenderOutputPrecision::Float,
    ] {
        let source = plan.shader_source(output_shader_source(precision));
        let module = wgpu::naga::front::wgsl::parse_str(&source)
            .map_err(|err| err.emit_to_string(&source))?;
        wgpu::naga::valid::Validator::new(
            wgpu::naga::valid::ValidationFlags::all(),
            wgpu::naga::valid::Capabilities::all(),
        )
        .validate(&module)
        .map_err(|err| err.emit_to_string(&source))?;
    }
    Ok(())
}

fn append_namespaced_shader(output: &mut String, plugin: &InstalledPlugin, prefix: &str) {
    let tokens: Vec<_> = tokens(&plugin.manifest.shader).collect();
    let mut previous = "";
    let mut in_struct = false;
    for (index, (kind, token)) in tokens.iter().enumerate() {
        if *kind != TokenKind::Trivia {
            // Attribute names and field selections are syntax, not references
            // to module declarations. Attribute arguments can still use constants.
            let field_or_attribute_name = matches!(previous, "." | "@")
                || (in_struct
                    && tokens[index + 1..]
                        .iter()
                        .find(|(kind, _)| *kind != TokenKind::Trivia)
                        .is_some_and(|(_, next)| *next == ":"));
            if *kind == TokenKind::Identifier
                && plugin.symbols.contains(*token)
                && !field_or_attribute_name
            {
                output.push_str(prefix);
            }
            match *token {
                "struct" => in_struct = true,
                "}" => in_struct = false,
                _ => {}
            }
            previous = token;
        }
        output.push_str(token);
    }
}
