// Captain Gasbag's missiles: fat, slow cartoon rockets that trail a big plume of smoke.
// They home only weakly (a limited turn rate), so a firm turn or simply flying away
// dodges them; they fizzle out in a small puff after LIFE seconds or on the ground. A hit
// does MISSILE_DAMAGE points of damage. Guns, dragon fire and rockets shoot them down
// through Combat.targets. The smoke goes into the rockets' particle cloud.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { segmentHitsSphere } from './combat.js';

export const MISSILE_SPEED = 35;     // m/s, slower than every vehicle flat out
export const MISSILE_TURN = 0.35;    // rad/s, the most it can turn towards its target
export const MISSILE_LIFE = 24;      // s, then it fizzles
export const MISSILE_DAMAGE = 2;     // points of damage a hit does
export const HIT_RADIUS = 4;         // m from the player that counts as a hit
export const FIRE_RANGE = 800;       // m, Gasbag fires at a player this close
export const FIRE_GAP = [30, 45];    // s between shots, the least and the most
export const FIRST_SHOT = 10;        // s after he first can before the first shot
export const MAX_MISSILES = 2;       // in the air at once
const SHOOT_RADIUS = 1.8;            // m, its hit sphere for the player's guns
const HISS_GAP = 0.5;                // s between hisses

const Z = new THREE.Vector3(0, 0, 1);
const Y = new THREE.Vector3(0, 1, 0);
const axis = new THREE.Vector3();
const want = new THREE.Vector3();

// Gasbag's trigger. f: { cooldown (s) }; dist: metres to the player; alive: missiles in
// the air; armed: false while he or the player is out of action. True when he fires.
export function fireStep(f, dist, alive, armed, dt, rand = Math.random) {
  f.cooldown = Math.max(0, f.cooldown - dt);
  if (!armed || dist > FIRE_RANGE || alive >= MAX_MISSILES || f.cooldown > 0) return false;
  f.cooldown = FIRE_GAP[0] + rand() * (FIRE_GAP[1] - FIRE_GAP[0]);
  return true;
}

// One step of flight: turn `dir` (unit) towards `target` by at most MISSILE_TURN * dt, and
// move `pos` along it at MISSILE_SPEED.
export function steer(pos, dir, target, dt) {
  want.subVectors(target, pos);
  if (want.lengthSq() > 1e-9) {
    want.normalize();
    const angle = dir.angleTo(want);
    axis.crossVectors(dir, want);
    if (axis.lengthSq() > 1e-12) dir.applyAxisAngle(axis.normalize(), Math.min(angle, MISSILE_TURN * dt)).normalize();
    else if (angle > 1) dir.applyAxisAngle(Y, MISSILE_TURN * dt);    // dead astern: turn either way
  }
  pos.addScaledVector(dir, MISSILE_SPEED * dt);
}

// A fat little rocket, 3 m long along +z: cream body, red nose and four red fins.
function missileGeometries() {
  const body = new THREE.CylinderGeometry(0.45, 0.4, 2.2, 10).rotateX(Math.PI / 2);
  const nose = new THREE.SphereGeometry(0.45, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).translate(0, 0, 1.1);
  const fins = [0, 1, 2, 3].map((k) => new THREE.BoxGeometry(0.08, 0.7, 0.8).translate(0, 0.65, -0.8).rotateZ(k * Math.PI / 2 + Math.PI / 4));
  return { body, red: mergeGeometries([nose.toNonIndexed(), ...fins.map((g) => g.toNonIndexed())]) };
}

class Missile {
  constructor(owner, from, dir) {
    this.owner = owner;
    this.pos = from.clone();
    this.prev = from.clone();
    this.dir = dir.clone().normalize();
    this.age = 0;
    this.trail = 0;
    this.hiss = 0;
    this.dead = false;
    this.mesh = new THREE.Group();
    this.mesh.add(new THREE.Mesh(owner.geos.body, owner.bodyMat), new THREE.Mesh(owner.geos.red, owner.redMat));
    owner.scene.add(this.mesh);
  }

  // Combat target: one hit from anything brings it down.
  touches(p0, p1, radius) {
    return !this.dead && segmentHitsSphere(p0, p1, this.pos, SHOOT_RADIUS + radius);
  }

