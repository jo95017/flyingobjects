// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlight, step, instruments, attitude, forward } from '../src/flight.js';
import { segmentHitsSphere } from '../src/combat.js';
import { Heightfield } from '../src/world.js';
import { Vector3 } from 'three';

const flat = () => 0;
const run = (s, input, seconds, ground = flat) => {
  for (let t = 0; t < seconds; t += 1 / 60) step(s, input, 1 / 60, ground);
  return s;
};

test('pose round-trips through the instruments', () => {
  const s = createFlight({ pos: [0, 500, 0], heading: 20, pitch: 3, bank: -10 });
  const i = instruments(s);
  assert.ok(Math.abs(i.headingDeg - 20) < 0.01, `heading ${i.headingDeg}`);
  assert.ok(Math.abs(i.pitchDeg - 3) < 0.01, `pitch ${i.pitchDeg}`);
  assert.ok(Math.abs(i.bankDeg + 10) < 0.01, `bank ${i.bankDeg}`);
});

test('heading 90 flies east (+x)', () => {
  const s = createFlight({ pos: [0, 500, 0], heading: 90 });
  const f = forward(s);
  assert.ok(f.x > 0.999, JSON.stringify(f));
});

test('level flight holds altitude and cruise speed', () => {
  const s = run(createFlight({ pos: [0, 500, 0], heading: 0 }), { pitch: 0, roll: 0 }, 10);
  assert.ok(Math.abs(s.pos.y - 500) < 1, `alt ${s.pos.y}`);
  assert.ok(Math.abs(s.speed - 85) < 1, `speed ${s.speed}`);
});

test('stick back climbs, stick forward dives', () => {
  const up = run(createFlight({ pos: [0, 500, 0], heading: 0 }), { pitch: 1, roll: 0 }, 1);
  const down = run(createFlight({ pos: [0, 500, 0], heading: 0 }), { pitch: -1, roll: 0 }, 1);
  assert.ok(up.pos.y > 505 && down.pos.y < 495, `${up.pos.y} ${down.pos.y}`);
});

test('banking right turns right with automatic rudder', () => {
  const s = createFlight({ pos: [0, 500, 0], heading: 0, bank: 30 });
  run(s, { pitch: 0, roll: 0 }, 5);
  const h = instruments(s).headingDeg;
  assert.ok(h > 10 && h < 180, `heading ${h}`);
  assert.ok(attitude(s).bank > 0.4, 'bank kept');
});

test('climbing bleeds speed; stall drops the nose', () => {
  const s = createFlight({ pos: [0, 500, 0], heading: 0, pitch: 60, speed: 45 });
  run(s, { pitch: 0, roll: 0 }, 6);
  assert.ok(attitude(s).pitch < 60 * Math.PI / 180 - 0.3, `pitch ${attitude(s).pitch}`);
  assert.ok(s.speed >= 25);
});

test('touching the ground crashes and freezes the aeroplane', () => {
  const s = createFlight({ pos: [0, 50, 0], heading: 0, pitch: -30 });
  run(s, { pitch: 0, roll: 0 }, 5, () => 40);
  assert.equal(s.crashed, true);
  const y = s.pos.y;
  run(s, { pitch: 0, roll: 0 }, 1, () => 40);
  assert.equal(s.pos.y, y);
});

test('segment-sphere hits and misses', () => {
  const c = new Vector3(0, 0, 10);
  assert.ok(segmentHitsSphere(new Vector3(0, 0, 0), new Vector3(0, 0, 20), c, 1));
  assert.ok(segmentHitsSphere(new Vector3(0.5, 0, 5), new Vector3(0.5, 0, 15), c, 1));
  assert.ok(!segmentHitsSphere(new Vector3(2, 0, 0), new Vector3(2, 0, 20), c, 1));
  assert.ok(!segmentHitsSphere(new Vector3(0, 0, 0), new Vector3(0, 0, 8), c, 1), 'stops short');
  assert.ok(segmentHitsSphere(c, c, c, 1), 'zero-length inside');
});

test('heightfield samples, mirrors at the edges and respects water', () => {
  // 3x3 grid over 100 m: row j south->north, value = 10*i + j
  const d = new Float32Array([0, 10, 20, 1, 11, 21, 2, 12, 22]);
  const hf = new Heightfield(d, 3, 100, 5);
  assert.equal(hf.terrainAt(-50, 50), 0);          // SW corner (z points south)
  assert.ok(Math.abs(hf.terrainAt(50 - 1e-6, -50 + 1e-6) - 22) < 0.01);    // NE corner
  assert.ok(Math.abs(hf.terrainAt(0, 0) - 11) < 1e-4);
  assert.ok(Math.abs(hf.terrainAt(60, 0) - hf.terrainAt(40, 0)) < 1e-4, 'mirrored east');
  assert.ok(Math.abs(hf.terrainAt(0, 260) - hf.terrainAt(0, 60)) < 1e-4, 'period 2*size');
  assert.equal(hf.groundAt(-50, 50), 5, 'water floor');
});

test('throttle: full power speeds up, idle slows down, and it is clamped', () => {
  const full = createFlight({ pos: [0, 500, 0], heading: 0 });
  run(full, { pitch: 0, roll: 0, throttle: 1 }, 20);
  assert.equal(full.throttle, 1);
  assert.ok(full.speed > 100, `full ${full.speed}`);
  const idle = createFlight({ pos: [0, 500, 0], heading: 0 });
  run(idle, { pitch: 0, roll: 0, throttle: -1 }, 5);
  assert.equal(idle.throttle, 0);
  assert.ok(idle.speed < 70, `idle ${idle.speed}`);
});

import { setRealistic, aero, ALPHA_CRIT } from '../src/flight.js';

const realistic = (opts) => { const s = createFlight(opts); setRealistic(s, true); return s; };

test('realistic: lift curve stalls past the critical angle', () => {
  const pre = aero(ALPHA_CRIT - 0.01), post = aero(ALPHA_CRIT + 0.15);
  assert.ok(pre.cl > 1.3 && pre.stall === 0, JSON.stringify(pre));
  assert.ok(post.cl < pre.cl * 0.75 && post.stall === 1 && post.cd > pre.cd * 2, JSON.stringify(post));
});

test('realistic: hands-off cruise roughly holds height and speed', () => {
  const s = run(realistic({ pos: [0, 1500, 0], heading: 0 }), { pitch: 0, roll: 0 }, 20);
  assert.ok(Math.abs(s.pos.y - 1500) < 40, `alt ${s.pos.y}`);
  assert.ok(Math.abs(s.speed - 85) < 6, `speed ${s.speed}`);
});

test('realistic: holding full back stick stalls and drops a wing', () => {
  const s = realistic({ pos: [0, 1500, 0], heading: 0 });
  let maxStall = 0;
  for (let t = 0; t < 2; t += 1 / 60) { step(s, { pitch: 1, roll: 0 }, 1 / 60, flat); maxStall = Math.max(maxStall, s.stall); }
  assert.ok(maxStall > 0.3, `stall ${maxStall}`);
  assert.ok(Math.abs(attitude(s).bank) > 0.5, `bank ${attitude(s).bank}`);
});

test('realistic: a zero-speed stall is recoverable with stick forward and power', () => {
  const s = realistic({ pos: [0, 2000, 0], heading: 0, pitch: 80, speed: 30 });
  run(s, { pitch: 1, roll: 0 }, 6);
  run(s, { pitch: -0.5, roll: 0, throttle: 1 }, 6);
  run(s, { pitch: 0.2, roll: 0 }, 10);
  assert.ok(s.stall < 0.05 && s.speed > 50 && !s.crashed, `stall ${s.stall} speed ${s.speed}`);
});

test('realistic: banked turn goes right; hard turns bleed speed', () => {
  const s = realistic({ pos: [0, 1500, 0], heading: 0, bank: 60 });
  run(s, { pitch: 0.6, roll: 0 }, 6);
  const h = instruments(s).headingDeg;
  assert.ok(h > 30 && h < 180, `heading ${h}`);
  assert.ok(s.speed < 80, `speed ${s.speed}`);
});

test('switching models keeps the speed', () => {
  const s = createFlight({ pos: [0, 1500, 0], heading: 0, speed: 70 });
  setRealistic(s, true);
  assert.ok(Math.abs(s.vel.length() - 70) < 1e-6);
  run(s, { pitch: 0, roll: 0 }, 1);
  const v = s.vel.length();
  setRealistic(s, false);
  assert.ok(Math.abs(s.speed - v) < 1e-6 && s.realistic === false);
});

import { toMap } from '../src/minimap.js';
import { soundDelay } from '../src/audio.js';

