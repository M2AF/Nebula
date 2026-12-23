import {nebula} from '/nebula-sdk.js';

const status = document.querySelector('#status');
const details = document.querySelector('#details');
const connect = document.querySelector('#connect');
const connectProject = document.querySelector('#connect-project');
const portableControls = document.querySelector('#portable-controls');
const installPortable = document.querySelector('#install-portable');
const cancelPortable = document.querySelector('#cancel-portable');
const connectPortable = document.querySelector('#connect-portable');
const connectPortableProject = document.querySelector('#connect-portable-project');
const portableProgress = document.querySelector('#portable-progress');
let portableTimer;
const scene = document.querySelector('#scene-controls');
const agentMode = document.querySelector('#agent-mode');
const jobStatus = document.querySelector('#job-status');
const cancelRender = document.querySelector('#cancel-render');
const preview = document.querySelector('#preview');
let jobId;
let previewScene;
let busy = false;
const disconnect = document.querySelector('#disconnect');
const session = document.querySelector('#session-controls');
const mode = document.querySelector('#mode');

function updatePortable(portable,connected) {
  clearTimeout(portableTimer);
  portableControls.hidden = !portable?.supported || connected;
  if (portableControls.hidden) return;
  const {busy,installed,version,progress} = portable;
  connectPortable.hidden = connectPortableProject.hidden = !installed || busy;
  installPortable.hidden = installed || busy;
  cancelPortable.hidden = !busy;
  portableProgress.hidden = !progress;
  if (!installed) installPortable.textContent = 'Download Blender ' + version;
  if (progress?.stage === 'download') {
    portableProgress.textContent = 'Downloading Blender… ' + Math.floor(progress.completed / progress.total * 100) + '%';
  } else if (progress?.stage === 'failed') portableProgress.textContent = progress.error;
  else if (progress) portableProgress.textContent = progress.stage === 'verify' ? 'Verifying download…' : 'Extracting Blender…';
  if (busy) portableTimer = setTimeout(async () => {
    try {
      const state = await nebula.native.status();
      updatePortable(state.portable,state.connected);
    } catch (error) { portableProgress.textContent = error.message; }
  },750);
}

async function update({connected,sessionControls,studioTools,project,agentMode:access,portable}) {
  connect.disabled = connectProject.disabled = connected;
  updatePortable(portable,connected);
  scene.hidden = !studioTools;
  document.querySelector('#checkpoint').hidden = !studioTools;
  agentMode.value = access ?? 'inspect';
  document.querySelector('#open').disabled = !project;
  document.querySelector('#save').disabled = !project;
  if (!connected) {
    preview.hidden = true;
    preview.removeAttribute('src');
    jobStatus.hidden = true;
    previewScene = undefined;
  }
  disconnect.disabled = !connected;
  session.hidden = !sessionControls;
  status.textContent = connected ? (project ? 'Blender connected to ' + project + '.' : 'Blender service connected.') : 'Choose the installed Blender executable to connect.';
  details.hidden = true;
  details.textContent = '';
  if (connected) {
    const result = await (sessionControls ? nebula.native.sessionStatus() : nebula.native.capabilities());
    if (result.value?.state) {
      const {state,mode,sessionId,sceneEpoch,revision,unsavedSinceCheckpoint} = result.value;
      if (previewScene && !jobId) {
        const stale = sessionId !== previewScene.sessionId || sceneEpoch !== previewScene.sceneEpoch || revision !== previewScene.revision;
        jobStatus.textContent = (stale ? 'Saved preview is out of date. Rendered at revision ' : 'Preview rendered at revision ') + previewScene.revision + '.';
      }
      details.textContent = [mode,state,revision === null ? null : 'Revision ' + revision,
        unsavedSinceCheckpoint ? 'Changes since the last checkpoint' : null].filter(Boolean).join(' · ');
      details.hidden = false;
    } else if (result.text) {
      details.textContent = result.text;
      details.hidden = false;
    }
  }
}

