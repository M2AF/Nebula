# Quality-first local models

The user's priority is answer quality over switching latency. Keep Smart/Gemma and Qwen as independently selected primary models. A shared optional `second_opinion` tool switches to the other configured model, receives only its question and excerpts, and restores the primary before the agent continues. The separate CPU route remains available by disabling quality mode.

## Runtime decision

Reuse the compatible Ollama runtime and existing streaming client rather than add a second inference API. The app owns a serial scheduler on localhost:11437; it stops only the process it started. Port 11435 and independently started services stay untouched. Custom Ollama endpoints retain their existing lifecycle policy. An occupied quality port is an error, not permission to attach to or kill another process.

For this RX9070/32 GB PC, Qwen's MoE experts are host-resident with an 8 GiB GPU cache, its large n-gram table is read from SSD by the runtime, and ordinary GPU layers are offloaded. Flash attention and q8 KV cache are enabled. Gemma uses its GPU placement and its own context. One loaded model and one inference slot avoid concurrent large models competing for memory. Search embeddings use CPU while quality mode is enabled. This is a deliberate latency/memory tradeoff, not a claim that the whole Qwen model fits in 16 GB VRAM.

The owned server restarts when switching between expert-cache and ordinary profiles. Dense Gemma models reject the MoE-cache setting, so it must be disabled before loading Gemma; this is verified by the live failure and subsequent correction, not assumed from the common API.

Qwen defaults to 64K context, 16K shared reply/thinking budget and high reasoning; extra-high is selectable. These are practical local budgets, not the model's native maximum. Gemma retains its independent context and output settings. Author sampling is applied per family, with the existing explicit temperature override respected. Qwen uses MTP depth 2. Thinking and non-thinking use different Qwen samplers. Qwen thinking is retained for same-model history; Gemma thinking is retained during tool turns only. A switch to another model never receives the previous model's reasoning.

Quality-mode reviews accept questions up to 8,000 characters and focused evidence up to 64,000 characters, with a conservative UTF-8/output budget check before switching. The smaller CPU fallback retains its 4,000/6,000-character limits. Neither route silently truncates submitted evidence.

The requested Unsloth UD-Q4_K_XL is imported under `qwen4-quality:ud-q4_k_xl`; the old registry model stays available for rollback. Both GGUF shards are SHA256-checked before combining with llama-quantize COPY (no requantization). Creation uses Ollama's blob/create APIs and the existing matching Qwen vision projector, not direct manifest edits. The registry cannot pull this sharded HF quant directly.

## Failure and migration behavior

- Existing profiles keep their CPU route until the quality profile is applied. The user's local profile is backed up before applying the verified quality configuration.
- Before loading Quality Mode, `prepareQuality` stops the CPU advisor, frees idle local ComfyUI models (stopping the Nebula-launched background ComfyUI process if idle so its Python/PyTorch RAM and VRAM pools return to Windows), and waits for local Ollama `/api/ps` release. Conversely, `freeGpuForImages` stops the CPU advisor and releases Quality/Ollama models (stopping the owned expert-cache Quality server and waiting for `/api/ps` confirmation) before ComfyUI renders; cancelled ComfyUI jobs wait for `/interrupt` to drain the queue before `/free`, and Nebula-owned background ComfyUI stops after Quality Mode renders so Qwen can reload cleanly. Switching chat models (`use-model`) and changing Quality/model settings also release the previous model before loading the next one.
- A failed peer call still restores the primary. Cancellation releases the owned runtime and avoids a needless reload; the next message starts it again.
- A peer that runs out of output tokens is reported as unfinished. No fabricated second opinion or forced agreement is accepted.
- Models, user messages, explicit skills and permissions are retained. Small CPU fallback requests defer optional automatic context before preflight; user text is never silently truncated.
- Green/yellow/red picker labels remain conservative memory estimates. Qwen's full file includes SSD-backed embedding weights, so download size is not the active working set. Expert caching does not turn a yellow estimate into a measured speed guarantee.

## Sources and evidence

- [Qwen model card](https://huggingface.co/Qwen/Qwen4-35B-A3B): reasoning effort, thinking retention and sampling.
- [Unsloth local guide](https://unsloth.ai/docs/models/qwen4): Dynamic quant choice, SSD engram, GPU MoE cache, MTP depth and sampling.
- [Gemma model card](https://gemma.ai/models/gemma-4/model-card/): sampling and historical/tool-turn thinking rules.
- `output/qwen-quality/`: downloaded file metadata/hashes, merge/import logs, real runtime probes, unit and UI checks. The old-weight high-thinking cache probe answers 410 at 64K and logs 42/42 GPU layers plus an 8191.64 MiB expert cache. This is a bounded transport/placement check, not a general quality benchmark.
- The AMD runtime emits a hipBLASLt Tensile-library warning and continues through its fallback. Correct output is tested; no claim is made to match the guide's published throughput on this GPU.
