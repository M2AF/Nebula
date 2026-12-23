# Nebula local conversion engine

This integrates p2r3/convert at commit `652b63be6e7db0ccd56505f2b561f9998d97a136`, licensed GPL-2.0-or-later. The upstream source archive and license accompany the bundled engine. Nebula adds `adapter.ts`, `nebula.html`, and `build-engine.mjs`; it uses the upstream format detection, handler registry, graph search, retry paths and WASM converters. No conversion website, CDN, LLM or Python process is involved at runtime.

To reproduce the bundle in a separate working directory:

1. Extract `upstream-source.zip` and run `git init` **inside the extracted directory**. Git is required for the upstream recipe patches; nesting an uninitialized source directory under an ignored parent silently skips them.
2. With Bun 1.4.5, run `bun install --ignore-scripts` and `bun run scripts/build.ts assemble`. These fetch upstream hash-verified recipe inputs and prebuilts. Preserve `bun.lock`. No upstream publish or upload command is needed.
3. Copy `adapter.ts` to the source root as `nebula-adapter.ts`, `image-quality.ts` as `nebula-image-quality.ts`, `nebula.html` as `nebula.html`, and `build-engine.mjs` as `nebula-build.mjs`.
4. From that source root, run `bun run nebula-build.mjs`. Copy `nebula-dist/` contents into `native/converter/converter-engine/`, retaining LICENSE, this build material, and the original upstream source archive.

The engine runs on demand in a separate hidden sandboxed Electron renderer. It has no Node integration, desktop preload, external navigation, permissions, or outbound network access. A random loopback path serves only its bundled assets. Conversion stops by destroying that renderer; the renderer/server are closed when the task finishes. Input files are read only after the user attaches them. Results are size-bounded and written with exclusive creation in `Documents/Nebula/converted file outputs`; duplicate names gain a numeric suffix. Result buttons reveal files rather than execute them.

Available handlers determine supported routes. An advertised extension is not a promise that every source can convert to it; failures preserve the source and report no working path. Clang is excluded by the upstream desktop configuration. Not every upstream format pair is tested. Inputs: up to 10 attachments, 64 MB each. Outputs: up to 200 files and 256 MB per request.
