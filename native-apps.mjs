import {randomUUID} from 'node:crypto';
import {basename, resolve, join} from 'node:path';
import {lstat, mkdir, readdir, realpath, stat} from 'node:fs/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import Ajv from 'ajv';
import {appPaths, installedApp} from './nebula-apps.mjs';
import {blenderNativeAppId, nativeSdkVersion} from './sdk/nebula-app-sdk/manifest.mjs';

const serviceEntry = 'service/blender-service.mjs';
const readTools = new Set(['blender_capabilities', 'blender_session_status', 'blender_scene_info', 'blender_object_info', 'blender_graph_info', 'blender_cached_preview', 'blender_job_status']);

const sessionTools = new Set(['blender_session_start', 'blender_session_transfer', 'blender_session_stop', 'blender_session_recover']);
const editTools = new Set(['blender_objects', 'blender_mesh', 'blender_materials', 'blender_nodes', 'blender_animation',
  'blender_rig', 'blender_scene_settings', 'blender_cameras_lights', 'blender_sculpt', 'blender_new', 'blender_checkpoint',
  'blender_render_start', 'blender_viewport_capture', 'blender_job_cancel']);
const projectTools = new Set(['blender_open', 'blender_save', 'blender_import', 'blender_export']);
const blenderViews = new Set(['front','back','right','left','top','bottom','iso','iso_back']);
const planTools = new Set(['blender_capabilities', 'blender_session_status', 'blender_job_status', 'blender_cached_preview']);

export function blenderResult(output) {
  const value = output.structuredContent;
  const text = output.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') || '';
  if (output.isError || value?.ok === false) throw Error(value?.error?.message || text.slice(0,2000) || 'The Blender operation failed.');
  return {value,text};
}

/**
 * Blender installs the official Windows installer puts under Program Files. Only reported to the agent as a hint for
 * the user; connecting still goes through Studio's own executable picker.
 */
export async function findInstalledBlender({roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]} = {}) {
  const found = [];
  for (const root of new Set(roots.filter(Boolean))) {
    const vendor = join(root, 'Blender Foundation');
    const entries = await readdir(vendor, {withFileTypes:true}).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const executable = join(vendor, entry.name, 'blender.exe');
      if (await stat(executable).then(info => info.isFile(), () => false)) found.push(executable);
    }
  }
  return found.sort().reverse();
}

const statusToolName = 'blender_connection_status';
const statusToolDefinition = {type:'function', function:{name:statusToolName,
  description:'Check whether Blender Studio is connected and which blender_* tools you can use. Call this first for any Blender, 3D model or .blend request. If Blender is not connected it returns the exact steps to give the user.',
  parameters:{type:'object', properties:{}, additionalProperties:false}}};

// The agent never receives the session tools, so service messages that name them must point at Studio instead.
function agentFacingError(error) {
  const message = String(error?.message ?? error);
  if (!/blender_session_(start|recover|transfer)/.test(message)) return error;
  return Error(message.replace(/\s*Call blender_session_\w+[^.]*\./g, '') +
    ' You cannot start or recover Blender sessions yourself. Ask the user to open Apps > Blender Studio and click ' +
    (/recover/.test(message) ? 'Recover checkpoint' : 'Start (Mode: Background)') + ', then try again.');
}

export function supportsBlenderAdapter(descriptor) {
  return descriptor?.adapter === 'blender' && descriptor.entry === serviceEntry && descriptor.protocol === 1;
}

async function verifyNativeTree(directory, signedPaths) {
  const expected = new Set([...signedPaths, '.nebula-package']);
  if (!(await lstat(directory)).isDirectory()) throw Error('The native install must be a real directory.');
  async function visit(parent, prefix = '') {
    for (const name of await readdir(parent)) {
      const file = join(parent, name);
      const path = prefix + name;
      const info = await lstat(file);
      if (info.isSymbolicLink()) throw Error('The native install contains a link.');
      if (info.isDirectory() && [...expected].some(entry => entry.startsWith(path + '/'))) {
        await visit(file, path + '/');
      } else if (!info.isFile() || !expected.delete(path)) {
        throw Error('The native install contains files outside its signed package.');
      }
    }
  }
  await visit(directory);
  if (expected.size) throw Error('The native install is missing signed files.');
}

/**
 * Host-owned lifecycle for the first SDK 2 service. Callers must obtain the
 * Blender executable from the host's approved installation picker.
 */
export class NativeAppHost {
  constructor({addonsRoot, dataRoot, trust, nodeRuntime, artifacts}) {
    Object.assign(this, {addonsRoot, dataRoot, trust, nodeRuntime, artifacts});
  }

  get connected() { return Boolean(this.connection); }

