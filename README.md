<p align="center"><img src="nebula-wordmark.png" alt="Nebula" width="420"></p>

Nebula is a Windows desktop workspace for AI models that run on your own PC. It chats, writes code, browses the web, edits files, makes images and works with documents, using open models such as Gemma and Qwen through [Ollama](https://ollama.com). There is no account and no subscription.

## Install

1. Download **Nebula-Setup-x.y.z.exe** from the [latest release](https://github.com/M2AF/Nebula/releases/latest) and run it. It needs 64-bit Windows 10 or 11.
2. Nebula opens **Settings → Backend**. It finds Ollama or installs it for you, and marks which models fit your graphics card.
3. Pick a **Smart** and a **Fast** model and start a chat.

The installer is not code-signed yet, so Windows SmartScreen may ask you to confirm. Each release lists the installer's SHA-256 checksum.

**Updates** arrive inside the app: a card appears when a new version is out, one click downloads it, and a second restarts Nebula with your chats and settings kept. Turn the automatic check off in **Settings → Updates**.

## What it does

- **Works in a folder you choose.** Reads, searches and edits files and runs commands. Changes and commands ask first.
- **Browses the web** in a built-in browser you can watch and take over.
- **Sees and makes images**, and 3D models, with a local [ComfyUI](https://www.comfy.org) (optional).
- **Listens and speaks** with local speech models.
- **Remembers** notes and lessons across chats, on your PC only.
- **Connects to your tools** through MCP servers.
- **Follows you to your phone** over your own Tailscale network, with the Nebula Android app.
- **Grows with add-ons:** Margin editors for Markdown, PDF, photos, video, Word documents and e-books, Agent Office, and Blender Studio. Install them from **Settings → Add-ons**.

The [guide](docs/GUIDE.md) explains each part.

## Privacy

Models run on your PC, and chats, files and memory stay there. Nebula uses the network when you or a task browse the web, when you install a model, program or add-on, when a connector you added needs it, and to check GitHub for updates. It has no telemetry.

## Build from source

You need Node.js 22 or newer on Windows.

```powershell
npm ci
npm run desktop
```

`npm test` runs the tests. `npm run package:windows` builds the app and its installer into `dist/`. To build add-ons with the SDK, see [docs/NEBULA-APPS.md](docs/NEBULA-APPS.md).

## Licence

Copyright © 2026 M2AF. Nebula is free software under the [GNU Affero General Public License, version 3 or later](LICENSE). The app SDK in `sdk/nebula-app-sdk` is under the MIT licence. Bundled components keep their own licences, listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Gemma, Qwen, Ollama, ComfyUI, Blender and other names belong to their owners. Nebula is not affiliated with them.

## Terms of Service

By viewing, downloading, testing, or using this software or repository, you agree to the [Reciprocal Terms of Service and Content License Agreement](TERMS_OF_SERVICE.md).
