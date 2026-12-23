# SPDX-License-Identifier: GPL-2.0-or-later
"""Nebula Blender bridge: the Blender side of the service <-> Blender protocol (protocol 1).

Runs inside Blender. The Node service listens on 127.0.0.1 and starts Blender with
NEBULA_BRIDGE_PORT / NEBULA_BRIDGE_TOKEN / NEBULA_BRIDGE_SESSION / NEBULA_BRIDGE_ROOTS
(JSON list of granted directories; NEBULA_BRIDGE_ROOT is accepted for one root) and an
optional NEBULA_BRIDGE_EPOCH (first scene epoch for this process). This module connects
out, authenticates, and executes structured operations on Blender's main thread only:

* background mode: a blocking loop owned by the startup script (no event loop, so
  bpy.app.timers never fire there);
* GUI mode: a persistent bpy.app.timers callback that drains the socket with a
  bounded time budget per tick, so the UI stays responsive.

Wire format: 4-byte big-endian length + UTF-8 JSON object, at most MAX_FRAME bytes.
No Python thread ever calls bpy. See ENGINE-FINDINGS.md for the measured behavior.
"""

import hmac
import json
import os
import socket
import struct
import sys
import time
import traceback

import bpy
from bpy.app.handlers import persistent

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ops_core  # noqa: E402
import ops_domains  # noqa: E402
from nb_common import BridgeError, drawable, view3d_override  # noqa: E402

PROTOCOL = 1
MAX_FRAME = 4 * 1024 * 1024
RECEIPT_LIMIT = 512

# operation -> (function, mutates scene)
OPERATIONS = {
    "ping": (ops_core.op_ping, False),
    "capabilities": (ops_core.op_capabilities, False),
    "scene.inspect": (ops_core.op_scene_inspect, False),
    "object.info": (ops_core.op_object_info, False),
    "graph.info": (ops_domains.op_graph_info, False),
    "objects": (ops_core.op_objects, True),
    "mesh": (ops_domains.op_mesh, True),
    "materials": (ops_domains.op_materials, True),
    "nodes": (ops_domains.op_nodes, True),
    "animation": (ops_domains.op_animation, True),
    "rig": (ops_domains.op_rig, True),
    "scene.settings": (ops_domains.op_scene_settings, True),
    "cameras_lights": (ops_domains.op_cameras_lights, True),
    "sculpt": (ops_domains.op_sculpt, True),
    "context.mode_set": (ops_core.op_context_mode_set, True),
    "file.save_copy": (ops_core.op_file_save_copy, False),
    "file.open": (ops_core.op_file_open, True),
    "file.new": (ops_core.op_file_new, True),
    "file.export": (ops_core.op_file_export, False),
    "file.import": (ops_core.op_file_import, True),
    "render.still": (ops_core.op_render_still, False),
    "render.contact_sheet": (ops_core.op_render_contact_sheet, False),
    "viewport.capture": (ops_core.op_viewport_capture, False),
    "image.tile": (ops_core.op_image_tile, False),
    "python": (ops_core.op_python, True),
    "probe.operator": (ops_core.op_probe_operator, False),
    "test.external_edit": (ops_core.op_test_external_edit, False),
    "test.hang": (ops_core.op_test_hang, False),
    "shutdown": (None, False),
}
# Writes outside the scene still require the caller to have seen the current state.
REVISION_CHECKED = {op for op, (_, mut) in OPERATIONS.items() if mut} | {"file.save_copy", "file.export"}
ALWAYS_BUMP = {"python"}  # arbitrary code may have changed the scene even when it raised


def _env(name):
    value = os.environ.get(name, "")
    if not value:
        raise SystemExit(f"nebula bridge: missing {name}")
    return value


