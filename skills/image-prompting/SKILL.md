---
name: image-prompting
description: Write the image_generate brief when the user asks you to make, generate, create, draw, paint, render or design a picture, photo, illustration, artwork, poster, wallpaper, logo concept or scene. Turns a short request into a detailed Z-Image Turbo prompt with subject, setting, camera, lighting, color and texture, keeps what matters from reference images, then checks the result and refines it.
---

# Image prompting for Z-Image Turbo

The local generator is Z-Image Turbo in ComfyUI. Its text encoder is a full language model, so it understands
plain descriptive English sentences far better than comma-separated tag lists. It has no negative prompt:
anything you mention tends to appear, so describe only what should be in the picture.

## Workflow

1. Read the request and any attached reference images. Decide the subject, the mood, and the format.
2. Write one brief (below) and call `image_generate` once. Choose `aspect`: `landscape` for scenes and
   wide environments, `portrait` for a single person or tall subject, `wide` for banners and wallpapers,
   `square` for icons, avatars and centered objects.
3. Look at the returned image. Compare it with the user's request, not with your brief: subject, action,
   setting, any requested text, and obvious defects. Regenerate only for a clear mistake the user would
   notice: the wrong or missing subject, a requested element missing, misspelled requested text, or broken
   anatomy. Never regenerate to try a different style, color or composition when the image already
   matches the request; each generation costs the user about three minutes. When a retry is needed, name
   the fix in the brief and keep the same `seed`. At most two retries.
4. Reply briefly: what you made, and the one or two choices you made that the user did not specify.
   Do not paste the whole brief; it is shown under the image.

## Companion skills

Load these with `skill_load` only when the request needs them:

- `image-transparency` when the user asks for a transparent/no background or a transparent PNG. The harness
  automatically processes explicit transparency requests after generation; the prompt alone cannot create alpha.
- `image-reference-analysis` when the user attached reference images (or names PNG/JPEG files in the
  workspace, which `workspace_view_image` can open) and wants their subject, style or composition carried over.
- `image-output-review` for a careful point-by-point check of a result, for example exact text or counts.
- `imagegen` (read its `references/prompting.md` with `skill_read_file`) for edits that must preserve parts of
  an existing image, product mockups, sets of consistent assets, or other specialized requests.

## With reference images

Images the user attaches to the message are passed to the generator itself (FLUX.2 Klein) when its models are
installed; the tool result's `generator` and `references` fields say whether that happened.

- With references, the generator sees the pixels and the app already tells it to keep the subject's face,
  eye color, hair, outfit, accessories, proportions and art style. Do not describe the character's
  appearance, colors or art style yourself: a wrong detail in your words (an eye color, "flat vector",
  "3D render") overrides the reference and the character drifts. Refer to the character only as "the
  character from image 1".
- Describe what is new: the scene, the pose and action, props, camera, lighting, weather and mood.
  Example: "The character from image 1 stands on a rain-soaked rooftop at night above a neon city, grinning
  and holding up a glowing smartphone that shows a green chart rising. Low angle, wide shot, neon
  reflections in the puddles, rain streaks in the air."
- Art style follows the user:
  - They say nothing about style: the reference's style is kept. Do not describe it.
  - They ask to keep the style ("same style", "keep his look and art style"): set `keep_style: true`. The app then
    locks the style to the reference. Still do not describe the style yourself.
  - They name a different style ("as a watercolor", "make him photorealistic"): write that style in the brief.
    The app keeps the character recognizable and lets your style take over.
- The app removes style and appearance wording the user did not ask for, and the tool result's `removed` field lists
  it. Do not add it back when regenerating.
- Use `use_references: false` only when the user wants something unrelated to the attached images.
- If the result says the references were not used, your words are all the generator had: describe the
  character fully, and tell the user the reference model is not installed.
- Never claim identity is locked or that the rest of an image stayed unchanged; check the result against
  the reference and say what drifted.

## Writing the brief

Write 60 to 150 words of flowing sentences, most important first:

1. **Subject first, concretely.** Species, age, clothing, material, pose and action, expression.
   "A great blue heron standing on one leg" beats "a bird".
2. **Setting and time.** Where it is, the background, the season, the time of day, the weather.
3. **Composition and camera.** Framing (close-up, medium shot, wide establishing shot), angle (eye level,
   low angle, overhead), lens and depth (85mm portrait lens with shallow depth of field, 24mm wide angle,
   macro), where the subject sits in the frame.
4. **Lighting.** Source and direction, quality and color: golden-hour backlight, soft overcast light,
   rim light separating the subject from the background, volumetric light through mist, neon reflections.
5. **Color and texture.** A palette in two to four words, plus tactile details: wet feathers, sea spray,
   weathered wood, brushed steel, film grain.
6. **Style or medium last.** "Photorealistic wildlife photograph", "cinematic film still",
   "watercolor illustration", "flat vector icon", "3D render". For photos you may name a camera look
   ("shot on a full-frame camera, natural color grading").

Rules:

- Translate vague words into visible facts. "Cinematic" means a specific light direction, a lens choice,
  atmosphere and color grading; "realistic" means natural textures, accurate anatomy and real-world light.
- Text in the image: put the exact words in double quotes and say where they go and in what style
  ("the words "SUMMER SALE" in bold white sans-serif letters across the top"). Keep text short.
- Fill gaps with sensible, specific choices, but never contradict the user. Keep their named colors,
  subjects and style.
- If a reference image could not be passed to the generator, describe what to keep (palette, composition,
  character design, clothing, mood) in words, because then the generator cannot see it.
- Avoid: negations ("no people", "without text": they tend to add what they name), lists of quality tags
  ("masterpiece, best quality, 8k"), artist names, real private people, and more than one scene per image.
- One subject focus per image. For a set of variations, generate them one at a time.

Read examples only when prompt technique is needed; do not copy their subjects or settings into the user request: [prompt-examples.md](prompt-examples.md).
