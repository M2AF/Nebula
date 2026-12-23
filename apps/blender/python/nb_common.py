# SPDX-License-Identifier: GPL-2.0-or-later
"""Shared helpers for the Nebula Blender bridge operations (main thread only)."""

import math

import bpy

HANDLE_KEY = "nebula_id"


class BridgeError(Exception):
    def __init__(self, code, message, **extra):
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


def vec(v, digits=6):
    return [round(float(x), digits) for x in v]


def num(value, label, lo=-1e9, hi=1e9):
    try:
        f = float(value)
    except (TypeError, ValueError):
        raise BridgeError("BAD_ARGS", f"{label} must be a number.")
    if not math.isfinite(f) or not (lo <= f <= hi):
        raise BridgeError("BAD_ARGS", f"{label} is out of range.")
    return f


def vec3(value, label):
    if not isinstance(value, (list, tuple)) or len(value) != 3:
        raise BridgeError("BAD_ARGS", f"{label} must be 3 numbers.")
    return [num(x, label) for x in value]


def color(value, label, size=4):
    if not isinstance(value, (list, tuple)) or len(value) not in (3, 4):
        raise BridgeError("BAD_ARGS", f"{label} must be [r, g, b] or [r, g, b, a] in 0..1.")
    out = [num(x, label, 0.0, 1000.0) for x in value]
    if size == 4 and len(out) == 3:
        out.append(1.0)
    return out[:size]


def deg3(value, label):
    return [math.radians(x) for x in vec3(value, label)]


def text(value, label, limit=63):
    if not isinstance(value, str) or not value.strip():
        raise BridgeError("BAD_ARGS", f"{label} must be a nonempty string.")
    return value.strip()[:limit]


def ensure_handle(obj):
    if not obj.get(HANDLE_KEY):
        import uuid
        obj[HANDLE_KEY] = "o-" + uuid.uuid4().hex[:12]
    return obj[HANDLE_KEY]


def find_object(ref, label="object", types=None):
    """Resolve a handle (stable across renames) or, failing that, an exact name."""
    if not isinstance(ref, str) or not ref:
        raise BridgeError("BAD_ARGS", f"{label} (handle or name) is required.")
    obj = next((o for o in bpy.data.objects if o.get(HANDLE_KEY) == ref), None) or bpy.data.objects.get(ref)
    if obj is None:
        raise BridgeError("NOT_FOUND", f"No object with handle or name {ref!r}.")
    if types and obj.type not in types:
        raise BridgeError("WRONG_TYPE", f"{obj.name} is {obj.type}; expected {'/'.join(types)}.")
    return obj


def find_material(name):
    mat = bpy.data.materials.get(text(name, "material"))
    if mat is None:
        raise BridgeError("NOT_FOUND", f"No material named {name!r}.")
    return mat


def view3d_override():
    wm = bpy.context.window_manager
    for window in getattr(wm, "windows", []):
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                region = next((r for r in area.regions if r.type == "WINDOW"), None)
                if region is not None:
                    return {"window": window, "screen": window.screen, "area": area, "region": region}
    return None


def drawable():
    return (not bpy.app.background) and view3d_override() is not None


def run_op(fn, **extra):
    """Run an operator with a window/area context when one exists (GUI timers have no window)."""
    override = view3d_override() if not bpy.app.background else None
    ctx = dict(override or {})
    ctx.update(extra)
    if ctx:
        with bpy.context.temp_override(**ctx):
            return fn()
    return fn()


def set_active(obj, select_only=True):
    view_layer = bpy.context.view_layer
    if select_only:
        for o in view_layer.objects:
            o.select_set(False)
    if view_layer.objects.get(obj.name) is None:
        raise BridgeError("NOT_IN_VIEW_LAYER", f"{obj.name} is not in the active view layer.")
    view_layer.objects.active = obj
    obj.select_set(True)


