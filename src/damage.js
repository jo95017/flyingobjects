// Lightning damage from Grumbles. Each zap that lands adds one to the flight state's
// `damage` and leaves lasting harm: a smoke trail that thickens with every zap and worse
// handling (a lower throttle ceiling for everyone; a roll pull on the aeroplane, a wobble
// and sideways drift on the Cobra, a sag and slower wingbeat on the dragon).
// ZAPS_TO_DESTROY zaps finish it: the aeroplane or the Cobra breaks up into pieces of its
// own model that fly apart, tumble and bounce to rest, with a fireball, while the pilot
// drifts down under a parachute, waving. The dragon does not break: it spirals down to
// earth yelping, lands with a bump and lies there under circling cartoon stars. Either
// way it starts in slow motion, the camera cuts from the chase shot to a spectator and
// then to a close-up on the ground, and the game then restarts.
// Model space: x left, y up, z forward. Three.js world: x east, y up, z south.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { G, forward, right, poseQuat } from './flight.js';
import { carrierVelocity } from './combat.js';

export const ZAPS_TO_DESTROY = 6;

// Handling at full damage (they scale with damage / ZAPS_TO_DESTROY).
const THROTTLE_LOSS = 0.45;        // the throttle ceiling drops by this much
const ROLL_PULL = 0.15;            // rad/s, aeroplane: rolls left unless held
const WOBBLE = 0.5;                // rad/s of shaky roll, Cobra
const SIDE_DRIFT = 3;              // m/s/s sideways, Cobra
const SAG = 2.5;                   // m/s of sink, dragon
const FLAP_LOSS = 0.4;             // fraction of the dragon's wingbeat lost
const SMOKE_PER_ZAP = 12;          // smoke puffs per second, per zap
const SMOKE_FULL_SPEED = 40;       // m/s; slower than this, fewer puffs (down to 30 %)

// Break-up pieces.
const CARRY = 0.7;                 // fraction of the aircraft's velocity each piece keeps
const BURST_SPEED = 12;            // m/s outwards from the middle
const SPIN_MAX = 5;                // rad/s
const PIECE_DRAG = 0.1;            // 1/s
const BOUNCE = 0.3;                // fraction of the downward speed a bounce returns
const SETTLE_SPEED = 3;            // m/s, slower landings stop dead

// Parachute.
const CHUTE_OPEN = 1.2;            // s for the canopy to unfurl
const CHUTE_SINK = 5;              // m/s near the ground
const CHUTE_MAX_SINK = 30;         // m/s high up: game speed, so it never takes long
const CHUTE_HURRY = 3;             // s: it sinks at least height / CHUTE_HURRY
const CHUTE_DRAG = 1.5;            // 1/s, how quickly the open canopy reaches its sink rate
const WIND = 2;                    // m/s of drift east
const EJECT_SPEED = 12;            // m/s upwards, on top of half the aircraft's velocity

// The dragon's fall.
const FALL_G = 0.7 * G;            // flailing wings slow it a little
const FALL_TERMINAL = 40;          // m/s
const SPIRAL = 1.6;                // rad/s round the spiral
const SPIRAL_SPEED = 15;           // m/s across the ground once it has settled into the spiral
const FALL_PITCH = -35;            // degrees, nose down
const FALL_BANK = 55;              // degrees, plus a flailing wobble
const BUMP_SPEED = 4;              // m/s up off the ground at the first touch
const DRAGON_FLOOR = 1.5;          // m from the model origin to its belly, as in flight.js
export const FLAIL_HZ = 3;         // wingbeats per second while falling
const YELP_EVERY = 0.7;            // s between yelps, give or take a fifth

export const LANDED_PAUSE = 2.5;   // s on the ground before the restart
export const WRECK_CAP = 30;       // s: restart by then whatever happens

// Watching the wreck. Game seconds, so the slow motion stretches them.
export const SLOWMO = 0.25;        // game speed at the moment it goes
export const SLOWMO_HOLD = 0.4;    // s at that speed
export const SLOWMO_RAMP = 0.6;    // s back up to full speed
export const CUT_AT = 1.5;         // s on the chase shot before the cut to a spectator
export const SPECTATOR_DIST = 45;  // m to the side of what he watches
export const SPECTATOR_BELOW = 25; // m below it, but never under the ground
export const RECUT = 120;          // m: further than this and he moves (a new cut)
export const SPECTATOR_NEAR = 18;  // m: once it is down he walks up close, on the ground
const WAVE_HZ = 1.4;               // the pilot's wave, side to side
const STARS = 5;
const STAR_RING = 1.6;             // m, radius of the ring of stars round the dragon's head
const STAR_LIFT = 1.2;             // m above the head
const STAR_SPIN = 2.5;             // rad/s round the ring