test('minimap is heading-up: ahead is up, right is right', () => {
  for (const hdg of [0, 40, 90, 200, 315]) {
    const h = hdg * Math.PI / 180;
    const ahead = toMap(Math.sin(h) * 100, -Math.cos(h) * 100, h, 1);
    assert.ok(Math.abs(ahead.x) < 1e-6 && Math.abs(ahead.y + 100) < 1e-6, `${hdg}: ${JSON.stringify(ahead)}`);
    const rightPt = toMap(Math.cos(h) * 100, Math.sin(h) * 100, h, 1);
    assert.ok(Math.abs(rightPt.x - 100) < 1e-6 && Math.abs(rightPt.y) < 1e-6, `${hdg}: ${JSON.stringify(rightPt)}`);
  }
});

test('sound delay: speed of sound, shorter when closing on the source', () => {
  assert.ok(Math.abs(soundDelay(343, 0) - 1) < 1e-9);
  assert.ok(Math.abs(soundDelay(300, 85) - 300 / 428) < 1e-9);
  assert.ok(soundDelay(300, -85) > soundDelay(300, 0));
  assert.ok(Number.isFinite(soundDelay(300, -1000)), 'receding faster than sound stays finite');
});

import * as THREE from 'three';
import { mergeByMaterial } from '../src/merge.js';

test('mergeByMaterial joins same-material meshes and keeps their placement', () => {
  const root = new THREE.Group();
  const red = new THREE.MeshStandardMaterial(), blue = new THREE.MeshStandardMaterial();
  const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), red); a.position.set(10, 0, 0);
  const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), red); b.position.set(-10, 0, 0);
  const c = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), blue);
  root.add(a, b, c);
  assert.equal(mergeByMaterial(root), 1);
  const meshes = root.children.filter((o) => o.isMesh);
  assert.equal(meshes.length, 2);
  const redMesh = meshes.find((m) => m.material === red);
  redMesh.geometry.computeBoundingBox();
  const bb = redMesh.geometry.boundingBox;
  assert.ok(Math.abs(bb.min.x + 10.5) < 1e-6 && Math.abs(bb.max.x - 10.5) < 1e-6, JSON.stringify(bb));
});

import { setDragon, DRAGON_MAX_SPEED } from '../src/flight.js';
import { flameReach, BURN_UNTIL } from '../src/flames.js';

const dragonAt = (speed) => {
  const s = createFlight({ pos: [0, 500, 0], heading: 0, speed });
  setDragon(s, true);
  return s;
};

test('dragon: zero throttle slows to a hover that holds height without stalling', () => {
  const s = dragonAt(40);
  run(s, { pitch: 0, roll: 0, throttle: -1 }, 12);
  assert.ok(s.speed < 1 && s.hover > 0.99, `speed ${s.speed} hover ${s.hover}`);
  const y = s.pos.y;
  run(s, { pitch: 0, roll: 0 }, 5);
  assert.ok(Math.abs(s.pos.y - y) < 0.1, `height ${y} -> ${s.pos.y}`);
  assert.ok(Math.abs(attitude(s).pitch) < 0.02, 'nose level');
  assert.equal(s.crashed, false);
});

test('dragon: in a hover the stick climbs, descends and turns on the spot', () => {
  const up = run(dragonAt(0), { pitch: 1, roll: 0 }, 2);
  const down = run(dragonAt(0), { pitch: -1, roll: 0 }, 2);
  assert.ok(up.pos.y > 510 && down.pos.y < 490, `${up.pos.y} ${down.pos.y}`);
  const turn = run(dragonAt(0), { pitch: 0, roll: 1 }, 1);
  const h = instruments(turn).headingDeg;
  assert.ok(h > 45 && h < 90, `heading ${h}`);
  assert.ok(Math.hypot(turn.pos.x, turn.pos.z) < 1, 'stays put');
  assert.ok(Math.abs(attitude(turn).bank) < 0.05, 'wings level');
});

test('dragon: full throttle reaches its top speed and flies where the nose points', () => {
  const s = run(dragonAt(10), { pitch: 0, roll: 0, throttle: 1 }, 10);
  assert.ok(Math.abs(s.speed - DRAGON_MAX_SPEED) < 1, `speed ${s.speed}`);
  assert.ok(s.pos.z < -200 && Math.abs(s.pos.y - 500) < 1, JSON.stringify(s.pos));
});

test('switching to the dragon and back keeps flying speeds', () => {
  const s = createFlight({ pos: [0, 500, 0], heading: 0, speed: 85 });
  setDragon(s, true);
  assert.equal(s.speed, DRAGON_MAX_SPEED);
  s.speed = 0;
  setDragon(s, false);
  assert.ok(s.speed >= 85, `speed ${s.speed}`);
  run(s, { pitch: 0, roll: 0 }, 3);
  assert.ok(s.pos.y > 495, 'aeroplane flies on');
});

test('flames reach about 40 m while still hot enough to burn', () => {
  const reach = flameReach(0.9 * BURN_UNTIL);
  assert.ok(reach > 30 && reach < 45, `reach ${reach}`);
});

test('R while on the dragon leaves the hover alone and applies to the aeroplane', () => {
  const s = dragonAt(0);
  setRealistic(s, true);
  assert.equal(s.speed, 0);
  setDragon(s, false);
  assert.ok(s.realistic && s.vel.length() >= 85, `vel ${s.vel.length()}`);
  run(s, { pitch: 0, roll: 0 }, 3);
  assert.equal(s.crashed, false);
});

import { readFileSync } from 'node:fs';

// glTF node translations straight from the .glb's JSON chunk (model space: x left, y up, z forward).
function glbNodes(path) {
  const buf = readFileSync(new URL(path, import.meta.url));
  const jsonLength = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLength).toString('utf8'));
  return new Map(gltf.nodes.map((n) => [n.name, n.translation ?? [0, 0, 0]]));
}

test('cobra.glb: rotors, muzzles and the tail rotor on the starboard side', () => {
  const nodes = glbNodes('../assets/models/cobra.glb');
  for (const name of ['Cobra', 'CobraBody', 'MainRotor', 'TailRotor', 'MainRotorBlur', 'TailRotorBlur',
    'GunMuzzle', 'RocketL', 'RocketR']) assert.ok(nodes.has(name), `missing ${name}`);
  // A mirrored model passes every size check, so check the one-sided feature: the AH-1W's
  // tail rotor is on the right (starboard), which is -x here.
  assert.ok(nodes.get('TailRotor')[0] < -0.3, `tail rotor x ${nodes.get('TailRotor')[0]}`);
  assert.ok(nodes.get('TailRotor')[2] < -8, 'tail rotor at the back');
  assert.ok(nodes.get('MainRotor')[1] > 2, 'main rotor hub above the cabin');
  assert.ok(nodes.get('GunMuzzle')[2] > 4.5, 'gun points forward from the nose');
  assert.ok(nodes.get('RocketL')[0] > 0.8 && nodes.get('RocketR')[0] < -0.8, 'rocket pods on their own sides');
});

import { CobraModel, BLUR_OPACITY, MAIN_ROTOR_HZ } from '../src/cobra.js';

// A stand-in for cobra.glb's node tree: just the named nodes CobraModel looks for.
function fakeCobra() {
  const root = new THREE.Group();
  root.name = 'Cobra';
  for (const name of ['CobraBody', 'MainRotor', 'TailRotor', 'GunMuzzle', 'RocketL', 'RocketR']) {
    const g = new THREE.Group();
    g.name = name;
    root.add(g);
  }
  const blurMat = new THREE.MeshStandardMaterial({ name: 'CobraRotorBlur' });
  for (const name of ['MainRotorBlur', 'TailRotorBlur']) {
    const m = new THREE.Mesh(new THREE.CircleGeometry(1, 8), blurMat);
    m.name = name;
    root.add(m);
  }
  const scene = new THREE.Group();
  scene.add(root);
  return new CobraModel(scene);
}

test('cobra: rotors turn anticlockwise from above at full speed, blur at full opacity', () => {
  const c = fakeCobra();
  c.update(0.01, true);
  assert.ok(Math.abs(c.mainRotor.rotation.y - 2 * Math.PI * MAIN_ROTOR_HZ * 0.01) < 1e-9);
  assert.ok(c.tailRotor.rotation.x > 0);
  assert.equal(c.blurMaterial.opacity, BLUR_OPACITY);
  assert.equal(c.blurMaterial.transparent, true);
});

test('cobra: after a crash the rotors wind down and the blur fades; restart spins them up', () => {
  const c = fakeCobra();
  for (let i = 0; i < 120; i++) c.update(1 / 60, false);
  assert.ok(Math.abs(c.spin - 0.5) < 0.01, `two seconds in, half speed: ${c.spin}`);
  for (let i = 0; i < 600; i++) c.update(1 / 60, false);
  assert.equal(c.spin, 0);
  const a = c.mainRotor.rotation.y;
  c.update(0.1, false);
  assert.equal(c.mainRotor.rotation.y, a, 'stopped rotor stays put');
  assert.equal(c.blurMaterial.opacity, 0);
  for (let i = 0; i < 120; i++) c.update(1 / 60, true);
  assert.equal(c.spin, 1);
});

