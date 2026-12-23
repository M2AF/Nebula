// MCP tool surface of the Blender service: names, host policy class, JSON Schemas and the bridge
// operation each tool maps to. The host (not the service) enforces control modes from `class`:
//   read     inspection and cached observations only (allowed in Plan only and Inspect)
//   session  starts, stops, transfers or recovers Blender processes
//   edit     changes the live scene (Edit scene)
//   file     reads or writes project files (open/save/import/export)
//   job      fresh renders and other worker jobs, and job cancellation
//   python   arbitrary Blender Python (Full Python grant only)
// Tool annotations mirror the class for MCP clients, but hosts must not trust them over `class`.

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const bool = description => ({ type: 'boolean', description });
const vec3 = description => ({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description });
const rgba = description => ({ type: 'array', items: { type: 'number', minimum: 0 }, minItems: 3, maxItems: 4, description });
const ref = (description = 'Object handle (o-…) from an earlier result, or exact object name.') => str(description, { minLength: 1, maxLength: 200 });
const requestId = str('Optional idempotency key. Repeating a call with the same key returns the stored result instead of acting twice.', { maxLength: 128 });
const path = description => str(description, { minLength: 1, maxLength: 1024 });
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const treeSpec = {
  type: 'object', additionalProperties: false, required: ['kind'],
  description: 'Node tree: {kind:"material",name}, {kind:"world"}, {kind:"geometry",object,modifier?} or {kind:"geometry",name} for a node group, {kind:"compositor"}.',
  properties: { kind: { enum: ['material', 'world', 'geometry', 'compositor'] }, name: str('Material or node-group name.'), object: ref(), modifier: str('Geometry Nodes modifier name (default "GeometryNodes").') },
};
const socketRef = { anyOf: [{ type: 'string' }, { type: 'integer', minimum: 0 }], description: 'Socket name/identifier or index.' };
const endpoint = object({ node: str('Node name.'), socket: socketRef }, ['node']);