// How the aeroplane and the Cobra come apart (model-space metres).
export const PLANE_CUTS = { span: 1.3, nose: 1.8, tail: -2.6, top: 0.35 };
export const COBRA_CUTS = { span: 0.8, nose: 1.2, tail: -4.5, top: 0.7 };

const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpM = new THREE.Matrix4();

// ---- damage and handling

// A zap (or a missile, worth `points`) lands on flight state s. Returns true when that
// one destroys it.
export function zap(s, points = 1) {
  s.damage = Math.min(ZAPS_TO_DESTROY, s.damage + points);
  return s.damage >= ZAPS_TO_DESTROY;
}

// The handling penalties for `damage` zaps.
export function wounds(damage) {
  const f = Math.min(1, Math.max(0, damage / ZAPS_TO_DESTROY));
  return {
    throttleCap: 1 - THROTTLE_LOSS * f,
    rollPull: ROLL_PULL * f,
    wobble: WOBBLE * f,
    drift: SIDE_DRIFT * f,
    sag: SAG * f,
    flapRate: 1 - FLAP_LOSS * f,
  };
}

// Apply the damage penalties to flight state s after its step(); time in seconds drives
// the Cobra's wobble. Does nothing to an undamaged or crashed vehicle.
export function applyWounds(s, dt, time) {
  if (!s.damage || s.crashed) return;
  const w = wounds(s.damage);
  s.throttle = Math.min(s.throttle, w.throttleCap);
  if (s.heli) {
    if (s.landed) return;
    const shake = w.wobble * (Math.sin(2.9 * time) + 0.5 * Math.sin(7.3 * time));
    s.quat.multiply(tmpQ.setFromAxisAngle(Z, shake * dt)).normalize();
    s.vel.addScaledVector(right(s, tmpV), w.drift * dt);
  } else if (s.dragon) {
    s.pos.y -= w.sag * dt;
  } else {
    s.quat.multiply(tmpQ.setFromAxisAngle(Z, -w.rollPull * dt)).normalize();   // roll right is +z
  }
}

// HUD line, e.g. "Damage ■■■□□□ 3/6".
export function damageBar(damage) {
  return `Damage ${'■'.repeat(damage)}${'□'.repeat(ZAPS_TO_DESTROY - damage)} ${damage}/${ZAPS_TO_DESTROY}`;
}

// ---- break-up

// Which piece a triangle centred at (x, y, z) goes with: the parts beyond `span` either
// side, then the nose ahead of `nose`, the tail behind `tail`, and the middle split at
// height `top`.
export function pieceKey(x, y, z, { span, nose, tail, top }) {
  if (x > span) return 'left';
  if (x < -span) return 'right';
  if (z > nose) return 'nose';
  if (z < tail) return 'tail';
  return y > top ? 'top' : 'middle';
}

