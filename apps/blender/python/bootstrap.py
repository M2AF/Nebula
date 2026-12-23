# SPDX-License-Identifier: GPL-2.0-or-later
"""Startup script passed to Blender with --python. Chooses the dispatch path by mode.

Background (`--background`): runs the blocking bridge loop, then exits Blender.
GUI: registers the persistent timer pump and returns so Blender's event loop runs.
The bridge is loaded from this directory; nothing is installed into the Blender profile.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bpy  # noqa: E402
import bridge  # noqa: E402

if bpy.app.background:
    try:
        bridge.run_background()
    finally:
        sys.stdout.flush()
        # Leave without the interactive prompt; the host owns this process.
        os._exit(0)
else:
    bridge.start_gui()
