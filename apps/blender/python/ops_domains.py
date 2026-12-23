# SPDX-License-Identifier: GPL-2.0-or-later
"""Domain operations: mesh/modifiers, materials, node graphs, animation, rigging, scene, cameras and lights."""

import math
import os

import bmesh
import bpy
from mathutils import Vector

from nb_common import (BridgeError, assign_props, color, deg3, ensure_handle, find_material, find_object, json_value,
                       num, run_op, set_active, text, vec, vec3, world_bounds)
from ops_core import object_detail


# ------------------------------------------------------------------ mesh and modifiers

def _modifier(obj, name):
    mod = obj.modifiers.get(text(name, "modifier name"))
    if mod is None:
        raise BridgeError("NOT_FOUND", f"{obj.name} has no modifier {name!r}.", available=[m.name for m in obj.modifiers])
    return mod


def _bm_edit(obj, fn):
    if obj.mode != "OBJECT":
        raise BridgeError("WRONG_MODE", f"{obj.name} must be in Object mode for mesh edits.")
    if obj.data.users > 1:
        raise BridgeError("SHARED_DATA", f"Mesh {obj.data.name} is shared by {obj.data.users} objects; duplicate it first.")
    bm = bmesh.new()
    try:
        bm.from_mesh(obj.data)
        info = fn(bm) or {}
        bm.to_mesh(obj.data)
    finally:
        bm.free()
    obj.data.update()
    return info