// Splits a non-indexed geometry triangle by triangle: keyOf(cx, cy, cz) names the group
// for each triangle's centre. Returns Map key -> geometry, keeping every attribute.
export function splitByKey(geo, keyOf) {
  if (geo.index) throw new Error('splitByKey needs a non-indexed geometry');
  const pos = geo.attributes.position;
  const groups = new Map();
  for (let t = 0; t < pos.count / 3; t++) {
    const i = 3 * t;
    const key = keyOf(
      (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3,
      (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3,
      (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const out = new Map();
  for (const [key, tris] of groups) {
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(geo.attributes)) {
      const n = a.itemSize;
      const arr = new Float32Array(tris.length * 3 * n);
      tris.forEach((t, k) => {
        for (let v = 0; v < 3; v++) {
          for (let c = 0; c < n; c++) arr[(3 * k + v) * n + c] = a.getComponent(3 * t + v, c);
        }
      });
      g.setAttribute(name, new THREE.BufferAttribute(arr, n));
    }
    out.set(key, g);
  }
  return out;
}

// Cuts a loaded model into a handful of pieces: triangles are sorted with pieceKey(cuts),
// except that each group in `whole` (a rotor, say) stays in one piece of its own. Blur
// discs are left out. Each piece is a hidden Group in its own frame, centred on its middle;
// `offset` is where that middle sits in the model.
export function buildPieces(root, cuts, whole = []) {
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const byKey = new Map();                 // key -> Map(material -> [geometry])
  const add = (key, material, geo) => {
    if (!byKey.has(key)) byKey.set(key, new Map());
    const mats = byKey.get(key);
    if (!mats.has(material)) mats.set(material, []);
    mats.get(material).push(geo);
  };
  root.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material) || o.material.name.includes('Blur')) return;
    let geo = o.geometry.clone().applyMatrix4(tmpM.multiplyMatrices(toRoot, o.matrixWorld));
    if (geo.index) geo = geo.toNonIndexed();
    const owner = whole.find((w) => w.getObjectById(o.id));
    if (owner) add(owner.name, o.material, geo);
    else for (const [key, g] of splitByKey(geo, (x, y, z) => pieceKey(x, y, z, cuts))) add(key, o.material, g);
  });

  const pieces = [];
  for (const mats of byKey.values()) {
    const group = new THREE.Group();
    for (const [material, geos] of mats) {
      // Same material from different parts can carry different attributes; merge what agrees.
      const merged = geos.length > 1 ? mergeGeometries(geos) : geos[0];
      for (const g of merged ? [merged] : geos) {
        const mesh = new THREE.Mesh(g, material);
        mesh.castShadow = true;
        mesh.renderOrder = material.transparent ? 2 : 0;
        group.add(mesh);
      }
    }
    const box = new THREE.Box3().setFromObject(group);
    const offset = box.getCenter(new THREE.Vector3());
    for (const mesh of group.children) mesh.position.sub(offset);
    group.visible = false;
    pieces.push({
      group, offset, radius: box.getSize(tmpV).length() / 2,
      pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: new THREE.Vector3(),
      quat: new THREE.Quaternion(), resting: false,
    });
  }
  return pieces;
}

// One piece flying free: gravity, a little drag, tumbling, bouncing on the ground until it
// lands slowly enough to stop.
export function stepPiece(p, dt, groundAt) {
  if (p.resting) return p;
  p.vel.multiplyScalar(Math.exp(-PIECE_DRAG * dt));
  p.vel.y -= G * dt;
  p.pos.addScaledVector(p.vel, dt);
  const w = p.spin.length();
  if (w > 0) p.quat.premultiply(tmpQ.setFromAxisAngle(tmpV.copy(p.spin).divideScalar(w), w * dt)).normalize();
  const floor = groundAt(p.pos.x, p.pos.z) + Math.min(0.3 * p.radius, 0.5);
  if (p.pos.y < floor) {
    p.pos.y = floor;
    if (p.vel.y < -SETTLE_SPEED) {
      p.vel.y *= -BOUNCE;
      p.vel.x *= 0.5;
      p.vel.z *= 0.5;
      p.spin.multiplyScalar(0.6);
    } else {
      p.vel.set(0, 0, 0);
      p.spin.set(0, 0, 0);
      p.resting = true;
      settleOnSlope(p, groundAt);
    }
  }
  return p;
}

// A piece coming to rest lies along the ground under it rather than level: it is tilted by
// the slope across its footprint and lifted along the slope's normal, so on a hillside it
// neither floats over the downhill side nor sinks into the uphill side.
// ponytail: one plane per piece; a piece straddling a ridge or gully still clips a little.
function settleOnSlope(p, groundAt) {
  const d = Math.max(p.radius, 0.5);
  const { x, z } = p.pos;
  const normal = tmpV.set(
    groundAt(x - d, z) - groundAt(x + d, z), 2 * d, groundAt(x, z - d) - groundAt(x, z + d),
  ).normalize();
  p.quat.premultiply(tmpQ.setFromUnitVectors(Y, normal)).normalize();
  p.pos.y = groundAt(x, z) + Math.min(0.3 * p.radius, 0.5) / normal.y;
}

// ---- parachute

// The pilot leaves the aircraft (flight state s) at its position.
export function createChute(s) {
  return {
    pos: s.pos.clone(),
    vel: carrierVelocity(s).multiplyScalar(0.5).addScaledVector(Y, EJECT_SPEED),
    age: 0, open: 0, landed: false, landedAt: 0,
  };
}