test('cobra: a cobra.glb without its rotor nodes is reported by name', () => {
  const scene = new THREE.Group();
  const root = new THREE.Group();
  root.name = 'Cobra';
  scene.add(root);
  assert.throws(() => new CobraModel(scene), /missing MainRotor/);
});

import { setHeli, HELI_MAX_SPEED, HELI_SKID, HOVER_COLLECTIVE } from '../src/flight.js';

const heliAt = (speed, y = 500, heading = 0) => {
  const s = createFlight({ pos: [0, y, 0], heading, speed });
  setHeli(s, true);
  return s;
};

test('cobra: half collective holds a level hover in place', () => {
  const s = run(heliAt(0), { pitch: 0, roll: 0 }, 5);
  assert.equal(s.throttle, HOVER_COLLECTIVE);
  assert.ok(Math.abs(s.pos.y - 500) < 0.1, `height ${s.pos.y}`);
  assert.ok(Math.hypot(s.pos.x, s.pos.z) < 0.1, 'stays put');
  assert.ok(s.hover > 0.99 && !s.crashed);
});

test('cobra: collective climbs and sinks at about 10 m/s', () => {
  const up = run(heliAt(0), { pitch: 0, roll: 0, throttle: 1 }, 6);
  const down = run(heliAt(0), { pitch: 0, roll: 0, throttle: -1 }, 6);
  assert.ok(up.throttle === 1 && up.vy > 7 && up.vy < 11, `climb ${up.vy}`);
  assert.ok(down.throttle === 0 && down.vy < -7 && down.vy > -11, `sink ${down.vy}`);
});

test('cobra: stick forward leans and accelerates to its top speed at constant height', () => {
  const s = run(heliAt(0), { pitch: -1, roll: 0 }, 40);
  assert.ok(Math.abs(s.speed - HELI_MAX_SPEED) < 3, `speed ${s.speed}`);
  assert.ok(s.pos.z < -2000, 'flew north, where the nose points');
  assert.ok(Math.abs(s.pos.y - 500) < 1, `height ${s.pos.y}`);
  assert.ok(attitude(s).pitch < -0.4, 'nose down');
  run(s, { pitch: 0, roll: 0 }, 5);
  assert.ok(s.speed < HELI_MAX_SPEED - 15, `let go, it levels and coasts down: ${s.speed}`);
  assert.ok(Math.abs(attitude(s).pitch) < 0.05);
  run(s, { pitch: 1, roll: 0 }, 8);                 // about 6 m/s/s with the nose held 0.5 rad up
  assert.ok(s.speed < 15, `stick back flares it to a stop: ${s.speed}`);
});

test('cobra: in a hover left/right turns on the spot, wings level', () => {
  const s = run(heliAt(0), { pitch: 0, roll: 1 }, 1);
  const h = instruments(s).headingDeg;
  assert.ok(h > 50 && h < 90, `heading ${h}`);
  assert.ok(Math.hypot(s.pos.x, s.pos.z) < 0.5, 'stays put');
  assert.ok(Math.abs(attitude(s).bank) < 0.05, 'level');
});

test('cobra: at speed right stick banks into a right turn', () => {
  const s = run(heliAt(0), { pitch: -1, roll: 0 }, 15);
  run(s, { pitch: -1, roll: 1 }, 3);
  assert.ok(attitude(s).bank > 0.5, `bank ${attitude(s).bank}`);
  const h = instruments(s).headingDeg;
  assert.ok(h > 20 && h < 180, `heading ${h}`);
  assert.equal(s.crashed, false);
});

test('cobra: a gentle descent lands on the skids, and collective lifts it off again', () => {
  const ground = () => 100;
  const s = heliAt(0, 100 + HELI_SKID + 6);
  s.throttle = 0.35;                                 // sink at about 3 m/s
  run(s, { pitch: 0, roll: 0 }, 6, ground);
  assert.ok(s.landed && !s.crashed, `landed ${s.landed} crashed ${s.crashed}`);
  assert.ok(Math.abs(s.pos.y - (100 + HELI_SKID)) < 1e-6, `rests on its skids: ${s.pos.y}`);
  run(s, { pitch: -1, roll: 1 }, 2, ground);
  assert.ok(s.landed && Math.abs(attitude(s).pitch) < 0.01, 'stick does nothing on the ground');
  run(s, { pitch: 0, roll: 0, throttle: 1 }, 3, ground);
  assert.ok(!s.landed && s.pos.y > 110, `lifted off: ${s.pos.y}`);
});

test('cobra: hitting the ground hard or fast crashes', () => {
  const ground = () => 100;
  const dive = heliAt(0, 140);
  dive.throttle = 0;
  run(dive, { pitch: 0, roll: 0 }, 10, ground);
  assert.equal(dive.crashed, true, 'sinking at ~10 m/s');
  const skim = run(heliAt(0, 100 + HELI_SKID + 3), { pitch: -1, roll: 0 }, 12, () => 100);
  skim.throttle = 0.4;
  run(skim, { pitch: -1, roll: 0 }, 10, ground);
  assert.equal(skim.crashed, true, 'flying into the ground at speed');
});

test('switching between all three vehicles carries sensible speeds', () => {
  const s = createFlight({ pos: [0, 500, 0], heading: 0, speed: 85 });
  setDragon(s, true);
  s.speed = 30;
  setHeli(s, true);                                   // dragon -> Cobra keeps the dragon's speed
  assert.ok(s.heli && !s.dragon && Math.abs(s.speed - 30) < 1e-9 && Math.abs(s.vel.z + 30) < 1e-9);
  setHeli(s, false);                                  // Cobra -> aeroplane at cruise speed
  assert.ok(!s.heli && s.speed >= 85, `speed ${s.speed}`);
  setHeli(s, true);                                   // aeroplane -> Cobra capped at its cruise
  assert.ok(s.speed <= 40, `speed ${s.speed}`);
  setRealistic(s, true);                              // remembered for the aeroplane only
  assert.ok(s.heli && s.realistic);
  run(s, { pitch: 0, roll: 0 }, 2);
  assert.equal(s.crashed, false);
});

import { Combat } from '../src/combat.js';
import { Rockets, BURN, LIFE, BLAST_RADIUS } from '../src/rockets.js';

const quietAudio = { gun() {}, pop() {}, rocket() {}, explosion() {} };

// A Combat with real balloons: one sphere of radius 3 m each, at the given positions (three.js space).
function combatWith(positions) {
  const gltf = new THREE.Group();
  const proto = new THREE.Group();
  proto.name = 'Balloon_Pig';
  gltf.add(proto);
  const world = { balloons: positions.map(([x, y, z], i) => ({
    name: `B${i}`, model: 'Pig', pos: [x, -z, y], yaw: 0, hit: [[0, 0, 0, 3]] })) };
  const c = new Combat(new THREE.Group(), gltf, world, quietAudio, { debris: 2 });
  c.update(0, 0, true, () => 0);                  // place the hit spheres
  return c;
}

test('rocket blast pops every balloon within the radius and no others', () => {
  const c = combatWith([[0, 100, 0], [0, 100, BLAST_RADIUS + 2], [0, 100, 40]]);
  const popped = c.blast(new Vector3(0, 100, 0), BLAST_RADIUS, 1);
  assert.equal(popped, 2);
  assert.deepEqual(c.balloons.map((b) => b.alive), [false, false, true]);
});

test('guns: idle time does not bank rounds; the first press fires one at once', () => {
  const c = combatWith([]);
  const s = createFlight({ pos: [0, 500, 0], heading: 0 });
  for (let i = 0; i < 600; i++) c.fire(s, 1 / 60, false);
  c.fire(s, 1 / 60, true);
  assert.equal(c.bullets.length, 1);
  for (let i = 0; i < 60; i++) c.fire(s, 1 / 60, true);
  assert.ok(c.bullets.length >= 14 && c.bullets.length <= 16, `rounds in 1 s: ${c.bullets.length}`);
});

test('cobra gun fires from its single muzzle with the helicopter velocity added', () => {
  const c = combatWith([]);
  const s = heliAt(30);
  const muzzle = new Vector3(0, -0.69, 5.05);
  c.fire(s, 1 / 60, true, [muzzle]);
  c.fire(s, 0.1, true, [muzzle]);
  assert.equal(c.bullets.length, 2);
  for (const b of c.bullets) assert.ok(Math.abs(b.pos.x) < 1e-9, 'both from the centreline');
  assert.ok(c.bullets[0].vel.z < -830, `muzzle speed plus 30 m/s forward: ${c.bullets[0].vel.z}`);
});