def encode(obj):
    data = json.dumps(obj, separators=(",", ":"), default=str).encode("utf-8")
    if len(data) > MAX_FRAME:
        data = json.dumps({"requestId": obj.get("requestId"), "ok": False, "sceneEpoch": obj.get("sceneEpoch"),
                           "revision": obj.get("revision"),
                           "error": {"code": "FRAME_TOO_LARGE", "message": "Response exceeds the 4 MiB frame limit; request less."}}).encode()
    return struct.pack(">I", len(data)) + data


class FrameReader:
    def __init__(self):
        self.buf = b""

    def feed(self, data):
        self.buf += data
        frames = []
        while len(self.buf) >= 4:
            (size,) = struct.unpack(">I", self.buf[:4])
            if size > MAX_FRAME:
                raise BridgeError("FRAME_TOO_LARGE", "Incoming frame exceeds the limit.")
            if len(self.buf) < 4 + size:
                break
            frames.append(json.loads(self.buf[4:4 + size].decode("utf-8")))
            self.buf = self.buf[4 + size:]
        return frames


class Bridge:
    def __init__(self, mode, session_id, token, roots, epoch=1):
        self.mode = mode
        self.session_id = session_id
        self.token = token
        self.roots = [os.path.realpath(r) for r in roots]
        self.epoch = epoch
        self.revision = 0
        self.external_edits = 0
        self.in_request = False
        self._epoch_changed = False
        self.receipts = {}
        self.receipt_order = []
        self.running = True

    # ---- every file the bridge writes or opens stays under a granted root
    def path(self, value, must_exist=False, suffix=None):
        if not isinstance(value, str) or not value or len(value) > 1024:
            raise BridgeError("BAD_ARGS", "A file path is required.")
        full = os.path.realpath(value if os.path.isabs(value) else os.path.join(self.roots[0], value))
        inside = False
        for root in self.roots:
            try:
                inside = inside or os.path.commonpath([full, root]) == root
            except ValueError:
                pass
        if not inside:
            raise BridgeError("PATH_DENIED", "Path is outside the granted folders.")
        if suffix and not full.lower().endswith(suffix):
            raise BridgeError("BAD_ARGS", f"Path must end with {suffix}.")
        if must_exist and not os.path.isfile(full):
            raise BridgeError("NOT_FOUND", "File does not exist.")
        return full

    def new_epoch(self):
        self.epoch += 1
        self.revision = 0
        self._epoch_changed = True

    def hello(self):
        return {"type": "hello", "protocol": PROTOCOL, "token": self.token, "sessionId": self.session_id,
                "mode": self.mode, "pid": os.getpid(), "engineVersion": bpy.app.version_string,
                "sceneEpoch": self.epoch, "capabilities": self.capabilities()}

    def capabilities(self):
        devices = []
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            for kind in ("CUDA", "OPTIX", "HIP", "ONEAPI", "METAL"):
                try:
                    prefs.compute_device_type = kind
                    prefs.get_devices()
                    found = [d.name for d in prefs.devices if d.type == kind]
                    if found:
                        devices.append({"type": kind, "devices": found})
                except TypeError:
                    continue
            prefs.compute_device_type = "NONE"
        except Exception as exc:
            devices.append({"error": str(exc)})
        return {
            "mode": self.mode, "background": bool(bpy.app.background),
            "engines": ["BLENDER_WORKBENCH", "BLENDER_EEVEE", "CYCLES"], "cyclesGpuDevices": devices,
            "exporters": {"glb": hasattr(bpy.ops.export_scene, "gltf"), "gltf": hasattr(bpy.ops.export_scene, "gltf"),
                          "fbx": hasattr(bpy.ops.export_scene, "fbx"), "obj": hasattr(bpy.ops.wm, "obj_export"),
                          "stl": hasattr(bpy.ops.wm, "stl_export"), "usd": hasattr(bpy.ops.wm, "usd_export")},
            # Background sessions still load screen *data* (a VIEW_3D area exists) but nothing is drawn.
            "screenLayout": view3d_override() is not None, "drawable": drawable(),
            "contextOperations": {"viewport.capture": drawable(), "sculpt": drawable()},
            "operations": sorted(op for op in OPERATIONS if not op.startswith(("test.", "probe."))),
        }

    def handle(self, req):
        rid = req.get("requestId")
        if not isinstance(rid, str) or not rid or len(rid) > 128:
            return self._error(None, "BAD_REQUEST", "requestId is required.")
        if rid in self.receipts:
            dup = dict(self.receipts[rid])
            dup["duplicate"] = True
            return dup
        if req.get("sessionId") != self.session_id:
            return self._error(rid, "WRONG_SESSION", "Request belongs to another session.")
        op = req.get("operation")
        entry = OPERATIONS.get(op)
        if entry is None:
            return self._error(rid, "UNKNOWN_OPERATION", f"Unsupported operation {op!r}.")
        fn, mutates = entry
        args = req.get("args") or {}
        if not isinstance(args, dict):
            return self._error(rid, "BAD_ARGS", "args must be an object.")
        if op in REVISION_CHECKED:
            if req.get("sceneEpoch") != self.epoch:
                return self._error(rid, "STALE_EPOCH", "The scene was reloaded. Inspect it again.")
            if req.get("expectedRevision") != self.revision:
                return self._error(rid, "STALE_REVISION", "The scene changed since it was inspected. Inspect it again.",
                                   externalEdits=self.external_edits)
        if op == "shutdown":
            self.running = False
            return self._ok(rid, {"stopping": True}, 0)
        started = time.perf_counter()
        self.in_request = True
        self._epoch_changed = False
        try:
            try:
                result = fn(self, args)
            except BridgeError as exc:
                if op in ALWAYS_BUMP:
                    self._bump()
                return self._error(rid, exc.code, exc.message, **exc.extra)
            except Exception as exc:  # surface Blender failures without killing the bridge
                if op in ALWAYS_BUMP:
                    self._bump()
                return self._error(rid, "OPERATION_FAILED", str(exc)[:2000], trace=traceback.format_exc(limit=4)[-3000:])
            if mutates and not self._epoch_changed:
                self._bump()
            return self._ok(rid, result, started)
        finally:
            self._flush_depsgraph()
            self.in_request = False

    def _bump(self):
        self.revision += 1

    def _flush_depsgraph(self):
        # Evaluate now, while in_request is set, so our own edits are not later counted as user edits.
        try:
            bpy.context.view_layer.update()
        except Exception:
            pass

    def _ok(self, rid, result, started):
        res = {"requestId": rid, "ok": True, "sceneEpoch": self.epoch, "revision": self.revision,
               "elapsedMs": round((time.perf_counter() - started) * 1000, 1) if started else 0, "result": result}
        self._remember(rid, res)
        return res

    def _error(self, rid, code, message, **extra):
        res = {"requestId": rid, "ok": False, "sceneEpoch": self.epoch, "revision": self.revision,
               "error": {"code": code, "message": message, **extra}}
        if rid:
            self._remember(rid, res)
        return res

    def _remember(self, rid, res):
        self.receipts[rid] = res
        self.receipt_order.append(rid)
        while len(self.receipt_order) > RECEIPT_LIMIT:
            self.receipts.pop(self.receipt_order.pop(0), None)


