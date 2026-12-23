# Nebula apps

Agent Office, Margin Markdown, Margin PDF, Margin Photoshoot, [Margin Videoshoot](MARGIN-VIDEO.md) and [Margin Word](MARGIN-WORD.md) are optional signed `.nbaddon` downloads in **Settings → Add-ons**. The default Windows application and installer exclude Office's server/page/Three.js resources, the Markdown editor payload, the PDF engine/OCR/signing dependencies, and the Photoshoot editor. A shared Margin brand mark and small host integration modules remain in core.

## Install, update and remove

Choose **Download & install** on an app card, or **Download update** for an installed app. **Check for downloads** shows the newest stable release version and size. The catalog reads public GitHub releases from [M2AF/nebula-addons](https://github.com/M2AF/nebula-addons/releases). It ignores draft/prerelease releases and accepts only matching app asset names and URLs in that repository. Download errors leave the active installation intact.

**Install app file…** accepts an offline signed package. Standard `<app-id>-<version>.nbaddon` files dropped in the existing per-user **Add-ons** folder are also checked. Agent Wallet keeps its original v1 format, install controls, connector, and wallet-data safeguards.

App changes take effect after closing and reopening Nebula. Installs and updates are verified and staged without changing the active runtime; removal is queued until startup. Document files, Markdown local-storage drafts, PDF recovery snapshots and Office's external user data are retained. An editor is hidden when its add-on is absent; PDF actions explain how to install it. Previously bundled editor recovery data is available again after installing the corresponding add-on. Paired phones use the PC's PDF installation; no new APK is needed.

Explicitly configured external Office checkouts remain supported. Otherwise the signed installed Office app is preferred over automatically discovered development checkouts. Source development retains built-in editor access for existing checks; `NEBULA_APPS_ONLY=1` exercises the shipping optional-app behavior. Packaged builds never use that development fallback.

## Package and trust contract

Multi-file apps use `nebulaAddon: 2`, a gzip-compressed JSON map of relative paths to base64 file contents, and the existing canonical Ed25519 release signature contract. The publisher key is the same pinned public key used by Agent Wallet. Verification checks app identity, version, bundle name, signature, byte count and SHA-256 before decompression/extraction. Limits bound the download, compressed/decompressed sizes, decoded file bytes and file count. Extraction rejects traversal, absolute/Windows device paths, case aliases, file/directory conflicts and symlink source files. Startup re-verifies the signed package and every extracted file before loading code. The installer never downloads a signing key.

Each app has `userData/addons/<id>/app/`. `pending.nbaddon` queues an install and `remove-on-restart` queues a removal. Recovery storage remains outside these code directories. Failed installs preserve the previous app. A failed pending update remains queued and is reported in startup notes; it does not permit unverified execution.

## Developer SDK

The [Nebula App SDK](../sdk/nebula-app-sdk/README.md) adds developer-owned signed apps through the same v2 envelope. SDK apps carry a validated `nebula.app.json`, a unique app id and an embedded public key. First-party native apps still require the pinned owner key; a third-party key cannot replace them. Manual SDK installs show a native publisher/key/permissions review before trust is recorded per app. New permissions, tools and keys need another review. Trusted unchanged updates can use the drop folder.

SDK apps run in isolated `nebula-app://<id>` frames with only signed assets. They have optional per-app storage, explicitly listed HTTPS network origins, tool-free local model calls, and agent-tool handlers. They receive no Node.js, arbitrary filesystem bridge, workspace data, chat history or Nebula secrets. Storage lives in `userData/app-data/<id>` and survives removal. The toolbar's Apps launcher and Settings app cards open installed SDK apps. Agent tools use normal approvals, validate JSON Schema arguments, open the app visibly and are excluded in Plan only mode.

Build the standalone SDK tarball with `npm run package:sdk`; output is under `output/sdk/`. The CLI supplies app/agent templates, browser preview, validation, developer key generation, package signing and verification. Runtime API version is 1; npm package version is 0.1.0. SDK tests: `nebula-sdk.test.mjs` and `sdk/nebula-app-sdk/test/sdk.test.mjs`; source/packaged runtime check: `nebula-sdk-check.mjs`. No npm-registry publication is needed to install the tarball.

## Release

Use the owner's existing private key outside the repository. Never put it in the release directory or repository:

```powershell
npm run package:addons -- --key C:/PRIVATE/agent-wallet-signing.key.pem --version 1.0.0
```

The signer refuses a key that differs from Nebula's pinned publisher key. It writes the signed `.nbaddon` files and release JSON records under `output/addons/`, outside `dist/`. Optional `--app agent-office|margin-markdown|margin-pdf|margin-photoshoot|margin-video|margin-word` builds one app. Margin Videoshoot needs `npm run build:margin-video` first, and Margin Word `npm run build:margin-word` (`craft-build.mjs`: pinned sources compiled with Nebula's branding). `AGENT_OFFICE_DIR` selects the Office checkout, otherwise the existing Documents checkout is used. PDF packages include their complete installed dependency closure and dependency licenses. Office includes its runtime resources and Three.js license. Upload the signed files to a stable release in `M2AF/nebula-addons`; publishing its release makes the packages discoverable without a Nebula update.

Build the smaller app and installer through the existing `npm run package:windows` command and canonical `dist/chat-workspace/` and `dist/installer/` targets. No add-ons are preinstalled in that build.

## Verification

- `npm test` includes signature, tamper/path checks, staged update/removal, recovery retention, GitHub asset selection and download identity tests.
- `node nebula-apps-check.mjs` runs the isolated source UI lifecycle against real signed packages in `output/addons/`.
- Set `NEBULA_PC_EXECUTABLE` to the canonical packaged executable and run the same check for shipping behavior. It never uses the user's real profile.

Evidence and build logs are under `output/addons/`. Local package generation and GitHub publishing are separate operations.

## Blender Studio

Blender Studio uses the official SDK 2 native adapter. In a compatible Nebula desktop build, go to **Settings → Add-ons → Blender Studio**, choose **Download & install**, review the permissions, and reopen Nebula. Studio can connect to an installed Blender or download the checksum-verified Blender 5.0.1 portable build for Windows x64. Blender downloads separately from the default Nebula installation.

Use **Inspect** for read access or **Edit scene** to allow approved agent changes. **Full Python** requires an explicit grant and approval for every call. Studio’s CPU preview and Cycles GPU still are separate controls. Project files are scoped to the folder you grant.

To build the first-party `.nbaddon`, use your existing owner signing key with `npm run package:addons -- --app nebula-blender --key <path> --version 0.1.0`. The version must match `apps/blender/nebula.app.json`. Publish the signed package and the GPL-2.0-or-later Python bridge source on the [Blender Studio release](https://github.com/M2AF/nebula-addons/releases/tag/blender-v0.1.0).