const pods = [new Vector3(1.06, -0.48, 1.01), new Vector3(-1.06, -0.48, 1.01)];
function rocketRig(touch = () => null) {
  const blasts = [];
  const combat = { touches: touch, blast: (at, r) => { blasts.push({ at: at.clone(), r }); return 0; } };
  return { r: new Rockets(new THREE.Group(), combat, quietAudio, { light: false }), blasts };
}

test('rockets: one at once on F, then every 0.25 s, from the pods in turn', () => {
  const { r } = rocketRig();
  const s = heliAt(0, 2000);
  for (let i = 0; i < 300; i++) r.fire(s, 1 / 60, false, pods);
  r.fire(s, 1 / 60, true, pods);
  assert.equal(r.count, 1);
  assert.ok(r.rockets[0].pos.x < -1, 'first from the left pod (west, heading north)');
  for (let i = 0; i < 59; i++) r.fire(s, 1 / 60, true, pods);
  assert.ok(r.count >= 4 && r.count <= 5, `rockets in 1 s: ${r.count}`);
  assert.ok(r.rockets[1].pos.x > 1, 'second from the right pod');
});

test('rockets: boost for BURN seconds leaving smoke, then coast and burst in the air', () => {
  const { r, blasts } = rocketRig();
  const s = heliAt(0, 2000);
  r.fire(s, 1 / 60, true, pods);
  const rocket = r.rockets[0];
  let t = 0;
  for (; t < BURN + 0.05; t += 1 / 60) r.update(1 / 60, t, () => 0);
  const speed = rocket.vel.length();
  assert.ok(speed > 270 && speed < 310, `speed after the burn ${speed}`);
  const smoke = r.cloud.ps.filter((p) => p.kind === 'smoke').length;
  assert.ok(smoke > 40 && smoke < 60, `a puff every 3 m along the ~150 m boost: ${smoke}`);
  for (; t < 2; t += 1 / 60) r.update(1 / 60, t, () => 0);
  assert.equal(r.cloud.ps.filter((p) => p.kind === 'smoke').length, smoke, 'no new smoke after burn-out');
  for (; t < LIFE + 0.1; t += 1 / 60) r.update(1 / 60, t, () => 0);
  assert.equal(r.count, 0);
  assert.equal(blasts.length, 1, 'air burst at the end of its flight');
  assert.ok(blasts[0].at.z < -1000 && blasts[0].r === BLAST_RADIUS, JSON.stringify(blasts[0]));
});

test('rockets: burst on a balloon they touch, and on the ground', () => {
  const hitAhead = (p0, p1) => (p1.z < -150 ? {} : null);
  const hit = rocketRig(hitAhead);
  const s = heliAt(0, 2000);
  hit.r.fire(s, 1 / 60, true, pods);
  for (let t = 0; t < 2 && hit.r.count; t += 1 / 60) hit.r.update(1 / 60, t, () => 0);
  assert.equal(hit.blasts.length, 1);
  assert.ok(hit.blasts[0].at.z < -150 && hit.blasts[0].at.z > -160, `burst where it touched: ${hit.blasts[0].at.z}`);

  const ground = rocketRig();
  const dive = heliAt(0, 300);
  dive.quat.multiply(new THREE.Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.6));   // nose down
  ground.r.fire(dive, 1 / 60, true, pods);
  for (let t = 0; t < 3 && ground.r.count; t += 1 / 60) ground.r.update(1 / 60, t, () => 100);
  assert.equal(ground.blasts.length, 1);
  assert.ok(Math.abs(ground.blasts[0].at.y - 100.5) < 1e-6, `burst on the ground: ${ground.blasts[0].at.y}`);
});

import {
  Thundercloud, drift, zapStep, jolt, DRIFT_SPEED, HOLD, ZAP_RANGE, WARNING, ZAP_COOLDOWN,
  HITS, HIT_GAP, RESPAWN, SPAWN_DIST, JOLT_DIP,
} from '../src/cloud.js';

const cloudAudio = { thunder() {}, zap() {}, pop() {} };
// A cloud already placed at `at`, with the player at `player` (three.js space).
function cloudAt(at, player = [0, 300, 0]) {
  const c = new Thundercloud(new THREE.Group(), cloudAudio, { segments: [6, 4] });
  const s = createFlight({ pos: player, heading: 0 });
  c.update(0, 0, s, flat);
  c.pos.set(...at);
  c.update(0, 0, s, flat);
  return { c, s };
}

test('cloud: chases the player and stops short', () => {
  const pos = new Vector3(1000, 300, 0), player = new Vector3(0, 300, 0);
  for (let t = 0; t < 10; t += 1 / 60) drift(pos, player, 1 / 60);
  assert.ok(Math.abs(pos.x - (1000 - 10 * DRIFT_SPEED)) < 0.5, `moved ${1000 - pos.x} m in 10 s`);
  assert.ok(DRIFT_SPEED < DRAGON_MAX_SPEED / 2, 'a dragon at full tilt (and so the aeroplane) can outrun it');
  for (let t = 0; t < 300; t += 1 / 60) drift(pos, player, 1 / 60);
  assert.ok(Math.abs(pos.distanceTo(player) - HOLD) < 1e-6, `holds off at ${pos.distanceTo(player)}`);

  const { c, s } = cloudAt([800, 335, 0]);
  const before = c.pos.distanceTo(s.pos);
  for (let t = 0; t < 5; t += 1 / 60) c.update(1 / 60, t, s, flat);
  assert.ok(before - c.pos.distanceTo(s.pos) > 0.9 * 5 * DRIFT_SPEED, 'the class drifts too');
});

test('cloud: zaps only within range, and only after the warning', () => {
  const z = { charge: -1, cooldown: 0 };
  for (let t = 0; t < 10; t += 1 / 60) assert.equal(zapStep(z, ZAP_RANGE + 1, 1 / 60), null, 'out of range');
  assert.equal(zapStep(z, ZAP_RANGE - 1, 1 / 60), 'warn');
  let t = 0, event = null;
  while (event === null && t < 5) { event = zapStep(z, 200, 1 / 60); t += 1 / 60; }
  assert.equal(event, 'zap');
  assert.ok(t >= WARNING - 1e-9 && t < WARNING + 0.05, `zapped after ${t} s`);
  assert.equal(zapStep(z, 200, 1 / 60), null, 'then cools down');
  assert.ok(Math.abs(z.cooldown - (ZAP_COOLDOWN - 1 / 60)) < 1e-9);

  // Fly out of range during the warning and it fizzles.
  const y = { charge: -1, cooldown: 0 };
  zapStep(y, 100, 1 / 60);
  for (let k = 0; k < 30; k++) zapStep(y, 100, 1 / 60);
  for (let k = 0; k < 120; k++) assert.equal(zapStep(y, ZAP_RANGE + 50, 1 / 60), null);

  // The class: a player in range is zapped once, after the warning, and loses speed.
  const { c, s } = cloudAt([0, 335, -150]);
  s.pos.set(0, 300, 0);
  let zappedAt = -1;
  for (let k = 1; k <= 180 && zappedAt < 0; k++) {
    s.pos.set(0, 300, 0);                 // hold the player still
    if (c.update(1 / 60, k / 60, s, flat)) zappedAt = k / 60;
  }
  assert.ok(zappedAt >= WARNING && zappedAt < WARNING + 0.1, `zapped at ${zappedAt}`);
  assert.equal(c.flash, 1);
  assert.ok(c.scramble > 0, 'minimap scrambled');
});

test('cloud: a zap jolts but never crashes, on every vehicle', () => {
  const vehicles = {
    arcade: () => createFlight({ pos: [0, 300, 0], heading: 0 }),
    realistic: () => { const s = createFlight({ pos: [0, 300, 0], heading: 0 }); setRealistic(s, true); return s; },
    dragon: () => { const s = createFlight({ pos: [0, 300, 0], heading: 0 }); setDragon(s, true); return s; },
    cobra: () => heliAt(30, 300),
  };
  for (const [name, make] of Object.entries(vehicles)) {
    for (const r of [0, 1, 0.5]) {        // the extremes of every kick, and none
      const s = make();
      const speed = s.speed;
      jolt(s, () => r);
      assert.ok(Math.abs(s.speed - speed * (1 - JOLT_DIP)) < 1e-6, `${name}: speed dip`);
      run(s, { pitch: 0, roll: 0 }, 8);
      assert.equal(s.crashed, false, `${name} crashed after a jolt (r=${r})`);
      assert.ok(s.pos.y > 250, `${name} kept its height: ${s.pos.y}`);
    }
  }
  // A Cobra sitting on its skids stays there.
  const landed = heliAt(0, HELI_SKID + 0.5);
  run(landed, { pitch: 0, roll: 0, throttle: -1 }, 3);
  assert.equal(landed.landed, true);
  jolt(landed, () => 1);
  run(landed, { pitch: 0, roll: 0 }, 3);
  assert.equal(landed.crashed, false);
});