  struck() {
    this.dead = true;
  }
}

export class Missiles {
  // combat: targets; audio: whoosh(), hiss(), pop(), explosion(); smoke: the rockets'
  // particle cloud; trailSpacing: metres between smoke puffs (wider on low detail).
  constructor(scene, combat, audio, smoke, { trailSpacing = 3 } = {}) {
    this.scene = scene;
    this.combat = combat;
    this.audio = audio;
    this.smoke = smoke;
    this.trailSpacing = trailSpacing;
    this.list = [];
    this.geos = missileGeometries();
    this.bodyMat = new THREE.MeshStandardMaterial({ color: 0xf0e6d0, roughness: 0.5 });
    this.redMat = new THREE.MeshStandardMaterial({ color: 0xd0303a, roughness: 0.5 });
  }

  get count() { return this.list.length; }

  // A missile leaves `from` heading along `dir`.
  launch(from, dir) {
    const m = new Missile(this, from, dir);
    this.list.push(m);
    this.combat.targets.push(m);
    this.audio.whoosh(from);
    return m;
  }

  // s: the player's flight state. Returns the number of missiles that hit the player.
  update(dt, s, groundAt) {
    let hits = 0;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const m = this.list[i];
      if (!m.dead) {
        m.age += dt;
        m.prev.copy(m.pos);
        steer(m.pos, m.dir, s.pos, dt);
        this.exhaust(m);
        m.hiss -= dt;
        if (m.hiss <= 0) {
          m.hiss = HISS_GAP;
          this.audio.hiss(m.pos);
        }
        if (!s.crashed && segmentHitsSphere(m.prev, m.pos, s.pos, HIT_RADIUS)) {
          hits++;
          m.dead = true;
          this.fireball(m.pos);
        } else if (m.age >= MISSILE_LIFE || m.pos.y < groundAt(m.pos.x, m.pos.z)) {
          m.dead = true;
          this.puff(m.pos);
        }
      } else {
        this.puff(m.pos);                  // shot down since the last frame
      }
      if (m.dead) {
        this.scene.remove(m.mesh);
        this.list.splice(i, 1);
        this.combat.targets.splice(this.combat.targets.indexOf(m), 1);
        continue;
      }
      m.mesh.position.copy(m.pos);
      m.mesh.quaternion.setFromUnitVectors(Z, m.dir);
    }
    return hits;
  }

  // A thick, slow-fading smoke puff every trailSpacing metres, and a flicker of flame.
  exhaust(m) {
    const tail = m.pos.clone().addScaledVector(m.dir, -1.4);
    this.smoke.add({ pos: tail, vel: m.dir.clone().multiplyScalar(-5), life: 0.12, size0: 1.6, size1: 0.8, kind: 'fire', drag: 0 });
    m.trail += m.pos.distanceTo(m.prev);
    while (m.trail >= this.trailSpacing) {
      m.trail -= this.trailSpacing;
      this.smoke.add({ pos: tail.clone(), vel: new THREE.Vector3().randomDirection().multiplyScalar(1.2), life: 6 + 2 * Math.random(),
        size0: 3, size1: 14, kind: 'smoke', drag: 0.6, rise: 0.4, shade: 0.85 + 0.1 * Math.random(), opacity: 0.75 });
    }
  }

  // Shot down or fizzled: a little grey puff and a pop.
  puff(at) {
    for (let k = 0; k < 8; k++) {
      this.smoke.add({ pos: at.clone(), vel: new THREE.Vector3().randomDirection().multiplyScalar(6), life: 1.5,
        size0: 3, size1: 9, kind: 'smoke', drag: 2, shade: 0.6 });
    }
    this.audio.pop(at);
  }

  // It got the player: a small fireball and a bang.
  fireball(at) {
    for (let k = 0; k < 14; k++) {
      this.smoke.add({ pos: at.clone(), vel: new THREE.Vector3().randomDirection().multiplyScalar(12 * Math.random()),
        life: 0.5 + 0.3 * Math.random(), size0: 3, size1: 8, kind: 'fire', drag: 3, rise: 3 });
    }
    this.audio.explosion(at);
  }
}
