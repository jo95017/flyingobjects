// Balloon Patrol: entry point, render loop, input and HUD.
// URL flags: ?pose=chase|cockpit freezes the sim at a dream-loop target pose; ?clean hides the HUD;
// ?quality=low for small GPUs such as the Raspberry Pi 5; ?vehicle=dragon|cobra starts on that vehicle;
// ?baddy=off leaves out the baddies (the Grumbles thunderclouds and Captain Gasbag the airship);
// ?clouds=1..6 sets how many clouds (default 1); ?gasbag=off leaves out just the airship.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildWorld } from './world.js';
import { createFlight, step, instruments, poseQuat, setRealistic, setDragon, setHeli, forward } from './flight.js';
import { Views, VIEW_NAMES } from './views.js';
import { Combat } from './combat.js';
import { DIAL_NAMES, drawDial } from './dials.js';
import { Audio } from './audio.js';
import { Minimap } from './minimap.js';
import { mergeByMaterial } from './merge.js';
import { DragonModel, RIDER_EYE, RIDER_PITCH } from './dragon.js';
import { Flames } from './flames.js';
import { CobraModel, GUNNER_EYE, GUNNER_PITCH, MAIN_ROTOR_HZ } from './cobra.js';
import { Rockets } from './rockets.js';
import { Thundercloud, jolt } from './cloud.js';
import { Airship } from './airship.js';
import { Labels } from './labels.js';
import { Missiles, MISSILE_DAMAGE } from './missile.js';
import { Damage, zap, applyWounds, wounds, damageBar, FLAIL_HZ } from './damage.js';

const params = new URLSearchParams(location.search);
const POSE = params.get('pose');
if (POSE && !['chase', 'cockpit'].includes(POSE)) throw new Error(`unknown pose ${POSE}`);
if (params.has('clean')) document.body.classList.add('clean');
const VEHICLES = ['plane', 'dragon', 'cobra'];     // D cycles through them in this order
const VEHICLE = params.get('vehicle') ?? 'plane';
if (!VEHICLES.includes(VEHICLE)) throw new Error(`unknown vehicle ${VEHICLE}`);
const BADDY = params.get('baddy') ?? 'on';
if (!['on', 'off'].includes(BADDY)) throw new Error(`unknown baddy ${BADDY}: use on or off`);
const CLOUDS = Number(params.get('clouds') ?? 1);
if (!Number.isInteger(CLOUDS) || CLOUDS < 1 || CLOUDS > 6) throw new Error(`unknown clouds ${params.get('clouds')}: use 1 to 6`);
const GASBAG = params.get('gasbag') ?? 'on';
if (!['on', 'off'].includes(GASBAG)) throw new Error(`unknown gasbag ${GASBAG}: use on or off`);

