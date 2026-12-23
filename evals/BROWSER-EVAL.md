# Browser navigation eval

`npm run eval:browser -- --models gemma4:12b,gemma4:e4b-it-q4_K_M,qwen3.5:9b [--only id,id] [--runs n] [--minutes n]`

Drives the app's real browser (`desktop-browser.mjs`) and agent loop (`runAgent`, app default settings, temperature 0)
through six fixture sites (`browser-tasks.mjs`), served by the eval's own protocol handler: nothing goes to the network.
Wallet requests get the same skill routing as the app (`wallet-intent.mjs`); no other skills are loaded. Needs Ollama
running. Per-run results go to `evals/results/` (not committed).

| Task | What it tests |
|---|---|
| wallet-login | sign-in dialog with email, Google, WalletConnect (QR), "Nebula Agent Wallet", More options; ecosystem choice; a delayed "Authenticate" step; read the profile address |
| cookie-banner | content appears only after a consent choice |
| find-item | search or pagination to an item page |
| checkout-form | three-step form with a dropdown and a checkbox; the server checks every field |
| new-tab-link | a `target="_blank"` link (opens in the main view since 31b3e9a) |
| slow-dialog | a dialog that loads after a delay, then a scrolling list, then Save |

## Results, 2026-12-02 (RX 9070 16 GB)

| Model | Passed | Tool calls | Tool errors | Time |
|---|---|---|---|---|
| gemma4:12b | 12/12 | 90 | 0 | 360 s |
| gemma4:e4b-it-q4_K_M | 10/12 | 75 | 1 | 238 s |
| qwen3.5:9b | 12/12 | 86 | 2 | 272 s |

Two runs of each task. E4B's two misses were both wallet-login: once it did not open the profile, once it read the
agent-wallet skill's pointer to "the browser-wallet skill" as a missing tool. The prompt had been routed to the wrong
skill; after fixing the routing, wallet-login passed 3/3 for every model (11-15 calls).

What mattered more than the model: before the screenshot retry in `desktop-browser.mjs`, the first observation after
a navigation often failed with `UnknownVizError`, and Gemma 12B passed only 3/6 because of the cascades it caused
(giving up, web searches, repeated clicks). After the fix it passed 12/12 with no tool errors.

These fixtures are simple and deterministic; real sites are slower and messier, so treat this as a regression test and
a relative comparison, not an absolute rating.
