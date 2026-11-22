// Balloon Patrol: entry point, render loop, input and HUD.
// URL flags: ?pose=chase|cockpit freezes the sim at a dream-loop target pose; ?clean hides the HUD;
// ?quality=low for small GPUs such as the Raspberry Pi 5; ?vehicle=dragon starts on the dragon.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildWorld } from './world.js';
import { createFlight, step, instruments, poseQuat, setRealistic } from './flight.js';
import { Views, VIEW_NAMES } from './views.js';
import { Combat } from './combat.js';
import { DIAL_NAMES, drawDial } from './dials.js';
import { Audio } from './audio.js';
import { Minimap } from './minimap.js';
import { mergeByMaterial } from './merge.js';
import { DragonModel } from './dragon.js';

const params = new URLSearchParams(location.search);
const POSE = params.get('pose');
if (POSE && !['chase', 'cockpit'].includes(POSE)) throw new Error(`unknown pose ${POSE}`);
if (params.has('clean')) document.body.classList.add('clean');
const VEHICLE = params.get('vehicle') ?? 'plane';
if (!['plane', 'dragon'].includes(VEHICLE)) throw new Error(`unknown vehicle ${VEHICLE}`);

const QUALITY = {
  high: {
    pixelRatio: Math.min(window.devicePixelRatio, 1.5), msaa: 4, shadows: true, logDepth: true,
    terrainStride: 1, farStride: 4, scatterRadius: Infinity, broadleaf: 'Broadleaf', debris: 140,
  },
  // Trees only within 1.5 km, simpler broadleaf, coarser terrain, no shadows or MSAA,
  // 0.75x resolution, and no logarithmic depth (it defeats early depth testing).
  low: {
    pixelRatio: 0.75, msaa: 0, shadows: false, logDepth: false,
    terrainStride: 2, farStride: 8, scatterRadius: 1500, broadleaf: 'BroadleafLow', debris: 60,
  },
};
const qualityName = params.get('quality') ?? 'high';
const quality = QUALITY[qualityName];
if (!quality) throw new Error(`unknown quality ${qualityName}: use high or low`);

const START = { pos: [-560, 330, 1900], heading: 14, pitch: 0, bank: 0, speed: 85 };

const renderer = new THREE.WebGLRenderer({ antialias: false, logarithmicDepthBuffer: quality.logDepth, powerPreference: 'high-performance' });
renderer.setPixelRatio(quality.pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = quality.shadows;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.5, 30000);

const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: quality.msaa });
const composer = new EffectComposer(renderer, target);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new OutputPass());

function resize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

const loader = new GLTFLoader();
const [planeGltf, balloonsGltf, propsGltf, dragonGltf] = await Promise.all(
  ['plane', 'balloons', 'props', 'dragon'].map((n) => loader.loadAsync(`assets/models/${n}.glb`)));

const env = await buildWorld(scene, renderer, propsGltf.scene, quality);
const { world, heightfield } = env;
const groundAt = (x, z) => heightfield.groundAt(x, z);

// ---- aeroplane
const plane = planeGltf.scene.getObjectByName('Aeroplane');
mergeByMaterial(plane);
scene.add(plane);
const dialCanvases = {};
const dialTextures = [];
plane.traverse((o) => {
  if (!o.isMesh) return;
  o.castShadow = true;
  o.receiveShadow = true;
  const mat = o.material;
  if (['CanopyGlass', 'PropBlur', 'SightGlass', 'Reticle'].includes(mat.name)) {
    mat.transparent = true;
    mat.depthWrite = false;
    o.castShadow = false;
    o.renderOrder = 2;
  }
  if (mat.name.startsWith('Dial_')) {
    const name = mat.name.slice(5);
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.anisotropy = 4;
    mat.map = tex;
    mat.emissiveMap = tex;
    mat.needsUpdate = true;
    dialCanvases[name] = cv.getContext('2d');
    dialTextures.push(tex);
  }
});
for (const name of DIAL_NAMES) {
  if (!dialCanvases[name]) throw new Error(`plane.glb is missing dial ${name}`);
}

// ---- dragon (D swaps between the two)
const dragon = new DragonModel(dragonGltf.scene);
scene.add(dragon.root);
let isDragon = VEHICLE === 'dragon';
let flapPhase = 0;
const FLAP_HZ = 1.2;
function showVehicle() {
  plane.visible = !isDragon;
  dragon.root.visible = isDragon;
}
showVehicle();

const audio = new Audio();
const combat = new Combat(scene, balloonsGltf.scene, world, audio, { debris: quality.debris });
const views = new Views(camera, world);
const minimap = new Minimap(document.getElementById('minimap'), heightfield.size);
const balloonColours = new Map(combat.balloons.map((b) => [b, b.color.getStyle()]));

// ---- state
let flight;
let crashTime = 0;
let realistic = false;
function reset() {
  const p = POSE ? world.poses[POSE] : null;
  flight = p
    ? createFlight({ pos: [p.pos[0], p.pos[2], -p.pos[1]], heading: p.heading, pitch: p.pitch, bank: p.bank })
    : createFlight(START);
  setRealistic(flight, realistic);
  crashTime = 0;
  msg.textContent = '';
}
if (POSE) views.set(POSE === 'cockpit' ? 1 : 2);

