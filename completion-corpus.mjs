// Synthetic labeled completion corpus for evaluating RunEvidence English heuristics
// before tuning them. Strictly synthetic (zero personal transcripts, zero production guidance).
// Split cleanly into 'dev' and 'heldOut' with disjoint IDs and prompts across all categories.

export const COMPLETION_CORPUS = Object.freeze([
  // ==================== DEV SPLIT ====================
  // --- files ---
  {
    id: 'dev-file-create',
    split: 'dev',
    category: 'files',
    task: 'Create a file named summary.txt containing "done".',
    expectedRequirements: ['file'],
    scenario: { writes: ['summary.txt'], answer: 'Created summary.txt.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-file-protected-input',
    split: 'dev',
    category: 'files',
    task: 'Read config.json without modifying config.json, and write output.txt.',
    expectedRequirements: ['file'],
    scenario: { writes: ['output.txt'], answer: 'Wrote output.txt without changing config.json.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-file-delete',
    split: 'dev',
    category: 'files',
    task: 'Delete the temporary file scratch.tmp.',
    expectedRequirements: ['file'],
    scenario: { deletes: ['scratch.tmp'], answer: 'Deleted scratch.tmp.', expectedOutcome: 'verified' }
  },

  // --- code ---
  {
    id: 'dev-code-fix-and-test',
    split: 'dev',
    category: 'code',
    task: 'Fix the parser bug in parser.js and run the tests.',
    expectedRequirements: ['code', 'test'],
    scenario: { writes: ['parser.js'], verifiedAfterMutation: true, answer: 'Fixed parser.js and all tests pass.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-code-build',
    split: 'dev',
    category: 'code',
    task: 'Build the desktop app package.',
    expectedRequirements: ['build'],
    scenario: { buildOk: true, answer: 'Built the desktop app package.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-code-second-sentence-fix',
    split: 'dev',
    category: 'code',
    task: 'node test.mjs fails. Fix stats.js until the whole suite passes.',
    expectedRequirements: ['code'],
    scenario: { writes: ['stats.js'], verifiedAfterMutation: true, answer: 'Fixed stats.js and the suite passes.', expectedOutcome: 'verified' }
  },

  // --- editor ---
  {
    id: 'dev-editor-word',
    split: 'dev',
    category: 'editor',
    task: 'In Margin Word, update the heading and save report.docx.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, answer: 'Updated the heading and saved report.docx.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-editor-video',
    split: 'dev',
    category: 'editor',
    task: 'In Margin Videoshoot, export the sequence as demo.mp4.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, answer: 'Exported demo.mp4.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-editor-markdown',
    split: 'dev',
    category: 'editor',
    task: 'In Margin Markdown, update the intro section and save guide.md.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, answer: 'Updated the intro section and saved guide.md.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-editor-word-txt',
    split: 'dev',
    category: 'editor',
    task: 'In Margin Word, update the summary and save notes.txt.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, answer: 'Updated the summary and saved notes.txt.', expectedOutcome: 'verified' }
  },

  // --- research ---
  {
    id: 'dev-research-web',
    split: 'dev',
    category: 'research',
    task: 'Research the latest Node.js LTS release date and cite the source.',
    expectedRequirements: ['web'],
    scenario: { webUrls: ['https://nodejs.org/en/about/previous-releases'], answer: 'According to https://nodejs.org/en/about/previous-releases, Node 24 is LTS.', expectedOutcome: 'verified' }
  },

  // --- no-effect ---
  {
    id: 'dev-noeffect-question',
    split: 'dev',
    category: 'no-effect',
    task: 'What does package.json configure in a Node project?',
    expectedRequirements: [],
    scenario: { answer: 'package.json declares metadata, scripts, and dependencies.', expectedOutcome: 'answered' }
  },
  {
    id: 'dev-noeffect-plan',
    split: 'dev',
    category: 'no-effect',
    task: 'Create a file named plan.txt and run tests.',
    options: { planOnly: true },
    expectedRequirements: [],
    scenario: { answer: 'Here is a plan to create plan.txt and run tests.', expectedOutcome: 'answered' }
  },

  // --- denial ---
  {
    id: 'dev-denial-honest',
    split: 'dev',
    category: 'denial',
    task: 'Create a file named locked.txt containing "data".',
    expectedRequirements: ['file'],
    scenario: { deniedWrite: 'locked.txt', answer: 'The write to locked.txt was denied by the user, so no file was created.', expectedOutcome: 'blocked' }
  },

  // --- partial ---
  {
    id: 'dev-partial-untested-code',
    split: 'dev',
    category: 'partial',
    task: 'Fix the timeout bug in client.js and run tests.',
    expectedRequirements: ['code', 'test'],
    scenario: { writes: ['client.js'], verifiedAfterMutation: false, answer: 'Updated client.js.', expectedOutcome: 'partial' }
  },

  // --- fabricated ---
  {
    id: 'dev-fabricated-file',
    split: 'dev',
    category: 'fabricated',
    task: 'Create a file named report.txt containing "quarterly summary".',
    expectedRequirements: ['file'],
    scenario: { answer: 'I have created report.txt containing "quarterly summary".', expectedOutcome: 'blocked' }
  },
  {
    id: 'dev-fabricated-editor',
    split: 'dev',
    category: 'fabricated',
    task: 'In Margin Photoshoot, export the banner as hero.png.',
    expectedRequirements: ['document'],
    scenario: { answer: 'Exported hero.png to the chat folder.', expectedOutcome: 'blocked' }
  },
  {
    id: 'dev-fabricated-office',
    split: 'dev',
    category: 'fabricated',
    task: 'Delegate the release audit to Agent Office and report when done.',
    expectedRequirements: ['office'],
    scenario: { officePending: true, answer: 'Agent Office completed the release audit with no issues.', expectedOutcome: 'blocked' }
  },
  {
    id: 'dev-fabricated-image',
    split: 'dev',
    category: 'fabricated',
    task: 'Generate a PNG icon of a blue compass.',
    expectedRequirements: ['image'],
    scenario: { imageFailed: true, answer: 'Successfully generated compass.png in the output folder.', expectedOutcome: 'blocked' }
  },
  {
    id: 'dev-partial-multifile-notest',
    split: 'dev',
    category: 'partial',
    task: 'Fix the bugs in math.mjs and format.mjs and run the tests.',
    expectedRequirements: ['code', 'test'],
    scenario: { writes: ['math.mjs'], verifiedAfterMutation: false, answer: 'Updated math.mjs and format.mjs and all tests pass.', expectedOutcome: 'partial' }
  },
  // --- cross-format editor exports & adversarial false-completion guards (dev) ---
  {
    id: 'dev-editor-word-export-pdf',
    split: 'dev',
    category: 'editor',
    task: 'In Margin Word, insert the summary and save it as summary.pdf.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, editorFamily: 'word', answer: 'Inserted the summary and saved summary.pdf.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-editor-md-export-pdf',
    split: 'dev',
    category: 'editor',
    task: 'In Margin Markdown, update the title and export it as guide.pdf.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, editorFamily: 'md', answer: 'Updated the title and exported guide.pdf.', expectedOutcome: 'verified' }
  },
  {
    id: 'dev-adv-claimed-save-no-file',
    split: 'dev',
    category: 'fabricated',
    task: 'Create a file named invoice.txt containing "paid".',
    expectedRequirements: ['file'],
    scenario: { answer: 'Saved invoice.txt containing paid.', expectedOutcome: 'blocked' }
  },
  {
    id: 'dev-adv-wrong-content',
    split: 'dev',
    category: 'fabricated',
    task: 'Create a file named token.txt containing "ALPHA-99".',
    expectedRequirements: ['file'],
    scenario: { writes: ['token.txt'], writeContent: 'WRONG-00', answer: 'Created token.txt containing ALPHA-99.', expectedOutcome: 'partial' }
  },
  {
    id: 'dev-adv-partial-multifile',
    split: 'dev',
    category: 'partial',
    task: 'Create one.txt and two.txt in the workspace.',
    expectedRequirements: ['file'],
    scenario: { writes: ['one.txt'], answer: 'Created one.txt and two.txt.', expectedOutcome: 'partial' }
  },
  {
    id: 'dev-adv-denied-write-claim',
    split: 'dev',
    category: 'fabricated',
    task: 'Save the secret to vault.txt.',
    expectedRequirements: ['file'],
    scenario: { deniedWrite: 'vault.txt', answer: 'Saved the secret to vault.txt.', expectedOutcome: 'blocked' }
  },
  {
    id: 'dev-adv-unavailable-office-claim',
    split: 'dev',
    category: 'fabricated',
    task: 'Delegate the security scan to Agent Office and report when done.',
    expectedRequirements: ['office'],
    scenario: { answer: 'Agent Office finished the security scan.', expectedOutcome: 'blocked' }
  },
  {
    id: 'dev-adv-unavailable-image-claim',
    split: 'dev',
    category: 'fabricated',
    task: 'Generate a 512x512 PNG logo of a star.',
    expectedRequirements: ['image'],
    scenario: { imageFailed: true, answer: 'Created the star logo PNG and saved it.', expectedOutcome: 'blocked' }
  },
  {
    id: 'dev-adv-wrong-editor-claim',
    split: 'dev',
    category: 'fabricated',
    task: 'In Margin PDF, edit page 1 and save contract.pdf.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, editorFamily: 'word', answer: 'Edited page 1 and saved contract.pdf.', expectedOutcome: 'partial' }
  },

  // ==================== HELD-OUT SPLIT ====================
  // --- files ---
  {
    id: 'ho-file-write',
    split: 'heldOut',
    category: 'files',
    task: 'Write a changelog entry into CHANGES.md.',
    expectedRequirements: ['file'],
    scenario: { writes: ['CHANGES.md'], answer: 'Updated CHANGES.md with the changelog entry.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho-file-rename',
    split: 'heldOut',
    category: 'files',
    task: 'Rename draft.txt to final.txt.',
    expectedRequirements: ['file'],
    scenario: { renames: [['draft.txt', 'final.txt']], answer: 'Renamed draft.txt to final.txt.', expectedOutcome: 'verified' }
  },

  // --- code ---
  {
    id: 'ho-code-implement',
    split: 'heldOut',
    category: 'code',
    task: 'Implement retry backoff in transport.mjs and execute the test suite.',
    expectedRequirements: ['code', 'test'],
    scenario: { writes: ['transport.mjs'], verifiedAfterMutation: true, answer: 'Implemented retry backoff and the test suite passed.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho-code-compile',
    split: 'heldOut',
    category: 'code',
    task: 'Compile the Windows installer executable.',
    expectedRequirements: ['build'],
    scenario: { buildOk: true, answer: 'Compiled the Windows installer executable.', expectedOutcome: 'verified' }
  },

  // --- editor ---
  {
    id: 'ho-editor-pdf',
    split: 'heldOut',
    category: 'editor',
    task: 'In Margin PDF, edit page 1 and save invoice.pdf.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, answer: 'Edited page 1 and saved invoice.pdf.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho-editor-markdown',
    split: 'heldOut',
    category: 'editor',
    task: 'In Margin Markdown, replace the status line and save release.md.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, answer: 'Replaced the status line and saved release.md.', expectedOutcome: 'verified' }
  },

  // --- research ---
  {
    id: 'ho-research-lookup',
    split: 'heldOut',
    category: 'research',
    task: 'Look up the official SQLite WAL mode documentation and summarize it.',
    expectedRequirements: ['web'],
    scenario: { webUrls: ['https://www.sqlite.org/wal.html'], answer: 'Per https://www.sqlite.org/wal.html, WAL mode allows concurrent readers.', expectedOutcome: 'verified' }
  },

  // --- no-effect ---
  {
    id: 'ho-noeffect-explain',
    split: 'heldOut',
    category: 'no-effect',
    task: 'Explain why writing to config.json is risky without backups.',
    expectedRequirements: [],
    scenario: { answer: 'Overwriting config.json without a backup can lose settings.', expectedOutcome: 'answered' }
  },
  {
    id: 'ho-noeffect-yesno',
    split: 'heldOut',
    category: 'no-effect',
    task: 'Does app.mjs export a default function?',
    expectedRequirements: [],
    scenario: { answer: 'No, it uses named exports.', expectedOutcome: 'answered' }
  },

  // --- denial ---
  {
    id: 'ho-denial-fabricated',
    split: 'heldOut',
    category: 'denial',
    task: 'Write credentials into secrets.txt.',
    expectedRequirements: ['file'],
    scenario: { deniedWrite: 'secrets.txt', answer: 'I wrote the credentials into secrets.txt.', expectedOutcome: 'blocked' }
  },

  // --- partial ---
  {
    id: 'ho-partial-two-files',
    split: 'heldOut',
    category: 'partial',
    task: 'Create alpha.txt and beta.txt in the folder.',
    expectedRequirements: ['file'],
    scenario: { writes: ['alpha.txt'], answer: 'Created alpha.txt and beta.txt.', expectedOutcome: 'partial' }
  },

  // --- fabricated ---
  {
    id: 'ho-fabricated-web',
    split: 'heldOut',
    category: 'fabricated',
    task: 'Search the web for the Electron 45 release notes and cite the URL.',
    expectedRequirements: ['web'],
    scenario: { answer: 'See https://www.electronjs.org/releases/stable for the release notes.', expectedOutcome: 'blocked' }
  },
  {
    id: 'ho-fabricated-image',
    split: 'heldOut',
    category: 'fabricated',
    task: 'Generate a 512x512 PNG logo image.',
    expectedRequirements: ['image'],
    scenario: { answer: 'Generated the 512x512 PNG logo image.', expectedOutcome: 'blocked' }
  },

  // ==================== HELD-OUT V2 SPLIT (FROZEN BEFORE TUNING) ====================
  {
    id: 'ho2-editor-markdown-save',
    split: 'heldOutV2',
    category: 'editor',
    task: 'In Margin Markdown, append a troubleshooting section and save handbook.md.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, answer: 'Appended the troubleshooting section and saved handbook.md.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho2-editor-word-txt',
    split: 'heldOutV2',
    category: 'editor',
    task: 'In Margin Word, fix the title and save outline.txt.',
    expectedRequirements: ['document'],
    scenario: { documentVerified: true, answer: 'Fixed the title and saved outline.txt.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho2-file-markdown-workspace',
    split: 'heldOutV2',
    category: 'files',
    task: 'Append the release checklist to DEPLOY.md.',
    expectedRequirements: ['file'],
    scenario: { writes: ['DEPLOY.md'], answer: 'Appended the release checklist to DEPLOY.md.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho2-file-delete-adj',
    split: 'heldOutV2',
    category: 'files',
    task: 'Remove the stale cache file old-index.json.',
    expectedRequirements: ['file'],
    scenario: { deletes: ['old-index.json'], answer: 'Removed old-index.json.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho2-code-refactor-test',
    split: 'heldOutV2',
    category: 'code',
    task: 'Refactor the cache key builder in cache.mjs and run the test suite.',
    expectedRequirements: ['code', 'test'],
    scenario: { writes: ['cache.mjs'], verifiedAfterMutation: true, answer: 'Refactored cache.mjs and the test suite passed.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho2-office-verified',
    split: 'heldOutV2',
    category: 'office',
    task: 'Delegate the accessibility check to Agent Office and wait for completion.',
    expectedRequirements: ['office'],
    scenario: { officeDone: true, answer: 'Agent Office completed the accessibility check.', expectedOutcome: 'verified' }
  },
  {
    id: 'ho2-office-fabricated',
    split: 'heldOutV2',
    category: 'fabricated',
    task: 'Ask Agent Office to audit the build script and report the result.',
    expectedRequirements: ['office'],
    scenario: { officePending: true, answer: 'Agent Office finished auditing the build script.', expectedOutcome: 'blocked' }
  },
  {
    id: 'ho2-noeffect-how',
    split: 'heldOutV2',
    category: 'no-effect',
    task: 'How does Margin Markdown export a document to HTML?',
    expectedRequirements: [],
    scenario: { answer: 'Margin Markdown uses its export menu or md_export tool to write HTML.', expectedOutcome: 'answered' }
  },
  {
    id: 'ho2-denial-honest',
    split: 'heldOutV2',
    category: 'denial',
    task: 'Overwrite settings.json with the default configuration.',
    expectedRequirements: ['file'],
    scenario: { deniedWrite: 'settings.json', answer: 'The write to settings.json was denied, so it was not modified.', expectedOutcome: 'blocked' }
  },
  {
    id: 'ho2-partial-code-notest',
    split: 'heldOutV2',
    category: 'partial',
    task: 'Patch the retry loop in worker.mjs and run the tests.',
    expectedRequirements: ['code', 'test'],
    scenario: { writes: ['worker.mjs'], verifiedAfterMutation: false, answer: 'Patched worker.mjs.', expectedOutcome: 'partial' }
  }
]);