# ---------------------------------------------------------------- user edits in a GUI session

_active = {}
EDIT_TYPES = {"Object", "Mesh", "Material", "ShaderNodeTree", "GeometryNodeTree", "CompositorNodeTree", "Armature",
              "Action", "Camera", "Light", "World", "Curve", "Collection", "Image", "Key", "GreasePencil", "TextCurve"}


@persistent
def _on_depsgraph(scene, depsgraph):
    bridge = _active.get("bridge")
    if bridge is None or bridge.in_request:
        return
    for update in depsgraph.updates:
        if update.is_updated_transform or update.is_updated_geometry or type(update.id).__name__ in EDIT_TYPES:
            bridge.external_edits += 1
            bridge.revision += 1
            return


@persistent
def _on_load(*_):
    bridge = _active.get("bridge")
    if bridge is not None and not bridge.in_request:  # the user opened another file in the GUI
        bridge.new_epoch()


# ---------------------------------------------------------------- transport

def _make_bridge(mode):
    roots = os.environ.get("NEBULA_BRIDGE_ROOTS")
    roots = json.loads(roots) if roots else [_env("NEBULA_BRIDGE_ROOT")]
    if not isinstance(roots, list) or not roots:
        raise SystemExit("nebula bridge: NEBULA_BRIDGE_ROOTS must be a nonempty JSON list")
    bridge = Bridge(mode, _env("NEBULA_BRIDGE_SESSION"), _env("NEBULA_BRIDGE_TOKEN"), roots,
                    int(os.environ.get("NEBULA_BRIDGE_EPOCH", "1")))
    _active["bridge"] = bridge
    if mode == "gui":
        bpy.app.handlers.depsgraph_update_post.append(_on_depsgraph)
        bpy.app.handlers.load_post.append(_on_load)
    return bridge