test('cloud: hits shrink it, rapid hits count once, enough hits pop it', () => {
  const { c } = cloudAt([0, 300, -200]);
  const r0 = c.radius;
  c.struck(1);
  c.struck(1 + HIT_GAP / 2);
  assert.equal(c.hits, 1, 'a hit within the gap is ignored');
  assert.ok(c.radius < r0, `shrinks ${r0} -> ${c.radius}`);
  assert.ok(c.rain.visible || c.rainLeft > 0, 'rains');
  for (let k = 2; k < HITS; k++) c.struck(k);
  assert.equal(c.alive, true);
  assert.equal(c.hitsToGo, 1);
  assert.equal(c.bursts, 0);
  c.struck(HITS);
  assert.equal(c.alive, false);
  assert.equal(c.bursts, 1, 'counts towards the YOU score');
  c.struck(HITS + 1);
  assert.equal(c.bursts, 1, 'hitting the burst cloud scores nothing more');
  assert.equal(c.touches(c.root.position, c.root.position, 50), false, 'nothing left to hit');
});

test('cloud: guns and rocket blasts hit it through Combat targets', () => {
  const combat = combatWith([]);
  const { c } = cloudAt([0, 300, -500]);
  combat.targets.push(c);
  const centre = c.root.position.clone();
  assert.equal(combat.strike(new Vector3(0, centre.y, 0), new Vector3(0, centre.y, -1000), 0, 10), true);
  assert.equal(c.hits, 1);
  assert.equal(combat.strike(new Vector3(500, 0, 0), new Vector3(600, 0, 0), 0, 11), false, 'a miss');
  combat.blast(centre.clone().add(new Vector3(c.radius + 5, 0, 0)), BLAST_RADIUS, 12);
  assert.equal(c.hits, 2, 'blast within reach');
  combat.blast(centre.clone().add(new Vector3(c.radius + 50, 0, 0)), BLAST_RADIUS, 13);
  assert.equal(c.hits, 2, 'blast out of reach');
});

test('cloud: re-forms far away RESPAWN seconds after it pops', () => {
  const { c, s } = cloudAt([0, 300, -200]);
  for (let k = 1; k <= HITS; k++) c.struck(k);
  assert.equal(c.alive, false);
  const popped = HITS;
  for (let t = popped; t < popped + RESPAWN - 0.1; t += 1 / 60) c.update(1 / 60, t, s, flat);
  assert.equal(c.alive, false, 'still gone just before the timer');
  c.update(1 / 60, popped + RESPAWN, s, flat);
  assert.equal(c.alive, true);
  assert.equal(c.hitsToGo, HITS);
  const d = Math.hypot(c.pos.x - s.pos.x, c.pos.z - s.pos.z);
  assert.ok(Math.abs(d - SPAWN_DIST) < 1, `formed ${d} m away`);
  assert.equal(c.charging, false);
});

import {
  Damage, zap, wounds, applyWounds, damageBar, pieceKey, splitByKey, buildPieces, stepPiece,
  createChute, stepChute, createFall, stepFall, ZAPS_TO_DESTROY, PLANE_CUTS, LANDED_PAUSE, WRECK_CAP,
  slowMo, SLOWMO, SLOWMO_HOLD, SLOWMO_RAMP, spectatorSpot, SPECTATOR_DIST, SPECTATOR_BELOW, CUT_AT, RECUT, SPECTATOR_NEAR, waveAngle,
} from '../src/damage.js';

const damageAudio = { yelp() { this.yelps = (this.yelps ?? 0) + 1; }, explosion() {} };
const rocketsFor = () => new Rockets(new THREE.Group(), combatWith([]), damageAudio, { maxParticles: 400, light: false });
// A stand-in aircraft: a fuselage along z, a wing across x and a tail fin, three materials.
function fakeAircraft() {
  const root = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ name: 'Paint' });
  const fuselage = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 8, 1, 1, 8), paint);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(9, 0.2, 1.5, 9, 1, 1), paint);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.5, 1), new THREE.MeshStandardMaterial({ name: 'Fin' }));
  fin.position.set(0, 1, -3.8);
  const blur = new THREE.Mesh(new THREE.CircleGeometry(1.5, 8), new THREE.MeshStandardMaterial({ name: 'PropBlur' }));
  blur.position.z = 4.3;
  root.add(fuselage, wing, fin, blur);
  return root;
}

test('damage: each zap counts, the sixth destroys, and a restart starts undamaged', () => {
  const s = createFlight({ pos: [0, 300, 0], heading: 0 });
  assert.equal(s.damage, 0);
  for (let k = 1; k < ZAPS_TO_DESTROY; k++) {
    assert.equal(zap(s), false, `zap ${k} is not the last`);
    assert.equal(s.damage, k);
  }
  assert.equal(zap(s), true, 'the last zap destroys');
  assert.equal(s.damage, ZAPS_TO_DESTROY);
  assert.equal(damageBar(3), 'Damage ■■■□□□ 3/6');
  assert.equal(damageBar(0), 'Damage □□□□□□ 0/6');
  // A crash is not damage, and the restart (a new flight state) clears it.
  const crashed = run(createFlight({ pos: [0, 2, 0], heading: 0, pitch: -30 }), { pitch: 0, roll: 0 }, 1);
  assert.equal(crashed.crashed, true);
  assert.equal(crashed.damage, 0);
  assert.equal(createFlight({ pos: [0, 300, 0], heading: 0 }).damage, 0);
});

test('damage: handling gets worse with each zap, and an undamaged restart flies clean', () => {
  assert.ok(wounds(5).throttleCap < wounds(1).throttleCap && wounds(1).throttleCap < 1);
  assert.equal(wounds(0).rollPull, 0);
  const fly = (s, seconds) => {
    for (let t = 0; t < seconds; t += 1 / 60) {
      step(s, { pitch: 0, roll: 0, throttle: 1 }, 1 / 60, flat);
      applyWounds(s, 1 / 60, t);
    }
    return s;
  };
  // Aeroplane: full throttle is capped and it rolls off to the left unless held.
  const hurt = createFlight({ pos: [0, 800, 0], heading: 0 });
  hurt.damage = 4;
  fly(hurt, 4);
  assert.ok(Math.abs(hurt.throttle - wounds(4).throttleCap) < 1e-9, `throttle ${hurt.throttle}`);
  assert.ok(attitude(hurt).bank < -0.3, `rolled left: ${attitude(hurt).bank}`);
  const clean = fly(createFlight({ pos: [0, 800, 0], heading: 0 }), 4);
  assert.equal(clean.throttle, 1);
  assert.ok(Math.abs(attitude(clean).bank) < 1e-6, 'no pull without damage');
  // Cobra: it drifts sideways and shakes; dragon: it sags compared with an unhurt one.
  const heli = heliAt(0, 300);
  heli.damage = 5;
  const x0 = heli.pos.x;
  for (let t = 0; t < 3; t += 1 / 60) { step(heli, { pitch: 0, roll: 0 }, 1 / 60, flat); applyWounds(heli, 1 / 60, t); }
  assert.ok(Math.abs(heli.pos.x - x0) > 2, `Cobra drifted ${heli.pos.x - x0} m`);
  assert.equal(heli.crashed, false);
  const sagging = dragonAt(0), fine = dragonAt(0);
  sagging.damage = 3;
  for (let t = 0; t < 3; t += 1 / 60) {
    for (const d of [sagging, fine]) { step(d, { pitch: 0, roll: 0 }, 1 / 60, flat); applyWounds(d, 1 / 60, t); }
  }
  assert.ok(fine.pos.y - sagging.pos.y > 2, `sagged ${fine.pos.y - sagging.pos.y} m`);
  assert.ok(wounds(3).flapRate < 1, 'slower wingbeat');
});

