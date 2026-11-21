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
