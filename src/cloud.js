// Grumbles, the sulky thundercloud: the first baddy, a nuisance rather than a killer.
// A cartoon storm cloud with a grumpy face that chases the player: quicker than a hovering
// Cobra, slower than the aeroplane or a dragon at full tilt, so you can still outrun it. In range it rumbles, darkens and flickers for WARNING seconds,
// then throws a lightning zap: a gentle jolt (see jolt()), a white flash and a few seconds
// of static on the minimap. Never a crash. Guns, dragon fire and rockets hit it through
// Combat.targets; each hit shrinks it and makes it rain, and after HITS hits it bursts
// into a sunny puff and re-forms far away RESPAWN seconds later.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { segmentHitsSphere } from './combat.js';

export const DRIFT_SPEED = 20;    // m/s, under half the dragon's top speed and a quarter of the aeroplane's
export const HOLD = 140;          // m, it stops drifting this close
const ABOVE = 35;                 // m, it lurks this far above the player
export const ZAP_RANGE = 350;     // m
export const WARNING = 1.6;       // s of rumbling and flickering before the zap
export const ZAP_COOLDOWN = 7;    // s after a zap before it can charge again
export const HITS = 6;            // hits to burst it
export const HIT_GAP = 0.25;      // s, hits closer together than this count once
export const RESPAWN = 45;        // s
export const SPAWN_DIST = 1400;   // m from the player where it forms
const SIZE = 14;                  // m, radius of the main puff at full size
const HIT_RADIUS = 1.4;           // hit sphere, in main-puff radii (covers the side puffs)
const SHRINK = 0.08;              // of full size, per hit
const MIN_CLEARANCE = 40;         // m above the ground
export const JOLT_DIP = 0.15;     // fraction of speed a zap takes away
const JOLT_PITCH = 0.08;          // rad, nose up only: a zap never pushes towards the ground
const JOLT_ROLL = 0.25;           // rad, small enough to stay on a helicopter's skids
const JOLT_YAW = 0.1;             // rad
const FLASH_TIME = 0.5;           // s for the white screen flash to fade
export const SCRAMBLE_TIME = 3;   // s of minimap static after a zap
const BOLT_TIME = 0.3;            // s the lightning bolt stays on screen
const BOLT_SEGMENTS = 10;
const RAIN_TIME = 1.5;            // s of rain after each hit
const RAIN_DROPS = 50;
const BURST_TIME = 1.6;           // s of the sunny puff

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();
const aim = new THREE.Vector3();

// Moves `pos` towards `target` at `speed`, stopping `hold` metres short. Returns the
// distance left.
export function drift(pos, target, dt, speed = DRIFT_SPEED, hold = HOLD) {
  tmpV.subVectors(target, pos);
  const dist = tmpV.length();
  const move = Math.min(speed * dt, Math.max(0, dist - hold));
  if (move > 0) pos.addScaledVector(tmpV, move / dist);
  return dist - move;
}

// The zap cycle. z: { charge (s, or -1 when idle), cooldown (s) }; dist: metres to the
// player. Returns 'warn' when the charge-up starts, 'zap' when the bolt goes, else null.
// Leaving range while it charges makes it fizzle out.
export function zapStep(z, dist, dt) {
  z.cooldown = Math.max(0, z.cooldown - dt);
  if (z.charge < 0) {
    if (dist > ZAP_RANGE || z.cooldown > 0) return null;
    z.charge = 0;
    return 'warn';
  }
  if (dist > ZAP_RANGE) {
    z.charge = -1;
    return null;
  }
  z.charge += dt;
  if (z.charge < WARNING) return null;
  z.charge = -1;
  z.cooldown = ZAP_COOLDOWN;
  return 'zap';
}

// A zap landing on flight state s: a brief random shake of attitude and a dip in speed.
// rand() gives 0..1 (Math.random by default; tests pass fixed values).
export function jolt(s, rand = Math.random) {
  const kick = (size) => (rand() * 2 - 1) * size;
  s.quat.multiply(tmpQ.setFromAxisAngle(X, -Math.abs(kick(JOLT_PITCH))));   // nose up is -x
  s.quat.multiply(tmpQ.setFromAxisAngle(Z, kick(JOLT_ROLL)));
  s.quat.multiply(tmpQ.setFromAxisAngle(Y, kick(JOLT_YAW))).normalize();
  if (s.heli || (s.realistic && !s.dragon)) {
    s.vel.multiplyScalar(1 - JOLT_DIP);
    s.speed = s.vel.length();
  } else {
    s.speed *= 1 - JOLT_DIP;
  }
}

