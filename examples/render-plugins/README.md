# RapidRAW render plugin examples

In **Effects → Plugins**, choose **Install plugin**. On desktop, select `plugin.json` and keep its companion files beside it. On mobile, select all files for the package together. Choose the plugin under **Add effect** to apply it to the current photo.

| Example                        | Package files                              | What it demonstrates                                                                                   |
| ------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| [Noise](noise)                 | `plugin.json`, `effect.wgsl`               | A deterministic noise shader with RapidRAW's Amount slider and seed controls.                          |
| [Harmonizer Wheel](harmonizer) | `plugin.json`, `effect.wgsl`, `panel.html` | RapidRAW's Palette dropdown and Strength slider alongside an HTML color wheel with live preview.       |
| [Color Tone](color-tone)       | `plugin.json`, `effect.wgsl`               | A color field, segmented buttons, a range picker, a color wheel, and a curve declared in the manifest. |
| [Box Blur](box-blur)           | `plugin.json`, `effect.wgsl`               | Two compute passes share an intermediate image.                                                        |
| [CLAHE](clahe)                 | `plugin.json`, `effect.wgsl`               | Contrast-limited adaptive histogram equalization with Amount and Clip limit sliders.                   |

Use **Installed plugins** to uninstall a package version. RapidRAW keeps the effect and its settings in each photo’s sidecar. Preview skips a missing version. To export, reinstall that version or turn off the effect on the photo.

## Shader contract

Set a unique package `id`, choose API version 1 for a pixel effect or 2 for a compute effect, and start at `version: 1`. Release a new version when changing a package. Saved edits refer to an exact ID and version.

Choose one pipeline stage in the manifest.

| Stage         | Input                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sceneLinear` | Linear Rec.2020 RGB after RapidRAW has composited the adjustments and before its tone mapping. Previously rendered images retain their baked tone mapping. |
| `finishing`   | Developed Rec.2020 RGB with the extended sRGB transfer curve, after the built-in LUT and grain and before output color conversion.                         |

Within a stage, RapidRAW runs enabled effects in the displayed order. Each receives the previous effect’s output. RapidRAW fuses consecutive pixel effects and supplies a full-frame GPU texture to compute effects. Use shader modules from sources you trust, since the effects use the editor's GPU.

For a pixel effect, define `effect` and any helpers it uses in `effect.wgsl`.

```wgsl
fn effect(rgb: vec3f, params: PluginParams, pixel: vec2f, seed: u32, headroom: f32) -> vec3f {
    let amount = param(params, 0u);
    return rgb + vec3f((random(pixel, seed) - 0.5) * amount);
}
```

| Input      | Meaning                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rgb`      | The stage's working RGB. Highlights can exceed 1.                                                                                                                                                 |
| `params`   | Numeric values in manifest order. Read them with `param(params, index)` using a zero-based `u32` index.                                                                                           |
| `pixel`    | Pixel center in the framed image on a grid with a 4096-unit long edge. Tile origins are included. Cropping reframes the grid, and different preview resolutions sample it at different positions. |
| `seed`     | Saved unsigned seed for packages that declare `usesSeed: true`. `random(pixel, seed)` returns a deterministic value in `[0, 1)`.                                                                  |
| `headroom` | The current render target's linear HDR headroom. SDR uses 1.                                                                                                                                      |

### Compute effects (API 2)

Declare `compute.passes` in execution order. Each pass names a WGSL compute entry point in `effect.wgsl`. Its `bindings` object maps each used group-0 binding number to a resource name. A later pass can read an earlier pass’s writes. Use `"dispatch": "image"` for a 2D workgroup grid covering the image, with a bounds check in WGSL for partial workgroups. Use an explicit [x, y, z] array for a fixed number of **workgroups**.

| Resource      | Contract                                                                                                                                                                                                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `input`       | Read-only, full-frame `texture_2d<f32>` at the selected stage. Use `textureDimensions` for the current render resolution.                                                                                                                                                                                          |
| `output`      | Same-size `texture_storage_2d<rgba16float, write>`. Write all RGBA pixels, including alpha. RGB uses the selected stage’s working space and can exceed 1.                                                                                                                                                          |
| `params`      | Read-only storage array of u32 words. Word 0 is the saved seed. Word 1 is linear HDR headroom. Numeric parameters follow in manifest order. Decode headroom and parameters with `bitcast<f32>`. Each declared curve then appends a point count and pairs of f32 x/y words in the editor’s 0–255 domain.            |
| Named scratch | In `compute.resources`, declare a same-size RGBA16F texture with `"image"`, a zero-initialized buffer with `{"bufferWords": N}`, or an image-sized buffer with `{"wordsPerPixel": N}`. Each word is four bytes. Fully write scratch textures before reading them. Resources are private to this effect invocation. |

