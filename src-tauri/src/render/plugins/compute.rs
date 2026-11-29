use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use wgpu::naga::{self, AddressSpace, ImageClass, ImageDimension, StorageAccess, TypeInner};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Compute {
    #[serde(default)]
    pub resources: BTreeMap<String, Resource>,
    pub passes: Vec<Pass>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Resource {
    BufferWords(u32),
    WordsPerPixel(u32),
    Image,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Pass {
    pub entry: String,
    pub bindings: BTreeMap<u32, String>,
    pub dispatch: Dispatch,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum Dispatch {
    Fixed([u32; 3]),
    Image(ImageDispatch),
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ImageDispatch {
    Image,
}

impl Compute {
    pub fn validate(&self, shader: &str) -> Result<(), String> {
        if self.passes.is_empty()
            || self.resources.iter().any(|(name, resource)| {
                !super::valid_id(name)
                    || matches!(name.as_str(), "input" | "output" | "params")
                    || matches!(
                        resource,
                        Resource::BufferWords(0) | Resource::WordsPerPixel(0)
                    )
            })
        {
            return Err("Invalid compute resources or empty pass list".into());
        }
        let module = naga::front::wgsl::parse_str(shader).map_err(|e| e.emit_to_string(shader))?;
        let info = naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::empty(),
        )
        .validate(&module)
        .map_err(|e| e.emit_to_string(shader))?;
        let mut writes_output = false;
        for pass in &self.passes {
            let (index, entry) = module
                .entry_points
                .iter()
                .enumerate()
                .find(|(_, e)| e.name == pass.entry && e.stage == naga::ShaderStage::Compute)
                .ok_or_else(|| format!("Missing compute entry point {}", pass.entry))?;
            if entry.workgroup_size_overrides.is_some()
                || matches!(pass.dispatch,Dispatch::Fixed(groups) if groups.contains(&0))
                || (matches!(pass.dispatch, Dispatch::Image(_)) && entry.workgroup_size[2] != 1)
            {
                return Err(format!("Invalid dispatch for {}", pass.entry));
            }
            let used = info.get_entry_point(index);
            let mut count = 0;
            for (handle, var) in module.global_variables.iter() {
                let Some(binding) = &var.binding else {
                    continue;
                };
                if used[handle].is_empty() {
                    continue;
                }
                count += 1;
                let name = pass
                    .bindings
                    .get(&binding.binding)
                    .filter(|_| binding.group == 0)
                    .ok_or_else(|| {
                        format!("Missing binding {} for {}", binding.binding, pass.entry)
                    })?;
                let ty = &module.types[var.ty].inner;
                let sampled = matches!(
                    ty,
                    TypeInner::Image {
                        dim: ImageDimension::D2,
                        arrayed: false,
                        class: ImageClass::Sampled {
                            kind: naga::ScalarKind::Float,
                            multi: false
                        }
                    }
                );
                let writable = matches!(ty, TypeInner::Image {dim:ImageDimension::D2,arrayed:false,class:ImageClass::Storage{format:naga::StorageFormat::Rgba16Float,access}} if *access == StorageAccess::STORE);
                let valid = match name.as_str() {
                    "input" => sampled,
                    "output" => {
                        writes_output |=
                            writable && used[handle].contains(naga::valid::GlobalUse::WRITE);
                        writable
                    }
                    "params" => {
                        matches!(var.space, AddressSpace::Storage{access} if access == StorageAccess::LOAD)
                    }
                    key => match self.resources.get(key) {
                        Some(Resource::Image) => sampled || writable,
                        Some(_) => matches!(var.space, AddressSpace::Storage { .. }),
                        None => false,
                    },
                };
                if !valid {
                    return Err(format!(
                        "Invalid resource {name} for {} binding {}",
                        pass.entry, binding.binding
                    ));
                }
            }
            if pass.bindings.len() != count {
                return Err(format!("Unused binding in {}", pass.entry));
            }
        }
        if !writes_output {
            return Err("A compute pass must write output".into());
        }
        Ok(())
    }
}
