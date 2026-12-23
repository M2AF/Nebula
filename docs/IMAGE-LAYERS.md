# Image layers

Gemma can split a photo into separate transparent layers and put them back together. It can also edit one object, or generate a single object with a real transparent background. Everything runs on this PC.

## Tools (main chat)

| Tool | What it does |
|---|---|
| `image_layers_split` | Finds each named object, cuts it out as its own transparent layer with its original pixels and position, and makes a background with those objects removed. |
| `image_layers_edit` | Changes one layer. **recolor** sets an exact `#RRGGBB` colour and keeps the object's shading (instant, no AI). **restyle** has FLUX.2 Klein redraw the object from a description. Either way, the layer keeps its exact shape and transparency. |
| `image_layers_composite` | Flattens a layer set. It can first move, scale, hide or restack layers. With **harmonize**, Klein relights the result and adds contact shadows. |
| `image_generate_cutout` | Generates one object (Z-Image Turbo), then cuts it out with BiRefNet, giving a transparent PNG. |

### Splitting a photo

`image_layers_split` produces two kinds of output:

- **Layers.**
  - Each layer is saved cropped to its object, with its x/y position, like a Photoshop layer.
  - Its pixels are the original's, never regenerated.
  - Layers are ordered front to back. An object whose base sits lower in the frame is treated as closer to the camera.
- **Background.** FLUX.2 Klein repaints the scene without the objects. This removes their shadows and reflections too. The repaint is then aligned to the original frame (scale and shift) so the layers line up.
  - Set `background: "blend"` to keep the original pixels outside the objects instead. Their shadows then stay.
  - Set `background: "none"` to skip the background.

**Hidden parts.** When one listed object hides part of another (for example, a cat in front of a sofa), Klein repaints the scene without the front object. SAM then finds the whole object behind, and the hidden part is filled in, so the front object can be moved. This takes one extra repaint per object, up to 3. Turn it off with `complete_hidden: false`.

**Results.** Each split creates a layer set named `layers-xxxxxxxx` in the chat's image folder:

- `manifest.json`
- `original.png`
- `background.png`
- the layer PNGs and their masks
- an overview picture, shown in the chat

When Photoshoot is installed, the set also opens there as one layered design. The photo tools can then move, recolour and export the layers.

Opening the set in Photoshoot needs a Margin Photoshoot add-on with agent support, the same requirement as Gemma's `photo_*` tools. An older installed add-on doesn't answer. In that case the split notes "Not opened in Photoshoot" after about 20 seconds, and the files are still saved.

**Versions.** Edits never overwrite anything. Each edit saves a new version (`layer-01-sofa-v2.png`), and the manifest points to the latest one.

## Runtime and models

Object finding runs in its own Python runtime at `%APPDATA%\Gemma Harness\runtime\image-layers`, on the CPU, so the GPU stays free for Gemma and ComfyUI.

The first use installs this runtime:

| Package | Version |
|---|---|
| torch (CPU) | 2.15.0 |
| torchvision | 0.29.2 |
| transformers | 5.27.0 |

It also downloads two models, about 1.8 GB together. Both are pinned to a fixed revision:

| Model | Licence | Used for |
|---|---|---|
| [IDEA-Research/grounding-dino-base](https://huggingface.co/IDEA-Research/grounding-dino-base) | Apache-2.0 | Finding an object from its name |
| [facebook/sam2.1-hiera-large](https://huggingface.co/facebook/sam2.1-hiera-large) | Apache-2.0 | The exact mask from that box |

The repainting uses the FLUX.2 Klein 4B models already used for reference images in ComfyUI. If they are missing, the background and hidden-part steps fail with a clear message. Splitting with `background: "none"` and `complete_hidden: false` still works.

## Timing (RX 9070, 1216 × 832)

| Step | Time |
|---|---|
| Finding 3 objects | under a minute once the models are downloaded |
| Each Klein repaint | about 1–1.5 minutes |
| Recolor | seconds |

Gemma is unloaded while Klein runs (the **Free GPU for images** setting) and reloads afterwards.

## Limits

- The background and hidden parts are repainted, so they are plausible rather than true.
- Restyle keeps the old outline. Changes that need a new shape spill outside it and are cut off.
- Harmonize repaints the whole picture, so small details can change. The plain composite is always exact and is saved alongside it.
- Front-to-back order is a guess from where objects touch the floor. Composite can override it with `z`.
- Up to 8 objects per split.
