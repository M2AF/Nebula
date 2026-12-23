# SPDX-License-Identifier: GPL-2.0-or-later
"""Scene, object, file, render and Python operations for the Nebula Blender bridge."""

import contextlib
import io
import json
import math
import os
import time
import traceback
import uuid

import bpy
from mathutils import Vector

from nb_common import (HANDLE_KEY, BridgeError, assign_props, color, deg3, drawable, ensure_handle, find_object,
                       json_value, num, run_op, set_active, text, vec, vec3, view3d_override, world_bounds)


# ------------------------------------------------------------------ records

def object_summary(obj):
    rec = {"handle": obj.get(HANDLE_KEY), "name": obj.name, "type": obj.type,
           "parent": obj.parent.name if obj.parent else None,
           "location": vec(obj.location, 4), "dimensions": vec(obj.dimensions, 4)}
    if obj.type == "MESH" and obj.data is not None:
        rec["vertices"] = len(obj.data.vertices)
    return rec


def object_detail(obj):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    rec = object_summary(obj)
    rec.update({
        "rotationDegrees": vec([math.degrees(a) for a in obj.rotation_euler], 4),
        "rotationMode": obj.rotation_mode,
        "scale": vec(obj.scale, 4),
        "worldLocation": vec(obj.matrix_world.translation, 4),
        "collections": [c.name for c in obj.users_collection],
        "children": [c.name for c in obj.children],
        "hideViewport": obj.hide_viewport, "hideRender": obj.hide_render,
        "materials": [s.material.name if s.material else None for s in obj.material_slots],
        "modifiers": [{"name": m.name, "type": m.type, "showViewport": m.show_viewport, "showRender": m.show_render,
                       **({"nodeGroup": m.node_group.name if m.node_group else None} if m.type == "NODES" else {})}
                      for m in obj.modifiers],
        "constraints": [{"name": c.name, "type": c.type} for c in obj.constraints],
        "customProperties": {k: json_value(obj[k]) for k in obj.keys() if k != HANDLE_KEY and not k.startswith("_")},
    })
    bounds = world_bounds([obj])
    if bounds:
        rec["worldBounds"] = {"min": vec(bounds[0], 4), "max": vec(bounds[1], 4)}
    if obj.type == "MESH":
        me = obj.data
        ev = obj.evaluated_get(depsgraph)
        em = ev.to_mesh()
        try:
            rec["mesh"] = {"data": me.name, "users": me.users, "vertices": len(me.vertices), "edges": len(me.edges),
                           "faces": len(me.polygons), "triangles": sum(len(p.vertices) - 2 for p in me.polygons),
                           "evaluated": {"vertices": len(em.vertices), "faces": len(em.polygons)},
                           "smoothFaces": sum(1 for p in me.polygons if p.use_smooth),
                           "uvLayers": [u.name for u in me.uv_layers],
                           "vertexGroups": [g.name for g in obj.vertex_groups],
                           "shapeKeys": [k.name for k in me.shape_keys.key_blocks] if me.shape_keys else [],
                           "attributes": [a.name for a in me.attributes if not a.name.startswith(".")][:40]}
        finally:
            ev.to_mesh_clear()
    elif obj.type == "CAMERA":
        cam = obj.data
        rec["camera"] = {"type": cam.type, "lens": round(cam.lens, 3), "sensorWidth": cam.sensor_width,
                         "orthoScale": cam.ortho_scale, "clipStart": cam.clip_start, "clipEnd": cam.clip_end,
                         "active": bpy.context.scene.camera == obj}
    elif obj.type == "LIGHT":
        light = obj.data
        rec["light"] = {"type": light.type, "energy": light.energy, "color": vec(light.color, 4),
                        **({"spotSizeDegrees": round(math.degrees(light.spot_size), 3)} if light.type == "SPOT" else {}),
                        **({"size": light.size} if light.type == "AREA" else {})}
    elif obj.type == "ARMATURE":
        rec["armature"] = {"bones": [{"name": b.name, "parent": b.parent.name if b.parent else None,
                                      "headLocal": vec(b.head_local, 4), "tailLocal": vec(b.tail_local, 4)}
                                     for b in obj.data.bones][:200],
                           "poseMode": obj.mode == "POSE"}
    anim = obj.animation_data
    if anim and anim.action:
        act = anim.action
        curves = []
        try:
            fcurves = list(act.fcurves)
        except AttributeError:  # layered actions (4.4+): gather from channelbags
            fcurves = [fc for layer in act.layers for strip in layer.strips
                       for bag in strip.channelbags for fc in bag.fcurves]
        for fc in fcurves[:60]:
            curves.append({"path": fc.data_path, "index": fc.array_index,
                           "keys": [[round(k.co[0], 3), round(k.co[1], 5)] for k in fc.keyframe_points][:50],
                           "interpolation": fc.keyframe_points[0].interpolation if len(fc.keyframe_points) else None})
        rec["animation"] = {"action": act.name, "frameRange": vec(act.frame_range, 3), "curves": curves}
    return rec