const QUALITY = {
  high: {
    pixelRatio: Math.min(window.devicePixelRatio, 1.5), msaa: 4, shadows: true, logDepth: true,
    terrainStride: 1, farStride: 4, scatterRadius: Infinity, broadleaf: 'Broadleaf', debris: 140,
    flames: { max: 240, rate: 200, light: true },
    rockets: { maxParticles: 1500, trailSpacing: 3, light: true },
    cloud: { segments: [14, 10] },
    airship: { segments: [24, 16] },
    missiles: { trailSpacing: 3 },
  },
  // Trees only within 1.5 km, simpler broadleaf, coarser terrain, no shadows or MSAA,
  // 0.75x resolution, and no logarithmic depth (it defeats early depth testing).
  low: {
    pixelRatio: 0.75, msaa: 0, shadows: false, logDepth: false,
    terrainStride: 2, farStride: 8, scatterRadius: 1500, broadleaf: 'BroadleafLow', debris: 60,
    flames: { max: 120, rate: 100, light: false },
    rockets: { maxParticles: 600, trailSpacing: 6, light: false },
    cloud: { segments: [6, 4] },
    airship: { segments: [10, 6] },
    missiles: { trailSpacing: 6 },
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
const [planeGltf, balloonsGltf, propsGltf, dragonGltf, cobraGltf] = await Promise.all(
  ['plane', 'balloons', 'props', 'dragon', 'cobra'].map((n) => loader.loadAsync(`assets/models/${n}.glb`)));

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

// ---- dragon and Cobra (D cycles aeroplane, dragon, Cobra)
const dragon = new DragonModel(dragonGltf.scene);
scene.add(dragon.root);
const cobra = new CobraModel(cobraGltf.scene);
scene.add(cobra.root);
let vehicle = VEHICLE;
let flapPhase = 0;
let breathing = false;
const flames = new Flames(scene, quality.flames);
const mouth = new THREE.Vector3();
const dragonVel = new THREE.Vector3();
const bodies = { plane, dragon: dragon.root, cobra: cobra.root };
// Put the flight model in step with the vehicle, carrying the speed over.
function applyVehicle() {
  if (vehicle === 'cobra') {
    setHeli(flight, true);
  } else {
    setHeli(flight, false);
    setDragon(flight, vehicle === 'dragon');
  }
}
function showVehicle() {
  for (const [name, body] of Object.entries(bodies)) body.visible = name === vehicle;
  if (vehicle === 'dragon') views.setRider(RIDER_EYE, RIDER_PITCH);
  else if (vehicle === 'cobra') views.setRider(GUNNER_EYE, GUNNER_PITCH);
  else views.setRider();
}

const audio = new Audio();
const combat = new Combat(scene, balloonsGltf.scene, world, audio, { debris: quality.debris });
const rockets = new Rockets(scene, combat, audio, quality.rockets);
// Cobra firing points in its local space: the chin gun and the two rocket pods.
const cobraGun = [cobra.muzzle.position.clone()];
const cobraPods = cobra.pods.map((p) => p.position.clone());
const views = new Views(camera, world);
const minimap = new Minimap(document.getElementById('minimap'), heightfield.size);
const clouds = BADDY === 'on' ? Array.from({ length: CLOUDS }, () => new Thundercloud(scene, audio, quality.cloud)) : [];
combat.targets.push(...clouds);
// Captain Gasbag, the balloon rustler, and his missiles; not in the frozen reference poses.
const missiles = new Missiles(scene, combat, audio, rockets.cloud, quality.missiles);
const airship = BADDY === 'on' && GASBAG === 'on' && !POSE
  ? new Airship(scene, combat, audio, missiles, { ...quality.airship, mapSize: heightfield.size }) : null;
if (airship) combat.targets.push(airship);
const flash = document.getElementById('flash');
// Running score for the session (never reset): clouds you burst and Gasbag deflations
// against times the baddies got you.
const scoreEl = document.getElementById('score');
let shotDown = 0;
// Lightning damage: smoke, worse handling, and the break-up or the dragon's fall.
const damage = new Damage(scene, audio, rockets, {
  plane: { root: plane },
  cobra: { root: cobra.root, whole: [cobra.mainRotor, cobra.tailRotor] },
});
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
  applyVehicle();
  cobra.spin = 1;
  crashTime = 0;
  msg.textContent = '';
  damage.clear();
  showVehicle();
}
if (POSE) views.set(POSE === 'cockpit' ? 1 : 2);

// Restart behind a fade to black: out, reset while dark, hold, back in. Real seconds.
const FADE = 0.6, FADE_HOLD = 0.3;
const fadeEl = document.getElementById('fade');
let fade = null;                           // { t, reset } while fading
function fadeRestart() {
  if (!fade) fade = { t: 0, reset: false };
}
function fadeStep(dt) {
  if (!fade) return;
  fade.t += dt;
  if (!fade.reset && fade.t >= FADE) {
    reset();
    fade.reset = true;
  }
  const t = fade.t;
  fadeEl.style.opacity = (t < FADE ? t / FADE : Math.min(1, Math.max(0, 1 - (t - FADE - FADE_HOLD) / FADE))).toFixed(3);
  if (t > 2 * FADE + FADE_HOLD) fade = null;
}

// Status tags over the baddies in view: each cloud's hits to go (and its rumble), the
// airship's hit points and haul, and each missile.
const labels = new Labels(document.getElementById('tags'));
const tagAt = new THREE.Vector3();
const AIRSHIP_TAG_LIFT = 18;   // m above the airship's centre: clear of the envelope and its flag
function tagBaddies() {
  labels.begin(camera);
  for (const c of clouds) {
    if (!c.alive || !c.pos) continue;
    tagAt.copy(c.root.position).y += c.radius;
    labels.show(tagAt, `Grumbles · ${c.hitsToGo} ${c.hitsToGo === 1 ? 'hit' : 'hits'}${c.charging ? ' · rumbling!' : ''}`,
      c.charging ? 'alert' : '');
  }
  if (airship?.pos && (airship.alive || airship.state === 'deflate')) {
    tagAt.copy(airship.pos).y += AIRSHIP_TAG_LIFT;
    const haul = airship.cargo.length ? ` · has ${airship.cargo.length}` : '';
    labels.show(tagAt, airship.alive ? `Gasbag · hp ${airship.hp}${haul}` : 'Gasbag · deflated!', airship.alive ? 'warn' : '');
  }
  for (const m of missiles.list) labels.show(tagAt.copy(m.pos).setY(m.pos.y + 3), 'missile', 'alert');
  labels.end();
}

// A zap or a missile from baddy `by` has landed: a jolt and `points` of damage; the one
// that reaches the limit wrecks it.
function hurt(by, points) {
  if (flight.crashed) return;              // already down: nothing more to hit
  jolt(flight);
  if (!zap(flight, points)) return;
  shotDown++;
  damage.start(vehicle, flight);
  if (vehicle !== 'dragon') bodies[vehicle].visible = false;
  msg.textContent = `${by} got you! ${vehicle === 'dragon' ? 'Down you go…' : 'Bailing out…'}`;
}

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
  if (e.code === 'KeyD' && !e.repeat && !damage.active) {
    vehicle = VEHICLES[(VEHICLES.indexOf(vehicle) + 1) % VEHICLES.length];
    applyVehicle();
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
  const realDt = Math.min(clock.getDelta(), 0.05);
  const dt = realDt * damage.timeScale;    // slow motion as a wreck begins
  time += dt;
  fadeStep(realDt);
  const frozen = Boolean(POSE);

  if (!frozen) {
    const input = {
      pitch: (keys.has('ArrowDown') ? 1 : 0) - (keys.has('ArrowUp') ? 1 : 0),
      roll: (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0),
      throttle: (keys.has('Equal') || keys.has('NumpadAdd') ? 1 : 0)
        - (keys.has('Minus') || keys.has('NumpadSubtract') ? 1 : 0),
    };
    step(flight, input, dt, groundAt);
    applyWounds(flight, dt, time);
    for (const c of clouds) if (c.update(dt, time, flight, groundAt)) hurt('Grumbles', 1);
    if (airship) airship.update(dt, time, flight, groundAt);
    for (let k = missiles.update(dt, flight, groundAt); k > 0; k--) hurt('Captain Gasbag', MISSILE_DAMAGE);
    damage.trail(flight, dt);
    combat.fire(flight, dt, keys.has('Space') && vehicle !== 'dragon', vehicle === 'cobra' ? cobraGun : undefined);
    rockets.fire(flight, dt, keys.has('KeyF') && vehicle === 'cobra', cobraPods);
    if (damage.active) {
      if (damage.update(dt, flight, groundAt, mouth)) fadeRestart();
    } else if (flight.crashed) {
      if (!crashTime) {
        crashTime = time;
        audio.crash(flight.pos);
        msg.textContent = 'Crashed! Restarting…';
      } else if (time - crashTime > 2.5) {
        fadeRestart();
      }
    }
  }
  combat.update(dt, time, frozen, groundAt);
  rockets.update(dt, time, groundAt);
  rockets.setScale(camera, renderer.domElement.height);

  const body = bodies[vehicle];
  body.position.copy(flight.pos);
  body.quaternion.copy(flight.quat);
  if (vehicle === 'cobra' && !frozen) cobra.update(dt, !flight.crashed);
  if (vehicle === 'dragon') {
    if (!frozen && (!flight.crashed || damage.falling)) {
      // Beat faster with more throttle and hardest in a hover, slower when hurt, and
      // flail when falling. Each downstroke starts with the wings at the top (phase pi/2)
      // and gets a whoosh.
      const strength = damage.falling ? 1 : Math.max(flight.throttle, flight.hover);
      const hz = damage.falling ? FLAIL_HZ
        : (0.9 + 0.6 * flight.throttle + 0.8 * flight.hover) * wounds(flight.damage).flapRate;
      const before = flapPhase;
      flapPhase = (flapPhase + dt * 2 * Math.PI * hz) % (2 * Math.PI);
      const top = Math.PI / 2;
      if (before < top && (flapPhase >= top || flapPhase < before)) audio.flap(flight.pos, 0.5 / hz, strength);
    }
    dragon.setFlap(flapPhase);
    dragon.root.updateMatrixWorld();
    dragon.mouth.getWorldPosition(mouth);
  }
  breathing = vehicle === 'dragon' && !frozen && !flight.crashed && keys.has('Space');
  if (breathing) {
    const fwd = forward(flight);
    dragonVel.copy(fwd).multiplyScalar(flight.speed);
    dragonVel.y += flight.climb;
    flames.emit(mouth, fwd, dragonVel, dt);
  }
  flames.update(dt, time, breathing, mouth);
  combat.burn(flames, time);
  flames.setScale(camera, renderer.domElement.height);
  audio.setFlame(breathing, mouth);
  if (damage.active) views.watch(damage.camPos, damage.watch, groundAt);
  else views.update(flight, dt, groundAt);
  env.followSun(flight.pos);
  env.cullScatter(camera.position);
  if (dt > 0) {
    // A view switch teleports the camera: ignore anything faster than an aeroplane.
    const v = camera.position.clone().sub(audio.listener).divideScalar(dt);
    audio.listenerVel = v.length() < 200 ? v : { x: 0, y: 0, z: 0 };
  }
  audio.listener = camera.position.clone();
  const running = !flight.crashed && !frozen;
  audio.setEngine(flight.throttle, flight.speed, flight.pos, running && vehicle === 'plane');
  audio.setRotor(cobra.spin, 2 * MAIN_ROTOR_HZ, flight.throttle, flight.pos, running && vehicle === 'cobra');

  const inst = POSE === 'cockpit'
    ? { speedKt: 210, altFt: 1450, headingDeg: 20, vsiFpm: 300, pitchDeg: 3, bankDeg: -10, turnRate: -1.5 }
    : instruments(flight);
  if (views.isCockpit && vehicle === 'plane' && (dialFrame++ % 2 === 0)) {
    for (const name of DIAL_NAMES) drawDial(dialCanvases[name], name, inst);
    for (const t of dialTextures) t.needsUpdate = true;
  }

  hud.textContent = [
    `${views.isCockpit ? { plane: 'Cockpit', dragon: 'Rider', cobra: 'Gunner' }[vehicle] : VIEW_NAMES[views.view]} view`,
    `Speed  ${inst.speedKt.toFixed(0).padStart(4)} kt`,
    `Alt    ${inst.altFt.toFixed(0).padStart(5)} ft`,
    `${vehicle === 'cobra' ? 'Coll' : 'Thr '}   ${(flight.throttle * 100).toFixed(0).padStart(4)} %`,
    `Popped ${combat.score}   Left ${combat.remaining}`,
    ...(clouds.length ? [damageBar(flight.damage)] : []),
    vehicle === 'plane' ? `Flight ${realistic ? 'realistic' : 'arcade'} (R)`
      : `${vehicle === 'dragon' ? 'Dragon' : 'Cobra'} ${flight.landed ? 'landed' : flight.hover > 0.5 ? 'hovering' : 'flying'} (D)`,
    `FPS    ${stats.fps.toFixed(0).padStart(4)}   ${qualityName} detail`,
    vehicle === 'plane' && realistic && flight.stall > 0.3 ? '** STALL **' : '',
  ].join('\n');

  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(flight.quat);
  minimap.draw(
    { x: flight.pos.x, z: flight.pos.z, heading: Math.atan2(fwd.x, -fwd.z) },
    combat.balloons.map((b) => ({ name: b.name, x: b.root.position.x, z: b.root.position.z, alive: b.alive && !b.captured, color: balloonColours.get(b) })),
    clouds.filter((c) => c.pos).map((c) => ({ x: c.pos.x, z: c.pos.z, alive: c.alive, scrambled: c.scramble > 0 })),
    airship?.pos ? { x: airship.pos.x, z: airship.pos.z, heading: Math.atan2(Math.sin(airship.heading), -Math.cos(airship.heading)), alive: airship.alive } : null,
    missiles.list.map((m) => ({ x: m.pos.x, z: m.pos.z })),
  );
  if (clouds.length) {
    const you = clouds.reduce((n, c) => n + c.bursts, 0) + (airship?.deflations ?? 0);
    scoreEl.textContent = `YOU ${you}   THEM ${shotDown}`;
  }
  tagBaddies();
  if (clouds.length) flash.style.opacity = (0.8 * Math.max(...clouds.map((c) => c.flash))).toFixed(2);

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
  get flames() { return flames; },
  rockets,
  clouds,
  get cloud() { return clouds[0] ?? null; },   // the first cloud, for the single-cloud check scripts
  get shotDown() { return shotDown; },
  airship,
  missiles,
  get audio() { return audio; },
  get realistic() { return realistic; },
  get isDragon() { return vehicle === 'dragon'; },
  get vehicle() { return vehicle; },
  cobra,
  quality: qualityName,
  get views() { return views; },
  damage,
  zap() { clouds[0].strikeAt(flight.pos); hurt('Grumbles', 1); },   // a zap now, as if Grumbles threw it
  renderer, scene, camera, poseQuat,
  setView(v) { views.set(v); },
};