// The pilot under the canopy: it unfurls over CHUTE_OPEN seconds, then drag brings the
// fall to the sink rate (fast high up, CHUTE_SINK near the ground) with a little wind
// drift. pos is the pilot's feet; landed is set on touching the ground.
export function stepChute(c, dt, groundAt) {
  c.age += dt;
  if (c.landed) return c;
  c.open = Math.min(1, c.age / CHUTE_OPEN);
  const h = c.pos.y - groundAt(c.pos.x, c.pos.z);
  const sink = Math.min(CHUTE_MAX_SINK, Math.max(CHUTE_SINK, h / CHUTE_HURRY));
  c.vel.y -= G * (1 - c.open) * dt;
  c.vel.lerp(tmpV.set(WIND, -sink, 0), 1 - Math.exp(-CHUTE_DRAG * c.open * dt));
  c.pos.addScaledVector(c.vel, dt);
  const ground = groundAt(c.pos.x, c.pos.z);
  if (c.pos.y <= ground) {
    c.pos.y = ground;
    c.vel.set(0, 0, 0);
    c.landed = true;
    c.landedAt = c.age;
  }
  return c;
}

// ---- the dragon's fall

export function createFall(s) {
  return { vel: carrierVelocity(s), age: 0, bumped: false, landed: false, landedAt: 0 };
}

// Spirals flight state s down to the ground: speeding up to FALL_TERMINAL, turning round
// a tight spiral, nose down and rolling about. The first touch bounces it up a little;
// the second leaves it lying on its side.
export function stepFall(s, f, dt, groundAt) {
  f.age += dt;
  if (f.landed) return f;
  f.vel.y = Math.max(-FALL_TERMINAL, f.vel.y - FALL_G * dt);
  const vh = Math.hypot(f.vel.x, f.vel.z);
  if (vh > 1e-3) {
    // Turn the ground track round the spiral and ease its speed towards SPIRAL_SPEED.
    const a = SPIRAL * dt, scale = (vh + (SPIRAL_SPEED - vh) * Math.min(1, dt)) / vh;
    const x = f.vel.x, z = f.vel.z;
    f.vel.x = (x * Math.cos(a) - z * Math.sin(a)) * scale;
    f.vel.z = (x * Math.sin(a) + z * Math.cos(a)) * scale;
  }
  s.pos.addScaledVector(f.vel, dt);
  const heading = Math.atan2(f.vel.x, -f.vel.z) * 180 / Math.PI;
  const floor = groundAt(s.pos.x, s.pos.z) + DRAGON_FLOOR;
  if (s.pos.y > floor) {
    s.quat.copy(poseQuat(heading, FALL_PITCH, FALL_BANK + 20 * Math.sin(6 * f.age)));
  } else {
    s.pos.y = floor;
    if (!f.bumped) {
      f.bumped = true;
      f.vel.set(f.vel.x * 0.4, BUMP_SPEED, f.vel.z * 0.4);
    } else {
      f.landed = true;
      f.landedAt = f.age;
      f.vel.set(0, 0, 0);
      s.quat.copy(poseQuat(heading, 0, 70));       // flat out on its side
    }
  }
  s.speed = f.vel.length();
  s.vy = f.vel.y;
  return f;
}

// ---- watching it

// Game speed `age` game seconds into a wreck: SLOWMO, held, then eased back up to 1.
export function slowMo(age) {
  if (age < SLOWMO_HOLD) return SLOWMO;
  const t = Math.min(1, (age - SLOWMO_HOLD) / SLOWMO_RAMP);
  return SLOWMO + (1 - SLOWMO) * t * t * (3 - 2 * t);
}

// Where a spectator stands to watch `subject`: `dist` along `away` (horizontal, unit) and
// `below` lower, but 2 m above the ground at least.
export function spectatorSpot(subject, away, groundAt, out, dist = SPECTATOR_DIST, below = SPECTATOR_BELOW) {
  out.copy(subject).addScaledVector(away, dist);
  out.y = Math.max(groundAt(out.x, out.z) + 2, subject.y - below);
  return out;
}

// ---- cartoon stars that circle the landed dragon's head