# ------------------------------------------------------------------ read ops

def op_ping(b, args):
    return {"pong": True, "mode": b.mode}


def op_capabilities(b, args):
    return b.capabilities()


def op_scene_inspect(b, args):
    scene = bpy.context.scene
    limit = int(num(args.get("limit", 200), "limit", 1, 2000))
    offset = int(num(args.get("offset", 0), "offset", 0, 1e7))
    objects = list(scene.objects)
    world = scene.world
    bg = None
    if world is not None:
        try:
            node = world.node_tree.nodes.get("Background") if world.node_tree else None
            bg = {"color": vec(node.inputs[0].default_value, 4), "strength": round(node.inputs[1].default_value, 4)} if node else None
        except Exception:
            bg = None

    def tree(coll):
        return {"name": coll.name, "objects": len(coll.objects), "children": [tree(c) for c in coll.children]}

    return {
        "scene": scene.name, "file": bpy.data.filepath or None, "dirty": bool(bpy.data.is_dirty),
        "frame": scene.frame_current, "frameStart": scene.frame_start, "frameEnd": scene.frame_end,
        "fps": scene.render.fps, "engine": scene.render.engine,
        "resolution": [scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage],
        "units": {"system": scene.unit_settings.system, "scale": scene.unit_settings.scale_length},
        "activeCamera": scene.camera.name if scene.camera else None,
        "world": bg, "collections": tree(scene.collection),
        "materials": [{"name": m.name, "users": m.users} for m in bpy.data.materials][:200],
        "counts": {"objects": len(objects), "meshes": len(bpy.data.meshes), "materials": len(bpy.data.materials),
                   "nodeGroups": len(bpy.data.node_groups), "actions": len(bpy.data.actions), "images": len(bpy.data.images)},
        "objects": [object_summary(o) for o in objects[offset:offset + limit]],
        "objectsTruncated": offset + limit < len(objects),
    }


def op_object_info(b, args):
    obj = find_object(args.get("object"))
    frame = args.get("frame")
    if frame is None:
        return object_detail(obj)
    scene = bpy.context.scene
    keep = scene.frame_current
    try:
        scene.frame_set(int(num(frame, "frame", -1e6, 1e6)))
        rec = object_detail(obj)
        rec["evaluatedAtFrame"] = scene.frame_current
        rec["evaluatedWorldMatrixTranslation"] = vec(obj.matrix_world.translation, 4)
        if obj.type == "MESH":
            ev = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
            em = ev.to_mesh()
            try:
                rec["evaluatedVertexSample"] = [vec(ev.matrix_world @ v.co, 4) for v in em.vertices[:8]]
            finally:
                ev.to_mesh_clear()
        return rec
    finally:
        scene.frame_set(keep)


# ------------------------------------------------------------------ objects

PRIMITIVES = {
    "cube": lambda s: bpy.ops.mesh.primitive_cube_add(size=s),
    "uv_sphere": lambda s: bpy.ops.mesh.primitive_uv_sphere_add(radius=s / 2),
    "ico_sphere": lambda s: bpy.ops.mesh.primitive_ico_sphere_add(radius=s / 2, subdivisions=3),
    "cylinder": lambda s: bpy.ops.mesh.primitive_cylinder_add(radius=s / 2, depth=s),
    "cone": lambda s: bpy.ops.mesh.primitive_cone_add(radius1=s / 2, depth=s),
    "torus": lambda s: bpy.ops.mesh.primitive_torus_add(major_radius=s / 2, minor_radius=s / 8),
    "plane": lambda s: bpy.ops.mesh.primitive_plane_add(size=s),
    "grid": lambda s: bpy.ops.mesh.primitive_grid_add(size=s, x_subdivisions=10, y_subdivisions=10),
    "monkey": lambda s: bpy.ops.mesh.primitive_monkey_add(size=s),
}
DATA_TYPES = {"empty", "camera", "light_point", "light_sun", "light_spot", "light_area", "text"}