test('break-up: the model is cut into pieces that keep every triangle', () => {
  assert.equal(pieceKey(3, 0, 0, PLANE_CUTS), 'left');
  assert.equal(pieceKey(-3, 0, 0, PLANE_CUTS), 'right');
  assert.equal(pieceKey(0, 0, 3, PLANE_CUTS), 'nose');
  assert.equal(pieceKey(0, 0, -3.5, PLANE_CUTS), 'tail');
  assert.equal(pieceKey(0, 0.8, 0, PLANE_CUTS), 'top');
  assert.equal(pieceKey(0, 0, 0, PLANE_CUTS), 'middle');
  const geo = new THREE.BoxGeometry(9, 1, 1, 9, 1, 1).toNonIndexed();
  const parts = splitByKey(geo, (x) => (x > 0 ? 'a' : 'b'));
  assert.equal(parts.get('a').attributes.position.count + parts.get('b').attributes.position.count, geo.attributes.position.count);
  assert.deepEqual(Object.keys(parts.get('a').attributes).sort(), Object.keys(geo.attributes).sort());
  assert.throws(() => splitByKey(new THREE.BoxGeometry(), () => 'a'), /non-indexed/);

  const model = fakeAircraft();
  const pieces = buildPieces(model, PLANE_CUTS);
  assert.ok(pieces.length >= 4, `${pieces.length} pieces`);
  let tris = 0;
  for (const p of pieces) p.group.traverse((o) => { if (o.isMesh) tris += o.geometry.attributes.position.count / 3; });
  const expected = [model.children[0], model.children[1], model.children[2]]
    .reduce((n, m) => n + m.geometry.index.count / 3, 0);
  assert.equal(tris, expected, 'every triangle but the blur disc lands in a piece');
  // A group listed as whole stays in one piece.
  const withRotor = fakeAircraft();
  const rotor = new THREE.Group();
  rotor.name = 'Rotor';
  rotor.add(new THREE.Mesh(new THREE.BoxGeometry(12, 0.1, 0.4), new THREE.MeshStandardMaterial()));
  withRotor.add(rotor);
  const kept = buildPieces(withRotor, PLANE_CUTS, [rotor]);
  assert.equal(kept.length, pieces.length + 1, 'the rotor is a piece of its own');
});

test('break-up: pieces fly, tumble and come to rest on the ground', () => {
  const [p] = buildPieces(fakeAircraft(), PLANE_CUTS);
  p.pos.set(0, 200, 0);
  p.vel.set(60, 0, 0);
  p.spin.set(0, 0, 4);
  const q0 = p.quat.clone();
  let t = 0;
  for (; t < 30 && !p.resting; t += 1 / 60) stepPiece(p, 1 / 60, flat);
  assert.ok(p.resting, 'settled');
  assert.ok(t > 5, `fell for ${t} s`);
  assert.ok(p.pos.y >= 0 && p.pos.y < 1, `on the ground at ${p.pos.y}`);
  assert.ok(p.pos.x > 100, `carried on ${p.pos.x} m`);
  assert.ok(p.quat.angleTo(q0) > 0.1, 'tumbled');
});

test('break-up: a piece at rest on a slope lies along it', () => {
  const slope = (x) => 0.5 * x;                       // 26.6 degrees, rising east
  const [p] = buildPieces(fakeAircraft(), PLANE_CUTS);
  p.pos.set(10, 30, 0);
  let t = 0;
  for (; t < 30 && !p.resting; t += 1 / 60) stepPiece(p, 1 / 60, slope);
  assert.ok(p.resting, 'settled');
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(p.quat);
  const normal = new THREE.Vector3(-0.5, 1, 0).normalize();
  assert.ok(up.angleTo(normal) < 0.01, `tilted with the slope, off by ${up.angleTo(normal)} rad`);
  const lift = (p.pos.y - slope(p.pos.x)) * normal.y;  // distance from the slope, along its normal
  assert.ok(Math.abs(lift - Math.min(0.3 * p.radius, 0.5)) < 1e-6, `lift ${lift}`);
});

test('parachute: it opens, comes down from START height, lands and the game restarts', () => {
  const s = createFlight({ pos: [0, 330, 0], heading: 0 });
  const c = createChute(s);
  assert.ok(c.vel.y > 0, 'ejects upwards');
  let t = 0;
  for (; t < 40 && !c.landed; t += 1 / 60) stepChute(c, 1 / 60, flat);
  assert.ok(c.landed, 'landed');
  assert.ok(t > 6 && t < 25, `came down in ${t.toFixed(1)} s`);
  assert.equal(c.open, 1);
  assert.equal(c.pos.y, 0);

  // The whole break-up: pieces out, pilot down, then the restart signal after the pause.
  const dmg = new Damage(new THREE.Group(), damageAudio, rocketsFor(), { plane: { root: fakeAircraft() } });
  const plane = createFlight({ pos: [0, 330, 0], heading: 0 });
  plane.damage = ZAPS_TO_DESTROY;
  dmg.start('plane', plane);
  assert.equal(plane.crashed, true, 'the flight model stops');
  assert.ok(dmg.active);
  assert.ok(dmg.pieces.plane.every((p) => p.group.visible), 'pieces shown');
  assert.ok(dmg.rockets.cloud.ps.some((p) => p.kind === 'fire'), 'fireball');
  let restartAt = -1;
  for (let k = 1; k <= 40 * 60 && restartAt < 0; k++) if (dmg.update(1 / 60, plane, flat)) restartAt = k / 60;
  assert.ok(restartAt > 0 && restartAt < WRECK_CAP, `restart at ${restartAt} s`);
  assert.ok(dmg.chute.landed && restartAt - dmg.chute.landedAt >= LANDED_PAUSE - 0.02, 'after the pilot lands');
  assert.ok(dmg.pieces.plane.every((p) => p.pos.y < 2), 'wreckage on the ground');
  dmg.clear();
  assert.equal(dmg.active, false);
  assert.ok(dmg.pieces.plane.every((p) => !p.group.visible) && !dmg.chuteModel.root.visible, 'all hidden again');
});

test('dragon: falls to earth yelping, bumps, lies there, and the game restarts', () => {
  const s = dragonAt(30);
  s.pos.y = 330;
  const f = createFall(s);
  let t = 0;
  for (; t < 30 && !f.landed; t += 1 / 60) stepFall(s, f, 1 / 60, flat);
  assert.ok(f.landed && f.bumped, 'bumped then landed');
  assert.ok(t > 5 && t < 20, `fell for ${t.toFixed(1)} s`);
  assert.ok(Math.abs(s.pos.y - 1.5) < 1e-9, `lying on the ground at ${s.pos.y}`);
  assert.ok(Math.hypot(s.pos.x, s.pos.z) < 60, 'spiralled down, not flown off');

  damageAudio.yelps = 0;
  const dmg = new Damage(new THREE.Group(), damageAudio, rocketsFor(), {});
  const d = dragonAt(30);
  d.pos.y = 330;
  dmg.start('dragon', d);
  assert.ok(dmg.falling && d.crashed);
  let restartAt = -1;
  for (let k = 1; k <= 40 * 60 && restartAt < 0; k++) if (dmg.update(1 / 60, d, flat)) restartAt = k / 60;
  assert.ok(restartAt > 0 && restartAt < WRECK_CAP, `restart at ${restartAt} s`);
  assert.ok(damageAudio.yelps > 5, `${damageAudio.yelps} yelps`);
  assert.ok(dmg.starModel.root.visible, 'stars over the landed dragon');
  const head = new THREE.Vector3(3, 1, 4);
  dmg.update(1 / 60, d, flat, head);
  assert.ok(dmg.starModel.stars.every((st) => {
    const r = Math.hypot(st.position.x, st.position.z);
    return Math.abs(r - 1.6) < 1e-6;
  }), 'stars on their ring');
  assert.ok(dmg.starModel.root.position.distanceTo(head) < 1.5, 'round the head');
  dmg.clear();
  assert.equal(dmg.starModel.root.visible, false, 'stars hidden on restart');
});

test('wreck: slow motion, then back to full speed', () => {
  assert.equal(slowMo(0), SLOWMO);
  assert.equal(slowMo(SLOWMO_HOLD - 0.01), SLOWMO);
  const mid = slowMo(SLOWMO_HOLD + SLOWMO_RAMP / 2);
  assert.ok(mid > SLOWMO && mid < 1, `easing up, ${mid}`);
  assert.equal(slowMo(SLOWMO_HOLD + SLOWMO_RAMP), 1);
  assert.equal(slowMo(10), 1);
  const dmg = new Damage(new THREE.Group(), damageAudio, rocketsFor(), {});
  assert.equal(dmg.timeScale, 1, 'full speed when nothing is wrecked');
  const d = dragonAt(30);
  dmg.start('dragon', d);
  assert.equal(dmg.timeScale, SLOWMO, 'slow as it goes');
});

