# Third-party notices

Nebula is licensed under AGPL-3.0-or-later (see [LICENSE](LICENSE)). It includes or uses the components below, which keep their own licences. The full texts are in the places named.

## Bundled engines and data

| Component | Licence | Where |
| --- | --- | --- |
| [p2r3/convert](https://github.com/p2r3/convert), the file converter, with the converters it bundles (including Pandoc, FFmpeg, ImageMagick, 7-Zip, MuPDF, Typst and eSpeak NG) | GPL-2.0-or-later; the bundled converters under their own licences | `native/converter/converter-engine`: `LICENSE`, the upstream source in `upstream-source.zip`, and Nebula's changes and build steps in `source-build` |
| SpriteLift | GPL-3.0 | `native/spritelift`, with its complete source |
| [MuPDF](https://mupdf.com) | AGPL-3.0-or-later | `node_modules/mupdf`; source at <https://github.com/ArtifexSoftware/mupdf.js> |
| [foliate-js](https://github.com/johnfactotum/foliate-js) | MIT | `native/margin-ebooks/foliate` |
| [Everything SDK](https://www.voidtools.com) | MIT | `native/desktop-audio/vendor` |
| Tesseract English data (tessdata_fast) | Apache-2.0 | `native/pdf-ocr` |
| [FilmCraft](https://github.com/storytold/filmcraft) and WordCraft, in the Margin Videoshoot and Margin Word add-ons | MIT or Apache-2.0 | fetched when an add-on is built, with their `licenses` folders |
| Blender Studio's Python bridge | GPL-2.0-or-later | `apps/blender/python/COPYING` |
| Wallet site list and trust rules, from [Magic Money Wallet](https://github.com/M2AF/Magic-Money-Wallet) | as in that project | `app-hub-hosts.mjs`, `wallet-dapp-trust.mjs` |

## Runtime

Nebula runs on [Electron](https://www.electronjs.org) (MIT), which includes Chromium, Node.js and FFmpeg. The app folder has Electron's `LICENSE` and `LICENSES.chromium.html`.

The npm packages listed in `package.json` ship with their own licence files in `node_modules`. Most are MIT, ISC, BSD or Apache-2.0. `node-forge` is used under its BSD-3-Clause option.

## Downloaded at your request

Ollama, ComfyUI, Blender, background-removal and speech runtimes, and all AI models are not part of Nebula. They are downloaded from their publishers when you choose to install them, under their own licences and terms.