def _collection(name):
    if not name:
        return bpy.context.scene.collection
    coll = bpy.data.collections.get(name)
    if coll is None:
        coll = bpy.data.collections.new(text(name, "collection"))
        bpy.context.scene.collection.children.link(coll)
    return coll


def _place(obj, args):
    if "location" in args:
        obj.location = vec3(args["location"], "location")
    if "rotation" in args:
        obj.rotation_euler = deg3(args["rotation"], "rotation (degrees)")
    if "scale" in args:
        obj.scale = vec3(args["scale"], "scale")


def _create(args):
    kind = args.get("type", "cube")
    size = num(args.get("size", 2.0), "size", 1e-6, 1e6)
    target = _collection(args.get("collection"))
    if kind in PRIMITIVES:
        before = set(bpy.data.objects)
        run_op(lambda: PRIMITIVES[kind](size))
        created = [o for o in bpy.data.objects if o not in before]
        if len(created) != 1:
            raise BridgeError("OPERATION_FAILED", "Primitive creation did not add exactly one object.")
        obj = created[0]
        if target is not bpy.context.scene.collection or args.get("collection"):
            for c in list(obj.users_collection):
                c.objects.unlink(obj)
            target.objects.link(obj)
    elif kind in DATA_TYPES:
        name = args.get("name") or kind
        if kind == "empty":
            obj = bpy.data.objects.new(name, None)
            obj.empty_display_size = size / 2
        elif kind == "camera":
            obj = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        elif kind == "text":
            curve = bpy.data.curves.new(name, "FONT")
            curve.body = str(args.get("body", "Text"))[:2000]
            curve.size = size / 2
            obj = bpy.data.objects.new(name, curve)
        else:
            light = bpy.data.lights.new(name, kind.split("_", 1)[1].upper())
            light.energy = num(args.get("energy", {"sun": 3.0}.get(kind.split("_", 1)[1], 1000.0)), "energy", 0, 1e9)
            obj = bpy.data.objects.new(name, light)
        target.objects.link(obj)
    else:
        raise BridgeError("BAD_ARGS", f"Unknown object type {kind!r}.", allowed=sorted(set(PRIMITIVES) | DATA_TYPES))
    if args.get("name"):
        obj.name = text(args["name"], "name")
    _place(obj, args)
    if args.get("parent"):
        _parent(obj, find_object(args["parent"], "parent"), True)
    ensure_handle(obj)
    return obj


def _parent(obj, parent, keep):
    if parent is obj:
        raise BridgeError("BAD_ARGS", "An object cannot parent itself.")
    world = obj.matrix_world.copy()
    obj.parent = parent
    if parent is not None:
        obj.matrix_parent_inverse = parent.matrix_world.inverted() if keep else obj.matrix_parent_inverse.Identity(4)
    if keep:
        obj.matrix_world = world