async function perform(action) {
  if (busy) return;
  busy = true;
  connect.disabled = connectProject.disabled = disconnect.disabled = session.disabled = scene.disabled = portableControls.disabled = true;
  try {
    const result = await action();
    await update(await nebula.native.status());
    return result;
  } catch (error) {
    const current = await nebula.native.status().catch(() => ({connected:false}));
    await update(current).catch(() => {});
    status.textContent = error.message;
  } finally {
    session.disabled = scene.disabled = portableControls.disabled = false;
    busy = false;
  }
}

installPortable.onclick = () => void perform(nebula.native.installPortable);
cancelPortable.onclick = () => void perform(nebula.native.cancelPortable);
connectPortable.onclick = () => void perform(nebula.native.connectPortable);
connectPortableProject.onclick = () => void perform(nebula.native.connectPortableProject);
connect.onclick = () => void perform(nebula.native.connect);
connectProject.onclick = () => void perform(nebula.native.connectProject);
disconnect.onclick = () => void perform(nebula.native.disconnect);
document.querySelector('#start').onclick = () => void perform(() => nebula.native.startSession(mode.value));
document.querySelector('#transfer').onclick = () => void perform(() => nebula.native.transferSession(mode.value));
document.querySelector('#checkpoint').onclick = () => void perform(nebula.native.checkpoint);
document.querySelector('#stop').onclick = () => void perform(nebula.native.stopSession);
document.querySelector('#refresh').onclick = () => void perform(nebula.native.status);
document.querySelector('#recover').onclick = () => void perform(() => nebula.native.recoverSession(mode.value));
document.querySelector('#new').onclick = () => void perform(nebula.native.newScene);
document.querySelector('#open').onclick = () => void perform(nebula.native.openScene);
document.querySelector('#save').onclick = async () => {
  if (await perform(nebula.native.saveCopy)) status.textContent = 'Saved Blender copy.';
};
agentMode.onchange = () => void perform(() => nebula.native.setAgentMode(agentMode.value));

async function renderPreview(render) {
  if (jobId || busy) return;
  const result = await perform(render);
  if (!result?.value?.job?.jobId) return;
  jobId = result.value.job.jobId;
  jobStatus.hidden = cancelRender.hidden = false;
  jobStatus.textContent = 'Rendering preview…';
  try {
    for (;;) {
      const {job,artifacts} = await nebula.native.jobStatus(jobId);
      if (job.state === 'completed' && !job.workerActive) {
        const image = artifacts.find(artifact => artifact.kind === 'png');
        if (image) {
          previewScene = {sessionId:job.sessionId,sceneEpoch:job.sceneEpoch,revision:job.revision};
          preview.src = image.url;
          preview.hidden = false;
        }
        jobStatus.textContent = 'Preview rendered at revision ' + job.revision + '.';
        break;
      }
      if (!job.workerActive && !['queued','preparing','running','cancelling'].includes(job.state)) {
        jobStatus.textContent = 'Render ' + job.state + (job.error?.message ? ' · ' + job.error.message : '.');
        break;
      }
      await new Promise(resolve => setTimeout(resolve,750));
    }
  } catch (error) {
    jobStatus.textContent = error.message;
  } finally {
    jobId = undefined;
    cancelRender.hidden = true;
  }
}
document.querySelector('#render').onclick = () => void renderPreview(nebula.native.renderPreview);
document.querySelector('#render-gpu').onclick = () => void renderPreview(nebula.native.renderGpu);
cancelRender.onclick = async () => {
  if (!jobId) return;
  cancelRender.disabled = true;
  try { await nebula.native.cancelJob(jobId); }
  catch (error) { jobStatus.textContent = error.message; }
  finally { cancelRender.disabled = false; }
};

void nebula.ready.then(() => perform(nebula.native.status)).catch(error => { status.textContent = error.message; });