function buildStars() {
  const shape = new THREE.Shape();
  for (let k = 0; k < 10; k++) {
    const r = k % 2 ? 0.2 : 0.5, a = k * Math.PI / 5;
    if (k === 0) shape.moveTo(0, r);
    else shape.lineTo(r * Math.sin(a), r * Math.cos(a));
  }
  const geo = new THREE.ShapeGeometry(shape);
  const mat = new THREE.MeshBasicMaterial({ color: 0xffd83a, side: THREE.DoubleSide });
  const root = new THREE.Group();
  const stars = [];
  for (let k = 0; k < STARS; k++) {
    const star = new THREE.Mesh(geo, mat);
    root.add(star);
    stars.push(star);
  }
  root.visible = false;
  return { root, stars };
}

// ---- parachute model: a two-tone canopy, its lines and a little pilot, feet at the origin

const CANOPY_HEIGHT = 6;           // m from the feet to the canopy's rim
const CANOPY_RADIUS = 3.4;
const GORES = 8;

function buildChute() {
  const root = new THREE.Group();
  const canopy = new THREE.Group();
  canopy.position.y = CANOPY_HEIGHT;
  const gores = [[], []];
  for (let k = 0; k < GORES; k++) {
    gores[k % 2].push(new THREE.SphereGeometry(CANOPY_RADIUS, 4, 5, k * 2 * Math.PI / GORES, 2 * Math.PI / GORES, 0, 0.42 * Math.PI)
      .scale(1, 0.55, 1));
  }
  for (const [geos, colour] of [[gores[0], 0xf25c2a], [gores[1], 0xf4f1e8]]) {
    canopy.add(new THREE.Mesh(mergeGeometries(geos), new THREE.MeshStandardMaterial({ color: colour, roughness: 0.8, side: THREE.DoubleSide })));
  }
  // Lines from the rim down to the harness.
  const rimY = CANOPY_RADIUS * 0.55 * Math.cos(0.42 * Math.PI), rimR = CANOPY_RADIUS * Math.sin(0.42 * Math.PI);
  const lines = [];
  for (let k = 0; k < GORES; k++) {
    const a = k * 2 * Math.PI / GORES;
    lines.push(Math.cos(a) * rimR, rimY, Math.sin(a) * rimR, 0, 1.3 - CANOPY_HEIGHT, 0);
  }
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
  canopy.add(new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: 0x333333 })));
  root.add(canopy);

  // Pilot: flight suit (body, legs, left arm up to its riser), a right arm on its own
  // shoulder pivot so he can wave, and a white helmet. He faces +z.
  const suitMat = new THREE.MeshStandardMaterial({ color: 0x55613a, roughness: 0.9 });
  const suit = [
    new THREE.CylinderGeometry(0.2, 0.22, 0.75, 8).translate(0, 1.05, 0),
    new THREE.CylinderGeometry(0.07, 0.07, 0.75, 6).translate(0, 0.37, 0).translate(0.11, 0, 0),
    new THREE.CylinderGeometry(0.07, 0.07, 0.75, 6).translate(0, 0.37, 0).translate(-0.11, 0, 0),
    new THREE.CylinderGeometry(0.05, 0.05, 0.6, 6).translate(-0.22, 1.55, 0),
  ];
  const pilot = new THREE.Group();
  pilot.add(new THREE.Mesh(mergeGeometries(suit), suitMat));
  pilot.add(new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8).translate(0, 1.6, 0), new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.4 })));
  const arm = new THREE.Group();
  arm.position.set(0.2, 1.3, 0);
  arm.add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.6, 6).translate(0, 0.3, 0), suitMat));
  pilot.add(arm);
  root.add(pilot);
  root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  root.visible = false;
  return { root, canopy, arm };
}

// The right arm's tilt out from straight up (rad, negative is outwards) `t` seconds into
// a wave: it swings between about 30 and 80 degrees.
export function waveAngle(t) {
  return -(0.95 + 0.45 * Math.sin(2 * Math.PI * WAVE_HZ * t));
}

// ---- the effects, in the scene