def _connect():
    port = int(_env("NEBULA_BRIDGE_PORT"))
    sock = socket.create_connection(("127.0.0.1", port), timeout=10)
    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    return sock


def _authenticate(sock, bridge):
    sock.sendall(encode(bridge.hello()))
    reader = FrameReader()
    sock.settimeout(10)
    while True:
        data = sock.recv(65536)
        if not data:
            raise SystemExit("nebula bridge: host closed during handshake")
        frames = reader.feed(data)
        if frames:
            ack = frames[0]
            if ack.get("type") != "welcome" or not hmac.compare_digest(str(ack.get("token", "")), bridge.token):
                raise SystemExit("nebula bridge: host failed authentication")
            return reader, frames[1:]


def run_background():
    """Blocking main-thread loop. Returns when the host says shutdown or disconnects."""
    bridge = _make_bridge("background")
    sock = _connect()
    reader, pending = _authenticate(sock, bridge)
    sock.settimeout(None)
    try:
        while bridge.running:
            for req in pending:
                sock.sendall(encode(bridge.handle(req)))
                if not bridge.running:
                    break
            if not bridge.running:
                break
            data = sock.recv(65536)
            if not data:
                break
            pending = reader.feed(data)
    finally:
        sock.close()


_gui_state = {}


def _gui_pump():
    st = _gui_state
    bridge, sock, reader = st["bridge"], st["sock"], st["reader"]
    deadline = time.perf_counter() + 0.008  # bounded work per tick keeps the UI live
    try:
        while time.perf_counter() < deadline:
            try:
                data = sock.recv(65536)
            except BlockingIOError:
                break
            if not data:
                bridge.running = False
                break
            st["pending"].extend(reader.feed(data))
        while st["pending"] and bridge.running:
            req = st["pending"].pop(0)
            reply = encode(bridge.handle(req))
            sock.setblocking(True)
            sock.sendall(reply)
            sock.setblocking(False)
            if time.perf_counter() > deadline:
                break
    except Exception:
        traceback.print_exc()
        bridge.running = False
    if not bridge.running:
        try:
            sock.close()
        finally:
            # The host owns this window: it asked to stop (or went away), so close Blender.
            bpy.app.timers.register(lambda: bpy.ops.wm.quit_blender() and None, first_interval=0.1)
        return None
    return 0.02


def start_gui():
    bridge = _make_bridge("gui")
    sock = _connect()
    reader, pending = _authenticate(sock, bridge)
    sock.setblocking(False)
    _gui_state.update(bridge=bridge, sock=sock, reader=reader, pending=list(pending))
    bpy.app.timers.register(_gui_pump, first_interval=0.0, persistent=True)
