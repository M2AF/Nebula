---
name: image-output-review
description: Inspect a generated image against the user's request and reference brief. Check subject, counts, composition, identity cues, text and requested constraints; produce a focused correction when needed. Use after image generation or when comparing artwork iterations.
---

# Image output review

Inspect the actual output preview and compare it with the original request, not merely the expanded prompt. If no preview is available, say visual review is incomplete.

Check relevant requirements:

1. Correct subject, count, action, pose, outfit and distinctive reference features.
2. Framing, viewpoint, spatial relationships and aspect appropriate to the requested use.
3. Style, materials, palette and lighting consistent with the brief.
4. Exact wording and spelling, readable labels, and no unintended lettering.
5. Anatomy, duplicated parts, clipping, malformed objects or obvious visual artifacts.
6. For edits, which requested details changed and whether important preserve constraints drifted.

Separate material mismatches from taste preferences. Do not regenerate a successful image simply because another style might be attractive. If correction is needed, name the highest-impact mismatch and change the smallest useful part of the prompt. Repeat invariants; keep seed, aspect and steps stable when available. A seed does not guarantee unchanged pixels. Use at most two corrective retries per asset, then report remaining limitations.

Do not retry when the required feature is unsupported, ComfyUI is unreachable, or a tool fails; explain the actual blocker. Visual inspection alone cannot verify alpha transparency, exact dimensions, seamless tiling, layer alignment or print/vector readiness. Use a suitable available metadata/compositing check for those claims, or leave them unverified.

Keep the final response brief: show the real result, identify any important unmet requirement and avoid claiming perfect fidelity.