def world_bounds(objects):
    """World-space AABB over evaluated mesh-like objects; None when there is no geometry."""
    from mathutils import Vector
    lo = Vector((math.inf,) * 3)
    hi = Vector((-math.inf,) * 3)
    found = False
    for obj in objects:
        if obj.type not in {"MESH", "CURVE", "SURFACE", "META", "FONT", "CURVES", "POINTCLOUD", "VOLUME", "GREASEPENCIL"}:
            continue
        for corner in obj.bound_box:
            p = obj.matrix_world @ Vector(corner)
            lo = Vector(map(min, lo, p))
            hi = Vector(map(max, hi, p))
            found = True
    return (lo, hi) if found else None


def json_value(value, depth=0):
    """Make a Blender property value JSON-safe (bounded)."""
    if depth > 3:
        return repr(value)[:120]
    if isinstance(value, (bool, int, str)) or value is None:
        return value if not isinstance(value, str) else value[:500]
    if isinstance(value, float):
        return round(value, 6) if math.isfinite(value) else None
    if hasattr(value, "name") and isinstance(getattr(value, "name", None), str) and hasattr(value, "rna_type"):
        return {"id": value.name, "type": value.rna_type.identifier}
    try:
        seq = list(value)
    except TypeError:
        return repr(value)[:120]
    if len(seq) > 32:
        return [json_value(v, depth + 1) for v in seq[:32]] + ["..."]
    return [json_value(v, depth + 1) for v in seq]


def assign_props(target, settings, label, resolve_ids=True):
    """Set existing RNA properties from a dict with type checks; returns applied keys."""
    if settings is None:
        return []
    if not isinstance(settings, dict):
        raise BridgeError("BAD_ARGS", f"{label} settings must be an object.")
    applied = []
    for key, value in settings.items():
        if key.startswith("_") or key in {"rna_type", "name_full", "bl_rna"}:
            raise BridgeError("BAD_ARGS", f"{label}: {key!r} cannot be set.")
        prop = target.bl_rna.properties.get(key)
        if prop is None:
            raise BridgeError("BAD_ARGS", f"{label} has no property {key!r}.",
                              available=sorted(p.identifier for p in target.bl_rna.properties
                                               if not p.is_readonly and p.identifier != "rna_type")[:80])
        if prop.is_readonly:
            raise BridgeError("BAD_ARGS", f"{label}.{key} is read-only.")
        if prop.type == "POINTER":
            if value is None:
                setattr(target, key, None)
            elif resolve_ids and isinstance(value, str):
                fixed = prop.fixed_type.identifier
                pool = {"Object": bpy.data.objects, "Material": bpy.data.materials, "Collection": bpy.data.collections,
                        "Image": bpy.data.images, "NodeTree": bpy.data.node_groups, "GeometryNodeTree": bpy.data.node_groups,
                        "Texture": bpy.data.textures, "Camera": bpy.data.cameras}.get(fixed)
                if pool is None:
                    raise BridgeError("BAD_ARGS", f"{label}.{key} expects {fixed}, which cannot be set by name.")
                ref = find_object(value) if fixed == "Object" else pool.get(value)
                if ref is None:
                    raise BridgeError("NOT_FOUND", f"No {fixed} named {value!r}.")
                setattr(target, key, ref)
            else:
                raise BridgeError("BAD_ARGS", f"{label}.{key} expects a name.")
        elif prop.type == "ENUM":
            items = [i.identifier for i in prop.enum_items]
            if prop.is_enum_flag:
                if not isinstance(value, list) or any(v not in items for v in value):
                    raise BridgeError("BAD_ARGS", f"{label}.{key} expects a list from {items}.")
                setattr(target, key, set(value))
            else:
                # Dynamic enums (e.g. view_transform) report placeholder items without a context; let RNA decide.
                try:
                    setattr(target, key, value)
                except (TypeError, ValueError) as exc:
                    raise BridgeError("BAD_ARGS", f"{label}.{key}: {exc}")
        else:
            try:
                setattr(target, key, value)
            except (TypeError, ValueError) as exc:
                raise BridgeError("BAD_ARGS", f"{label}.{key}: {exc}")
        applied.append(key)
    return applied