def op_objects(b, args):
    action = args.get("action")
    if action == "create":
        return {"created": object_detail(_create(args))}
    if action == "delete":
        refs = args.get("objects") or ([args["object"]] if args.get("object") else [])
        if not refs:
            raise BridgeError("BAD_ARGS", "objects is required.")
        objs = [find_object(r) for r in refs]
        names = [o.name for o in objs]
        for o in objs:
            bpy.data.objects.remove(o, do_unlink=True)
        return {"deleted": names}
    obj = find_object(args.get("object"))
    if action == "duplicate":
        dup = obj.copy()
        if obj.data is not None and not args.get("linked"):
            dup.data = obj.data.copy()
        if HANDLE_KEY in dup:
            del dup[HANDLE_KEY]
        for c in obj.users_collection:
            c.objects.link(dup)
        if args.get("name"):
            dup.name = text(args["name"], "name")
        _place(dup, args)
        ensure_handle(dup)
        return {"created": object_detail(dup), "linkedData": bool(args.get("linked"))}
    if action == "transform":
        if args.get("relative"):
            if "location" in args:
                obj.location = obj.location + Vector(vec3(args["location"], "location"))
            if "rotation" in args:
                obj.rotation_euler = [a + d for a, d in zip(obj.rotation_euler, deg3(args["rotation"], "rotation"))]
            if "scale" in args:
                obj.scale = [a * d for a, d in zip(obj.scale, vec3(args["scale"], "scale"))]
        else:
            _place(obj, args)
    elif action == "rename":
        obj.name = text(args.get("name"), "name")
    elif action == "parent":
        _parent(obj, find_object(args["parent"], "parent") if args.get("parent") else None, args.get("keepTransform", True))
    elif action == "visibility":
        if "hideViewport" in args:
            obj.hide_viewport = bool(args["hideViewport"])
            obj.hide_set(bool(args["hideViewport"]))
        if "hideRender" in args:
            obj.hide_render = bool(args["hideRender"])
    elif action == "select":
        set_active(obj, not args.get("extend"))
    elif action == "collection":
        target = _collection(text(args.get("collection"), "collection"))
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        target.objects.link(obj)
    elif action == "set_properties":
        assign_props(obj, args.get("settings"), obj.name)
    else:
        raise BridgeError("BAD_ARGS", f"Unknown objects action {action!r}.")
    ensure_handle(obj)
    return {"object": object_detail(obj)}


# ------------------------------------------------------------------ files

def op_file_save_copy(b, args):
    path = b.path(args.get("path"), suffix=".blend")
    if os.path.exists(path) and not args.get("overwrite"):
        raise BridgeError("EXISTS", "Target exists; pass overwrite to replace it or choose another name.")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp-" + uuid.uuid4().hex[:6] + ".blend"
    set_current = bool(args.get("setAsCurrent"))
    try:
        run_op(lambda: bpy.ops.wm.save_as_mainfile(filepath=tmp, copy=not set_current, check_existing=False, compress=False))
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    if set_current:
        # save_as (not copy) pointed the session at tmp; repoint it at the final file.
        run_op(lambda: bpy.ops.wm.save_as_mainfile(filepath=path, check_existing=False, compress=False))
    return {"path": path, "bytes": os.path.getsize(path), "current": bpy.data.filepath or None}


def op_file_open(b, args):
    path = b.path(args.get("path"), must_exist=True, suffix=".blend")
    if bpy.data.is_dirty and not args.get("discard") and not args.get("_internal"):
        raise BridgeError("DIRTY", "The scene has unsaved changes. Save, checkpoint or pass discard.")
    run_op(lambda: bpy.ops.wm.open_mainfile(filepath=path, load_ui=False, use_scripts=bool(args.get("trustScripts"))))
    b.new_epoch()
    return {"path": path, "epoch": b.epoch, "trustScripts": bool(args.get("trustScripts"))}


def op_file_new(b, args):
    if bpy.data.is_dirty and not args.get("discard"):
        raise BridgeError("DIRTY", "The scene has unsaved changes. Save, checkpoint or pass discard.")
    run_op(lambda: bpy.ops.wm.read_homefile(use_empty=bool(args.get("empty")), use_factory_startup=True, load_ui=False))
    b.new_epoch()
    return {"epoch": b.epoch, "empty": bool(args.get("empty"))}