// Where a new cloud forms: SPAWN_DIST from the player on a random bearing, at least as
// high as it likes to lurk and well clear of the ground.
export function spawnPoint(player, groundAt, rand = Math.random) {
  const a = rand() * 2 * Math.PI;
  const x = player.x + Math.sin(a) * SPAWN_DIST, z = player.z + Math.cos(a) * SPAWN_DIST;
  return new THREE.Vector3(x, Math.max(player.y + ABOVE, groundAt(x, z) + 150), z);
}

// Sphere puffs [x, y, z, r] in main-puff radii; the face is on +z.
const TOP_PUFFS = [
  [0, 0, 0, 1], [-1.1, -0.2, -0.1, 0.75], [1.1, -0.15, -0.1, 0.8], [0.5, 0.6, -0.3, 0.7],
  [-0.5, 0.55, -0.35, 0.65], [0, 0.3, -0.7, 0.75], [-1.7, -0.4, -0.2, 0.45], [1.75, -0.35, -0.25, 0.45],
];
const BASE_PUFFS = [[-0.6, -0.6, -0.15, 0.6], [0.6, -0.6, -0.15, 0.6]];

function puffGeometry(puffs, [w, h]) {
  return mergeGeometries(puffs.map(([x, y, z, r]) =>
    new THREE.SphereGeometry(r, w, h).translate(x, y, z)));
}

// Frowning eyes under angry brows and a downturned mouth, sitting just proud of the
// main puff's surface so it never hides them.
function grumpyFace([w, h]) {
  const face = new THREE.Group();
  const white = new THREE.MeshBasicMaterial({ color: 0xf4f4f0 });
  const dark = new THREE.MeshBasicMaterial({ color: 0x1c1e24 });
  const ball = new THREE.SphereGeometry(1, w, h);
  const onSurface = (x, y, lift) => new THREE.Vector3(x, y, 0).setZ(Math.sqrt(1 - x * x - y * y)).multiplyScalar(lift);
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(ball, white);
    eye.position.copy(onSurface(0.32 * side, 0.12, 0.97));
    eye.scale.set(0.17, 0.13, 0.08);
    const pupil = new THREE.Mesh(ball, dark);
    pupil.position.copy(onSurface(0.3 * side, 0.09, 1.04));   // looking down, sulking
    pupil.scale.set(0.07, 0.07, 0.04);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.07, 0.06), dark);
    brow.position.copy(onSurface(0.31 * side, 0.32, 1.0));
    brow.rotation.z = 0.45 * side;                           // inner ends low: cross
    face.add(eye, pupil, brow);
  }
  // Half a torus, open side down: a frown.
  const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.035, 4, w, Math.PI), dark);
  mouth.position.set(0, -0.36, 0.98);
  face.add(mouth);
  return face;
}