test('wreck: chase shot, then a cut to a spectator beside and below, who moves to keep up', () => {
  const away = new THREE.Vector3(1, 0, 0);
  const spot = spectatorSpot(new THREE.Vector3(0, 200, 0), away, flat, new THREE.Vector3());
  assert.deepEqual(spot.toArray(), [SPECTATOR_DIST, 200 - SPECTATOR_BELOW, 0]);
  spectatorSpot(new THREE.Vector3(0, 10, 0), away, flat, spot);
  assert.equal(spot.y, 2, 'never under the ground');

  const dmg = new Damage(new THREE.Group(), damageAudio, rocketsFor(), { plane: { root: fakeAircraft() } });
  const plane = createFlight({ pos: [0, 600, 0], heading: 0 });
  dmg.start('plane', plane);
  const step = () => dmg.update(1 / 60, plane, flat);
  step();
  assert.ok(dmg.camPos.distanceTo(dmg.watch.clone().add(dmg.camOffset)) < 1e-9, 'chase shot first');
  while (dmg.age < CUT_AT + 0.02) step();
  assert.ok(dmg.cut, 'cut to the spectator');
  const first = dmg.camPos.clone();
  step();
  assert.ok(dmg.camPos.equals(first), 'the spectator stands still');
  let moved = false;
  while (!dmg.chute.landed) {
    step();
    if (!dmg.camPos.equals(first)) moved = true;
    assert.ok(dmg.camPos.distanceTo(dmg.watch) <= RECUT, 'keeps up');
  }
  assert.ok(moved, 'moved (a new cut) as the pilot came down 600 m');
  const feet = dmg.chute.pos;
  assert.ok(Math.abs(Math.hypot(dmg.camPos.x - feet.x, dmg.camPos.z - feet.z) - SPECTATOR_NEAR) < 1e-6, 'close up once down');
  assert.equal(dmg.camPos.y, 2, 'standing on the ground');
});

test('wreck: the pilot faces the camera and waves', () => {
  for (const t of [0, 0.2, 0.4, 0.6]) {
    const a = waveAngle(t);
    assert.ok(a < -0.4 && a > -1.5, `arm out at ${a} rad`);
  }
  assert.ok(Math.abs(waveAngle(0.1) - waveAngle(0.4)) > 0.3, 'it swings');
  const dmg = new Damage(new THREE.Group(), damageAudio, rocketsFor(), { plane: { root: fakeAircraft() } });
  const plane = createFlight({ pos: [0, 100, 0], heading: 0 });
  dmg.start('plane', plane);
  while (!dmg.chute.landed) dmg.update(1 / 60, plane, flat);
  dmg.update(0.3, plane, flat);
  const { root, arm } = dmg.chuteModel;
  const facing = new THREE.Vector3(0, 0, 1).applyEuler(new THREE.Euler(0, root.rotation.y, 0));
  const toCam = dmg.camPos.clone().sub(root.position).setY(0).normalize();
  assert.ok(facing.angleTo(toCam) < 1e-6, 'faces the camera');
  assert.ok(arm.rotation.z < -0.4, 'waving on the ground');
});

import {
  Airship, nearestFree, inReach, edgePoint, HP, HIT_GAP as SHIP_HIT_GAP, BLAST_DAMAGE, RESPAWN as SHIP_RESPAWN,
  REACH_XZ, REACH_Y, REEL_TIME, ARRIVE_DIST, SPEED as SHIP_SPEED,
} from '../src/airship.js';
import {
  Missiles, fireStep, steer, MISSILE_SPEED, MISSILE_TURN, MISSILE_LIFE, MISSILE_DAMAGE, FIRE_RANGE, FIRE_GAP,
  FIRST_SHOT, MAX_MISSILES, HIT_RADIUS,
} from '../src/missile.js';

const shipAudio = { ...quietAudio, setPutter() {}, raspberry() {}, whoosh() {}, hiss() {} };
const noSmoke = { add() {} };
// An airship over a Combat with balloons at `balloons`, placed at `at`, the player far off.
function shipAt(at, balloons, player = [5000, 300, 5000]) {
  const combat = combatWith(balloons);
  const missiles = new Missiles(new THREE.Group(), combat, shipAudio, noSmoke);
  const a = new Airship(new THREE.Group(), combat, shipAudio, missiles, { segments: [10, 6] });
  const s = createFlight({ pos: player, heading: 0 });
  a.update(0, 0, s, flat);
  a.pos.set(...at);
  return { a, combat, missiles, s };
}
// Run the airship and the balloons together.
function runShip({ a, combat, s }, from, seconds) {
  let t = from;
  for (; t < from + seconds; t += 1 / 60) {
    a.update(1 / 60, t, s, flat);
    combat.update(1 / 60, t, false, flat);
  }
  return t;
}

test('airship: first appears far off, and goes for the nearest free balloon', () => {
  const { a, combat } = shipAt([0, 400, 0], [[100, 300, 0], [-60, 300, 0], [0, 300, 500]]);
  const [b0, b1] = combat.balloons;
  assert.equal(nearestFree(combat.balloons, a.pos), b1);
  b1.captured = true;
  assert.equal(nearestFree(combat.balloons, a.pos), b0, 'skips a captured one');
  b0.alive = false;
  assert.equal(nearestFree(combat.balloons, a.pos), combat.balloons[2], 'and a popped one');
  combat.balloons[2].alive = false;
  assert.equal(nearestFree(combat.balloons, a.pos), null);

  const fresh = new Airship(new THREE.Group(), combatWith([]), shipAudio, { count: 0 }, {});
  fresh.update(0, 0, createFlight({ pos: [0, 300, 0], heading: 0 }), flat);
  assert.ok(Math.abs(Math.hypot(fresh.pos.x, fresh.pos.z) - ARRIVE_DIST) < 1e-6, 'arrives from 2.5 km out');
});

test('airship: captures only within reach of the hook, then reels the balloon up', () => {
  const below = new Vector3(0, 300, 0);
  assert.ok(inReach(new Vector3(0, 330, 0), below));
  assert.ok(!inReach(new Vector3(REACH_XZ + 1, 330, 0), below), 'too far to the side');
  assert.ok(!inReach(new Vector3(0, 300 + REACH_Y + 1, 0), below), 'line too short');
  assert.ok(!inReach(new Vector3(0, 290, 0), below), 'not upwards');

  const far = shipAt([2000, 345, 0], [[0, 300, 0]]);
  runShip(far, 0, 10);
  assert.equal(far.combat.balloons[0].captured, false, 'not from 2 km away');
  assert.ok(Math.abs(far.a.pos.x - (2000 - 10 * SHIP_SPEED)) < 2, `cruises at ${SHIP_SPEED} m/s: ${far.a.pos.x}`);

  const over = shipAt([0, 345, 0], [[0, 300, 0]]);
  const b = over.combat.balloons[0];
  let t = 0;
  while (!b.captured && t < 10) t = runShip(over, t, 0.1);
  assert.ok(b.captured && t > 1 && t < 6, `hooked after ${t.toFixed(1)} s`);
  assert.equal(over.a.state, 'reel');
  assert.equal(over.combat.remaining, 0, 'a captured balloon is not Left');
  t = runShip(over, t, REEL_TIME + 0.2);
  assert.equal(over.a.cargo.length, 1);
  assert.ok(b.root.position.y < over.a.pos.y - 40, 'hangs well under the gondola');
});

test('airship: captured balloons follow it and cannot be popped or blasted', () => {
  const ship = shipAt([0, 345, 0], [[0, 300, 0]]);
  const b = ship.combat.balloons[0];
  let t = runShip(ship, 0, 10);
  assert.equal(ship.a.cargo.length, 1);
  ship.a.pos.x += 500;
  t = runShip(ship, t, 0.1);
  const p = b.root.position.clone();
  assert.ok(Math.abs(p.x - ship.a.pos.x) < 5, `followed: ${p.x} vs ${ship.a.pos.x}`);
  assert.equal(ship.combat.strike(p.clone().add(new Vector3(-30, 0, 0)), p.clone().add(new Vector3(30, 0, 0)), 0, t), false, 'bullets pass through');
  assert.equal(ship.combat.blast(p, BLAST_RADIUS, t), 0, 'blasts miss it');
  assert.equal(b.alive, true);
});

test('airship: enough hits deflate it, it lets go, and every balloon drifts home', () => {
  const ship = shipAt([0, 345, 0], [[0, 300, 0], [30, 300, 0]]);
  let t = runShip(ship, 0, 25);
  assert.equal(ship.a.cargo.length, 2, 'has both');
  ship.a.pos.x += 400;
  t = runShip(ship, t, 0.1);
  ship.a.struck(t, 'shot');
  ship.a.struck(t + SHIP_HIT_GAP / 2, 'shot');
  assert.equal(ship.a.hp, HP - 1, 'a flame stream counts once per gap');
  for (let k = 1; k < HP - 1; k++) ship.a.struck(t + k * 2 * SHIP_HIT_GAP, 'shot');
  assert.equal(ship.a.alive, true);
  assert.equal(ship.a.deflations, 0);
  ship.a.struck(t + HP * 2 * SHIP_HIT_GAP, 'shot');
  assert.equal(ship.a.alive, false);
  assert.equal(ship.a.deflations, 1, 'counts towards YOU');
  assert.equal(ship.a.state, 'deflate');
  assert.equal(ship.a.touches(ship.a.root.position, ship.a.root.position, 50), false, 'nothing to hit now');
  ship.a.struck(t + HP, 'blast');
  assert.equal(ship.a.deflations, 1, 'only once');
  for (const b of ship.combat.balloons) assert.equal(b.captured, false);
  assert.equal(ship.combat.remaining, 2);
  t = runShip(ship, t + HP, 60);
  for (const b of ship.combat.balloons) {
    assert.ok(b.root.position.distanceTo(b.home) < 2, `${b.name} home: ${b.root.position.distanceTo(b.home)}`);
    assert.equal(b.returning, false);
  }
});