EXPORTERS = {
    "glb": (".glb", lambda p, sel: bpy.ops.export_scene.gltf(filepath=p, export_format="GLB", use_selection=sel)),
    "gltf": (".gltf", lambda p, sel: bpy.ops.export_scene.gltf(filepath=p, export_format="GLTF_SEPARATE", use_selection=sel)),
    "fbx": (".fbx", lambda p, sel: bpy.ops.export_scene.fbx(filepath=p, use_selection=sel)),
    "obj": (".obj", lambda p, sel: bpy.ops.wm.obj_export(filepath=p, export_selected_objects=sel)),
    "stl": (".stl", lambda p, sel: bpy.ops.wm.stl_export(filepath=p, export_selected_objects=sel)),
    "usd": (".usdc", lambda p, sel: bpy.ops.wm.usd_export(filepath=p, selected_objects_only=sel)),
}
IMPORTERS = {
    ".glb": lambda p: bpy.ops.import_scene.gltf(filepath=p), ".gltf": lambda p: bpy.ops.import_scene.gltf(filepath=p),
    ".fbx": lambda p: bpy.ops.import_scene.fbx(filepath=p), ".obj": lambda p: bpy.ops.wm.obj_import(filepath=p),
    ".stl": lambda p: bpy.ops.wm.stl_import(filepath=p), ".usd": lambda p: bpy.ops.wm.usd_import(filepath=p),
    ".usdc": lambda p: bpy.ops.wm.usd_import(filepath=p), ".usda": lambda p: bpy.ops.wm.usd_import(filepath=p),
    ".ply": lambda p: bpy.ops.wm.ply_import(filepath=p),
}


def op_file_export(b, args):
    fmt = args.get("format")
    if fmt not in EXPORTERS:
        raise BridgeError("BAD_ARGS", "Unsupported export format.", allowed=sorted(EXPORTERS))
    suffix, fn = EXPORTERS[fmt]
    path = b.path(args.get("path"), suffix=suffix)
    if os.path.exists(path) and not args.get("overwrite"):
        raise BridgeError("EXISTS", "Target exists; pass overwrite or choose another name.")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    refs = args.get("objects") or []
    view_layer = bpy.context.view_layer
    saved_sel = [o for o in view_layer.objects if o.select_get()]
    saved_active = view_layer.objects.active
    try:
        if refs:
            objs = [find_object(r) for r in refs]
            for o in view_layer.objects:
                o.select_set(False)
            for o in objs:
                o.select_set(True)
            view_layer.objects.active = objs[0]
        result = run_op(lambda: fn(path, bool(refs)))
    finally:
        for o in view_layer.objects:
            o.select_set(o in saved_sel)
        view_layer.objects.active = saved_active
    if "FINISHED" not in result or not os.path.exists(path):
        raise BridgeError("OPERATION_FAILED", f"Exporter returned {sorted(result)} and wrote no file.")
    return {"path": path, "format": fmt, "bytes": os.path.getsize(path), "objects": refs or "all"}


def op_file_import(b, args):
    path = b.path(args.get("path"), must_exist=True)
    ext = os.path.splitext(path)[1].lower()
    if ext not in IMPORTERS:
        raise BridgeError("BAD_ARGS", "Unsupported import format.", allowed=sorted(IMPORTERS))
    before = set(bpy.data.objects)
    result = run_op(lambda: IMPORTERS[ext](path))
    if "FINISHED" not in result:
        raise BridgeError("OPERATION_FAILED", f"Importer returned {sorted(result)}.")
    created = [o for o in bpy.data.objects if o not in before]
    for o in created:
        ensure_handle(o)
    return {"path": path, "imported": [object_summary(o) for o in created][:200], "count": len(created)}


# ------------------------------------------------------------------ rendering (normally inside a worker)

def _configure_device(scene, device):
    if scene.render.engine != "CYCLES":
        return "n/a"
    if device == "GPU":
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for kind in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
            try:
                prefs.compute_device_type = kind
            except TypeError:
                continue
            prefs.get_devices()
            gpus = [d for d in prefs.devices if d.type == kind]
            if gpus:
                for d in prefs.devices:
                    d.use = d.type == kind
                scene.cycles.device = "GPU"
                return kind + ":" + ",".join(d.name for d in gpus)
        raise BridgeError("NO_GPU", "No supported Cycles GPU device was found.")
    scene.cycles.device = "CPU"
    return "CPU"