def op_mesh(b, args):
    action = args.get("action")
    if action == "from_data":
        verts = args.get("vertices")
        faces = args.get("faces") or []
        edges = args.get("edges") or []
        if not isinstance(verts, list) or not verts or len(verts) > 200_000:
            raise BridgeError("BAD_ARGS", "vertices must be a nonempty list of [x, y, z] (max 200000).")
        coords = [vec3(v, "vertex") for v in verts]
        n = len(coords)
        for f in faces:
            if not isinstance(f, list) or len(f) < 3 or any(not isinstance(i, int) or not 0 <= i < n for i in f):
                raise BridgeError("BAD_ARGS", "Each face must list 3+ valid vertex indices.")
        name = text(args.get("name", "Mesh"), "name")
        me = bpy.data.meshes.new(name)
        me.from_pydata(coords, edges, faces)
        me.validate(clean_customdata=False)
        me.update()
        obj = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(obj)
        if "location" in args:
            obj.location = vec3(args["location"], "location")
        ensure_handle(obj)
        return {"created": object_detail(obj)}
    obj = find_object(args.get("object"), types={"MESH"} if action not in ("add_modifier", "set_modifier", "remove_modifier", "apply_modifier", "move_modifier") else None)
    if action == "add_modifier":
        kind = str(args.get("modifier", "")).upper()
        items = bpy.types.Modifier.bl_rna.properties["type"].enum_items
        if kind not in items:
            raise BridgeError("BAD_ARGS", f"Unknown modifier type {kind!r}.", allowed=[i.identifier for i in items])
        try:
            mod = obj.modifiers.new(args.get("name") or items[kind].name, kind)
        except (TypeError, RuntimeError) as exc:
            raise BridgeError("BAD_ARGS", f"Cannot add modifier {kind!r}: {exc}")
        assign_props(mod, args.get("settings"), f"modifier {mod.name}")
        return {"modifier": {"name": mod.name, "type": mod.type}, "object": object_detail(obj)}
    if action == "set_modifier":
        mod = _modifier(obj, args.get("name"))
        assign_props(mod, args.get("settings"), f"modifier {mod.name}")
        return {"object": object_detail(obj)}
    if action == "remove_modifier":
        obj.modifiers.remove(_modifier(obj, args.get("name")))
        return {"object": object_detail(obj)}
    if action == "move_modifier":
        mod = _modifier(obj, args.get("name"))
        index = int(num(args.get("index", 0), "index", 0, len(obj.modifiers) - 1))
        obj.modifiers.move(list(obj.modifiers).index(mod), index)
        return {"object": object_detail(obj)}
    if action == "apply_modifier":
        mod = _modifier(obj, args.get("name"))
        if obj.data is not None and obj.data.users > 1:
            raise BridgeError("SHARED_DATA", "Object data is shared; duplicate it before applying.")
        set_active(obj)
        res = run_op(lambda: bpy.ops.object.modifier_apply(modifier=mod.name), object=obj, active_object=obj)
        if "FINISHED" not in res:
            raise BridgeError("OPERATION_FAILED", f"modifier_apply returned {sorted(res)}.")
        return {"object": object_detail(obj)}
    if action == "shade":
        smooth = bool(args.get("smooth", True))
        for p in obj.data.polygons:
            p.use_smooth = smooth
        obj.data.update()
        return {"object": object_detail(obj)}
    if action == "subdivide":
        cuts = int(num(args.get("cuts", 1), "cuts", 1, 10))
        info = _bm_edit(obj, lambda bm: bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=cuts, use_grid_fill=True) and None)
        return {"object": object_detail(obj), **info}
    if action == "bevel":
        width = num(args.get("width", 0.05), "width", 0, 1e4)
        segments = int(num(args.get("segments", 2), "segments", 1, 32))
        _bm_edit(obj, lambda bm: bmesh.ops.bevel(bm, geom=bm.verts[:] + bm.edges[:], offset=width, segments=segments,
                                                   profile=0.5, affect="EDGES") and None)
        return {"object": object_detail(obj)}
    if action == "triangulate":
        _bm_edit(obj, lambda bm: bmesh.ops.triangulate(bm, faces=bm.faces[:]) and None)
        return {"object": object_detail(obj)}
    if action == "merge_by_distance":
        dist = num(args.get("distance", 0.0001), "distance", 0, 1e3)
        removed = {}

        def merge(bm):
            n = len(bm.verts)
            bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=dist)
            removed["removedVertices"] = n - len(bm.verts)
        _bm_edit(obj, merge)
        return {"object": object_detail(obj), **removed}
    if action == "recalculate_normals":
        _bm_edit(obj, lambda bm: bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:]) and None)
        return {"object": object_detail(obj)}
    if action == "extrude":
        offset = Vector(vec3(args.get("offset", [0, 0, 1]), "offset"))

        def extrude(bm):
            faces = bm.faces[:]
            if args.get("faces") is not None:
                faces = [bm.faces[i] for i in args["faces"] if 0 <= i < len(bm.faces)]
            bm.faces.ensure_lookup_table()
            res = bmesh.ops.extrude_face_region(bm, geom=faces)
            moved = [g for g in res["geom"] if isinstance(g, bmesh.types.BMVert)]
            bmesh.ops.translate(bm, verts=moved, vec=offset)
            for f in faces:
                bm.faces.remove(f) if args.get("removeOriginal") else None
            return {"extrudedVertices": len(moved)}
        info = _bm_edit(obj, extrude)
        return {"object": object_detail(obj), **info}
    if action == "set_origin":
        where = args.get("to", "geometry")
        me = obj.data
        if not me.vertices:
            raise BridgeError("EMPTY_MESH", "Mesh has no vertices.")
        cos = [v.co for v in me.vertices]
        lo = Vector(map(min, *cos)) if len(cos) > 1 else cos[0].copy()
        hi = Vector(map(max, *cos)) if len(cos) > 1 else cos[0].copy()
        if where == "geometry":
            pivot = (lo + hi) / 2
        elif where == "bottom":
            pivot = Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))
        elif where == "world_origin":
            pivot = obj.matrix_world.inverted() @ Vector((0, 0, 0))
        else:
            raise BridgeError("BAD_ARGS", "to must be geometry, bottom or world_origin.")
        if me.users > 1:
            raise BridgeError("SHARED_DATA", "Mesh data is shared; duplicate it first.")
        me.transform(__import__("mathutils").Matrix.Translation(-pivot))
        obj.matrix_world = obj.matrix_world @ __import__("mathutils").Matrix.Translation(pivot)
        me.update()
        return {"object": object_detail(obj)}
    if action == "uv_unwrap":
        method = args.get("method", "smart_project")
        set_active(obj)
        run_op(lambda: bpy.ops.object.mode_set(mode="EDIT"), object=obj, active_object=obj)
        try:
            run_op(lambda: bpy.ops.mesh.select_all(action="SELECT"), object=obj, active_object=obj)
            if method == "smart_project":
                res = run_op(lambda: bpy.ops.uv.smart_project(angle_limit=math.radians(66)), object=obj, active_object=obj)
            elif method == "cube":
                res = run_op(lambda: bpy.ops.uv.cube_project(), object=obj, active_object=obj)
            else:
                raise BridgeError("BAD_ARGS", "method must be smart_project or cube.")
        finally:
            run_op(lambda: bpy.ops.object.mode_set(mode="OBJECT"), object=obj, active_object=obj)
        return {"result": sorted(res), "object": object_detail(obj)}
    if action == "vertex_group":
        group = obj.vertex_groups.get(args.get("name")) or obj.vertex_groups.new(name=text(args.get("name"), "name"))
        idx = args.get("vertices")
        if idx is not None:
            if not isinstance(idx, list) or any(not isinstance(i, int) or not 0 <= i < len(obj.data.vertices) for i in idx):
                raise BridgeError("BAD_ARGS", "vertices must be valid vertex indices.")
            group.add(idx, num(args.get("weight", 1.0), "weight", 0, 1), "REPLACE")
        return {"group": group.name, "object": object_detail(obj)}
    if action == "shape_key":
        if obj.data.shape_keys is None:
            obj.shape_key_add(name="Basis", from_mix=False)
        key = obj.data.shape_keys.key_blocks.get(args.get("name")) or obj.shape_key_add(name=text(args.get("name"), "name"), from_mix=False)
        offset = args.get("offset")
        if offset is not None:
            off = Vector(vec3(offset, "offset"))
            idx = args.get("vertices") or range(len(key.data))
            basis = obj.data.shape_keys.key_blocks[0]
            for i in idx:
                key.data[i].co = basis.data[i].co + off
        if "value" in args:
            key.value = num(args["value"], "value", -10, 10)
        return {"shapeKey": key.name, "object": object_detail(obj)}
    raise BridgeError("BAD_ARGS", f"Unknown mesh action {action!r}.")