  async startBlender(approvedExecutable, approvedProject) {
    if (this.stopping) throw Error('The Blender service is stopping.');
    if (this.starting) return this.starting;
    if (this.connection) throw Error('Stop the active Blender service before starting another.');
    this.starting = this.connectBlender(approvedExecutable, approvedProject);
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  async connectBlender(approvedExecutable, approvedProject) {
    const removal = await lstat(appPaths(this.addonsRoot,blenderNativeAppId).remove).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (removal) throw Error('Blender Studio is queued for removal. Restart Nebula to apply the change.');
    const app = await installedApp(this.addonsRoot, blenderNativeAppId, this.trust.resolve);
    if (!app || app.broken || app.manifest?.sdk !== nativeSdkVersion ||
        !supportsBlenderAdapter(app.manifest.native) || !app.assets.has(serviceEntry)) {
      throw Error('Install and approve the official Blender SDK 2 add-on before starting its service.');
    }
    await verifyNativeTree(app.dir, app.assets);
    const executable = await realpath(approvedExecutable);
    if (!(await stat(executable)).isFile()) throw Error('Choose a Blender executable.');
    const dataDir = resolve(this.dataRoot, blenderNativeAppId);
    await mkdir(dataDir, {recursive:true});
    const project = approvedProject ? await realpath(approvedProject) : null;
    if (project && !(await stat(project)).isDirectory()) throw Error('Choose a Blender project folder.');
    const runtime = this.nodeRuntime();
    const transport = new StdioClientTransport({
      command:runtime.command,
      args:[join(app.dir, serviceEntry), '--data-dir', dataDir, '--blender', executable, '--allow-gpu', ...(project ? ['--project-root', project] : [])],
      env:{...runtime.env, PYTHONDONTWRITEBYTECODE:'1'},
      cwd:app.dir,
      stderr:'pipe'
    });
    const client = new Client({name:'nebula-native-app-host',version:'0.1.0'});
    const connection = {client, agentEnabled:app.manifest.agent?.backend === 'native', agentMode:'inspect', project, tools:new Map(), validators:new Map()};
    const ajv = new Ajv({strict:false, validateFormats:false});
    client.onclose = () => {
      if (this.connection === connection) {
        this.connection = null;
        this.artifacts?.clear();
      }
    };
    try {
      const connecting = client.connect(transport, {timeout:10000});
      transport.stderr?.resume();
      await connecting;
      const {tools} = await client.listTools({}, {timeout:5000});
      for (const tool of tools) {
        if (!readTools.has(tool.name) && !sessionTools.has(tool.name) && !editTools.has(tool.name) && !projectTools.has(tool.name) && tool.name !== 'blender_python') continue;
        if (connection.tools.has(tool.name)) throw Error('Blender service advertised a duplicate tool.');
        connection.validators.set(tool.name, ajv.compile(tool.inputSchema));
        connection.tools.set(tool.name, tool);
      }
      if (!connection.tools.has('blender_capabilities')) throw Error('The Blender service did not advertise its capabilities tool.');
      if (this.stopping) throw Error('Blender service stopped during startup.');
      this.connection = connection;
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  listInspectionTools() {
    return [...(this.connection?.tools.values() ?? [])].filter(tool => readTools.has(tool.name)).map(({name,description,inputSchema}) => ({name,description,inputSchema}));
  }

  get agentMode() { return this.connection?.agentMode ?? 'inspect'; }
  get project() { return this.connection?.project; }
  get hasStudioTools() {
    return this.hasSessionControls && this.connection.tools.has('blender_save') && this.connection.tools.has('blender_render_start');
  }

  setAgentMode(mode) {
    if (!this.connection?.agentEnabled || !['inspect','edit','python'].includes(mode)) throw Error('This Blender agent mode is unavailable.');
    this.connection.agentMode = mode;
  }

  /**
   * Tools for the chat agent. `installed` says the Blender Studio app is installed; then a status tool is offered even
   * while Blender is disconnected, so the agent can tell the user what to click instead of concluding the tools or
   * Blender do not exist.
   */
  agentInspectionTools({planOnly = false, installed = false, findBlender = findInstalledBlender} = {}) {
    const connection = this.connection;
    const status = {definition:statusToolDefinition, risk:'read', run:(_args, signal) => this.connectionStatus({planOnly, findBlender}, signal)};
    if (!connection?.agentEnabled) return installed && !connection ? [status] : [];
    return [...this.connectedAgentTools(connection, planOnly), status];
  }

  allowedAgentTool(connection, name, planOnly) {
    return readTools.has(name) ||
      (!planOnly && connection.agentMode !== 'inspect' &&
        (editTools.has(name) || Boolean(connection.project && projectTools.has(name)) ||
          name === 'blender_python' && connection.agentMode === 'python'));
  }

  async connectionStatus({planOnly, findBlender}, signal) {
    const connection = this.connection;
    const studio = 'Apps (top bar) > Blender Studio';
    if (!connection) {
      const installs = await findBlender().catch(() => []);
      const pick = installs.length ? 'choose blender.exe (found at ' + installs[0] + ')' : 'choose blender.exe from the Blender install folder';
      return {data:{connected:false, installedBlender:installs,
        availableTools:[],
        instructions:'Blender Studio is installed but not connected, so no Blender scene tools are available yet. ' +
          'You cannot connect Blender, start it, or open files in it yourself, and searching the PC or running blender from the shell will not help. ' +
          'Stop and give the user these steps, then ask them to send the request again: ' +
          '1. Open ' + studio + '. ' +
          '2. Click "Connect with project folder" (or "Choose Blender" when no file needs opening), ' + pick +
          (installs.length ? '' : ' — or click "Download Blender 5.0.1" and then "Use portable Blender with project folder"') +
          ', then choose the folder that contains the .blend file. ' +
          '3. Leave Mode on Background and click Start. ' +
          '4. To inspect an existing file, click "Open .blend" and choose it. ' +
          '5. To let you render a preview image, set Agent access to "Edit scene".'}};
    }
    if (!connection.agentEnabled) return {data:{connected:true, availableTools:[], instructions:'This Blender Studio build does not offer agent tools.'}};
    let session = null;
    try {
      ({value:{result:session} = {}} = blenderResult(await this.inspect('blender_session_status', {}, signal)));
    } catch (error) {
      if (this.connection !== connection) throw Error('The Blender connection changed. Start a new request.');
      session = {state:'unknown', error:error.message};
    }
    // The session's projectFile is set only at start; the scene reports the file actually open (blender_open, Studio).
    if (session?.state === 'ready' && connection.tools.has('blender_scene_info')) {
      try {
        const {value} = blenderResult(await this.inspect('blender_scene_info', {limit:1}, signal));
        session = {...session, projectFile:value?.result?.file ?? null};
      } catch {}
      if (this.connection !== connection) throw Error('The Blender connection changed. Start a new request.');
    }
    const availableTools = [...connection.tools.keys()].filter(name => this.allowedAgentTool(connection, name, planOnly));
    const steps = [];
    if (session?.state !== 'ready') steps.push('No Blender session is running. Ask the user to open ' + studio + ', leave Mode on Background and click Start.');
    if (!session?.projectFile) steps.push(connection.project
      ? 'No .blend file is open. To inspect the user\'s file, ask them to click "Open .blend" in Blender Studio and choose it' +
        (availableTools.includes('blender_open') ? ', or call blender_open with its path inside the project folder.' : '.')
      : 'No .blend file is open and Blender was connected without a project folder, so files cannot be opened. To inspect a file, ask the user to click Disconnect, then "Connect with project folder" and choose the folder that contains it, click Start, then "Open .blend".');
    if (!availableTools.includes('blender_render_start')) steps.push('Rendering is off in Inspect mode. blender_cached_preview returns the last preview, if any. To render a new one, ask the user to set Agent access to "Edit scene".');
    if (session?.state === 'ready') steps.push('Call blender_scene_info to inspect the scene, then blender_object_info for details.');
    return {data:{connected:true, project:connection.project ? basename(connection.project) : null, agentAccess:connection.agentMode,
      session:session && {state:session.state, mode:session.mode ?? null, file:session.projectFile ?? null, ...(session.error ? {error:session.error} : {})},
      availableTools, instructions:steps.join(' ')}};
  }

  connectedAgentTools(connection, planOnly) {
    const allowed = name => this.allowedAgentTool(connection, name, planOnly);
    return [...connection.tools.values()].filter(tool => allowed(tool.name)).map(({name, description, inputSchema}) => {
      const {$schema, ...parameters} = inputSchema;
      const read = readTools.has(name);
      return {
        definition:{type:'function',function:{name, description:description || 'Inspect the connected Blender session.', parameters}},
        risk:read ? 'read' : name === 'blender_python' ? 'exec' : 'write',
        ...(read ? {} : {describe: () => ({
          title:name === 'blender_python' ? 'Run Blender Python' : 'Change the Blender scene',
          detail:name === 'blender_python' ? 'This code runs under your Windows account with full access. Review the code before allowing it.' : description,
          alwaysAsk:true, undoable:false
        })}),
        run:async (args, signal) => {
          if (this.connection !== connection || !allowed(name)) throw Error('The Blender connection or its permissions changed.');
          if (planOnly && !planTools.has(name)) {
            const {value} = blenderResult(await this.inspect('blender_session_status',{},signal));
            if (value?.result?.state !== 'ready') throw Error('Start Blender from Studio before inspecting its scene in Plan only mode.');
          }
          if (projectTools.has(name) && (args.overwrite || args.trustScripts || args.discard)) {
            throw Error('The agent can open trusted project-folder files with scripts disabled and save new copies. Choose a new filename or use Studio to manage the current scene.');
          }
          if (!read && args.device === 'GPU') throw Error('Nebula has not granted Blender GPU access. Choose CPU.');
          const output = read ? await this.inspect(name, args, signal) :
            await this.call(name, {...args,requestId:args.requestId ?? randomUUID()}, {signal,timeout:60000});
          if (this.connection !== connection) throw Error('The Blender connection changed. Start a new request.');
          const {artifacts,image,value,text} = await this.observation(output, connection).catch(error => { throw agentFacingError(error); });
          if (artifacts.length) {
            const result = value?.result ?? value;
            const contactSheet = artifacts.find(artifact => artifact.views?.length);
            return {data:{jobId:result?.jobId,state:result?.state,revision:result?.revision ?? artifacts[0]?.revision,
              stale:result?.stale,artifacts,...(contactSheet ? {
                observation:'This contact sheet shows several camera views of the same scene. Tiles run left to right, then top to bottom, in the views order.'
              } : {})},image};
          }
          if (Buffer.byteLength(text, 'utf8') > 32768) throw Error('Blender output exceeded the size limit. Request fewer results.');
          return {data:{result:text}};
        }
      };
    });
  }

  async observation(output, connection = this.connection) {
    const {value,text} = blenderResult(output);
    const receipts = value?.result?.artifact ? [value.result.artifact] : value?.result?.artifacts ?? value?.artifacts ?? [];
    const artifacts = [];
    let image;
    if (this.artifacts && Array.isArray(receipts)) {
      const preview = receipts.find(item => ['contact-sheet','filmstrip','viewport-capture'].includes(item.kind));
      const ordered = preview ? [preview,...receipts.filter(item => item !== preview)] : receipts;
      for (const item of ordered.slice(0,8)) {
        if (this.connection !== connection) throw Error('The Blender connection changed.');
        const fields = item.relPath?.split('/');
        if (fields?.length !== 3 || fields[0] !== 'jobs' || item.mime !== 'image/png' ||
            (item.jobId && item.jobId !== fields[1])) throw Error('Invalid Blender artifact path.');
        const receipt = {...item, kind:'png', jobId:fields[1], filename:fields[2]};
        const artifact = this.artifacts.register(receipt);
        const file = await this.artifacts.get(blenderNativeAppId,artifact.handle);
        if (!file || this.connection !== connection) throw Error('The Blender artifact is unavailable or failed verification.');
        const views = item.kind === 'contact-sheet' && Array.isArray(item.meta?.views)
          ? item.meta.views.filter(view => blenderViews.has(view)).slice(0,8) : [];
        artifacts.push(views.length ? {...artifact,views} : artifact);
        if (!image && artifact.kind === 'png' && artifact.bytes <= 4 * 1024 * 1024) image = file.data;
      }
    }
    return {value,text,artifacts,image};
  }

  async inspect(name, args = {}, signal) {
    if (!readTools.has(name)) throw Error('This Blender operation is unavailable to the inspection host.');
    return this.call(name, args, {signal,timeout:name === 'blender_job_status' ? 65000 : 10000});
  }

  get hasSessionControls() {
    return this.connected && ['blender_session_start','blender_session_transfer','blender_session_stop'].every(name => this.connection.tools.has(name)) &&
      this.connection.tools.has('blender_session_status');
  }

  async session(name, args) {
    if (!sessionTools.has(name)) throw Error('Unsupported Blender session operation.');
    return this.call(name, args, {timeout:60000});
  }

  async studio(name, args = {}) {
    if (!projectTools.has(name) && !editTools.has(name)) throw Error('Unsupported Blender Studio action.');
    return this.call(name, {...args,requestId:randomUUID()}, {timeout:60000});
  }

  async call(name, args, {signal, timeout}) {
    const connection = this.connection;
    if (!connection) throw Error('The Blender service is disconnected.');
    if (!connection.tools.has(name)) throw Error('This Blender operation is unavailable.');
    if (!connection.validators.get(name)(args)) throw Error('Invalid Blender tool arguments.');
    signal?.throwIfAborted();
    return connection.client.callTool({name,arguments:args},undefined,{signal,timeout});
  }

  async stop() {
    if (this.stopping) return this.stopping;
    this.stopping = this.closeConnection();
    try {
      await this.stopping;
    } finally {
      this.stopping = null;
    }
  }

  async closeConnection() {
    await this.starting?.catch(() => {});
    const connection = this.connection;
    this.connection = null;
    this.artifacts?.clear();
    await connection?.client.close();
  }
}

