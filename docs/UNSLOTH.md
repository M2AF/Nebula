# Unsloth backend

Nebula can use Ollama or Unsloth for chat, Quality mode, CPU fallback, swarm,
embeddings and the desktop assistant. Ollama remains the default. The existing
Smart/Fast/Review, context, placement and swarm controls are shared; each backend
retains its own model names. Backend-specific connection controls appear only
when that backend is selected.

## Connect

1. Install [Unsloth Desktop](https://unsloth.ai/download/windows), start it, and
   download/load a model that fits your GPU. Use its recommended quantization and
   inference settings.
2. In Unsloth, create a **full access** key under Settings → API. Inference-only
   keys cannot load/unload models or apply placement settings.
3. In Nebula, open Settings → Backend, choose Unsloth, enter its address (normally
   `http://127.0.0.1:8888`) and key, then click **Check connection**.
4. Choose downloaded models in the shared Smart/Fast/Review dropdowns and apply
   settings. Opening Model settings or switching backends refreshes the list;
   **Refresh downloaded models** repeats discovery without saving or loading.
   Empty roles are prefilled from available chat models (loaded/largest for
   Smart, smallest for Fast, Qwen when available for Review). Saved selections
   are preserved, including unavailable models marked "saved; not listed".
   Dropdowns show reported size, quantization and limits when supplied by the
   backend. Ollama uses `/api/tags`; Unsloth uses `/v1/models`.
   Fast defaults to Smart when empty. Configure a different review model for
   second opinions. Choose a small GGUF for the desktop assistant. Models must
   be available through your Unsloth server. Configure a local embedding model
   in Unsloth, matching the embedding model ID in Nebula.

Existing downloads can be shared: register Ollama's model directory and other
compatible model folders (including ComfyUI's models) in Unsloth's local model
scan folders. Its catalogue advertises supported Ollama weights as `ollama/...`;
Nebula resolves those aliases through the server's local inventory handles before
loading, preserving companion projectors without downloading duplicate weights.
A catalogue entry is not a guarantee that every Ollama GGUF works in llama.cpp.
Missing weights or unsupported tensor layouts must be corrected or replaced.
The downloaded Nomic embedding model uses Nebula's Nomic prompts and thresholds;
EmbeddingGemma retains its own profile. Backend/model changes rebuild incompatible
vector caches while preserving the source memories.

The API key lives in the existing OS-protected secrets store, not workspace
settings, chat prompts, or phone snapshots. A blank key field keeps the saved
key; **Remove saved key** deletes it. HTTP redirects are refused to prevent
forwarding a key to another server. The existing unencrypted-secret-store
warning still applies on machines where OS encryption is unavailable.

## What runs where

- Unsloth provides inference and its model-specific defaults. Nebula translates
  streamed reasoning, tool calls, vision inputs, usage and JSON response formats.
- Nebula validates and executes its agent tools using the existing permissions.
  Requests set `enable_tools: false` to keep server-side Bash/web tools from
  duplicating Nebula tools. Unsloth's `--enable-tools` flag overrides request
  opt-out: run an external server with `--disable-tools` for this integration.
- Unsloth advertises tool-call healing through its API. Whether healing applies
  to external Nebula tools with built-in execution disabled must be checked on
  the actual Unsloth version. The adapter does not claim a measured improvement.
  Malformed/truncated arguments fail closed without executing a tool.
- Nebula coordinates model loading, context, placement, parallel slots and GPU
  release through Unsloth's management API. Downloads/training stay in Unsloth.
  Inference requests retain Unsloth's sampling defaults unless explicitly
  overridden. Context and output budgets use the existing controls.
- Quality mode uses exclusive model switching; supported MoE GGUF models use
  CPU-resident experts and an 8 GB GPU expert cache. Backend support is required;
  an unsupported cache/placement request is an error, not a silent fallback.
- With Quality mode off, Review uses the CPU fallback context and zero GPU
  layers. The small desktop assistant and writing review also use a CPU GGUF,
  then release it and restore the primary model. Model-management operations
  serialize; the swarm's worker requests run in parallel within their own turn.
- Swarm temporarily loads the Fast model with the selected parallel slot count,
  runs the independent jobs, unloads it and restores the previous model. The
  server may admit fewer simultaneous requests than requested when memory is
  limited. Cancellation releases temporary models without restarting the main
  model.
- Embeddings use `/v1/embeddings` and the configured local embedding model.
  Provider/model identities invalidate incompatible vector caches; memories and
  transcripts re-embed without deleting text. Keyword retrieval remains
  available if embeddings are offline. The default is EmbeddingGemma; existing
  retrieval thresholds are calibrated for that model, not arbitrary alternatives.
- Voice recording/transcription currently requires Ollama. Text chat, vision
  and read-aloud are available with Unsloth.

Automatic image/game/Blender GPU handoff calls `/models/unload`, then verifies
the loaded-model list is empty. It stops if unloading fails or residency remains.
Nebula never kills an external Unsloth process. Current Unsloth also exposes
`/api/inference/load` for context/CPU/parallel settings and
`/api/inference/loaded-models` for residency. Older versions or restricted keys
produce an actionable error. Do not run unrelated jobs against the same server
while Nebula is switching models; loads do not force-cancel active server work.

## Local fine-tuning

1. Rate useful, verified Nebula answers with 👍.
2. Click **Export 👍 runs for training** in Unsloth settings. The JSONL export
   includes only positively rated runs, maps tool history to OpenAI-style call
   IDs/string arguments, and applies existing secret redaction. User output
   defaults to Documents/Nebula. Review the dataset for private or incorrect
   content before using it.
3. Open Unsloth's training screen and import the dataset. Start with LoRA/QLoRA
   on a model supported by your GPU. Keep separate examples for evaluation.
4. Export/deploy the trained model through Unsloth, check the connection again,
   select its model ID in Nebula, and compare against the base model.

Exporting does not start training or change weights. The older Guidance export
retains its existing behavior, including unrated runs without tool failures.
Nebula does not automatically train on conversations.

## Verification

`node --test unsloth.test.mjs unsloth-runtime.test.mjs` exercises streaming, history conversion, API
authentication, malformed-call rejection, cancellation, backend isolation,
agent tool execution, CPU placement, verified unloading, helper/swarm model
restoration, embeddings and curated training export.

`node unsloth-check.mjs` runs an isolated Electron flow against a protocol
fixture. Set `NEBULA_UNSLOTH_CHECK_EXE` to the packaged Nebula executable to check
the packaged app. It does not use or change the user's profile or real models.

These checks establish adapter behavior, not real Unsloth GPU compatibility,
healing quality, model speed, or training success. Those require the actual
Unsloth installation and selected model.

For a small live comparison, run the same three read-only cases separately for
each backend, with matching model weights, quantization and server context:

```powershell
node backend-benchmark.mjs --backend ollama --model YOUR_OLLAMA_TAG
# Unload the Ollama chat model, then load the corresponding model in Unsloth.
# Set NEBULA_UNSLOTH_API_KEY in your environment before the Unsloth run.
node backend-benchmark.mjs --backend unsloth --model YOUR_UNSLOTH_ID --url http://127.0.0.1:8888
```

Reports default to the system temp directory and include pass/fail, tool errors,
elapsed time and token usage when reported. The cases cover calculation, two
tool lookups and JSON output. This is an initial behavioral comparison, not a
comprehensive model-quality or healing benchmark; it does not measure VRAM.

Upstream: [API](https://unsloth.ai/docs/basics/api),
[chat/healing](https://unsloth.ai/docs/new/studio/chat),
[AMD support](https://unsloth.ai/docs/basics/amd).

Settings → Backend contains engine selection, connection credentials, runtime paths and ComfyUI setup. Settings → Models contains the shared Gemma Smart/Fast and Qwen Quality/CPU assistant tables, downloads, image/3D models, training and inference tuning. The CPU assistant opens from the Chats sidebar above New chat. Table role changes are saved with Apply model settings.