Compute passes run on the GPU in preview, thumbnail generation, and export. Preview resolution can differ from export, so choose pixel or normalized coordinates according to the effect. The Box Blur package shows how two passes bind the same WGSL texture declarations to different images. CLAHE shows fixed dispatches, atomic histogram buffers, and an image-sized apply pass.

## Standard controls

Declare controls in the manifest's `parameters` array. RapidRAW renders them using its own UI and saves their numeric values with the photo. Each parameter requires an `id`, `label`, `type`, and numeric `default`. The array order defines the shader parameter indices and the display order of the standard controls.

| `type`      | Additional fields                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slider`    | `min`, `max`, and `step`.                                                                                                                               |
| `dropdown`  | An `options` array of `{ "label": "...", "value": 0 }` entries with distinct numeric values. The default must match an option.                          |
| `segmented` | The same `options` and default rules as a dropdown. The choices appear as buttons.                                                                      |
| `toggle`    | Use `0` for off and `1` for on.                                                                                                                         |
| `color`     | The numeric default is a packed 24-bit sRGB color. For example, `16711680` is `#ff0000`. Cast the shader value to `u32` before extracting the channels. |
| `hidden`    | `min`, `max`, and `step`. Use this for numeric parameters edited by a control group or custom panel.                                                    |

Standard controls appear above any custom HTML panel.

```json
{
  "id": "protect_neutrals",
  "label": "Protect neutrals",
  "type": "toggle",
  "default": 1
}
```

### Control groups and curves

Add groups to the manifest's optional `controls` array. They appear below individual controls. Range pickers and color wheels bind to numeric `hidden` parameters using the group's ordered `parameters` list. Each ID can be bound to one group.

| `type`       | Parameters in binding order                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `range`      | Lower and upper endpoints with the same `min`, `max`, and `step` and ordered defaults. RapidRAW supplies the lower value first, even if the saved endpoints are reversed. |
| `colorWheel` | Hue from 0 to 360, saturation from 0 to 100, and luminance from −100 to 100. The wheel's numeric sliders use a step of 1.                                                 |
| `curve`      | Give the curve an `id`, `label`, and `defaultPoints`. Each point has `x` and `y` from 0 to 255. Supply at least two points with strictly increasing `x`.                  |

```json
{ "type": "range", "label": "Tonal range", "parameters": ["low", "high"] }
```

The curve uses RapidRAW's Point Curve editor. Click the graph to add a point, drag points to move them, and right-click an interior point to remove it. The photo sidecar stores the edited points by curve ID. In WGSL, call `curve(params, 0u, value)` to evaluate the first declared curve using RapidRAW's cubic Hermite interpolation. Curve indices count only curve groups, in manifest order. The input and result use the normalized 0–1 domain.

## Custom HTML panels

RapidRAW displays `panel.html` inside the effect in Effects. Keep all three Harmonizer files in the same folder and install the manifest. Choose a palette preset or move a wheel handle to make a custom palette. Undo restores the previous saved parameters.

Put the panel's scripts and styles inline in `panel.html`. Let its content determine its height so the Effects sidebar can scroll the whole panel. RapidRAW supplies theme variables and locale. The sandboxed panel edits its own effect through this bridge.

| API                              | Behavior                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `await rapidraw.getState()`      | Return saved numeric parameters once the panel connects.                             |
| `rapidraw.onState(listener)`     | Subscribe to saved values, including undo and redo. Returns an unsubscribe function. |
| `rapidraw.preview({ hue1: 42 })` | Preview a patch to the effect's numeric parameters.                                  |
| `rapidraw.commit({ hue1: 42 })`  | Supply final values and save them as one undo step if they changed.                  |
| `rapidraw.cancel()`              | Clear the panel's preview.                                                           |

RapidRAW clamps numeric ranges and uses the manifest default for unavailable choices or toggle values. The panel receives updates when a standard control changes and can update those same parameters through the bridge. Switching photos, closing the panel, or undoing the saved edit invalidates a pending gesture. Export uses the saved values and shader independently of the panel.