test('airship: a rocket blast takes BLAST_DAMAGE, through Combat targets', () => {
  const { a, combat } = shipAt([0, 400, 0], []);
  combat.targets.push(a);
  a.update(0, 0, createFlight({ pos: [5000, 300, 5000], heading: 0 }), flat);
  combat.blast(a.root.position.clone().add(new Vector3(0, 15, 0)), BLAST_RADIUS, 1);
  assert.equal(a.hp, HP - BLAST_DAMAGE);
  combat.blast(a.root.position.clone().add(new Vector3(0, 15, 0)), BLAST_RADIUS, 1);
  assert.equal(a.hp, HP - 2 * BLAST_DAMAGE, 'blasts are not held back by the hit gap');
  combat.blast(a.root.position.clone().add(new Vector3(0, 60, 0)), BLAST_RADIUS, 2);
  assert.equal(a.hp, HP - 2 * BLAST_DAMAGE, 'out of reach');
  assert.equal(combat.strike(new Vector3(-100, 400, 0), new Vector3(100, 400, 0), 0, 3), true, 'a bullet');
  assert.equal(a.hp, HP - 2 * BLAST_DAMAGE - 1);
});

test('airship: comes back at the map edge RESPAWN seconds after deflating', () => {
  for (const r of [0, 0.3, 0.6, 0.99]) {
    const p = edgePoint(8000, () => r);
    assert.ok(Math.abs(Math.max(Math.abs(p.x), Math.abs(p.z)) - 4000) < 1e-6, `edge ${p.x} ${p.z}`);
  }
  const ship = shipAt([0, 400, 0], []);
  ship.a.struck(1, 'blast');
  for (let k = 0; k < 5; k++) ship.a.struck(1, 'blast');
  assert.equal(ship.a.alive, false);
  let t = runShip(ship, 1, SHIP_RESPAWN - 0.1);
  assert.equal(ship.a.alive, false, 'still gone');
  assert.equal(ship.a.root.visible, false, 'deflated away');
  ship.a.update(1 / 60, 1 + SHIP_RESPAWN, ship.s, flat);
  assert.equal(ship.a.alive, true);
  assert.equal(ship.a.hp, HP);
  assert.ok(Math.abs(Math.max(Math.abs(ship.a.pos.x), Math.abs(ship.a.pos.z)) - 4000) < SHIP_SPEED, 'at the map edge');
  assert.equal(ship.a.deflations, 1);
});

test('missiles: fired only in range, on the cooldown, at most two at once', () => {
  const f = { cooldown: FIRST_SHOT };
  for (let t = 0; t < 30; t += 1 / 60) assert.equal(fireStep(f, FIRE_RANGE + 10, 0, true, 1 / 60), false, 'out of range');
  assert.equal(fireStep(f, 500, 0, false, 1 / 60), false, 'not while out of action');
  assert.equal(fireStep(f, 500, 0, true, 1 / 60, () => 0), true);
  assert.equal(f.cooldown, FIRE_GAP[0]);
  let t = 0;
  while (!fireStep(f, 500, 1, true, 1 / 60) && t < 60) t += 1 / 60;
  assert.ok(Math.abs(t - FIRE_GAP[0]) < 0.05, `next shot after ${t} s`);
  for (let k = 0; k < 40 * 60; k++) assert.equal(fireStep(f, 500, MAX_MISSILES, true, 1 / 60), false, 'two already up');

  // The airship itself: nothing for a far player, a missile from the gondola for a near one.
  const ship = shipAt([0, 400, 0], [], [0, 400, 3000]);
  runShip(ship, 0, FIRST_SHOT + 1);
  assert.equal(ship.missiles.count, 0);
  ship.s.pos.set(0, 400, 600);
  runShip(ship, 10, FIRST_SHOT + 0.5);
  assert.equal(ship.missiles.count, 1);
  assert.ok(ship.missiles.list[0].pos.y < 400, 'from under the envelope');
});

// A missile at the origin heading +z, chasing a target that moves with `move(target, t)`.
// Returns the closest it got.
function chase(target, move, seconds = MISSILE_LIFE) {
  const pos = new Vector3(), dir = new Vector3(0, 0, 1);
  let closest = Infinity;
  for (let t = 0; t < seconds; t += 1 / 60) {
    move(target, t);
    steer(pos, dir, target, 1 / 60);
    closest = Math.min(closest, pos.distanceTo(target));
  }
  return closest;
}

test('missiles: slow, and turn only so fast, so they can be outrun and dodged', () => {
  const pos = new Vector3(), dir = new Vector3(0, 0, 1);
  steer(pos, dir, new Vector3(100, 0, 0), 0.5);
  assert.ok(Math.abs(pos.length() - MISSILE_SPEED * 0.5) < 1e-9, 'speed');
  assert.ok(Math.abs(dir.angleTo(new Vector3(0, 0, 1)) - MISSILE_TURN * 0.5) < 1e-6, 'turn rate');
  assert.ok(MISSILE_SPEED < DRAGON_MAX_SPEED && MISSILE_SPEED < HELI_MAX_SPEED);

  const away = chase(new Vector3(0, 0, 300), (p) => { p.z += 85 / 60; });
  assert.ok(away > 290, `flying straight away at aeroplane speed: closest ${away}`);
  // A dragon at full tilt coming straight at it that breaks hard to the side about 150 m off.
  const dodge = chase(new Vector3(0, 0, 500), (p, t) => {
    if (t < 4.5) p.z -= DRAGON_MAX_SPEED / 60;
    else p.x += DRAGON_MAX_SPEED / 60;
  });
  assert.ok(dodge > HIT_RADIUS, `a hard turn is missed: closest ${dodge.toFixed(1)}`);
  const sitting = chase(new Vector3(0, 0, 400), () => {});
  assert.ok(sitting < HIT_RADIUS, 'but it gets a sitting target');
});

test('missiles: fizzle after their lifetime; a hit does damage and can destroy; they can be shot down', () => {
  const combat = combatWith([]);
  const m = new Missiles(new THREE.Group(), combat, shipAudio, noSmoke);
  const far = createFlight({ pos: [0, 300, 5000], heading: 0 });
  m.launch(new Vector3(0, 300, 0), new Vector3(0, 0, 1));
  assert.equal(combat.targets.length, 1, 'a target for the guns');
  let t = 0;
  for (; t < MISSILE_LIFE - 0.1; t += 1 / 60) assert.equal(m.update(1 / 60, far, flat), 0);
  assert.equal(m.count, 1);
  for (; t < MISSILE_LIFE + 0.1; t += 1 / 60) m.update(1 / 60, far, flat);
  assert.equal(m.count, 0, 'fizzled');
  assert.equal(combat.targets.length, 0);

  const s = createFlight({ pos: [0, 300, 200], heading: 0 });
  s.speed = 0;
  m.launch(new Vector3(0, 300, 0), new Vector3(0, 0, 1));
  let hits = 0;
  for (t = 0; t < 10 && !hits; t += 1 / 60) hits = m.update(1 / 60, s, flat);
  assert.equal(hits, 1);
  assert.equal(m.count, 0);
  assert.equal(zap(s, MISSILE_DAMAGE), false);
  assert.equal(s.damage, MISSILE_DAMAGE);
  zap(s, MISSILE_DAMAGE);
  assert.equal(zap(s, MISSILE_DAMAGE), true, `${ZAPS_TO_DESTROY / MISSILE_DAMAGE} hits destroy`);

  const shot = m.launch(new Vector3(0, 300, 0), new Vector3(0, 0, 1));
  m.update(1 / 60, far, flat);
  const p = shot.pos.clone();
  assert.equal(combat.strike(p.clone().add(new Vector3(-20, 0, 0)), p.clone().add(new Vector3(20, 0, 0)), 0, 1), true);
  m.update(1 / 60, far, flat);
  assert.equal(m.count, 0, 'shot down');
  assert.equal(combat.targets.length, 0);
});