def op_render_still(b, args):
    path = b.path(args.get("path"), suffix=".png")
    engine = args.get("engine", "BLENDER_WORKBENCH")
    if engine not in ("BLENDER_WORKBENCH", "BLENDER_EEVEE", "CYCLES"):
        raise BridgeError("BAD_ARGS", "Unsupported engine.")
    width, height = int(num(args.get("width", 640), "width", 16, 8192)), int(num(args.get("height", 480), "height", 16, 8192))
    scene = bpy.context.scene
    if args.get("camera"):
        scene.camera = find_object(args["camera"], "camera", {"CAMERA"})
    if scene.camera is None:
        raise BridgeError("NO_CAMERA", "Scene has no active camera.")
    if args.get("frame") is not None:
        scene.frame_set(int(num(args["frame"], "frame", -1e6, 1e6)))
    scene.render.engine = engine
    device = _configure_device(scene, args.get("device", "CPU"))
    if engine == "CYCLES":
        scene.cycles.samples = int(num(args.get("samples", 32), "samples", 1, 65536))
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    started = time.perf_counter()
    run_op(lambda: bpy.ops.render.render(write_still=True))
    took = time.perf_counter() - started
    if not os.path.isfile(path):
        raise BridgeError("OPERATION_FAILED", "Render produced no file.")
    return {"path": path, "bytes": os.path.getsize(path), "engine": engine, "device": device, "width": width,
            "height": height, "frame": scene.frame_current, "camera": scene.camera.name, "renderMs": round(took * 1000, 1)}


VIEWS = {  # direction the camera looks *from* (unit-ish), applied around the scene bounds centre
    "front": (0, -1, 0), "back": (0, 1, 0), "right": (1, 0, 0), "left": (-1, 0, 0),
    "top": (0, 0, 1), "bottom": (0, 0, -1), "iso": (1, -1, 0.8), "iso_back": (-1, 1, 0.8),
}


