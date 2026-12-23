# Blender Studio: source and licence inventory (engine side)

Written for the C4 release review. These are facts from this repository and the installed Blender 5.0.1. This is not legal advice.

## Code in this add-on

All files below were written for Nebula. None is copied from Blender or any other project. Nebula is licensed under AGPL-3.0-or-later; the Python bridge has its own licence below.

| path | runs in | depends on |
| --- | --- | --- |
| `python/bootstrap.py`, `bridge.py`, `nb_common.py`, `ops_core.py`, `ops_domains.py` | inside Blender (`--python`), importing `bpy`, `bmesh`, `mathutils` | Python standard library; NumPy (bundled with Blender) for image tiling |
| `service/*.mjs` | separate Node process; talks to Blender only over an authenticated loopback socket | Node ≥ 20 built-ins only; no npm packages |
| `skills/blender-studio/SKILL.md` | agent instructions | none |
| `tests/*.mjs` | development only; must not be packaged | `service-check`/`domain-check` import `@modelcontextprotocol/sdk` from the main checkout's `node_modules` |

## Blender runtime (not included in the add-on)

The add-on ships no Blender binaries. The user's installed Blender is used, or the host's optional portable download (`blender-5.0.1-windows-x64.zip`, see `blender-portable.mjs`).

The installed 5.0.1 carries these licence files:
- **`copyright.txt`:** Blender is distributed under the GNU GPL version 2 "or (at your option) any later version". It uses libraries under licences compatible with GPL 3 or later.
- **`license/license.md` and `license/licenses.json`:** the per-library inventory. For example, NumPy 1.26.4 is listed under BSD-3-Clause.
- **`license/spdx/`:** the licence texts.

A redistributed portable runtime must keep these files with the binaries, together with the source offer the GPL requires. The official zip already contains the files. Linking to blender.org's source release is the host's release decision.

## Python bridge licence

The Python bridge files execute inside Blender and call its Python API. Blender's own files listed above do not address the licence of such scripts. The Node service and the scenes and renders users produce are separate from that question.

The [Blender Foundation FAQ](https://www.blender.org/support/faq/) says that published scripts using the Blender Python API must be GPL-licensed. The Nebula Blender bridge source in `python/` is available under GPL-2.0-or-later. It includes the licence notice and the full licence text. This grant applies to the Python bridge source. The portable runtime is downloaded directly from the Blender Foundation using the pinned archive checksum.
