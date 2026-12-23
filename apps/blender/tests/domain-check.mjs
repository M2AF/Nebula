// O3 domain fixtures: every advertised domain proven against the real Blender through the MCP service.
// Proofs are measured effects (evaluated geometry, frame evaluation, deformation, rendered pixels,
// export/import bounds), not success codes.
//
//   node apps/blender/tests/domain-check.mjs [--blender <exe>]
//
// Evidence: %TEMP%/nebula-checks/blender/domain-check.json and capability matrix rows.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from './service-check.mjs';
import { checkDir } from '../../../check-output.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = checkDir('blender');
const close = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const near3 = (a, b, eps = 1e-3) => a && b && a.every((x, i) => close(x, b[i], eps));

// Mean RGB of a PNG region, measured inside Blender (no PNG decoder needed in Node).
const statsCode = (rel, box = [0.25, 0.25, 0.75, 0.75]) => `import bpy, numpy as np, os
img = bpy.data.images.load(os.path.join(${JSON.stringify('__ROOT__')}, ${JSON.stringify(rel)}))
w, h = img.size
px = np.empty(w * h * 4, dtype=np.float32); img.pixels.foreach_get(px); px = px.reshape(h, w, 4)
x0, y0, x1, y1 = [int(v) for v in (${box[0]} * w, ${box[1]} * h, ${box[2]} * w, ${box[3]} * h)]
m = px[y0:y1, x0:x1, :3].reshape(-1, 3).mean(axis=0)
bpy.data.images.remove(img)
result = [round(float(v), 4) for v in m]`;