export class Thundercloud {
  // audio: thunder(), zap() and pop(); segments: [width, height] of each puff sphere.
  constructor(scene, audio, { segments = [14, 10] } = {}) {
    this.audio = audio;
    this.pos = null;                       // placed on the first update, near the player
    this.alive = true;
    this.hits = 0;
    this.grow = 1;
    this.respawnAt = 0;
    this.bursts = 0;                       // times the player has burst it
    this.lastHit = -Infinity;
    this.zap = { charge: -1, cooldown: 0 };
    this.flash = 0;                        // 0..1, white screen flash
    this.scramble = 0;                     // s of minimap static left
    this.rainLeft = 0;
    this.phase = Math.random() * 10;

    this.root = new THREE.Group();
    this.root.visible = false;
    this.topMat = new THREE.MeshStandardMaterial({ color: 0xaeb2ba, roughness: 1 });
    this.baseMat = new THREE.MeshStandardMaterial({ color: 0x6c717c, roughness: 1 });
    this.topColour = this.topMat.color.clone();
    this.baseColour = this.baseMat.color.clone();
    this.root.add(new THREE.Mesh(puffGeometry(TOP_PUFFS, segments), this.topMat));
    this.root.add(new THREE.Mesh(puffGeometry(BASE_PUFFS, segments), this.baseMat));
    this.root.add(grumpyFace(segments));

    // Rain: short streaks under the cloud, in its local space.
    this.rainPos = new Float32Array(RAIN_DROPS * 6);
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rain = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({ color: 0xa8bcd8, transparent: true, opacity: 0.8 }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    for (let i = 0; i < RAIN_DROPS; i++) {
      const a = Math.random() * 2 * Math.PI, r = 1.3 * Math.sqrt(Math.random());
      this.rainPos.set([Math.cos(a) * r, -0.6 - 3 * Math.random(), Math.sin(a) * r], i * 6);
    }
    this.root.add(this.rain);
    scene.add(this.root);

    // Lightning: a jagged chain of thin glowing cylinders, re-laid for each zap.
    const boltMat = new THREE.MeshBasicMaterial({ color: 0xdde8ff, fog: false });
    boltMat.color.multiplyScalar(5);
    const boltGeo = new THREE.CylinderGeometry(1, 1, 1, 4, 1, true);
    this.bolt = Array.from({ length: BOLT_SEGMENTS }, () => {
      const m = new THREE.Mesh(boltGeo, boltMat);
      m.visible = false;
      scene.add(m);
      return m;
    });
    this.boltAge = Infinity;

    // The sunny puff it bursts into: a white puff and a little sun rising out of it.
    const ball = new THREE.SphereGeometry(1, 16, 12);
    this.puff = new THREE.Mesh(ball, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }));
    this.sun = new THREE.Mesh(ball, new THREE.MeshBasicMaterial({ color: 0xffd84a, transparent: true, depthWrite: false }));
    this.sun.material.color.multiplyScalar(1.6);
    this.puff.visible = this.sun.visible = false;
    scene.add(this.puff, this.sun);
    this.burstAge = Infinity;
  }

  get hitsToGo() { return HITS - this.hits; }
  get charging() { return this.zap.charge >= 0; }
  // Fraction of full size: shrinks with each hit, grows in after a respawn.
  get size() { return (1 - SHRINK * this.hits) * this.grow; }
  get radius() { return HIT_RADIUS * SIZE * this.size; }

  // Combat target: does the segment p0->p1, thickened by `radius`, touch the cloud?
  touches(p0, p1, radius) {
    return this.alive && this.pos !== null
      && segmentHitsSphere(p0, p1, this.root.position, this.radius + radius);
  }

  // Combat target: a bullet, flame or rocket blast has hit it.
  struck(time) {
    if (!this.alive || time - this.lastHit < HIT_GAP) return;
    this.lastHit = time;
    this.hits++;
    this.rainLeft = RAIN_TIME;
    if (this.hits >= HITS) this.burst(time);
  }

  burst(time) {
    this.alive = false;
    this.bursts++;
    this.root.visible = false;
    this.respawnAt = time + RESPAWN;
    this.zap.charge = -1;
    this.burstAge = 0;
    this.burstAt = this.root.position.clone();
    this.audio.pop(this.burstAt);
  }

  // s: the player's flight state. Returns true when a zap lands on the player this frame.
  update(dt, time, s, groundAt) {
    this.flash = Math.max(0, this.flash - dt / FLASH_TIME);
    this.scramble = Math.max(0, this.scramble - dt);
    this.updateBolt(dt);
    this.updateBurst(dt);
    if (this.pos === null) this.pos = spawnPoint(s.pos, groundAt);
    if (!this.alive) {
      if (time < this.respawnAt) return false;
      this.alive = true;
      this.hits = 0;
      this.grow = 0;
      this.zap.cooldown = ZAP_COOLDOWN;
      this.pos = spawnPoint(s.pos, groundAt);
    }
    this.grow = Math.min(1, this.grow + dt * 0.5);

    aim.copy(s.pos);
    aim.y += ABOVE;
    drift(this.pos, aim, dt);
    this.pos.y = Math.max(this.pos.y, groundAt(this.pos.x, this.pos.z) + MIN_CLEARANCE);

    let event = null;
    if (s.crashed) this.zap.charge = -1;
    else event = zapStep(this.zap, this.pos.distanceTo(s.pos), dt);

    this.pose(dt, time, s);
    if (event === 'warn') this.audio.thunder(this.pos);
    if (event !== 'zap') return false;
    this.strikeAt(s.pos);
    return true;
  }

  // Bob, puff, face the player, shudder and darken while charging, rain after a hit.
  pose(dt, time, s) {
    const charge = this.charging ? this.zap.charge / WARNING : 0;
    const r = this.root;
    r.visible = true;
    r.position.copy(this.pos);
    r.position.y += Math.sin(time * 0.7 + this.phase) * 2;
    if (charge > 0) r.position.x += (Math.random() - 0.5) * 1.5 * charge;
    const breathe = 1 + 0.03 * Math.sin(time * 1.3 + this.phase);
    r.scale.set(breathe, 1 / breathe, breathe).multiplyScalar(Math.max(0.01, SIZE * this.size));
    r.lookAt(s.pos.x, r.position.y, s.pos.z);

    this.topMat.color.copy(this.topColour).multiplyScalar(1 - 0.6 * charge);
    this.baseMat.color.copy(this.baseColour).multiplyScalar(1 - 0.6 * charge);
    const flicker = (charge > 0.4 && Math.random() < charge * 0.35) || this.boltAge < BOLT_TIME;
    this.topMat.emissive.setRGB(flicker ? 0.55 : 0, flicker ? 0.6 : 0, flicker ? 0.75 : 0);

    this.rainLeft = Math.max(0, this.rainLeft - dt);
    this.rain.visible = this.rainLeft > 0;
    if (this.rain.visible) {
      for (let i = 0; i < RAIN_DROPS; i++) {
        let y = this.rainPos[i * 6 + 1] - dt * 2.5;
        if (y < -3.6) y += 3;
        this.rainPos[i * 6 + 1] = y;
        this.rainPos[i * 6 + 3] = this.rainPos[i * 6];
        this.rainPos[i * 6 + 4] = y - 0.25;
        this.rainPos[i * 6 + 5] = this.rainPos[i * 6 + 2];
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
  }

  // A jagged bolt from under the cloud to `target`, with the flash, static and crack.
  strikeAt(target) {
    const from = this.root.position.clone();
    from.y -= 0.8 * SIZE * this.size;
    const len = from.distanceTo(target);
    const side = new THREE.Vector3().subVectors(target, from).cross(Y);
    if (side.lengthSq() < 1e-6) side.copy(X);
    side.normalize();
    const lift = new THREE.Vector3().subVectors(target, from).cross(side).normalize();
    const points = [from];
    for (let k = 1; k < BOLT_SEGMENTS; k++) {
      const p = from.clone().lerp(target, k / BOLT_SEGMENTS);
      const wiggle = 0.07 * len * Math.sin(Math.PI * k / BOLT_SEGMENTS);   // still at the ends
      p.addScaledVector(side, (Math.random() * 2 - 1) * wiggle).addScaledVector(lift, (Math.random() * 2 - 1) * wiggle);
      points.push(p);
    }
    points.push(target.clone());
    this.bolt.forEach((m, k) => {
      const a = points[k], b = points[k + 1];
      m.position.copy(a).lerp(b, 0.5);
      m.quaternion.setFromUnitVectors(Y, tmpV.subVectors(b, a).normalize());
      m.scale.set(0.5, a.distanceTo(b), 0.5);
    });
    this.boltAge = 0;
    this.flash = 1;
    this.scramble = SCRAMBLE_TIME;
    this.audio.zap(from.lerp(target, 0.5));
  }

  updateBolt(dt) {
    this.boltAge += dt;
    const on = this.boltAge < BOLT_TIME && Math.floor(this.boltAge * 30) % 3 !== 2;   // flickers
    for (const m of this.bolt) m.visible = on;
  }

  updateBurst(dt) {
    this.burstAge += dt;
    const t = this.burstAge / BURST_TIME;
    this.puff.visible = this.sun.visible = t < 1;
    if (t >= 1) return;
    this.puff.position.copy(this.burstAt);
    this.puff.scale.setScalar(SIZE * (0.6 + 1.4 * t));
    this.puff.material.opacity = 0.8 * (1 - t);
    this.sun.position.copy(this.burstAt);
    this.sun.position.y += 12 * t;
    this.sun.scale.setScalar(SIZE * 0.45 * Math.min(1, 0.3 + 2 * t));
    this.sun.material.opacity = 1 - t * t;
  }
}
