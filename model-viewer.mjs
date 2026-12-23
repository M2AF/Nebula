// In-chat 3D viewer for generated .glb models: drag to spin, scroll to zoom, right-drag to pan, and a slow 360°
// turntable by default. Loaded on demand by desktop-ui.mjs (a classic script) through import(); "three" resolves
// through the import map in desktop.html. Each viewer owns one WebGL context, which is released when the card
// scrolls far out of view, because Chromium allows only a limited number of live contexts per page.
import * as THREE from 'three';
import { GLTFLoader } from './node_modules/three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from './node_modules/three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from './node_modules/three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Turn `host` (an element sized by CSS) into a 3D viewer for the GLB bytes that `load()` resolves to.
 * Returns { dispose, setSpin(on), spinning }, or null when `signal` aborted while loading (everything is released).
 * Throws when WebGL is unavailable or the file cannot be read, so the caller keeps its picture.
 */
export async function mountModelViewer(host, load, { spin = true, signal } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const canvas = renderer.domElement;
  canvas.className = 'model-viewer-canvas';
  canvas.setAttribute('aria-label', '3D model: drag to rotate, scroll to zoom');
  host.append(canvas);

  const scene = new THREE.Scene();
  const environment = new THREE.PMREMGenerator(renderer);
  scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture;
  const key = new THREE.DirectionalLight(0xffffff, 1.2);
  key.position.set(2, 3, 2.5);
  scene.add(key);
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.autoRotate = spin;
  controls.autoRotateSpeed = 2; // one turn about every 30 s at 60 fps
  // Scrolling over the card scrolls the chat; the wheel zooms only after the user has grabbed the model.
  controls.enableZoom = false;
  canvas.addEventListener('pointerdown', () => { controls.enableZoom = true; });
  canvas.addEventListener('pointerleave', () => { controls.enableZoom = false; });
  let disposed = false;
  let frame = 0;
  let model = null;

  const resize = () => {
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    controls.dispose();
    model?.traverse(object => {
      object.geometry?.dispose();
      for (const material of [object.material].flat().filter(Boolean)) {
        for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
        material.dispose();
      }
    });
    scene.environment?.dispose();
    environment.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  };
  signal?.addEventListener('abort', dispose, { once: true });

  let gltf;
  try {
    const bytes = await load();
    if (disposed) return null;
    gltf = await new GLTFLoader().parseAsync(bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  } catch (error) {
    dispose();
    throw error;
  }
  if (disposed) return null;
  model = gltf.scene;
  // Centre the model on the turntable and frame it whole.
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  model.position.sub(centre);
  scene.add(model);
  const radius = Math.max(size.length() / 2, 1e-3);
  const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.05;
  camera.position.set(0, radius * 0.25, distance);
  camera.near = distance / 100;
  camera.far = distance * 10;
  camera.updateProjectionMatrix();
  controls.target.set(0, 0, 0);
  controls.minDistance = radius * 0.3;
  controls.maxDistance = distance * 4;
  controls.update();

  const tick = () => {
    if (disposed) return;
    frame = requestAnimationFrame(tick);
    controls.update();
    renderer.render(scene, camera);
  };
  tick();

  return {
    get spinning() { return controls.autoRotate; },
    setSpin(on) { controls.autoRotate = Boolean(on); },
    dispose
  };
}