export class Damage {
  // rockets: its particle cloud carries the smoke, and its fireball() makes the bang.
  // models: { plane: { root }, cobra: { root, whole: [groups kept in one piece] } }.
  constructor(scene, audio, rockets, models) {
    this.audio = audio;
    this.rockets = rockets;
    this.pieces = {};
    for (const [name, { root, whole }] of Object.entries(models)) {
      this.pieces[name] = buildPieces(root, name === 'cobra' ? COBRA_CUTS : PLANE_CUTS, whole);
      for (const p of this.pieces[name]) scene.add(p.group);
    }
    this.chuteModel = buildChute();
    scene.add(this.chuteModel.root);
    this.starModel = buildStars();
    scene.add(this.starModel.root);
    this.mode = null;                     // null, 'chute' (break-up) or 'fall' (dragon)
    this.smokeDue = 0;
    this.yelpDue = 0;
    this.age = 0;
    this.watch = new THREE.Vector3();     // what the camera looks at while wrecked
    this.camOffset = new THREE.Vector3(); // where it sits relative to that, before the cut
    this.away = new THREE.Vector3();      // horizontal unit: the side the spectator stands
    this.camPos = new THREE.Vector3();    // where the camera is
    this.cut = false;                     // the spectator has taken over from the chase shot
    this.closeUp = false;                 // and has walked up close to it on the ground
  }

  get active() { return this.mode !== null; }
  get falling() { return this.mode === 'fall'; }

  // Game speed: slow motion as it goes, then back to normal.
  get timeScale() { return this.mode ? slowMo(this.age) : 1; }

  // The last zap has landed on `vehicle` (flight state s): break it up or start the fall.
  // Marks s crashed so the flight model, weapons and engines all stop.
  start(vehicle, s) {
    this.age = 0;
    forward(s, tmpV).setY(0);
    if (tmpV.lengthSq() < 1e-6) tmpV.set(0, 0, -1);
    tmpV.normalize();
    const side = new THREE.Vector3().crossVectors(tmpV, Y);
    this.camOffset.copy(side).multiplyScalar(26).addScaledVector(tmpV, -14).addScaledVector(Y, 7);
    this.away.copy(side).addScaledVector(tmpV, 0.5).normalize();
    this.cut = false;
    this.closeUp = false;
    if (vehicle === 'dragon') {
      this.mode = 'fall';
      this.fall = createFall(s);
      this.yelpDue = 0;
      this.camPos.copy(s.pos).add(this.camOffset);
    } else {
      this.mode = 'chute';
      this.activePieces = this.pieces[vehicle];
      const carry = carrierVelocity(s).multiplyScalar(CARRY);
      for (const p of this.activePieces) {
        p.quat.copy(s.quat);
        p.pos.copy(p.offset).applyQuaternion(s.quat).add(s.pos);
        const out = p.offset.clone().applyQuaternion(s.quat);
        if (out.lengthSq() < 1e-6) out.randomDirection();
        p.vel.copy(carry).addScaledVector(out.normalize(), BURST_SPEED)
          .addScaledVector(tmpV.randomDirection(), 6 * Math.random()).addScaledVector(Y, 4);
        p.spin.randomDirection().multiplyScalar(SPIN_MAX * (0.3 + 0.7 * Math.random()));
        p.resting = false;
        p.group.visible = true;
        this.placePiece(p);
      }
      this.rockets.fireball(s.pos);
      this.chute = createChute(s);
      this.chuteModel.root.visible = true;
      this.camPos.copy(this.chute.pos).add(this.camOffset);
      this.poseChute();
    }
    s.crashed = true;
  }

  // Back to normal: everything hidden, ready for the next time.
  clear() {
    for (const list of Object.values(this.pieces)) for (const p of list) p.group.visible = false;
    this.chuteModel.root.visible = false;
    this.starModel.root.visible = false;
    this.mode = null;
    this.smokeDue = 0;
  }

  // While flying damaged: smoke from behind the vehicle, more and darker with each zap.
  // Fewer puffs when slow, so a hovering Cobra is not lost in its own smoke.
  trail(s, dt) {
    if (!s.damage || s.crashed) return;
    this.smokeDue -= dt * SMOKE_PER_ZAP * s.damage * Math.min(1, Math.max(0.3, s.speed / SMOKE_FULL_SPEED));
    const tail = s.pos.clone().addScaledVector(forward(s, tmpV), -2.5);
    while (this.smokeDue <= 0) {
      this.smokeDue += 1;
      this.rockets.cloud.add({
        pos: tail.clone(), vel: new THREE.Vector3().randomDirection().multiplyScalar(1.5),
        life: 1.5 + 0.7 * Math.random(), size0: 1.2 + 0.3 * s.damage, size1: 3 + s.damage, kind: 'smoke', opacity: 0.95,
        drag: 0.8, rise: 0.8, shade: 0.5 - 0.07 * s.damage + 0.08 * Math.random(), fadeIn: 0.04,
      });
    }
  }

