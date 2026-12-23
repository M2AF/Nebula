# Improve writing

Instant spelling stays independent and continues to accept Tab, click or tap. A writing icon in the main chat, PC Assistant and Margin opens a separate local grammar review. The phone has the same action.

Select a sentence/paragraph, or use the whole unsent draft. The popup identifies the scope and shows Original and Proposed wording. Apply replaces only that scope as one undoable edit; Dismiss/Escape leave the draft unchanged. No message is sent and no file is saved automatically. If the underlying draft changes while reviewing, Apply is disabled and Review again is offered.

The existing Qwen 3.5 2B PC Assistant model performs the review with no tools or PC-control plan. PC Assistant must be enabled; inference is shared with its command runtime, so a busy task produces a retry message. Input is limited to 1,200 UTF-8 bytes to reserve room in the 4K context for the prompt and a complete response; select a shorter passage for long Margin documents. There is no silent truncation.

Code and URLs are protected before inference and restored afterward. Invalid/truncated results or changed numbers/protected literals are rejected. Meaning and tone are requested in the prompt but still require the user's review. A small real-model pilot corrected a subject/verb error in roughly 1.7–2.6 seconds, preserved correct sentences, code, URLs and instruction-like prose; this is a limited local sample, not a general grammar-quality benchmark.

Tests: `writing-review.test.mjs` and `node writing-check.mjs`; set `NEBULA_PC_EXECUTABLE` for packaged checks. Evidence: `output/writing-assistance/`. The UI checks use the actual CPU model across desktop chat/Assistant, Margin and paired phone chat/Assistant, including touch Apply, selected text, stale drafts and Undo.
