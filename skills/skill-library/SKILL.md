---
name: skill-library
description: Route tasks to the smallest useful set of available skills before choosing tools. Use at task start, when intent changes, or when skills overlap or a needed capability is unclear; includes a categorized skill inventory and selection boundaries for Nebula, Claude, and Codex.
---

# Skill library

Before choosing task skills or tools:
1. Identify the requested outcome and action: explain, inspect, create, edit, debug, review, or execute. Honor explicit skill/product choices. A subject word alone is not a trigger.
2. Match against the current host's available skill names and descriptions. If the match is unclear, consult only the relevant category in [references/catalog.md](references/catalog.md). The inventory is a discovery aid, not proof that a skill or tool is available here. Current metadata and the selected SKILL.md take precedence.
3. Choose one primary workflow and add a specialist only when it changes a decision. Simple conversation, arithmetic, or a straightforward answer may need no task skill. Do not load the whole library, repeat overlapping workflows, or route back into this skill recursively.
4. Read the chosen SKILL.md before acting. In Nebula use skill_load with the exact available name; read companion references with skill_read_file. In Claude/Codex use the host skill loader or read the resolved SKILL.md. Instructions already supplied in full need no second load.
5. Match the next operation to actual tool schemas. Prefer a suitable connected service/API or project runner; use browser/computer control when needed. A skill is guidance, not a tool, access grant, or authorization to delegate, trade, publish, delete, or send messages. Discover missing tools through the host's discovery facility if available; never invent names or arguments.
6. If a skill is missing, use a verified available equivalent or direct tools and explain a material limitation. Install only within an authorized installation task. Reconsider selection when evidence changes the task or reveals a different runtime.

## Resolve common overlaps
- Feature -> coding-feature-implementation; defect -> coding-bug-diagnosis (or debug); requested review -> coding-code-review; behavior-preserving restructuring -> coding-safe-refactoring. Use fullstack-iteration as an umbrella when useful, without repeating the same workflow. Add language/runtime guidance only where needed. Major design tradeoffs -> architecture-review.
- UI implementation -> coding-frontend; visual refinement -> visual-iteration; rendered interaction checks -> playwright-testing. Three.js rendering -> coding-threejs-fundamentals; measured performance -> coding-threejs-performance; game systems -> threejs-gameplay or coding-threejs-gameplay; engine setup, characters, and levels have their own specialists.
- New/edit raster art -> imagegen; Nebula prompt shaping -> image-prompting; transparent output -> image-transparency if available. Source image/video inspection -> photo-analysis/video-analysis. NFT layer composition -> nft-layer-art-skill; fitting a new trait -> nft-trait-fitting. ChatGPT Pets require their dedicated skills; ordinary sprites use sprite-sheet-workflow. Image-processing code alone does not trigger art generation.
- Wallet features -> the chain's wallet-core/architecture skill; signing/key handling -> that chain's signing-security skill; a requested broad security audit -> wallet-security-auditor. Cardano builders, contracts, DEX swaps, and cross-chain settlement have separate skills. Charts/data -> onchain-market-data/onchain-crypto-charts; research, risk screening, trade planning, and authorized execution are separate stages.
- Cloudflare product choice -> cloudflare; known Workers/Agents/Durable Objects/Turnstile task -> its specialist. Sandbox -> sandbox-sdk first to identify installed generation; use the matching implementation/migration skill. Names containing next/stable do not establish current versions.
- Skill authoring -> skill-creator; installation -> skill-installer; shared-agent coordination -> agent-handoff; agent-office only for authorized office/delegation work. Do not infer delegation from complexity.
- Requested Canva, Sites, Supabase, Pages, document, spreadsheet, presentation, or PDF work -> the host's matching product/artifact skill. Read the provider's entry guide where required. A selected document or a mention of a service alone does not authorize edits. OpenAI product/app questions -> openai-docs, following its current scope.

## Inventory upkeep
Read relevant current descriptions rather than memorizing this snapshot. The catalog records runtime-specific variants, including capabilities available only in Nebula or a plugin. To regenerate it after skill changes, use [scripts/build_catalog.py](scripts/build_catalog.py) with explicit labeled discovery roots; see its --help. Keep this router short. Catalog refresh does not install skills or prove model routing quality.