export const TOOLS = [
  // ---------------------------------------------------------------- read
  { name: 'blender_capabilities', class: 'read', op: null,
    description: 'Report the Blender engine, session state, supported modes, render engines, GPU devices, exporters, operations that need a drawn GUI viewport, and tool domains. Call first; works without a running session.',
    inputSchema: object({}) },
  { name: 'blender_session_status', class: 'read', op: null,
    description: 'Current session: state, mode (background/gui), owned process, scene epoch and revision, project file, dirty flag, checkpoints and active jobs.',
    inputSchema: object({}) },
  { name: 'blender_scene_info', class: 'read', op: 'scene.inspect',
    description: 'Inspect the active scene: file, frame range, render engine/resolution, units, active camera, world, collections, materials, and objects (handle, name, type, parent, location, dimensions). Inspect again after any STALE_REVISION error.',
    inputSchema: object({ limit: int('Max objects listed (default 200).', { minimum: 1, maximum: 2000 }), offset: int('Object list offset.', { minimum: 0 }) }) },
  { name: 'blender_object_info', class: 'read', op: 'object.info',
    description: 'Detailed object state: transform (rotation in degrees), world bounds, collections, materials, modifiers, constraints, mesh statistics (evaluated too), camera/light/armature data and animation curves. Optionally evaluate at a frame (scene frame is restored).',
    inputSchema: object({ object: ref(), frame: num('Evaluate at this frame.') }, ['object']) },
  { name: 'blender_graph_info', class: 'read', op: 'graph.info',
    description: 'Inspect a node graph (material, world, Geometry Nodes or compositor): nodes with input values and links.',
    inputSchema: object({ tree: treeSpec }, ['tree']) },
  { name: 'blender_job_status', class: 'read', op: null,
    description: 'State of a render job (queued, preparing, running, completed, failed, cancelled, interrupted). When a completed job produced an image, the image is returned. waitMs waits up to 60 s for completion.',
    inputSchema: object({ jobId: str('Job id from blender_render_start.'), waitMs: int('Wait up to this long for the job to finish.', { minimum: 0, maximum: 60000 }) }, ['jobId']) },
  { name: 'blender_cached_preview', class: 'read', op: null,
    description: 'Return the most recent completed preview image and its scene revision without rendering. Says whether it is stale for the current revision.',
    inputSchema: object({}) },

  // ---------------------------------------------------------------- session
  { name: 'blender_session_start', class: 'session', op: null,
    description: 'Start the Blender session in background (hidden, for scene editing and jobs) or gui (a Blender window the user can also edit; needed for sculpt and viewport capture). Optionally open a .blend. If a session runs in another mode, use blender_session_transfer.',
    inputSchema: object({ mode: { enum: ['background', 'gui'], description: 'Session mode (default background).' }, file: path('Optional .blend inside a granted folder to open.'), trustScripts: bool('Allow the file\'s Python drivers/scripts to run (default false).'), requestId }) },
  { name: 'blender_session_transfer', class: 'session', op: null,
    description: 'Move the live scene to the other mode (background <-> gui). The current state is checkpointed, the old process stops, and the new one loads it: exactly one writer at a time. Object handles survive; a new scene epoch starts.',
    inputSchema: object({ mode: { enum: ['background', 'gui'] }, requestId }, ['mode']) },
  { name: 'blender_session_stop', class: 'session', op: null,
    description: 'Stop the session. Refuses when the scene has unsaved changes newer than the last checkpoint unless discard is true. Never touches Blender processes the service did not start.',
    inputSchema: object({ discard: bool('Stop even with unsaved changes (a checkpoint is still written first).'), requestId }) },
  { name: 'blender_session_recover', class: 'session', op: null,
    description: 'After a crash, a closed window or an unresponsive session, start a new process from the newest checkpoint. Reports which revision was recovered; edits after it are lost.',
    inputSchema: object({ mode: { enum: ['background', 'gui'] }, requestId }) },

  // ---------------------------------------------------------------- file
  { name: 'blender_open', class: 'file', op: 'file.open',
    description: 'Open a .blend file from a granted folder in the session (new scene epoch). The original is never written unless you save over it explicitly.',
    inputSchema: object({ path: path('Path to a .blend file.'), discard: bool('Discard unsaved changes in the current scene.'), trustScripts: bool('Allow the file\'s scripts/drivers to run.'), requestId }, ['path']) },
  { name: 'blender_new', class: 'file', op: 'file.new',
    description: 'Start a new scene from Blender\'s factory startup file (cube, camera, light) or an empty one.',
    inputSchema: object({ empty: bool('Start with no objects.'), discard: bool('Discard unsaved changes.'), requestId }) },
  { name: 'blender_save', class: 'file', op: 'file.save_copy',
    description: 'Save the scene as a .blend in a granted folder (atomic write). Refuses to replace an existing file unless overwrite is true. setAsCurrent makes it the session\'s file and clears the unsaved flag.',
    inputSchema: object({ path: path('Destination .blend path.'), overwrite: bool('Replace an existing file.'), setAsCurrent: bool('Make this the current file.'), requestId }, ['path']) },
  { name: 'blender_checkpoint', class: 'file', op: null,
    description: 'Write a recovery checkpoint of the current scene into the service data folder now.',
    inputSchema: object({ requestId }) },
  { name: 'blender_export', class: 'file', op: 'file.export',
    description: 'Export the scene or listed objects to glb, gltf, fbx, obj, stl or usd in a granted folder.',
    inputSchema: object({ path: path('Destination file (extension must match format; usd uses .usdc).'), format: { enum: ['glb', 'gltf', 'fbx', 'obj', 'stl', 'usd'] }, objects: { type: 'array', items: ref(), maxItems: 500, description: 'Only these objects (default: everything).' }, overwrite: bool('Replace an existing file.'), requestId }, ['path', 'format']) },
  { name: 'blender_import', class: 'file', op: 'file.import',
    description: 'Import glb, gltf, fbx, obj, stl, usd(c/a) or ply from a granted folder into the scene. Returns the new objects with handles.',
    inputSchema: object({ path: path('File to import.'), requestId }, ['path']) },

  // ---------------------------------------------------------------- edit
  { name: 'blender_objects', class: 'edit', op: 'objects',
    description: 'Create, delete, duplicate, transform, rename, parent, show/hide, select, move to a collection, or set RNA properties on objects. Rotations are in degrees. Types: cube, uv_sphere, ico_sphere, cylinder, cone, torus, plane, grid, monkey, empty, camera, light_point, light_sun, light_spot, light_area, text.',
    inputSchema: object({
      action: { enum: ['create', 'delete', 'duplicate', 'transform', 'rename', 'parent', 'visibility', 'select', 'collection', 'set_properties'] },
      object: ref(), objects: { type: 'array', items: ref(), maxItems: 500 },
      type: str('Object type for create.'), name: str('Name for create/duplicate/rename.'), size: num('Size for create (default 2).'),
      body: str('Text for type text.'), energy: num('Light power (W) or sun strength.'),
      location: vec3('Location in metres.'), rotation: vec3('Euler rotation in degrees.'), scale: vec3('Scale factors.'),
      relative: bool('transform: add to location/rotation and multiply scale.'), parent: ref('Parent object; omit/empty to clear.'),
      keepTransform: bool('Keep world transform when parenting (default true).'), linked: bool('duplicate: share mesh data.'),
      hideViewport: bool('Hide in viewport.'), hideRender: bool('Hide in renders.'), extend: bool('select: add to selection.'),
      collection: str('Collection name (created if missing).'), settings: { type: 'object', description: 'set_properties: RNA property values (validated).' },
      requestId,
    }, ['action']) },
  { name: 'blender_mesh', class: 'edit', op: 'mesh',
    description: 'Mesh and modifier editing: add/set/remove/move/apply modifiers (any Blender modifier type and its properties), smooth/flat shading, subdivide, bevel, extrude, triangulate, merge by distance, recalculate normals, set origin, UV unwrap, vertex groups, shape keys, or build a mesh from vertex/face lists.',
    inputSchema: object({
      action: { enum: ['from_data', 'add_modifier', 'set_modifier', 'remove_modifier', 'move_modifier', 'apply_modifier', 'shade', 'subdivide', 'bevel', 'extrude', 'triangulate', 'merge_by_distance', 'recalculate_normals', 'set_origin', 'uv_unwrap', 'vertex_group', 'shape_key'] },
      object: ref(), name: str('Modifier, mesh, vertex group or shape key name.'), modifier: str('Modifier type, e.g. SUBSURF, BEVEL, ARRAY, MIRROR, SOLIDIFY, BOOLEAN, NODES.'),
      settings: { type: 'object', description: 'Modifier properties, e.g. {"levels":2} or {"object":"Cutter","operation":"DIFFERENCE"}.' },
      index: int('move_modifier target index.', { minimum: 0 }), smooth: bool('shade: smooth (default true).'),
      cuts: int('subdivide cuts.', { minimum: 1, maximum: 10 }), width: num('bevel width.'), segments: int('bevel segments.', { minimum: 1, maximum: 32 }),
      offset: vec3('extrude/shape_key offset.'), faces: { type: 'array', maxItems: 400000, description: 'from_data: [[i,j,k,...],...]; extrude: face indices.', items: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 3 }] } },
      removeOriginal: bool('extrude: remove the original faces.'), distance: num('merge distance.'),
      to: { enum: ['geometry', 'bottom', 'world_origin'] }, method: { enum: ['smart_project', 'cube'] },
      vertices: { description: 'from_data: [[x,y,z],...]; vertex_group/shape_key: vertex indices.', type: 'array' },
      edges: { type: 'array', items: { type: 'array', items: { type: 'integer' } } },
      weight: num('vertex_group weight 0..1.'), value: num('shape_key value.'), location: vec3('from_data object location.'), requestId,
    }, ['action']) },
  { name: 'blender_materials', class: 'edit', op: 'materials',
    description: 'Create or change Principled materials (base colour, metallic, roughness, IOR, alpha, transmission, emission, coat, specular, subsurface, sheen), assign them to objects/slots/faces, or add an image texture to an input.',
    inputSchema: object({
      action: { enum: ['create', 'set', 'assign', 'image_texture'] }, material: str('Material name.'), object: ref(),
      baseColor: rgba('Linear RGB(A) 0..1.'), metallic: num('0..1'), roughness: num('0..1'), ior: num('Index of refraction.'), alpha: num('0..1'),
      transmission: num('0..1'), emission: rgba('Emission colour.'), emissionStrength: num('Emission strength.'), coat: num('0..1'),
      specular: num('Specular IOR level.'), subsurface: num('0..1'), sheen: num('0..1'),
      slot: int('Material slot index.', { minimum: 0 }), append: bool('assign: add a new slot.'), faces: { type: 'array', items: { type: 'integer', minimum: 0 } },
      image: path('image_texture: image file in a granted folder.'), input: str('image_texture target input (default "Base Color"; "Normal" adds a normal map).'),
      reuse: bool('create: update an existing material of that name.'), requestId,
    }, ['action', 'material']) },
  { name: 'blender_nodes', class: 'edit', op: 'nodes',
    description: 'Edit node graphs for materials, the world, Geometry Nodes and the compositor: ensure a tree exists, add/remove nodes (by bl_idname, e.g. ShaderNodeTexNoise, GeometryNodeMeshGrid), link/unlink sockets, set input values or node properties, add group interface sockets, and set Geometry Nodes modifier inputs.',
    inputSchema: object({
      action: { enum: ['ensure', 'add', 'remove', 'link', 'unlink', 'set_input', 'set_properties', 'add_interface', 'set_modifier_input'] },
      tree: treeSpec, type: str('Node bl_idname for add.'), name: str('Node or interface socket name.'), node: str('Node name.'),
      location: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, properties: { type: 'object' }, inputs: { type: 'object', description: 'add: input values by socket name.' },
      from: endpoint, to: endpoint, socket: socketRef, value: { description: 'Socket/modifier input value.' },
      inOut: { enum: ['INPUT', 'OUTPUT'] }, socketType: str('e.g. NodeSocketFloat, NodeSocketGeometry, NodeSocketVector.'), default: { description: 'Interface default.' }, requestId,
    }, ['action', 'tree']) },
  { name: 'blender_animation', class: 'edit', op: 'animation',
    description: 'Keyframe animation for objects or armature bones: insert/delete keys on any property path (rotation_euler values in degrees), set interpolation, or clear animation. Frame range and fps are in blender_scene_settings.',
    inputSchema: object({
      action: { enum: ['insert_key', 'delete_key', 'set_interpolation', 'clear'] }, object: ref(), bone: str('Pose bone name.'),
      path: str('Property path, e.g. location, rotation_euler, scale, hide_render.'), frame: num('Frame number.'), index: int('Component index (-1 = all).'),
      value: { description: 'Value to set before keying.' }, degrees: bool('Treat rotation values as degrees (default true).'),
      interpolation: { enum: ['BEZIER', 'LINEAR', 'CONSTANT'] }, requestId,
    }, ['action', 'object']) },
  { name: 'blender_rig', class: 'edit', op: 'rig',
    description: 'Armatures: create with bones, add bones (head/tail in armature space, parent, connect), bind a mesh with automatic/envelope/empty weights, pose bones (degrees) with optional keyframes, reset pose.',
    inputSchema: object({
      action: { enum: ['create_armature', 'add_bones', 'bind', 'pose', 'reset_pose'] }, name: str('Armature name.'),
      armature: ref('Armature object.'), object: ref('bind: the mesh object.'), location: vec3('Armature location.'),
      bones: { type: 'array', maxItems: 500, items: object({ name: str('Bone name.'), head: vec3('Head.'), tail: vec3('Tail.'), parent: str('Parent bone.'), connect: bool('Connect to parent.') }, ['name']) },
      method: { enum: ['auto', 'envelope', 'empty'] }, bone: str('Bone to pose.'), rotation: vec3('Degrees.'), scale: vec3('Scale.'), keyFrame: num('Insert pose keys at this frame.'), requestId,
    }, ['action']) },
  { name: 'blender_scene_settings', class: 'edit', op: 'scene.settings',
    description: 'Scene settings: current frame, frame range, fps, render engine, resolution, units, active camera, world colour/strength, colour management, or validated raw render settings.',
    inputSchema: object({
      frame: num('Current frame.'), frameStart: int('Start frame.'), frameEnd: int('End frame.'), fps: int('Frames per second.'),
      engine: { enum: ['BLENDER_WORKBENCH', 'BLENDER_EEVEE', 'CYCLES'] }, resolution: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
      resolutionPercent: int('1..100'), units: { enum: ['NONE', 'METRIC', 'IMPERIAL'] }, unitScale: num('Unit scale.'), activeCamera: ref(),
      worldColor: rgba('World background colour.'), worldStrength: num('World strength.'), viewTransform: str('e.g. AgX, Standard, Filmic.'),
      look: str('Look name.'), exposure: num('Exposure.'), settings: { type: 'object', description: 'Raw scene.render properties.' }, requestId,
    }) },
  { name: 'blender_cameras_lights', class: 'edit', op: 'cameras_lights',
    description: 'Point a camera or light at an object or point, frame objects with a camera (optionally from a direction), or set camera/light properties (lens, type, ortho_scale, energy, color, size, spot_size_degrees, ...).',
    inputSchema: object({
      action: { enum: ['look_at', 'frame_objects', 'set'] }, object: ref('Camera or light.'),
      target: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }], description: 'Object or [x,y,z].' },
      objects: { type: 'array', items: ref() }, direction: vec3('View direction for frame_objects.'), margin: num('Framing margin (default 1.1).'),
      makeActive: bool('Make the camera active.'), settings: { type: 'object' }, requestId,
    }, ['action', 'object']) },
  { name: 'blender_sculpt', class: 'edit', op: 'sculpt',
    description: 'GUI sessions only: sculpt a mesh with a brush stroke through world-space surface points. Fails with CONTEXT_UNAVAILABLE in background mode; transfer to gui first.',
    inputSchema: object({ object: ref(), points: { type: 'array', minItems: 2, maxItems: 2000, items: vec3('Surface point.') }, brush: str('Brush asset name (default Draw).'),
      radius: int('Brush radius in pixels.', { minimum: 1, maximum: 1000 }), strength: num('0..1'), invert: bool('Invert the brush.'), requestId }, ['object', 'points']) },

  // ---------------------------------------------------------------- jobs
  { name: 'blender_render_start', class: 'job', op: null,
    description: 'Start a render job on a snapshot of the current scene in a separate Blender worker; returns a job id at once. kind contact_sheet renders several angles into one image for visual checking; still renders the active camera; animation renders a frame range to PNGs plus a filmstrip. Use blender_job_status (waitMs) to get the image.',
    inputSchema: object({
      kind: { enum: ['contact_sheet', 'still', 'animation'] }, engine: { enum: ['BLENDER_WORKBENCH', 'BLENDER_EEVEE', 'CYCLES'] },
      device: { enum: ['CPU', 'GPU'], description: 'GPU needs a host GPU grant.' }, width: int('Still/animation width.', { minimum: 16, maximum: 8192 }),
      height: int('Still/animation height.', { minimum: 16, maximum: 8192 }), samples: int('Cycles samples.', { minimum: 1, maximum: 65536 }),
      camera: ref('Camera for still/animation.'), frame: num('Frame for still.'), frameStart: int('Animation start.'), frameEnd: int('Animation end.'),
      frameStep: int('Animation step.', { minimum: 1 }), views: { type: 'array', items: { enum: ['front', 'back', 'right', 'left', 'top', 'bottom', 'iso', 'iso_back'] }, maxItems: 8 },
      objects: { type: 'array', items: ref(), description: 'contact_sheet: frame only these.' }, requestId,
    }, ['kind']) },
  { name: 'blender_viewport_capture', class: 'job', op: 'viewport.capture',
    description: 'GUI sessions only: capture the live 3D viewport as the user sees it (fast). Fails with CONTEXT_UNAVAILABLE in background mode.',
    inputSchema: object({ width: int('Width.', { minimum: 64, maximum: 4096 }), height: int('Height.', { minimum: 64, maximum: 4096 }), requestId }) },
  { name: 'blender_job_cancel', class: 'job', op: null,
    description: 'Cancel a queued or running job. Running workers are stopped; only processes the service started are touched.',
    inputSchema: object({ jobId: str('Job id.'), requestId }, ['jobId']) },

  // ---------------------------------------------------------------- python
  { name: 'blender_python', class: 'python', op: 'python',
    description: 'Run Blender Python (bpy) in the live session. Set `result` to return JSON. stdout/stderr are captured. A checkpoint is written first. The code runs with the user\'s full OS rights and cannot be interrupted once started; prefer structured tools.',
    inputSchema: object({ code: str('Python source.', { minLength: 1, maxLength: 200000 }), requestId }, ['code']) },
];

export const TOOL_INDEX = new Map(TOOLS.map(t => [t.name, t]));

const ANNOTATIONS = {
  read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  session: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  edit: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  file: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  job: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  python: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};

/** MCP tools/list entries. `_meta.nebula.class` is the host policy input. */
export function listTools() {
  return TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema,
    annotations: { title: t.name.replace(/^blender_/, 'Blender ').replace(/_/g, ' '), ...ANNOTATIONS[t.class] },
    _meta: { nebula: { class: t.class } } }));
}