async function main() {
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'nebula-blender-dom-'));
  const project = join(work, 'project');
  const matrix = []; const checks = [];
  let domain = 'setup';
  const check = (name, pass, detail) => {
    checks.push({ domain, name, pass: !!pass, ...(detail === undefined ? {} : { detail }) });
    if (!pass) console.log(`  FAIL [${domain}] ${name} ${JSON.stringify(detail ?? '').slice(0, 500)}`);
  };
  const result = { checks, matrix };
  let A;
  try {
    A = await connect({ dataDir: join(work, 'data'), projectRoot: project });
    const call = async (name, args) => { const r = await A.call(name, args); if (r.isError) r._err = `${r.error.code}: ${r.error.message}`; return r; };
    const py = async code => { const r = await call('blender_python', { code: code.replaceAll('__ROOT__', project.replaceAll('\\', '/')) }); return r.ok ? r.result.result : { error: r._err }; };
    const info = (object, frame) => call('blender_object_info', frame === undefined ? { object } : { object, frame });
    const renderStill = async (rel, args = {}) => {
      const j = await call('blender_render_start', { kind: 'still', engine: 'BLENDER_WORKBENCH', width: 160, height: 120, ...args });
      const done = await call('blender_job_status', { jobId: j.result.job.jobId, waitMs: 60000 });
      if (done.result.state !== 'completed') return { error: done.result.error };
      writeFileSync(join(project, rel), Buffer.from(done.image.data, 'base64'));
      return done;
    };
    await call('blender_session_start', { mode: 'background' });
    await call('blender_new', { empty: true, discard: true });

    // ---------------------------------------------------------------- objects
    domain = 'objects';
    const types = ['cube', 'uv_sphere', 'ico_sphere', 'cylinder', 'cone', 'torus', 'plane', 'grid', 'monkey', 'empty', 'camera', 'light_point', 'light_sun', 'light_spot', 'light_area', 'text'];
    const made = {};
    for (const [i, type] of types.entries()) {
      const r = await call('blender_objects', { action: 'create', type, name: `T_${type}`, location: [i * 3, 0, 0], size: 1 });
      made[type] = r.result?.created;
      check(`create ${type}`, r.ok && r.result.created.name === `T_${type}` && near3(r.result.created.location, [i * 3, 0, 0]), r._err);
    }
    const parentR = await call('blender_objects', { action: 'parent', object: 'T_cube', parent: 'T_empty' });
    check('parent keeps world transform', parentR.ok && near3(parentR.result.object.worldLocation, [0, 0, 0]) && parentR.result.object.parent === 'T_empty', parentR.result?.object);
    const dupL = await call('blender_objects', { action: 'duplicate', object: 'T_monkey', linked: true, name: 'MonkeyLinked', location: [0, 5, 0] });
    const dupC = await call('blender_objects', { action: 'duplicate', object: 'T_monkey', name: 'MonkeyCopy', location: [3, 5, 0] });
    check('linked duplicate shares mesh, copy does not', dupL.result?.created.mesh.users === 2 && dupC.result?.created.mesh.users === 1 && dupL.result.created.handle !== made.monkey.handle);
    const coll = await call('blender_objects', { action: 'collection', object: 'MonkeyCopy', collection: 'Props' });
    check('move to new collection', coll.ok && coll.result.object.collections.join() === 'Props');
    const vis = await call('blender_objects', { action: 'visibility', object: 'MonkeyCopy', hideRender: true });
    check('hide in render', vis.ok && vis.result.object.hideRender === true);
    const rel = await call('blender_objects', { action: 'transform', object: 'MonkeyCopy', location: [1, 0, 0], rotation: [0, 0, 90], relative: true });
    check('relative transform', rel.ok && near3(rel.result.object.location, [4, 5, 0]) && close(rel.result.object.rotationDegrees[2], 90, 1e-2), rel.result?.object.location);
    const props = await call('blender_objects', { action: 'set_properties', object: 'T_cube', settings: { display_type: 'WIRE' } });
    const badProp = await call('blender_objects', { action: 'set_properties', object: 'T_cube', settings: { nonsense: 1 } });
    check('validated RNA set_properties', props.ok && badProp.isError && badProp.error.code === 'BAD_ARGS');
    const del = await call('blender_objects', { action: 'delete', objects: ['MonkeyLinked', 'T_text'] });
    const afterDel = await call('blender_scene_info', {});
    check('delete objects', del.ok && !afterDel.result.objects.some(o => ['MonkeyLinked', 'T_text'].includes(o.name)));
    matrix.push({ domain, tool: 'blender_objects', status: 'structured', proof: '16 object types, parent keep-world, linked vs copied data, collections, visibility, relative transform, RNA set, delete' });

    // ---------------------------------------------------------------- mesh + modifiers
    domain = 'mesh';
    await call('blender_new', { empty: true, discard: true });
    const pyr = await call('blender_mesh', { action: 'from_data', name: 'Pyramid', vertices: [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0], [0, 0, 1.5]], faces: [[3, 2, 1, 0], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]] });
    check('mesh from data', pyr.ok && pyr.result.created.mesh.vertices === 5 && pyr.result.created.mesh.faces === 5, pyr._err);
    await call('blender_objects', { action: 'create', type: 'cube', name: 'Box', size: 2 });
    const sub = await call('blender_mesh', { action: 'add_modifier', object: 'Box', modifier: 'SUBSURF', settings: { levels: 2 } });
    check('SUBSURF evaluated geometry', sub.ok && sub.result.object.mesh.vertices === 8 && sub.result.object.mesh.evaluated.vertices === 98, sub.result?.object.mesh);
    const arr = await call('blender_mesh', { action: 'add_modifier', object: 'Box', modifier: 'ARRAY', settings: { count: 3 } });
    check('ARRAY multiplies evaluated geometry', arr.ok && arr.result.object.mesh.evaluated.vertices === 98 * 3 && close(arr.result.object.dimensions[0], 3 * arr.result.object.dimensions[1], 1e-2), arr.result?.object.mesh.evaluated);
    const subName = sub.result.modifier.name, arrName = arr.result.modifier.name;
    const mv = await call('blender_mesh', { action: 'move_modifier', object: 'Box', name: arrName, index: 0 });
    check('reorder modifiers', mv.ok && mv.result.object.modifiers.map(m => m.type).join() === 'ARRAY,SUBSURF');
    await call('blender_mesh', { action: 'remove_modifier', object: 'Box', name: arrName });
    const applied = await call('blender_mesh', { action: 'apply_modifier', object: 'Box', name: subName });
    check('apply modifier bakes geometry', applied.ok && applied.result.object.mesh.vertices === 98 && applied.result.object.modifiers.length === 0, applied._err ?? applied.result?.object.mesh);
    await call('blender_objects', { action: 'create', type: 'cube', name: 'Cutter', size: 1, location: [1, 1, 1] });
    const boolR = await call('blender_mesh', { action: 'add_modifier', object: 'Box', modifier: 'BOOLEAN', settings: { object: 'Cutter', operation: 'DIFFERENCE' } });
    check('BOOLEAN with object reference changes evaluated mesh', boolR.ok && boolR.result.object.mesh.evaluated.vertices !== 98, boolR._err ?? boolR.result?.object.mesh.evaluated);
    await call('blender_objects', { action: 'create', type: 'cube', name: 'Edit', size: 2, location: [6, 0, 0] });
    const sd = await call('blender_mesh', { action: 'subdivide', object: 'Edit', cuts: 1 });
    check('bmesh subdivide', sd.ok && sd.result.object.mesh.vertices === 26, sd.result?.object.mesh.vertices);
    const tri = await call('blender_mesh', { action: 'triangulate', object: 'Edit' });
    check('triangulate', tri.ok && tri.result.object.mesh.faces === tri.result.object.mesh.triangles && tri.result.object.mesh.faces === 48, tri.result?.object.mesh);
    await call('blender_objects', { action: 'create', type: 'cube', name: 'Bev', size: 2, location: [9, 0, 0] });
    const bev = await call('blender_mesh', { action: 'bevel', object: 'Bev', width: 0.2, segments: 2 });
    check('bevel adds geometry', bev.ok && bev.result.object.mesh.vertices > 8, bev._err ?? bev.result?.object.mesh.vertices);
    await call('blender_objects', { action: 'create', type: 'plane', name: 'Ext', size: 2, location: [12, 0, 0] });
    const ext = await call('blender_mesh', { action: 'extrude', object: 'Ext', offset: [0, 0, 1] });
    check('extrude', ext.ok && ext.result.object.mesh.vertices === 8 && close(ext.result.object.dimensions[2], 1), ext._err ?? ext.result?.object);
    const dupMesh = await call('blender_mesh', { action: 'from_data', name: 'Dups', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0.00001]], faces: [[0, 1, 2]] });
    const merge = await call('blender_mesh', { action: 'merge_by_distance', object: 'Dups', distance: 0.001 });
    check('merge by distance', dupMesh.ok && merge.ok && merge.result.removedVertices === 1, merge.result);
    const ori = await call('blender_mesh', { action: 'set_origin', object: 'Ext', to: 'bottom' });
    check('origin to bottom keeps world bounds', ori.ok && close(ori.result.object.location[2], 0) && near3(ori.result.object.worldBounds.min, [11, -1, 0]), ori.result?.object);
    const uv = await call('blender_mesh', { action: 'uv_unwrap', object: 'Edit' });
    check('UV smart project', uv.ok && uv.result.object.mesh.uvLayers.length >= 1, uv._err);
    const sm = await call('blender_mesh', { action: 'shade', object: 'Edit', smooth: true });
    check('smooth shading', sm.ok && sm.result.object.mesh.smoothFaces === sm.result.object.mesh.faces);
    const vg = await call('blender_mesh', { action: 'vertex_group', object: 'Edit', name: 'Top', vertices: [0, 1, 2], weight: 0.5 });
    check('vertex group', vg.ok && vg.result.object.mesh.vertexGroups.includes('Top'));
    const sk = await call('blender_mesh', { action: 'shape_key', object: 'Bev', name: 'Lift', offset: [0, 0, 1], value: 1 });
    const skInfo = await info('Bev');
    check('shape key deforms evaluated mesh', sk.ok && skInfo.result.mesh.shapeKeys.join() === 'Basis,Lift' && close(skInfo.result.worldBounds.min[2], 0, 1e-2), skInfo.result?.worldBounds);
    const shared = await call('blender_objects', { action: 'duplicate', object: 'Edit', linked: true, name: 'EditLinked' });
    const refuse = await call('blender_mesh', { action: 'subdivide', object: 'Edit' });
    check('refuses to edit shared mesh data', shared.ok && refuse.isError && refuse.error.code === 'SHARED_DATA');
    matrix.push({ domain: 'mesh + modifiers', tool: 'blender_mesh', status: 'structured', proof: 'from_data, SUBSURF/ARRAY/BOOLEAN evaluated counts, reorder, apply, subdivide/triangulate/bevel/extrude/merge, origin, UV, smooth, vertex group, shape key, shared-data refusal' });

    // ---------------------------------------------------------------- materials (rendered proof)
    domain = 'materials';
    await call('blender_new', { empty: true, discard: true });
    await call('blender_objects', { action: 'create', type: 'plane', name: 'Card', size: 4 });
    await call('blender_objects', { action: 'create', type: 'camera', name: 'Cam', location: [0, 0, 6] });
    await call('blender_scene_settings', { activeCamera: 'Cam', engine: 'BLENDER_WORKBENCH' });
    const red = await call('blender_materials', { action: 'create', material: 'Red', baseColor: [0.9, 0.02, 0.02], metallic: 0.1, roughness: 0.3, object: 'Card' });
    check('principled values stored', red.ok && close(red.result.material.principled.roughness, 0.3) && close(red.result.material.principled.baseColor[0], 0.9), red._err);
    const r1 = await renderStill('red.png');
    const redStats = await py(statsCode('red.png'));
    check('Workbench render shows material colour', !r1.error && redStats[0] > 0.45 && redStats[0] > 2 * redStats[1] && redStats[0] > 2 * redStats[2], redStats);
    const setR = await call('blender_materials', { action: 'set', material: 'Red', baseColor: [0.02, 0.02, 0.9] });
    await renderStill('blue.png');
    const blueStats = await py(statsCode('blue.png'));
    check('material change re-renders', setR.ok && blueStats[2] > 0.45 && blueStats[2] > 2 * blueStats[0] && blueStats[2] > 2 * blueStats[1], blueStats);
    await py(`import bpy
img = bpy.data.images.new("checker", 64, 64); img.generated_type = "COLOR_GRID"
img.filepath_raw = r"__ROOT__/checker.png"; img.file_format = "PNG"; img.save(); bpy.data.images.remove(img)
result = True`);
    const tex = await call('blender_materials', { action: 'image_texture', material: 'Red', image: 'checker.png' });
    check('image texture linked to Base Color', tex.ok && tex.result.material.linkedInputs.includes('Base Color'), tex._err);
    await call('blender_objects', { action: 'create', type: 'cube', name: 'TwoMat', location: [5, 0, 0] });
    await call('blender_materials', { action: 'create', material: 'Green', baseColor: [0, 1, 0], object: 'TwoMat' });
    const faces = await call('blender_materials', { action: 'assign', material: 'Red', object: 'TwoMat', append: true, faces: [0, 1] });
    check('per-face material slots', faces.ok && faces.result.object.materials.join() === 'Green,Red', faces.result?.object.materials);
    const glass = await call('blender_materials', { action: 'create', material: 'Glass', transmission: 1, ior: 1.45, roughness: 0, alpha: 0.5 });
    check('transmission/IOR/alpha', glass.ok && close(glass.result.material.principled.transmission, 1) && close(glass.result.material.principled.ior, 1.45));
    matrix.push({ domain, tool: 'blender_materials', status: 'structured', proof: 'Principled inputs, Workbench render pixel colour before/after edit, image texture link, per-face slots, transmission/IOR/alpha' });

    // ---------------------------------------------------------------- nodes: shader, world, geometry, compositor
    domain = 'nodes';
    const noise = await call('blender_nodes', { action: 'add', tree: { kind: 'material', name: 'Green' }, type: 'ShaderNodeTexNoise', name: 'Noise', inputs: { Scale: 12 } });
    const link = await call('blender_nodes', { action: 'link', tree: { kind: 'material', name: 'Green' }, from: { node: 'Noise', socket: 'Fac' }, to: { node: 'Principled BSDF', socket: 'Roughness' } });
    check('shader node add + link', noise.ok && link.ok && link.result.graph.links.some(l => l.from[0] === 'Noise' && l.to[1] === 'Roughness'), link._err);
    const badLink = await call('blender_nodes', { action: 'add', tree: { kind: 'material', name: 'Green' }, type: 'NotARealNode' });
    check('invalid node type rejected', badLink.isError && badLink.error.code === 'BAD_ARGS');
    const world = await call('blender_scene_settings', { worldColor: [0.2, 0.4, 0.8], worldStrength: 0.5 });
    const wInfo = await call('blender_graph_info', { tree: { kind: 'world' } });
    const bg = wInfo.result?.nodes.find(n => n.type === 'ShaderNodeBackground');
    check('world background colour', world.ok && bg && near3(bg.inputs[0].value.slice(0, 3), [0.2, 0.4, 0.8]), bg?.inputs?.[0]);

    await call('blender_objects', { action: 'create', type: 'cube', name: 'GN', size: 2, location: [10, 0, 0] });
    const gt = { kind: 'geometry', object: 'GN' };
    const ens = await call('blender_nodes', { action: 'ensure', tree: gt });
    const sdn = await call('blender_nodes', { action: 'add', tree: gt, type: 'GeometryNodeSubdivideMesh', name: 'Subdiv', location: [0, 0] });
    await call('blender_nodes', { action: 'link', tree: gt, from: { node: 'Group Input', socket: 0 }, to: { node: 'Subdiv', socket: 'Mesh' } });
    await call('blender_nodes', { action: 'link', tree: gt, from: { node: 'Subdiv', socket: 'Mesh' }, to: { node: 'Group Output', socket: 0 } });
    const gnInfo1 = await info('GN');
    check('Geometry Nodes subdivide changes evaluated mesh', ens.ok && sdn.ok && gnInfo1.result.mesh.vertices === 8 && gnInfo1.result.mesh.evaluated.vertices === 26, gnInfo1.result?.mesh);
    const iface = await call('blender_nodes', { action: 'add_interface', tree: gt, name: 'Level', socketType: 'NodeSocketInt', inOut: 'INPUT', default: 1 });
    await call('blender_nodes', { action: 'link', tree: gt, from: { node: 'Group Input', socket: 'Level' }, to: { node: 'Subdiv', socket: 'Level' } });
    const setIn = await call('blender_nodes', { action: 'set_modifier_input', tree: gt, socket: 'Level', value: 2 });
    check('group input drives procedural output', iface.ok && setIn.ok && setIn.result.object.mesh.evaluated.vertices === 98, setIn._err ?? setIn.result?.object.mesh.evaluated);

    await call('blender_new', { empty: true, discard: true });
    await call('blender_objects', { action: 'create', type: 'camera', name: 'Cam', location: [0, 0, 6] });
    await call('blender_scene_settings', { activeCamera: 'Cam', engine: 'BLENDER_WORKBENCH', worldColor: [0.02, 0.02, 0.02] });
    await renderStill('comp-before.png');
    const darkStats = await py(statsCode('comp-before.png'));
    const ct = { kind: 'compositor' };
    const cEns = await call('blender_nodes', { action: 'ensure', tree: ct });
    const inv = await call('blender_nodes', { action: 'add', tree: ct, type: 'CompositorNodeInvert', name: 'Invert' });
    const cg = cEns.result;
    const rl = cg?.nodes.find(n => n.type === 'CompositorNodeRLayers')?.name;
    const outNode = cg?.nodes.find(n => n.type === 'NodeGroupOutput' || n.type === 'CompositorNodeComposite')?.name;
    await call('blender_nodes', { action: 'link', tree: ct, from: { node: rl, socket: 'Image' }, to: { node: 'Invert', socket: 'Color' } });
    const cl = await call('blender_nodes', { action: 'link', tree: ct, from: { node: 'Invert', socket: 0 }, to: { node: outNode, socket: 0 } });
    await renderStill('comp-after.png');
    const invStats = await py(statsCode('comp-after.png'));
    check('compositor invert changes rendered pixels', cEns.ok && inv.ok && cl.ok && darkStats[0] < 0.3 && invStats[0] > 0.6, { tree: cg?.type, darkStats, invStats, err: cl._err ?? inv._err });
    matrix.push({ domain: 'nodes', tool: 'blender_nodes + blender_graph_info', status: 'structured', proof: 'shader add/link, invalid type refusal, world background, Geometry Nodes evaluated 8->26->98 via group input, compositor invert verified on render pixels' });

    // ---------------------------------------------------------------- animation
    domain = 'animation';
    await call('blender_new', { empty: true, discard: true });
    await call('blender_objects', { action: 'create', type: 'cube', name: 'Mover', size: 1 });
    await call('blender_scene_settings', { frameStart: 1, frameEnd: 20, fps: 24 });
    await call('blender_animation', { action: 'insert_key', object: 'Mover', path: 'location', frame: 1, value: [0, 0, 0] });
    const k2 = await call('blender_animation', { action: 'insert_key', object: 'Mover', path: 'location', frame: 20, value: [0, 0, 4], interpolation: 'LINEAR' });
    await call('blender_animation', { action: 'insert_key', object: 'Mover', path: 'rotation_euler', frame: 1, value: [0, 0, 0] });
    await call('blender_animation', { action: 'insert_key', object: 'Mover', path: 'rotation_euler', frame: 20, value: [0, 0, 90] });
    await call('blender_animation', { action: 'set_interpolation', object: 'Mover', interpolation: 'LINEAR' });
    const f10 = await info('Mover', 10);
    check('keyframes evaluate linearly at frame 10', k2.ok && close(f10.result.location[2], 4 * 9 / 19, 1e-3) && close(f10.result.rotationDegrees[2], 90 * 9 / 19, 1e-2), f10.result?.location);
    check('animation curves reported', f10.result.animation?.curves.length === 6 && f10.result.animation.curves[0].interpolation === 'LINEAR', f10.result?.animation);
    const delK = await call('blender_animation', { action: 'delete_key', object: 'Mover', path: 'location', frame: 20 });
    const f10b = await info('Mover', 10);
    check('delete key changes evaluation', delK.ok && close(f10b.result.location[2], 0), f10b.result?.location);
    await call('blender_animation', { action: 'insert_key', object: 'Mover', path: 'location', frame: 20, value: [0, 0, 4] });
    await call('blender_objects', { action: 'create', type: 'camera', name: 'Cam', location: [8, -8, 6] });
    await call('blender_cameras_lights', { action: 'look_at', object: 'Cam', target: [0, 0, 2] });
    await call('blender_scene_settings', { activeCamera: 'Cam' });
    const aj = await call('blender_render_start', { kind: 'animation', frameStart: 1, frameEnd: 20, frameStep: 5, width: 160, height: 120 });
    const ad = await call('blender_job_status', { jobId: aj.result.job.jobId, waitMs: 60000 });
    check('animation render job: frames + filmstrip', ad.result.state === 'completed' && ad.result.result.frames === 4 && ad.result.artifacts.filter(a => a.kind === 'frame').length === 4 && !!ad.image, ad.result.error ?? ad.result.result);
    if (ad.image) writeFileSync(join(outDir, 'domain-filmstrip.png'), Buffer.from(ad.image.data, 'base64'));
    matrix.push({ domain, tool: 'blender_animation', status: 'structured', proof: 'location/rotation keys (degrees), linear interpolation evaluated at frame 10, delete key, animation job frames + filmstrip' });

    // ---------------------------------------------------------------- rigging
    domain = 'rigging';
    await call('blender_new', { empty: true, discard: true });
    await call('blender_objects', { action: 'create', type: 'cylinder', name: 'Arm', size: 1, location: [0, 0, 1], scale: [0.4, 0.4, 2] });
    await call('blender_mesh', { action: 'subdivide', object: 'Arm', cuts: 4 });
    await call('blender_python', { code: 'import bpy\no=bpy.data.objects["Arm"]\no.data.transform(o.matrix_basis)\no.matrix_basis.identity()\nresult=True' });
    const rig = await call('blender_rig', { action: 'create_armature', name: 'Rig', bones: [{ name: 'Upper', head: [0, 0, 0], tail: [0, 0, 1] }, { name: 'Lower', head: [0, 0, 1], tail: [0, 0, 2], parent: 'Upper', connect: true }] });
    check('armature with bone chain', rig.ok && rig.result.armature.armature.bones.length === 2 && rig.result.armature.armature.bones[1].parent === 'Upper', rig._err);
    const bind = await call('blender_rig', { action: 'bind', object: 'Arm', armature: 'Rig', method: 'auto' });
    check('automatic weights', bind.ok && bind.result.weightedVerticesPerGroup.Upper > 0 && bind.result.weightedVerticesPerGroup.Lower > 0, bind._err ?? bind.result?.weightedVerticesPerGroup);
    const before = (await info('Arm', 1)).result;
    const pose = await call('blender_rig', { action: 'pose', armature: 'Rig', bone: 'Lower', rotation: [60, 0, 0], keyFrame: 1 });
    const after = (await info('Arm', 1)).result;
    check('pose deforms the bound mesh', pose.ok && after.worldBounds.max[1] - before.worldBounds.max[1] > 0.3 || before.worldBounds.min[1] - after.worldBounds.min[1] > 0.3, { before: before.worldBounds, after: after.worldBounds });
    const reset = await call('blender_rig', { action: 'reset_pose', armature: 'Rig' });
    check('reset pose', reset.ok);
    matrix.push({ domain, tool: 'blender_rig', status: 'structured', proof: 'bone chain, automatic weights per bone, pose rotation deforms evaluated mesh bounds, pose keys, reset' });

    // ---------------------------------------------------------------- scene, cameras and lights
    domain = 'scene+cameras+lights';
    const ss = await call('blender_scene_settings', { resolution: [1280, 720], resolutionPercent: 50, units: 'METRIC', unitScale: 1, viewTransform: 'Standard', exposure: 0.5 });
    check('scene settings', ss.ok && ss.result.resolution.join() === '1280,720,50' && ss.result.viewTransform === 'Standard', ss._err);
    await call('blender_objects', { action: 'create', type: 'camera', name: 'Shot', location: [0, -10, 3] });
    const fr = await call('blender_cameras_lights', { action: 'frame_objects', object: 'Shot', objects: ['Arm'], direction: [0, 1, -0.2] });
    check('frame objects with camera', fr.ok && fr.result.object.camera.active === true, fr._err);
    const lens = await call('blender_cameras_lights', { action: 'set', object: 'Shot', settings: { lens: 85, type: 'PERSP' } });
    check('camera lens', lens.ok && close(lens.result.object.camera.lens, 85));
    await call('blender_objects', { action: 'create', type: 'light_spot', name: 'Key', location: [4, -4, 6] });
    const look = await call('blender_cameras_lights', { action: 'look_at', object: 'Key', target: 'Arm' });
    const lset = await call('blender_cameras_lights', { action: 'set', object: 'Key', settings: { energy: 800, color: [1, 0.9, 0.8], spot_size_degrees: 40 } });
    check('light aim + properties', look.ok && lset.ok && lset.result.object.light.energy === 800 && close(lset.result.object.light.spotSizeDegrees, 40, 1e-2), lset._err ?? lset.result?.object.light);
    matrix.push({ domain: 'cameras + lights + scene', tool: 'blender_cameras_lights + blender_scene_settings', status: 'structured', proof: 'framing, lens, look-at, light energy/colour/spot size, resolution/units/colour management' });

    // ---------------------------------------------------------------- import / export round trips
    domain = 'import+export';
    await call('blender_new', { empty: true, discard: true });
    await call('blender_objects', { action: 'create', type: 'monkey', name: 'Suzanne', size: 2, location: [1, 2, 3] });
    const src = (await info('Suzanne')).result.worldBounds;
    for (const [fmt, ext] of [['glb', 'glb'], ['gltf', 'gltf'], ['fbx', 'fbx'], ['obj', 'obj'], ['stl', 'stl'], ['usd', 'usdc']]) {
      const ex = await call('blender_export', { path: `io/suz.${ext}`, format: fmt });
      await call('blender_new', { empty: true, discard: true });
      const im = await call('blender_import', { path: `io/suz.${ext}` });
      const mesh = im.result?.imported.find(o => o.type === 'MESH');
      const back = mesh && (await info(mesh.handle)).result.worldBounds;
      check(`${fmt} export -> import keeps world bounds`, ex.ok && im.ok && back && near3(back.min, src.min, 2e-3) && near3(back.max, src.max, 2e-3), ex._err ?? im._err ?? { src, back });
      await call('blender_new', { empty: true, discard: true });
      await call('blender_objects', { action: 'create', type: 'monkey', name: 'Suzanne', size: 2, location: [1, 2, 3] });
    }
    const exists = await call('blender_export', { path: 'io/suz.glb', format: 'glb' });
    check('export refuses to overwrite without flag', exists.isError && exists.error.code === 'EXISTS');
    matrix.push({ domain: 'import/export', tool: 'blender_export + blender_import', status: 'structured', proof: 'glb, gltf, fbx, obj, stl, usd round trips keep world bounds; overwrite refusal' });

    // ---------------------------------------------------------------- python-only domains (no structured tool yet)
    domain = 'python-only';
    await call('blender_new', { empty: true, discard: true });
    const gp = await py(`import bpy
gpd = bpy.data.grease_pencils_v3.new("Sketch") if hasattr(bpy.data, "grease_pencils_v3") else bpy.data.grease_pencils.new("Sketch")
obj = bpy.data.objects.new("Sketch", gpd); bpy.context.scene.collection.objects.link(obj)
layer = gpd.layers.new("Lines"); frame = layer.frames.new(1)
drawing = frame.drawing; drawing.add_strokes([4])
pts = drawing.strokes[0].points
for i, p in enumerate(pts): p.position = (i, 0, (i % 2) * 0.5)
result = {"type": obj.type, "strokes": len(drawing.strokes), "points": len(pts)}`);
    check('grease pencil stroke data', gp.type === 'GREASEPENCIL' && gp.strokes === 1 && gp.points === 4, gp);
    const vse = await py(`import bpy
sc = bpy.context.scene
if not sc.sequence_editor: sc.sequence_editor_create()
strips = sc.sequence_editor.strips if hasattr(sc.sequence_editor, "strips") else sc.sequence_editor.sequences
s = strips.new_effect(name="Red", type="COLOR", channel=1, frame_start=1, length=10) if "length" in strips.new_effect.__doc__ else strips.new_effect(name="Red", type="COLOR", channel=1, frame_start=1, frame_end=11)
s.color = (1, 0, 0)
result = {"strips": len(strips), "type": s.type}`);
    check('sequencer colour strip', vse.strips === 1 && vse.type === 'COLOR', vse);
    await call('blender_objects', { action: 'create', type: 'camera', name: 'Cam', location: [0, 0, 5] });
    await call('blender_scene_settings', { activeCamera: 'Cam' });
    await renderStill('vse.png', { frame: 2 });
    const vseStats = await py(statsCode('vse.png'));
    check('sequencer drives the render output', vseStats[0] > 0.7 && vseStats[0] > 3 * vseStats[1] && vseStats[0] > 3 * vseStats[2], vseStats);
    await call('blender_new', { empty: true, discard: true });
    const phys = await py(`import bpy
sc = bpy.context.scene; sc.frame_start, sc.frame_end = 1, 40
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 5)); box = bpy.context.active_object; box.name = "Falling"
bpy.ops.rigidbody.object_add(type="ACTIVE")
bpy.ops.mesh.primitive_plane_add(size=10); ground = bpy.context.active_object
bpy.ops.rigidbody.object_add(type="PASSIVE")
for f in range(1, 41): sc.frame_set(f)
z = box.matrix_world.translation.z; sc.frame_set(1)
result = {"zAtFrame40": round(z, 3)}`);
    check('rigid body simulation falls and lands', phys.zAtFrame40 < 1 && phys.zAtFrame40 > 0.3, phys);
    matrix.push({ domain: 'grease pencil', tool: 'blender_python', status: 'python-only', proof: 'v3 drawing stroke data' });
    matrix.push({ domain: 'sequencer', tool: 'blender_python', status: 'python-only', proof: 'colour strip drives rendered pixels' });
    matrix.push({ domain: 'simulation', tool: 'blender_python', status: 'python-only', proof: 'rigid body cube falls from z=5 and rests on ground by frame 40' });
    matrix.push({ domain: 'sculpt', tool: 'blender_sculpt', status: 'structured, gui-only', proof: 'service-check: Draw brush stroke moved 353 vertices; CONTEXT_UNAVAILABLE headless' });
    matrix.push({ domain: 'viewport capture', tool: 'blender_viewport_capture', status: 'structured, gui-only', proof: 'service-check: 640x360 PNG of the live viewport; CONTEXT_UNAVAILABLE headless' });

    await call('blender_session_stop', { discard: true });
  } catch (e) {
    result.fatal = String(e.stack || e); console.log('fatal:', result.fatal);
  } finally {
    await A?.close().catch(() => {});
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  result.passed = !result.fatal && checks.length > 0 && checks.every(c => c.pass);
  writeFileSync(join(outDir, 'domain-check.json'), JSON.stringify(result, null, 2));
  const by = {};
  for (const c of checks) { by[c.domain] ??= [0, 0]; by[c.domain][1]++; if (c.pass) by[c.domain][0]++; }
  console.log(`domain-check: ${result.passed ? 'PASS' : 'FAIL'} ${checks.filter(c => c.pass).length}/${checks.length}`, JSON.stringify(by));
  process.exitCode = result.passed ? 0 : 1;
}

await main();