# ------------------------------------------------------------------ materials

PBR_INPUTS = {"baseColor": "Base Color", "metallic": "Metallic", "roughness": "Roughness", "ior": "IOR",
              "alpha": "Alpha", "transmission": "Transmission Weight", "emission": "Emission Color",
              "emissionStrength": "Emission Strength", "coat": "Coat Weight", "specular": "Specular IOR Level",
              "subsurface": "Subsurface Weight", "sheen": "Sheen Weight", "normalStrength": None}


def _principled(mat):
    tree = mat.node_tree
    node = next((n for n in tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if node is None:
        raise BridgeError("NO_PRINCIPLED", f"Material {mat.name} has no Principled BSDF node.")
    return node


def _apply_pbr(mat, args):
    node = _principled(mat)
    applied = []
    for key, socket in PBR_INPUTS.items():
        if key not in args or socket is None:
            continue
        value = args[key]
        target = node.inputs.get(socket)
        if target is None:
            raise BridgeError("UNSUPPORTED", f"This Blender has no Principled input {socket!r}.")
        if key in ("baseColor", "emission"):
            target.default_value = color(value, key)
            if key == "baseColor":
                mat.diffuse_color = color(value, key)  # Workbench/viewport colour
        else:
            target.default_value = num(value, key, 0, 1000)
        applied.append(key)
    if "alpha" in args and args["alpha"] < 1:
        try:
            mat.surface_render_method = "BLENDED"
        except AttributeError:
            pass
    return applied


def _material_info(mat):
    rec = {"name": mat.name, "users": mat.users, "viewportColor": vec(mat.diffuse_color, 4)}
    try:
        node = _principled(mat)
        rec["principled"] = {k: json_value(node.inputs[s].default_value) for k, s in PBR_INPUTS.items()
                             if s and node.inputs.get(s) is not None and not node.inputs[s].is_linked}
        rec["linkedInputs"] = [i.name for i in node.inputs if i.is_linked]
    except BridgeError:
        rec["principled"] = None
    return rec


def op_materials(b, args):
    action = args.get("action")
    if action == "create":
        name = text(args.get("material"), "material")
        if bpy.data.materials.get(name) is not None and not args.get("reuse"):
            raise BridgeError("EXISTS", f"Material {name!r} exists; use action set or pass reuse.")
        mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        if hasattr(mat, "use_nodes") and not mat.use_nodes:
            mat.use_nodes = True
        _apply_pbr(mat, args)
        if args.get("object"):
            _assign(mat, args)
        return {"material": _material_info(mat)}
    mat = find_material(args.get("material"))
    if action == "set":
        _apply_pbr(mat, args)
        return {"material": _material_info(mat)}
    if action == "assign":
        return _assign(mat, args)
    if action == "image_texture":
        path = b.path(args.get("image"), must_exist=True)
        img = bpy.data.images.load(path, check_existing=True)
        tree = mat.node_tree
        node = _principled(mat)
        socket = node.inputs.get(args.get("input", "Base Color"))
        if socket is None:
            raise BridgeError("BAD_ARGS", "Unknown Principled input.")
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.image = img
        tex.location = (node.location.x - 320, node.location.y)
        if socket.name != "Base Color" and img.colorspace_settings.name != "Non-Color":
            img.colorspace_settings.name = "Non-Color"
        if socket.name == "Normal":
            nmap = tree.nodes.new("ShaderNodeNormalMap")
            nmap.location = (node.location.x - 160, node.location.y - 200)
            tree.links.new(tex.outputs["Color"], nmap.inputs["Color"])
            tree.links.new(nmap.outputs["Normal"], socket)
        else:
            tree.links.new(tex.outputs["Color"], socket)
        return {"material": _material_info(mat), "image": img.name, "node": tex.name}
    raise BridgeError("BAD_ARGS", f"Unknown materials action {action!r}.")


def _assign(mat, args):
    obj = find_object(args.get("object"))
    if not hasattr(obj.data, "materials"):
        raise BridgeError("WRONG_TYPE", f"{obj.name} cannot hold materials.")
    slot = args.get("slot")
    if slot is None:
        if mat.name not in [m.name for m in obj.data.materials if m]:
            if len(obj.data.materials) == 0 or args.get("append"):
                obj.data.materials.append(mat)
            else:
                obj.data.materials[0] = mat
    else:
        slot = int(num(slot, "slot", 0, 255))
        while len(obj.data.materials) <= slot:
            obj.data.materials.append(None)
        obj.data.materials[slot] = mat
    faces = args.get("faces")
    if faces is not None and obj.type == "MESH":
        index = [m.name if m else None for m in obj.data.materials].index(mat.name)
        for i in faces:
            obj.data.polygons[int(i)].material_index = index
    return {"object": object_detail(obj)}


# ------------------------------------------------------------------ node graphs

def _tree(spec, create=False):
    if not isinstance(spec, dict):
        raise BridgeError("BAD_ARGS", "tree must be an object such as {\"kind\":\"material\",\"name\":\"Mat\"}.")
    kind = spec.get("kind")
    if kind == "material":
        return find_material(spec.get("name")).node_tree
    if kind == "world":
        scene = bpy.context.scene
        if scene.world is None:
            scene.world = bpy.data.worlds.new("World")
        if hasattr(scene.world, "use_nodes") and not scene.world.use_nodes:
            scene.world.use_nodes = True
        return scene.world.node_tree
    if kind == "geometry":
        if spec.get("object"):
            obj = find_object(spec["object"])
            mod = obj.modifiers.get(spec.get("modifier") or "GeometryNodes")
            if mod is None or mod.type != "NODES":
                if not create:
                    raise BridgeError("NOT_FOUND", f"{obj.name} has no Geometry Nodes modifier {spec.get('modifier') or 'GeometryNodes'!r}.")
                mod = obj.modifiers.new(spec.get("modifier") or "GeometryNodes", "NODES")
            if mod.node_group is None:
                if not create:
                    raise BridgeError("NOT_FOUND", "The modifier has no node group.")
                group = bpy.data.node_groups.new(spec.get("name") or f"{obj.name} Nodes", "GeometryNodeTree")
                group.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
                group.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
                gin, gout = group.nodes.new("NodeGroupInput"), group.nodes.new("NodeGroupOutput")
                gin.location, gout.location = (-300, 0), (300, 0)
                group.links.new(gin.outputs[0], gout.inputs[0])
                mod.node_group = group
            return mod.node_group
        group = bpy.data.node_groups.get(spec.get("name", ""))
        if group is None:
            raise BridgeError("NOT_FOUND", f"No node group {spec.get('name')!r}.")
        return group
    if kind == "compositor":
        scene = bpy.context.scene
        if hasattr(scene, "compositing_node_group"):  # Blender 5.0 compositor node groups
            if scene.compositing_node_group is None:
                if not create:
                    raise BridgeError("NOT_FOUND", "The scene has no compositor node group.")
                group = bpy.data.node_groups.new("Compositor", "CompositorNodeTree")
                out = group.nodes.new("NodeGroupOutput")
                group.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
                rl = group.nodes.new("CompositorNodeRLayers")
                rl.location, out.location = (-300, 0), (300, 0)
                group.links.new(rl.outputs["Image"], out.inputs[0])
                scene.compositing_node_group = group
            return scene.compositing_node_group
        scene.use_nodes = True
        return scene.node_tree
    raise BridgeError("BAD_ARGS", "tree.kind must be material, world, geometry or compositor.")


def _node(tree, ref):
    node = tree.nodes.get(ref) if isinstance(ref, str) else None
    if node is None:
        raise BridgeError("NOT_FOUND", f"No node {ref!r}.", available=[n.name for n in tree.nodes][:80])
    return node


def _socket(sockets, ref, label):
    if isinstance(ref, int):
        if 0 <= ref < len(sockets):
            return sockets[ref]
    elif isinstance(ref, str):
        hit = next((s for s in sockets if s.identifier == ref and s.enabled), None) or \
            next((s for s in sockets if s.name == ref and s.enabled), None) or sockets.get(ref)
        if hit is not None:
            return hit
    raise BridgeError("NOT_FOUND", f"No {label} socket {ref!r}.", available=[s.name for s in sockets if s.enabled])


def _socket_value(sock):
    if sock.is_linked or not hasattr(sock, "default_value"):
        return None
    return json_value(sock.default_value)


def graph_info(tree):
    return {
        "tree": tree.name, "type": tree.bl_idname,
        "interface": [{"name": i.name, "inOut": i.in_out, "socketType": getattr(i, "socket_type", None)}
                      for i in getattr(getattr(tree, "interface", None), "items_tree", [])
                      if getattr(i, "item_type", "SOCKET") == "SOCKET"] if hasattr(tree, "interface") else [],
        "nodes": [{"name": n.name, "type": n.bl_idname, "label": n.label or None, "location": vec(n.location, 1),
                   "inputs": [{"name": s.name, "linked": s.is_linked, "value": _socket_value(s)}
                              for s in n.inputs if s.enabled][:40],
                   "outputs": [s.name for s in n.outputs if s.enabled][:40]} for n in tree.nodes][:300],
        "links": [{"from": [l.from_node.name, l.from_socket.name], "to": [l.to_node.name, l.to_socket.name]}
                  for l in tree.links][:600],
    }


def op_graph_info(b, args):
    return graph_info(_tree(args.get("tree")))


def op_nodes(b, args):
    action = args.get("action")
    tree = _tree(args.get("tree"), create=action == "ensure")
    if action == "ensure":
        return graph_info(tree)
    if action == "add":
        try:
            node = tree.nodes.new(text(args.get("type"), "type", 120))
        except RuntimeError as exc:
            raise BridgeError("BAD_ARGS", f"Cannot add node type {args.get('type')!r} to {tree.bl_idname}: {exc}")
        if args.get("name"):
            node.name = node.label = text(args["name"], "name")
        if args.get("location"):
            loc = args["location"]
            node.location = (num(loc[0], "x"), num(loc[1], "y"))
        assign_props(node, args.get("properties"), f"node {node.name}")
        for key, value in (args.get("inputs") or {}).items():
            _set_input(_socket(node.inputs, key, "input"), value)
        return {"node": node.name, "graph": graph_info(tree)}
    if action == "remove":
        node = _node(tree, args.get("node"))
        tree.nodes.remove(node)
        return {"graph": graph_info(tree)}
    if action == "link":
        src, dst = args.get("from") or {}, args.get("to") or {}
        out = _socket(_node(tree, src.get("node")).outputs, src.get("socket", 0), "output")
        inp = _socket(_node(tree, dst.get("node")).inputs, dst.get("socket", 0), "input")
        link = tree.links.new(out, inp)
        if not link.is_valid:
            raise BridgeError("INVALID_LINK", f"Blender rejected link {out.name} -> {inp.name}.")
        return {"graph": graph_info(tree)}
    if action == "unlink":
        dst = args.get("to") or {}
        inp = _socket(_node(tree, dst.get("node")).inputs, dst.get("socket", 0), "input")
        for link in list(inp.links):
            tree.links.remove(link)
        return {"graph": graph_info(tree)}
    if action == "set_input":
        node = _node(tree, args.get("node"))
        _set_input(_socket(node.inputs, args.get("socket"), "input"), args.get("value"))
        return {"node": node.name, "inputs": [{"name": s.name, "value": _socket_value(s)} for s in node.inputs if s.enabled][:40]}
    if action == "set_properties":
        node = _node(tree, args.get("node"))
        assign_props(node, args.get("properties"), f"node {node.name}")
        return {"node": node.name}
    if action == "add_interface":
        if not hasattr(tree, "interface"):
            raise BridgeError("UNSUPPORTED", "This tree has no interface.")
        item = tree.interface.new_socket(text(args.get("name"), "name"), in_out=args.get("inOut", "INPUT"),
                                         socket_type=args.get("socketType", "NodeSocketFloat"))
        if "default" in args and hasattr(item, "default_value"):
            item.default_value = args["default"]
        return {"graph": graph_info(tree)}
    if action == "set_modifier_input":
        obj = find_object((args.get("tree") or {}).get("object"))
        mod = obj.modifiers.get((args.get("tree") or {}).get("modifier") or "GeometryNodes")
        item = next((i for i in tree.interface.items_tree if getattr(i, "in_out", "") == "INPUT" and i.name == args.get("socket")), None)
        if item is None:
            raise BridgeError("NOT_FOUND", f"No group input {args.get('socket')!r}.")
        mod[item.identifier] = args.get("value")
        obj.update_tag()
        return {"object": object_detail(obj)}
    raise BridgeError("BAD_ARGS", f"Unknown nodes action {action!r}.")


def _set_input(sock, value):
    if not hasattr(sock, "default_value"):
        raise BridgeError("BAD_ARGS", f"Socket {sock.name} has no editable value.")
    current = sock.default_value
    try:
        if isinstance(value, str) and sock.type in ("OBJECT", "MATERIAL", "COLLECTION", "IMAGE"):
            pool = {"OBJECT": None, "MATERIAL": bpy.data.materials, "COLLECTION": bpy.data.collections, "IMAGE": bpy.data.images}[sock.type]
            sock.default_value = find_object(value) if pool is None else pool[value]
        elif hasattr(current, "__len__") and not isinstance(current, str):
            sock.default_value = list(value) + ([1.0] if len(value) == 3 and len(current) == 4 else [])
        else:
            sock.default_value = value
    except (TypeError, ValueError, KeyError) as exc:
        raise BridgeError("BAD_ARGS", f"Cannot set {sock.name}: {exc}")


# ------------------------------------------------------------------ animation

def op_animation(b, args):
    action = args.get("action")
    obj = find_object(args.get("object")) if args.get("object") else None
    if action in ("insert_key", "delete_key", "set_interpolation", "clear") and obj is None:
        raise BridgeError("BAD_ARGS", "object is required.")
    target = obj
    if args.get("bone"):
        if obj.type != "ARMATURE":
            raise BridgeError("WRONG_TYPE", "bone requires an armature object.")
        target = obj.pose.bones.get(args["bone"])
        if target is None:
            raise BridgeError("NOT_FOUND", f"No bone {args['bone']!r}.")
    if action == "insert_key":
        path = args.get("path", "location")
        frame = num(args.get("frame", bpy.context.scene.frame_current), "frame", -1e6, 1e6)
        index = int(args.get("index", -1))
        if "value" in args:
            value = args["value"]
            if path in ("rotation_euler",) and args.get("degrees", True):
                value = deg3(value, "rotation (degrees)") if isinstance(value, list) else math.radians(num(value, "value"))
            try:
                if index >= 0:
                    getattr(target, path)[index] = value
                else:
                    setattr(target, path, value)
            except (AttributeError, TypeError, ValueError) as exc:
                raise BridgeError("BAD_ARGS", f"Cannot set {path}: {exc}")
        try:
            ok = target.keyframe_insert(data_path=path, index=index, frame=frame)
        except (TypeError, RuntimeError) as exc:
            raise BridgeError("BAD_ARGS", f"Cannot key {path}: {exc}")
        if args.get("interpolation"):
            _interp(obj, args["interpolation"], path)
        return {"keyed": bool(ok), "frame": frame, "object": object_detail(obj)}
    if action == "delete_key":
        frame = num(args.get("frame"), "frame", -1e6, 1e6)
        try:
            target.keyframe_delete(data_path=args.get("path", "location"), index=int(args.get("index", -1)), frame=frame)
        except RuntimeError as exc:
            raise BridgeError("NOT_FOUND", str(exc))
        return {"object": object_detail(obj)}
    if action == "set_interpolation":
        n = _interp(obj, args.get("interpolation", "BEZIER"), args.get("path"))
        return {"keysChanged": n, "object": object_detail(obj)}
    if action == "clear":
        obj.animation_data_clear()
        return {"object": object_detail(obj)}
    raise BridgeError("BAD_ARGS", f"Unknown animation action {action!r}.")


def _fcurves(obj):
    act = obj.animation_data.action if obj and obj.animation_data else None
    if act is None:
        return []
    try:
        return list(act.fcurves)
    except AttributeError:
        return [fc for layer in act.layers for strip in layer.strips for bag in strip.channelbags for fc in bag.fcurves]


def _interp(obj, mode, path=None):
    if mode not in ("BEZIER", "LINEAR", "CONSTANT"):
        raise BridgeError("BAD_ARGS", "interpolation must be BEZIER, LINEAR or CONSTANT.")
    n = 0
    for fc in _fcurves(obj):
        if path and not fc.data_path.endswith(path):
            continue
        for k in fc.keyframe_points:
            k.interpolation = mode
            n += 1
    return n


# ------------------------------------------------------------------ rigging

def op_rig(b, args):
    action = args.get("action")
    if action == "create_armature":
        name = text(args.get("name", "Armature"), "name")
        arm = bpy.data.armatures.new(name)
        obj = bpy.data.objects.new(name, arm)
        bpy.context.scene.collection.objects.link(obj)
        if "location" in args:
            obj.location = vec3(args["location"], "location")
        ensure_handle(obj)
        _add_bones(obj, args.get("bones") or [{"name": "Root", "head": [0, 0, 0], "tail": [0, 0, 1]}])
        return {"armature": object_detail(obj)}
    if action == "bind":
        obj = find_object(args.get("object"), "object", {"MESH", "CURVE", "SURFACE", "LATTICE", "GREASEPENCIL"})
    else:
        obj = find_object(args.get("armature") or args.get("object"), "armature", {"ARMATURE"})
    if action == "add_bones":
        _add_bones(obj, args.get("bones") or [])
        return {"armature": object_detail(obj)}
    if action == "bind":
        mesh = obj
        arm = find_object(args.get("armature"), "armature", {"ARMATURE"})
        if arm == mesh:
            raise BridgeError("BAD_ARGS", "object and armature must differ.")
        method = {"auto": "ARMATURE_AUTO", "envelope": "ARMATURE_ENVELOPE", "empty": "ARMATURE_NAME"}.get(args.get("method", "auto"))
        if method is None:
            raise BridgeError("BAD_ARGS", "method must be auto, envelope or empty.")
        for o in bpy.context.view_layer.objects:
            o.select_set(False)
        mesh.select_set(True)
        arm.select_set(True)
        bpy.context.view_layer.objects.active = arm
        res = run_op(lambda: bpy.ops.object.parent_set(type=method), active_object=arm, object=arm,
                     selected_objects=[mesh, arm], selected_editable_objects=[mesh, arm])
        if "FINISHED" not in res:
            raise BridgeError("OPERATION_FAILED", f"parent_set returned {sorted(res)}.")
        groups = {g.name: sum(1 for v in mesh.data.vertices for e in v.groups if e.group == g.index and e.weight > 0)
                  for g in mesh.vertex_groups}
        return {"mesh": object_detail(mesh), "weightedVerticesPerGroup": groups}
    if action == "pose":
        bone = obj.pose.bones.get(args.get("bone", ""))
        if bone is None:
            raise BridgeError("NOT_FOUND", f"No bone {args.get('bone')!r}.", available=[p.name for p in obj.pose.bones])
        bone.rotation_mode = "XYZ"
        if "location" in args:
            bone.location = vec3(args["location"], "location")
        if "rotation" in args:
            bone.rotation_euler = deg3(args["rotation"], "rotation (degrees)")
        if "scale" in args:
            bone.scale = vec3(args["scale"], "scale")
        if args.get("keyFrame") is not None:
            for path in ("location", "rotation_euler", "scale"):
                bone.keyframe_insert(data_path=path, frame=num(args["keyFrame"], "keyFrame", -1e6, 1e6))
        return {"bone": bone.name, "rotationDegrees": vec([math.degrees(a) for a in bone.rotation_euler], 4)}
    if action == "reset_pose":
        for bone in obj.pose.bones:
            bone.location, bone.rotation_quaternion, bone.rotation_euler, bone.scale = (0, 0, 0), (1, 0, 0, 0), (0, 0, 0), (1, 1, 1)
        return {"armature": object_detail(obj)}
    raise BridgeError("BAD_ARGS", f"Unknown rig action {action!r}.")


def _add_bones(obj, bones):
    if not isinstance(bones, list) or len(bones) > 500:
        raise BridgeError("BAD_ARGS", "bones must be a list (max 500).")
    set_active(obj)
    run_op(lambda: bpy.ops.object.mode_set(mode="EDIT"), active_object=obj, object=obj)
    try:
        eb = obj.data.edit_bones
        for spec in bones:
            name = text(spec.get("name"), "bone name")
            bone = eb.get(name) or eb.new(name)
            bone.head = vec3(spec.get("head", [0, 0, 0]), "head")
            bone.tail = vec3(spec.get("tail", [0, 0, 1]), "tail")
            if (Vector(bone.tail) - Vector(bone.head)).length < 1e-5:
                raise BridgeError("BAD_ARGS", f"Bone {name} has zero length.")
            if spec.get("parent"):
                parent = eb.get(spec["parent"])
                if parent is None:
                    raise BridgeError("NOT_FOUND", f"No parent bone {spec['parent']!r}.")
                bone.parent = parent
                bone.use_connect = bool(spec.get("connect"))
    finally:
        run_op(lambda: bpy.ops.object.mode_set(mode="OBJECT"), active_object=obj, object=obj)


# ------------------------------------------------------------------ scene settings, cameras and lights

def op_scene_settings(b, args):
    scene = bpy.context.scene
    r = scene.render
    if "frame" in args:
        scene.frame_set(int(num(args["frame"], "frame", -1e6, 1e6)))
    if "frameStart" in args:
        scene.frame_start = int(num(args["frameStart"], "frameStart", 0, 1e6))
    if "frameEnd" in args:
        scene.frame_end = int(num(args["frameEnd"], "frameEnd", 0, 1e6))
    if "fps" in args:
        r.fps = int(num(args["fps"], "fps", 1, 1000))
    if "engine" in args:
        if args["engine"] not in ("BLENDER_WORKBENCH", "BLENDER_EEVEE", "CYCLES"):
            raise BridgeError("BAD_ARGS", "Unsupported engine.")
        r.engine = args["engine"]
    if "resolution" in args:
        w, h = args["resolution"][:2]
        r.resolution_x, r.resolution_y = int(num(w, "width", 4, 16384)), int(num(h, "height", 4, 16384))
    if "resolutionPercent" in args:
        r.resolution_percentage = int(num(args["resolutionPercent"], "resolutionPercent", 1, 100))
    if "units" in args:
        scene.unit_settings.system = args["units"] if args["units"] in ("NONE", "METRIC", "IMPERIAL") else scene.unit_settings.system
    if "unitScale" in args:
        scene.unit_settings.scale_length = num(args["unitScale"], "unitScale", 1e-6, 1e6)
    if "activeCamera" in args:
        scene.camera = find_object(args["activeCamera"], "camera", {"CAMERA"})
    if "worldColor" in args or "worldStrength" in args:
        tree = _tree({"kind": "world"})
        bg = next((n for n in tree.nodes if n.type == "BACKGROUND"), None)
        if bg is None:
            raise BridgeError("UNSUPPORTED", "World has no Background node; edit it with blender_nodes.")
        if "worldColor" in args:
            bg.inputs["Color"].default_value = color(args["worldColor"], "worldColor")
        if "worldStrength" in args:
            bg.inputs["Strength"].default_value = num(args["worldStrength"], "worldStrength", 0, 1e6)
    vs = scene.view_settings
    if "viewTransform" in args:
        assign_props(vs, {"view_transform": args["viewTransform"]}, "view settings")
    if "look" in args:
        assign_props(vs, {"look": args["look"]}, "view settings")
    if "exposure" in args:
        vs.exposure = num(args["exposure"], "exposure", -32, 32)
    if "settings" in args:  # raw render settings, validated against RNA
        assign_props(r, args["settings"], "render settings")
    return {"engine": r.engine, "resolution": [r.resolution_x, r.resolution_y, r.resolution_percentage],
            "frame": scene.frame_current, "frameRange": [scene.frame_start, scene.frame_end], "fps": r.fps,
            "activeCamera": scene.camera.name if scene.camera else None, "viewTransform": vs.view_transform}


def op_cameras_lights(b, args):
    action = args.get("action")
    obj = find_object(args.get("object"))
    scene = bpy.context.scene
    if action == "look_at":
        target = args.get("target")
        point = find_object(target).matrix_world.translation if isinstance(target, str) else Vector(vec3(target, "target"))
        direction = point - obj.matrix_world.translation
        if direction.length < 1e-6:
            raise BridgeError("BAD_ARGS", "Target coincides with the object.")
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    elif action == "frame_objects":
        if obj.type != "CAMERA":
            raise BridgeError("WRONG_TYPE", "frame_objects needs a camera.")
        refs = args.get("objects") or []
        targets = [find_object(r) for r in refs] or [o for o in scene.objects if o.visible_get() and o is not obj]
        bounds = world_bounds(targets)
        if bounds is None:
            raise BridgeError("EMPTY_SCENE", "Nothing with geometry to frame.")
        lo, hi = bounds
        centre, radius = (lo + hi) / 2, max((hi - lo).length / 2, 1e-3)
        cam = obj.data
        aspect = scene.render.resolution_y / scene.render.resolution_x
        fov = 2 * math.atan(cam.sensor_width / (2 * cam.lens))
        fov = min(fov, 2 * math.atan(math.tan(fov / 2) * aspect)) if aspect < 1 else fov
        direction = obj.matrix_world.to_quaternion() @ Vector((0, 0, -1))
        if args.get("direction"):
            direction = Vector(vec3(args["direction"], "direction")).normalized()
        dist = radius * num(args.get("margin", 1.1), "margin", 0.5, 10) / math.sin(fov / 2)
        obj.location = centre - direction * dist
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        cam.clip_end = max(cam.clip_end, dist + radius * 4)
        if args.get("makeActive", True):
            scene.camera = obj
    elif action == "set":
        if obj.type == "CAMERA":
            assign_props(obj.data, args.get("settings"), f"camera {obj.name}")
            if args.get("makeActive"):
                scene.camera = obj
        elif obj.type == "LIGHT":
            settings = dict(args.get("settings") or {})
            if "spot_size_degrees" in settings:
                settings["spot_size"] = math.radians(num(settings.pop("spot_size_degrees"), "spot_size_degrees", 1, 180))
            if "color" in settings:
                settings["color"] = color(settings["color"], "color", 3)
            assign_props(obj.data, settings, f"light {obj.name}")
        else:
            raise BridgeError("WRONG_TYPE", "set needs a camera or light.")
    else:
        raise BridgeError("BAD_ARGS", f"Unknown cameras_lights action {action!r}.")
    return {"object": object_detail(obj)}


# ------------------------------------------------------------------ sculpt / paint (GUI context)

def op_sculpt(b, args):
    """Sculpt with a real brush stroke. Needs a drawn 3D Viewport; refuses headless honestly."""
    from nb_common import drawable, view3d_override
    if not drawable():
        raise BridgeError("CONTEXT_UNAVAILABLE", "Sculpt strokes need a drawn 3D Viewport (GUI session).",
                          requires="drawable VIEW_3D", mode=b.mode)
    obj = find_object(args.get("object"), types={"MESH"})
    points = args.get("points")
    if not isinstance(points, list) or not 2 <= len(points) <= 2000:
        raise BridgeError("BAD_ARGS", "points must be 2-2000 world-space [x, y, z] positions on the surface.")
    brush = args.get("brush", "Draw")
    radius_px = int(num(args.get("radius", 50), "radius", 1, 1000))
    strength = num(args.get("strength", 0.5), "strength", 0, 1)
    override = view3d_override()
    region, rv3d = override["region"], override["area"].spaces.active.region_3d
    from bpy_extras.view3d_utils import location_3d_to_region_2d
    set_active(obj)
    with bpy.context.temp_override(**override, active_object=obj, object=obj):
        if obj.mode != "SCULPT":
            bpy.ops.object.mode_set(mode="SCULPT")
        ts = bpy.context.tool_settings.sculpt
        try:
            bpy.ops.brush.asset_activate(asset_library_type="ESSENTIALS", relative_asset_identifier=f"brushes/essentials_brushes-mesh_sculpt.blend/Brush/{brush}")
        except Exception:
            pass  # keep the current brush when the asset name is unknown
        if ts.brush is not None:
            ts.brush.strength = strength
        ups = getattr(ts, "unified_paint_settings", None) or getattr(bpy.context.tool_settings, "unified_paint_settings", None)
        if ups is not None:
            ups.size = radius_px
        if ts.brush is not None:
            ts.brush.size = radius_px
        allowed = {p.identifier for p in bpy.ops.sculpt.brush_stroke.get_rna_type().properties["stroke"].fixed_type.properties}
        stroke = []
        for i, p in enumerate(points):
            co2 = location_3d_to_region_2d(region, rv3d, Vector(vec3(p, "point")))
            if co2 is None:
                raise BridgeError("NOT_VISIBLE", f"Point {i} is behind the viewport camera.")
            elem = {"name": f"p{i}", "location": Vector(vec3(p, "point")), "mouse": (co2.x, co2.y),
                    "mouse_event": (co2.x, co2.y), "pressure": 1.0, "size": radius_px, "pen_flip": bool(args.get("invert")),
                    "time": i * 0.01, "is_start": i == 0, "x_tilt": 0.0, "y_tilt": 0.0}
            stroke.append({k: v for k, v in elem.items() if k in allowed})  # stroke fields vary by Blender version
        before = [v.co.copy() for v in obj.data.vertices]
        # Blender 5.0.1: an exec-mode stroke silently changes nothing unless it uses the given world
        # locations (override_location) instead of re-raycasting the mouse positions.
        res = bpy.ops.sculpt.brush_stroke(stroke=stroke, mode="INVERT" if args.get("invert") else "NORMAL", override_location=True)
        bpy.ops.object.mode_set(mode="OBJECT")
    moved = sum(1 for v, c in zip(obj.data.vertices, before) if (v.co - c).length > 1e-6)
    return {"result": sorted(res), "brush": ts.brush.name if ts.brush else None, "verticesMoved": moved, "object": object_detail(obj)}