// ---- input
const keys = new Set();
const hud = document.getElementById('hud');
const msg = document.getElementById('msg');
const help = document.getElementById('help');
setTimeout(() => { help.style.opacity = 0; }, 10000);
window.addEventListener('keydown', (e) => {
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
  keys.add(e.code);
  const digit = /^Digit([1-9])$/.exec(e.code) || /^Numpad([1-9])$/.exec(e.code);
  if (digit) views.set(Number(digit[1]));
  if (e.code === 'Enter' || e.code === 'NumpadEnter') reset();
  if (e.code === 'KeyD' && !e.repeat) {
    isDragon = !isDragon;
    showVehicle();
  }
  if (e.code === 'KeyR' && !e.repeat) {
    realistic = !realistic;
    setRealistic(flight, realistic);
  }
  audio.ensure();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

reset();
document.getElementById('loading').remove();

// ---- loop
const clock = new THREE.Clock();
const stats = { count: 0, fps: 0, windowStart: performance.now(), windowFrames: 0 };
let time = 0;
let dialFrame = 0;

function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  time += dt;
  const frozen = Boolean(POSE);

  if (!frozen) {
    const input = {
      pitch: (keys.has('ArrowDown') ? 1 : 0) - (keys.has('ArrowUp') ? 1 : 0),
      roll: (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0),
      throttle: (keys.has('Equal') || keys.has('NumpadAdd') ? 1 : 0)
        - (keys.has('Minus') || keys.has('NumpadSubtract') ? 1 : 0),
    };
    step(flight, input, dt, groundAt);
    combat.fire(flight, dt, keys.has('Space'));
    if (flight.crashed) {
      if (!crashTime) {
        crashTime = time;
        audio.crash(flight.pos);
        msg.textContent = 'Crashed! Restarting…';
      } else if (time - crashTime > 2.5) {
        reset();
      }
    }
  }
  combat.update(dt, time, frozen, groundAt);

  const body = isDragon ? dragon.root : plane;
  body.position.copy(flight.pos);
  body.quaternion.copy(flight.quat);
  if (isDragon) {
    if (!frozen) flapPhase = (flapPhase + dt * 2 * Math.PI * FLAP_HZ) % (2 * Math.PI);
    dragon.setFlap(flapPhase);
  }
  views.update(flight, dt, groundAt);
  env.followSun(flight.pos);
  env.cullScatter(camera.position);
  if (dt > 0) {
    // A view switch teleports the camera: ignore anything faster than an aeroplane.
    const v = camera.position.clone().sub(audio.listener).divideScalar(dt);
    audio.listenerVel = v.length() < 200 ? v : { x: 0, y: 0, z: 0 };
  }
  audio.listener = camera.position.clone();
  audio.setEngine(flight.throttle, flight.speed, flight.pos, !flight.crashed && !frozen);

  const inst = POSE === 'cockpit'
    ? { speedKt: 210, altFt: 1450, headingDeg: 20, vsiFpm: 300, pitchDeg: 3, bankDeg: -10, turnRate: -1.5 }
    : instruments(flight);
  if (views.isCockpit && (dialFrame++ % 2 === 0)) {
    for (const name of DIAL_NAMES) drawDial(dialCanvases[name], name, inst);
    for (const t of dialTextures) t.needsUpdate = true;
  }

  hud.textContent = [
    `${VIEW_NAMES[views.view]} view`,
    `Speed  ${inst.speedKt.toFixed(0).padStart(4)} kt`,
    `Alt    ${inst.altFt.toFixed(0).padStart(5)} ft`,
    `Thr    ${(flight.throttle * 100).toFixed(0).padStart(4)} %`,
    `Popped ${combat.score}   Left ${combat.remaining}`,
    `Flight ${realistic ? 'realistic' : 'arcade'} (R)`,
    `FPS    ${stats.fps.toFixed(0).padStart(4)}   ${qualityName} detail`,
    realistic && flight.stall > 0.3 ? '** STALL **' : '',
  ].join('\n');

  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(flight.quat);
  minimap.draw(
    { x: flight.pos.x, z: flight.pos.z, heading: Math.atan2(fwd.x, -fwd.z) },
    combat.balloons.map((b) => ({ name: b.name, x: b.root.position.x, z: b.root.position.z, alive: b.alive, color: balloonColours.get(b) })),
  );

  composer.render(dt);

  stats.count++;
  stats.windowFrames++;
  const now = performance.now();
  if (now - stats.windowStart > 1000) {
    stats.fps = stats.windowFrames * 1000 / (now - stats.windowStart);
    stats.windowStart = now;
    stats.windowFrames = 0;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Debug handle for the headless harness (module scope is not visible to page.evaluate).
window.__game = {
  get stats() { return stats; },
  get flight() { return flight; },
  get combat() { return combat; },
  get audio() { return audio; },
  get realistic() { return realistic; },
  get isDragon() { return isDragon; },
  quality: qualityName,
  get views() { return views; },
  renderer, scene, camera, poseQuat,
  setView(v) { views.set(v); },
};