def op_render_contact_sheet(b, args):
    """Render several labelled angles of the scene bounds and tile them into one PNG (worker only:
    it adds a temporary camera and changes render settings on its snapshot)."""
    import numpy as np
    path = b.path(args.get("path"), suffix=".png")
    views = args.get("views") or ["front", "right", "top", "iso"]
    if not isinstance(views, list) or not (1 <= len(views) <= 8) or any(v not in VIEWS for v in views):
        raise BridgeError("BAD_ARGS", "views must list 1-8 of " + ", ".join(VIEWS))
    tw, th = int(num(args.get("tileWidth", 384), "tileWidth", 64, 2048)), int(num(args.get("tileHeight", 288), "tileHeight", 64, 2048))
    engine = args.get("engine", "BLENDER_WORKBENCH")
    scene = bpy.context.scene
    targets = [find_object(r) for r in args.get("objects", [])] or [o for o in scene.objects if o.visible_get() and not o.hide_render]
    bounds = world_bounds(targets)
    if bounds is None:
        raise BridgeError("EMPTY_SCENE", "Nothing with geometry to frame.")
    lo, hi = bounds
    centre = (lo + hi) / 2
    radius = max((hi - lo).length / 2, 1e-3)
    cam_data = bpy.data.cameras.new("_nebula_sheet_cam")
    cam = bpy.data.objects.new("_nebula_sheet_cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam_data.lens = 50
    cam_data.clip_end = max(1000.0, radius * 20)
    fov = 2 * math.atan(cam_data.sensor_width / (2 * cam_data.lens))
    dist = radius * float(args.get("margin", 1.15)) / math.sin(min(fov, fov * th / tw) / 2)
    scene.render.engine = engine
    _configure_device(scene, args.get("device", "CPU"))
    if engine == "CYCLES":
        scene.cycles.samples = int(num(args.get("samples", 16), "samples", 1, 4096))
    if engine == "BLENDER_WORKBENCH":
        shading = scene.display.shading
        shading.light, shading.color_type = "STUDIO", "MATERIAL"
        shading.show_cavity = True
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = tw, th, 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    cols = 2 if len(views) > 1 else 1
    rows = math.ceil(len(views) / cols)
    sheet = np.zeros((rows * th, cols * tw, 4), dtype=np.float32)
    sheet[..., 3] = 1.0
    tmpdir = os.path.join(os.path.dirname(path), "_tiles-" + uuid.uuid4().hex[:6])
    os.makedirs(tmpdir, exist_ok=True)
    timings = []
    try:
        for i, view in enumerate(views):
            d = Vector(VIEWS[view]).normalized()
            cam.location = centre + d * dist
            # Camera looks down its local -Z with local +Y up.
            cam.rotation_euler = (centre - cam.location).to_track_quat("-Z", "Y").to_euler()
            tile = os.path.join(tmpdir, f"{i}.png")
            scene.render.filepath = tile
            t = time.perf_counter()
            run_op(lambda: bpy.ops.render.render(write_still=True))
            timings.append(round((time.perf_counter() - t) * 1000, 1))
            img = bpy.data.images.load(tile)
            try:
                px = np.empty(tw * th * 4, dtype=np.float32)
                img.pixels.foreach_get(px)
                r, c = divmod(i, cols)
                y0 = (rows - 1 - r) * th  # Blender pixel rows start at the bottom
                sheet[y0:y0 + th, c * tw:(c + 1) * tw] = px.reshape(th, tw, 4)
            finally:
                bpy.data.images.remove(img)
        out = bpy.data.images.new("_nebula_sheet", cols * tw, rows * th, alpha=False)
        try:
            out.pixels.foreach_set(sheet.ravel())
            out.filepath_raw = path
            out.file_format = "PNG"
            out.save()
        finally:
            bpy.data.images.remove(out)
    finally:
        bpy.data.objects.remove(cam, do_unlink=True)
        bpy.data.cameras.remove(cam_data)
        for f in os.listdir(tmpdir):
            os.remove(os.path.join(tmpdir, f))
        os.rmdir(tmpdir)
    return {"path": path, "bytes": os.path.getsize(path), "views": views, "layout": [rows, cols],
            "tile": [tw, th], "engine": engine, "boundsMin": vec(lo, 4), "boundsMax": vec(hi, 4), "renderMs": timings}


def op_viewport_capture(b, args):
    """Viewport (OpenGL) render of the 3D View as the user sees it. Needs a drawable window."""
    path = b.path(args.get("path"), suffix=".png")
    override = view3d_override()
    if not drawable():
        raise BridgeError("CONTEXT_UNAVAILABLE", "Viewport capture needs a drawn 3D Viewport (GUI session).",
                          requires="drawable VIEW_3D", mode=b.mode)
    scene = bpy.context.scene
    saved = (scene.render.filepath, scene.render.image_settings.file_format,
             scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        scene.render.filepath = path
        scene.render.image_settings.file_format = "PNG"
        scene.render.resolution_x = int(num(args.get("width", 960), "width", 64, 4096))
        scene.render.resolution_y = int(num(args.get("height", 540), "height", 64, 4096))
        scene.render.resolution_percentage = 100
        with bpy.context.temp_override(**override):
            bpy.ops.render.opengl(write_still=True, view_context=True)
    finally:
        (scene.render.filepath, scene.render.image_settings.file_format,
         scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage) = saved
    if not os.path.isfile(path):
        raise BridgeError("OPERATION_FAILED", "Viewport capture produced no file.")
    return {"path": path, "bytes": os.path.getsize(path)}


# ------------------------------------------------------------------ context-dependent and Python

def op_context_mode_set(b, args):
    obj = find_object(args.get("object") or args.get("handle"))
    mode = args.get("mode", "OBJECT")
    if mode not in ("OBJECT", "EDIT", "SCULPT", "POSE", "WEIGHT_PAINT", "VERTEX_PAINT", "TEXTURE_PAINT"):
        raise BridgeError("BAD_ARGS", "Unsupported mode.")
    set_active(obj)
    run_op(lambda: bpy.ops.object.mode_set(mode=mode), active_object=obj, object=obj)
    return {"object": obj.name, "mode": obj.mode}


def op_probe_operator(b, args):
    """Diagnostic for the capability matrix (never an agent tool)."""
    name = args.get("operator")
    probes = {
        "render.opengl": lambda: bpy.ops.render.opengl(write_still=False, view_context=True),
        "screen.screenshot": lambda: bpy.ops.screen.screenshot(filepath=b.path(args.get("path", "probe/shot.png"))),
        "view3d.view_all": lambda: bpy.ops.view3d.view_all(center=False),
    }
    if name not in probes:
        raise BridgeError("BAD_ARGS", "Unknown probe.", allowed=sorted(probes))
    override = view3d_override()
    try:
        if override is not None:
            with bpy.context.temp_override(**override):
                ret = probes[name]()
        else:
            ret = probes[name]()
        return {"operator": name, "ran": True, "return": sorted(ret) if isinstance(ret, set) else str(ret)}
    except Exception as exc:
        return {"operator": name, "ran": False, "error": str(exc).strip().splitlines()[-1][:300]}


def _bounded(stream, limit=65536):
    value = stream.getvalue()
    return value if len(value) <= limit else value[:limit] + f"\n... ({len(value) - limit} more characters)"


def op_python(b, args):
    """Full Python escape hatch. Runs in this Blender process with the OS user's rights."""
    code = args.get("code")
    if not isinstance(code, str) or not code.strip() or len(code) > 200_000:
        raise BridgeError("BAD_ARGS", "code must be 1-200000 characters.")
    ns = {"__name__": "__nebula__", "bpy": bpy, "result": None}
    out, err = io.StringIO(), io.StringIO()
    started = time.perf_counter()
    failed = None
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            exec(compile(code, "<nebula blender_python>", "exec"), ns)
        except BaseException as exc:  # SystemExit included: never let user code stop the bridge
            failed = {"type": type(exc).__name__, "message": str(exc)[:2000],
                      "trace": traceback.format_exc(limit=8)[-4000:]}
    result = ns.get("result")
    try:
        json.dumps(result)
    except (TypeError, ValueError):
        result = repr(result)[:4000]
    payload = {"stdout": _bounded(out), "stderr": _bounded(err), "result": result,
               "elapsedMs": round((time.perf_counter() - started) * 1000, 1)}
    for obj in bpy.data.objects:
        if not obj.library:
            ensure_handle(obj)
    if failed:
        raise BridgeError("PYTHON_ERROR", failed["message"] or failed["type"], error=failed, **payload)
    return payload


def op_test_external_edit(b, args):
    """Test-only: simulate a user GUI edit by mutating outside any bridge request."""
    if os.environ.get("NEBULA_BRIDGE_TEST") != "1":
        raise BridgeError("UNKNOWN_OPERATION", "Unsupported operation 'test.external_edit'.")
    ref, loc = args.get("object"), vec3(args.get("location", [0, 0, 5]), "location")

    def later():
        find_object(ref).location = loc
        return None
    bpy.app.timers.register(later, first_interval=0.05)
    return {"scheduled": True}


def op_test_hang(b, args):
    """Test-only: block the main thread (simulates an uncooperative operator/Python call)."""
    if os.environ.get("NEBULA_BRIDGE_TEST") != "1":
        raise BridgeError("UNKNOWN_OPERATION", "Unsupported operation 'test.hang'.")
    time.sleep(num(args.get("seconds", 30), "seconds", 0, 600))
    return {"slept": True}


def op_image_tile(b, args):
    """Tile existing PNGs (e.g. animation frames) into one image, scaled to tileWidth."""
    import numpy as np
    paths = args.get("paths")
    if not isinstance(paths, list) or not 1 <= len(paths) <= 16:
        raise BridgeError("BAD_ARGS", "paths must list 1-16 images.")
    out_path = b.path(args.get("path"), suffix=".png")
    cols = int(num(args.get("columns", 4), "columns", 1, 16))
    tw = int(num(args.get("tileWidth", 320), "tileWidth", 32, 2048))
    imgs = [bpy.data.images.load(b.path(p, must_exist=True)) for p in paths]
    try:
        w0, h0 = imgs[0].size
        th = max(1, round(tw * h0 / w0))
        rows = math.ceil(len(imgs) / cols)
        sheet = np.zeros((rows * th, cols * tw, 4), dtype=np.float32)
        sheet[..., 3] = 1.0
        for i, img in enumerate(imgs):
            img.scale(tw, th)
            px = np.empty(tw * th * 4, dtype=np.float32)
            img.pixels.foreach_get(px)
            r, c = divmod(i, cols)
            y0 = (rows - 1 - r) * th
            sheet[y0:y0 + th, c * tw:(c + 1) * tw] = px.reshape(th, tw, 4)
        out = bpy.data.images.new("_nebula_tiles", cols * tw, rows * th, alpha=False)
        try:
            out.pixels.foreach_set(sheet.ravel())
            out.filepath_raw = out_path
            out.file_format = "PNG"
            out.save()
        finally:
            bpy.data.images.remove(out)
    finally:
        for img in imgs:
            bpy.data.images.remove(img)
    return {"path": out_path, "bytes": os.path.getsize(out_path), "layout": [rows, cols], "tile": [tw, th]}
