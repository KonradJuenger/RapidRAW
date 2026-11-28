# RapidRAW render plugin examples

In **Effects → Render Plugins**, choose **Install plugin**. On desktop, select `plugin.json` and keep its companion files beside it. On mobile, select all files for the package together. Choose the plugin under **Add effect** to apply it to the current photo.

| Example                        | Package files                              | What it demonstrates                                                                                       |
| ------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| [Noise](noise)                 | `plugin.json`, `effect.wgsl`               | A deterministic noise shader with RapidRAW's Amount slider and seed controls.                              |
| [Harmonizer Wheel](harmonizer) | `plugin.json`, `effect.wgsl`, `panel.html` | An HTML color wheel with draggable and keyboard-accessible hue handles, palette presets, and live preview. |

**Installed plugins** lets you turn a package version off and back on across photos. RapidRAW keeps the saved parameters. A missing or disabled version is bypassed in preview. Install or enable that version, or turn off its effect in the photo, before exporting.

## Shader contract

Set a unique package `id`, use `apiVersion: 1`, and start at `version: 1`. Release a new version when changing a package. Saved edits refer to an exact ID and version. Older single-file packages with inline WGSL can still be installed.

Choose one pipeline stage in the manifest.

| Stage         | Input                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sceneLinear` | Linear Rec.2020 RGB after RapidRAW has composited the adjustments and before its tone mapping. Previously rendered images retain their baked tone mapping. |
| `finishing`   | Developed Rec.2020 RGB with the extended sRGB transfer curve, after the built-in LUT and grain and before output color conversion.                         |

Within a stage, RapidRAW runs enabled effects in the displayed order. Each gets the RGB returned by the effect before it. Both stages process one pixel at a time, with GPU bindings and dispatch owned by RapidRAW. Use shader modules from sources you trust, since the effects use the editor's GPU.

Define `effect` and any helpers it uses in `effect.wgsl`.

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

## Custom HTML panels

RapidRAW displays `panel.html` inside the effect in Effects. Keep all three Harmonizer files in the same folder and install the manifest. Drag or use arrow keys on the wheel handles, or choose a palette preset. Undo restores the previous saved parameters.

Put the panel's scripts and styles inline in `panel.html`. Let its content determine its height so the Effects sidebar can scroll the whole panel. RapidRAW supplies theme variables and locale. The sandboxed panel edits its own effect through this bridge.

| API                              | Behavior                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `await rapidraw.getState()`      | Return saved numeric parameters once the panel connects.                             |
| `rapidraw.onState(listener)`     | Subscribe to saved values, including undo and redo. Returns an unsubscribe function. |
| `rapidraw.preview({ hue1: 42 })` | Preview a patch to the effect's numeric parameters.                                  |
| `rapidraw.commit({ hue1: 42 })`  | Supply final values and save them as one undo step if they changed.                  |
| `rapidraw.cancel()`              | Clear the panel's preview.                                                           |

RapidRAW clamps parameter values to the manifest's ranges. Switching photos, closing the panel, or undoing the saved edit invalidates a pending gesture. Export uses the saved values and shader independently of the panel.
