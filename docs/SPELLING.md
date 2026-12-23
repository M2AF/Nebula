# Spelling suggestions

For sentence/paragraph grammar review, see [Improve writing](WRITING-ASSISTANCE.md). Instant suggestions remain independent of that model-based action.

Nebula checks English spelling locally while you type in chat, PC Assistant, Margin and the phone interface. A compact popup offers corrections for the word at the cursor. Press **Tab** to accept the first suggestion, or click/tap any suggestion. **Escape** or the popup's close button dismisses it. Acceptance preserves the following space/punctuation and supports Undo.

Tab keeps its normal behavior when no correction is displayed, including Margin indentation. Suggestions pause during input-method composition and stale responses cannot replace newer text. Code, URLs, paths, identifiers and technical fields such as terminal commands are excluded from suggestions. This is spelling assistance, not grammar rewriting.

The bundled English Hunspell dictionary (`dictionary-en`) and `nspell` run in an on-demand worker without model inference or an external spelling service. Phone checks use the authenticated PC bridge; disconnected typing remains available. Parent desktop fields also use the dictionary for native spelling underlines. Dictionary and library license notices are included with their bundled packages.

Validation: `node --test spelling.test.mjs`; `node spelling-check.mjs` checks desktop chat, the Assistant dialog, embedded Margin and the paired phone interface. Set `NEBULA_PC_EXECUTABLE` for packaged validation. Evidence is written under `output/margin-spelling/`.