  // One frame of the wreck. s: the flight state (the dragon's falls with it); head: the
  // dragon's head in the world, for the stars. Returns true when it is time to restart.
  update(dt, s, groundAt, head = s.pos) {
    if (!this.mode) return false;
    this.age += dt;
    let done;
    if (this.mode === 'chute') {
      for (const p of this.activePieces) {
        stepPiece(p, dt, groundAt);
        this.placePiece(p);
      }
      stepChute(this.chute, dt, groundAt);
      // Above the canopy, so the chute sits below the message; on the ground, above his head.
      this.watch.copy(this.chute.pos).addScaledVector(Y, this.chute.landed ? 3 : 8);
      this.placeCamera(groundAt, this.chute.landed);
      this.poseChute();
      done = this.chute.landed && this.chute.age - this.chute.landedAt > LANDED_PAUSE;
    } else {
      stepFall(s, this.fall, dt, groundAt);
      this.yelpDue -= dt;
      if (!this.fall.landed && this.yelpDue <= 0) {
        this.audio.yelp(s.pos, 0.85 + 0.3 * Math.random());
        this.yelpDue = YELP_EVERY * (0.8 + 0.4 * Math.random());
      }
      this.watch.copy(s.pos).addScaledVector(Y, this.fall.landed ? 3 : 0);   // stars below the message
      this.placeCamera(groundAt, this.fall.landed);
      if (this.fall.landed) this.poseStars(head, this.fall.age - this.fall.landedAt);
      done = this.fall.landed && this.fall.age - this.fall.landedAt > LANDED_PAUSE;
    }
    return done || this.age > WRECK_CAP;
  }

  // The chase shot at first; after CUT_AT a cut to a spectator standing to one side and
  // below, who moves (another cut) once what he watches is RECUT away; once it is down,
  // a last cut to him on the ground SPECTATOR_NEAR away.
  placeCamera(groundAt, landed) {
    if (landed) {
      if (!this.closeUp) spectatorSpot(this.watch, this.away, groundAt, this.camPos, SPECTATOR_NEAR, Infinity);
      this.closeUp = this.cut = true;
    } else if (this.age < CUT_AT) {
      this.camPos.copy(this.watch).add(this.camOffset);
    } else if (!this.cut || this.camPos.distanceTo(this.watch) > RECUT) {
      spectatorSpot(this.watch, this.away, groundAt, this.camPos);
      this.cut = true;
    }
  }

  // Stars wheeling round the dragon's head, each spinning and bobbing, `t` s after it landed.
  poseStars(head, t) {
    const { root, stars } = this.starModel;
    root.visible = true;
    root.position.copy(head).addScaledVector(Y, STAR_LIFT);
    stars.forEach((star, k) => {
      const a = STAR_SPIN * t + k * 2 * Math.PI / STARS;
      star.position.set(STAR_RING * Math.cos(a), 0.25 * Math.sin(3 * a + 4 * t), STAR_RING * Math.sin(a));
      star.rotation.set(0, -a, 3 * t + k);
    });
  }

  placePiece(p) {
    p.group.position.copy(p.pos);
    p.group.quaternion.copy(p.quat);
  }

  // Canopy unfurls, sways while it comes down and collapses on the ground behind the
  // pilot once he lands. He turns to face the camera and waves, in bursts on the way down (once the
  // canopy is open) and all the time on the ground.
  poseChute() {
    const c = this.chute, { root, canopy, arm } = this.chuteModel;
    root.position.copy(c.pos);
    root.rotation.y = Math.atan2(this.camPos.x - c.pos.x, this.camPos.z - c.pos.z);
    root.rotation.z = c.landed ? 0 : 0.12 * Math.sin(1.3 * c.age);
    const waving = c.landed || (c.open === 1 && c.age % 3 < 1.5);
    arm.rotation.z = waving ? waveAngle(c.age) : 0;
    const spread = 0.15 + 0.85 * c.open;
    const slump = c.landed ? Math.min(1, (c.age - c.landedAt) / 1.2) : 0;
    // Slumped: flattened into a heap of cloth on the ground behind him.
    canopy.scale.set(spread, (0.4 + 0.6 * c.open) * (1 - 0.85 * slump), spread);
    canopy.rotation.x = -0.2 * slump;
    canopy.position.set(0, CANOPY_HEIGHT * (1 - slump) + 0.3 * slump, -1.1 * CANOPY_RADIUS * slump);
  }
}
