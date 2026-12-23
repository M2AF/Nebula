// Files the phone bridge serves for add-ons (see phone-bridge.mjs): the bundled Margin Markdown and Photoshoot
// editors on the editors origin, and official SDK apps on the apps origin. Everything is read from the installed,
// verified add-on folders the desktop already uses; nothing here reads arbitrary PC paths.
import {readFile} from 'node:fs/promises';
import {buildMarginPage} from './margin-protocol.mjs';
import {photoshootAssets, photoshootOrigin, photoshootCsp} from './photoshoot-protocol.mjs';
import {sdkAppAsset} from './nebula-sdk-protocol.mjs';

/** SDK apps the phone may host: official signed native apps only. Developer apps stay on the PC. */
export const phoneSdkAppIds = Object.freeze(['nebula-blender']);

// Native methods that open a PC dialog or change what the PC may run. The phone gets a clear refusal instead of a
// dialog nobody is looking at.
const pcOnlyNative = new Set(['native.connect', 'native.connectProject', 'native.connectPortableProject', 'native.openScene', 'native.saveCopy', 'native.installPortable']);
/** Throws when a phone may not make this SDK call; returns nothing when it may. */
export function checkPhoneSdkCall({appId, method, payload} = {}) {
  if (!phoneSdkAppIds.includes(appId)) throw Error('This app is only available on the PC.');
  if (typeof method !== 'string') throw Error('Invalid SDK request.');
  if (pcOnlyNative.has(method) || (method === 'native.setAgentMode' && payload?.mode === 'python'))
    throw Error('Do this on the PC: it needs a PC file dialog or confirmation.');
}

/** Builds the editors-origin resolver: path -> {body, headers} or null. Built once; add-ons change only on restart. */
export async function phoneEditorAssets({markdownRoot, photoshootRoot, hostOrigin}) {
  const assets = new Map();
  if (markdownRoot) {
    const {files, csp} = await buildMarginPage({root: markdownRoot, hostOrigin, imageSource: "'self'"});
    for (const [name, [body, type]] of files) assets.set('/margin/' + name, {body, headers: {'Content-Type': type, 'Content-Security-Policy': csp}});
    assets.set('/margin/', assets.get('/margin/index.html'));
  }
  if (photoshootRoot) {
    for (const [url, [body, type]] of await photoshootAssets(photoshootRoot))
      assets.set('/photoshoot/' + url.slice(photoshootOrigin.length + 1), {body, headers: {'Content-Type': type, 'Content-Security-Policy': photoshootCsp}});
    assets.set('/photoshoot/', assets.get('/photoshoot/index.html'));
  }
  return async path => assets.get(path) ?? null;
}

/** Builds the apps-origin resolver for official SDK apps: /<appId>/<file>, /<appId>/_artifacts/<handle>, /nebula-sdk.js. */
export function phoneAppAssets({apps, nativeArtifacts, sdkScript = new URL('./sdk/nebula-app-sdk/browser.mjs', import.meta.url)}) {
  const hosted = new Map(apps.filter(app => phoneSdkAppIds.includes(app.id)).map(app => [app.id, app]));
  let script;
  return async path => {
    if (path === '/nebula-sdk.js') {
      script ??= await readFile(sdkScript);
      return {body: script, headers: {'Content-Type': 'text/javascript;charset=utf-8', 'Content-Security-Policy': "default-src 'none'"}};
    }
    const match = /^\/([a-z0-9][a-z0-9-]{0,62})\/(.+)$/.exec(path);
    const app = match && hosted.get(match[1]);
    if (!app) return null;
    const asset = await sdkAppAsset(app, match[2], {nativeArtifacts});
    return asset.status === 200 ? asset : null;
  };
}
