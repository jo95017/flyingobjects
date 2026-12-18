// Balloon targets, guns, tracers, hit detection (bullets, dragon fire and rocket blasts)
// and pop explosions (sounds in audio.js). A balloon the airship has captured hangs under
// it out of reach; when it is released it drifts back home.

import * as THREE from 'three';
import { mergeByMaterial } from './merge.js';

const MUZZLE_SPEED = 820;      // m/s
const FIRE_INTERVAL = 0.07;    // s between rounds (alternating guns)
const BULLET_LIFE = 1.6;       // s
const RESPAWN = 25;            // s until a popped balloon reappears
const CONVERGE = 220;          // m, guns converge on the boresight here
const RETURN_SPEED = 12;       // m/s, a released balloon drifting home
// Wing gun muzzles, aeroplane local space (x left, y up, z forward).
const GUNS = [new THREE.Vector3(2.04, -0.17, 1.88), new THREE.Vector3(-2.04, -0.17, 1.88)];
const tmp = new THREE.Vector3();

// World velocity of the firing vehicle: the helicopter's own, else along the nose.
export function carrierVelocity(s) {
  return s.heli ? s.vel.clone() : new THREE.Vector3(0, 0, s.speed).applyQuaternion(s.quat);
}

// Segment p0->p1 against a sphere: true if they touch.
export function segmentHitsSphere(p0, p1, c, r) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  let t = len2 > 0 ? ((c.x - p0.x) * dx + (c.y - p0.y) * dy + (c.z - p0.z) * dz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = p0.x + dx * t - c.x, qy = p0.y + dy * t - c.y, qz = p0.z + dz * t - c.z;
  return qx * qx + qy * qy + qz * qz <= r * r;
}

export class Combat {
  constructor(scene, balloonsGltf, world, audio, { debris = 140 } = {}) {
    this.scene = scene;
    this.audio = audio;
    this.debrisCount = debris;
    this.score = 0;
    this.cooldown = 0;
    this.gunIndex = 0;
    this.bullets = [];
    this.debris = [];
    this.puffs = [];
    // Other things guns, fire and rockets can hit (the thunderclouds, the airship):
    // { touches(p0, p1, radius) -> bool, struck(time, kind) }, kind 'shot' or 'blast'.
    this.targets = [];
    const merged = new Set();
    this.balloons = world.balloons.map((b) => {
      const proto = balloonsGltf.getObjectByName(`Balloon_${b.model}`);
      if (!proto) throw new Error(`balloons.glb has no Balloon_${b.model}`);
      if (!merged.has(proto)) {
        mergeByMaterial(proto);
        merged.add(proto);
      }
      const model = proto.clone();      // repeats share geometry and materials
      const root = new THREE.Group();
      root.add(model);
      root.position.set(b.pos[0], b.pos[2], -b.pos[1]);
      root.rotation.y = -b.yaw * Math.PI / 180;
      let color = new THREE.Color(1, 1, 1);
      model.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          if (o.material.name === `Latex_${b.model}`) color = o.material.color.clone();
        }
      });
      scene.add(root);
      return {
        name: b.name, root, home: root.position.clone(), color,
        hit: b.hit.map(([x, y, z, r]) => ({ local: new THREE.Vector3(x, y, z), r, world: new THREE.Vector3() })),
        alive: true, respawnAt: 0, phase: Math.random() * 10, grow: 1,
        captured: false,     // hanging under the airship, which moves it
        returning: false,    // released, drifting back home
      };
    });

    this.tracerGeo = new THREE.CylinderGeometry(0.06, 0.06, 9, 4, 1, true).rotateX(Math.PI / 2);
    this.tracerMat = new THREE.MeshBasicMaterial({ color: 0xffd27a, fog: false });
    this.tracerMat.color.multiplyScalar(6);
    // Small curled latex shards (irregular triangles, a few variants).
    this.debrisGeos = [0, 1, 2, 3].map(() => {
      const g = new THREE.BufferGeometry();
      const v = [];
      for (let k = 0; k < 3; k++) {
        const a = k * 2.1 + Math.random() * 0.8;
        const r = 0.35 + Math.random() * 0.45;
        v.push(Math.cos(a) * r, Math.sin(a) * r, (Math.random() - 0.5) * 0.25);
      }
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.computeVertexNormals();
      return g;
    });
    this.puffGeo = new THREE.SphereGeometry(1, 16, 12);
  }

  get remaining() { return this.balloons.filter((b) => b.alive && !b.captured).length; }

  // The airship has hooked b: it can no longer be hit, and the airship moves it.
  capture(b) {
    b.captured = true;
    b.returning = false;
  }

  // The airship has let go of b: it drifts back home.
  release(b) {
    b.captured = false;
    b.returning = true;
  }

  // guns: muzzle positions in the vehicle's local space, fired in turn (default: the
  // aeroplane's wing guns). The first round goes as soon as the trigger is pressed.
  fire(s, dt, firing, guns = GUNS) {
    if (!firing || s.crashed) {
      this.cooldown = Math.max(0, this.cooldown - dt);   // idle time does not bank rounds
      return;
    }
    this.cooldown -= dt;
    while (this.cooldown <= 0) {
      this.cooldown += FIRE_INTERVAL;
      this.gunIndex = (this.gunIndex + 1) % guns.length;
      const local = guns[this.gunIndex];
      const muzzle = local.clone().applyQuaternion(s.quat).add(s.pos);
      // Aim each gun at the convergence point straight ahead of the nose.
      const aim = new THREE.Vector3(0, 0, CONVERGE).applyQuaternion(s.quat).add(s.pos);
      const dir = aim.sub(muzzle).normalize();
      const vel = dir.multiplyScalar(MUZZLE_SPEED).add(carrierVelocity(s));
      const mesh = new THREE.Mesh(this.tracerGeo, this.tracerMat);
      mesh.position.copy(muzzle);
      mesh.lookAt(muzzle.clone().add(vel));
      this.scene.add(mesh);
      this.bullets.push({ pos: muzzle, prev: muzzle.clone(), vel, age: 0, mesh });
      this.audio.gun(muzzle);
    }
  }

  update(dt, time, frozen, groundAt) {
    for (const b of this.balloons) {
      if (!b.alive && time >= b.respawnAt) {
        b.alive = true;
        b.grow = 0;
        b.root.visible = true;
      }
      if (!b.alive) continue;
      if (!frozen) {
        b.grow = Math.min(1, b.grow + dt * 0.8);
        b.root.scale.setScalar(Math.max(0.01, b.grow));
      }
      if (!frozen && !b.captured) {
        // Bob at home; a released balloon drifts there first.
        const bob = tmp.copy(b.home);
        bob.y += Math.sin(time * 0.6 + b.phase) * 1.5;
        if (b.returning) {
          const gap = b.root.position.distanceTo(bob);
          b.returning = gap > RETURN_SPEED * dt;
          if (b.returning) b.root.position.lerp(bob, RETURN_SPEED * dt / gap);
        }
        if (!b.returning) b.root.position.copy(bob);
        b.root.rotation.z = Math.sin(time * 0.45 + b.phase) * 0.05;
      }
      b.root.updateMatrixWorld();
      for (const h of b.hit) h.world.copy(h.local).applyMatrix4(b.root.matrixWorld);
    }

    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const u = this.bullets[i];
      u.prev.copy(u.pos);
      u.vel.y -= 9.81 * dt;
      u.pos.addScaledVector(u.vel, dt);
      u.age += dt;
      u.mesh.position.copy(u.pos);
      const dead = u.age > BULLET_LIFE || u.pos.y < groundAt(u.pos.x, u.pos.z)
        || this.strike(u.prev, u.pos, 0, time);
      if (dead) {
        this.scene.remove(u.mesh);
        this.bullets.splice(i, 1);
      }
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.age += dt;
      d.vel.multiplyScalar(Math.exp(-1.8 * dt));
      d.vel.y -= 4.0 * dt;
      d.mesh.position.addScaledVector(d.vel, dt);
      d.mesh.rotation.x += d.spin.x * dt;
      d.mesh.rotation.y += d.spin.y * dt;
      d.mesh.material.opacity = Math.min(1, Math.max(0, (d.life - d.age) / (0.3 * d.life)));
      d.mesh.material.depthWrite = d.mesh.material.opacity > 0.99;
      if (d.age > d.life) {
        this.scene.remove(d.mesh);
        d.mesh.material.dispose();
        this.debris.splice(i, 1);
      }
    }
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dt;
      const t = p.age / 0.45;
      p.mesh.scale.setScalar(p.size * (0.4 + 1.6 * t));
      p.mesh.material.opacity = Math.max(0, 0.7 * (1 - t));
      if (t >= 1) {
        this.scene.remove(p.mesh);
        p.mesh.material.dispose();
        this.puffs.splice(i, 1);
      }
    }
  }

  // The first live, free balloon, else target, the segment p0->p1 (thickened by `radius`)
  // touches, or null.
  touches(p0, p1, radius) {
    for (const b of this.balloons) {
      if (!b.alive || b.captured) continue;
      const sc = b.root.scale.x;
      if (b.hit.some((h) => segmentHitsSphere(p0, p1, h.world, h.r * sc + radius))) return b;
    }
    return this.targets.find((t) => t.touches(p0, p1, radius)) ?? null;
  }

  // Pops the first live balloon (or strikes the target) the segment p0->p1 touches.
  strike(p0, p1, radius, time) {
    const b = this.touches(p0, p1, radius);
    if (!b) return false;
    if (this.targets.includes(b)) b.struck(time, 'shot');
    else this.pop(b, time);
    return true;
  }

  // A rocket bursting at `centre`: pops every live, free balloon within `radius` of it,
  // and strikes any target in reach. Returns the number of balloons popped.
  blast(centre, radius, time) {
    let popped = 0;
    for (const b of this.balloons) {
      if (!b.alive || b.captured) continue;
      const sc = b.root.scale.x;
      if (b.hit.some((h) => h.world.distanceTo(centre) <= h.r * sc + radius)) {
        this.pop(b, time);
        popped++;
      }
    }
    for (const t of this.targets) if (t.touches(centre, centre, radius)) t.struck(time, 'blast');
    return popped;
  }

  // Dragon fire: every particle still hot enough pops what it touches.
  burn(flames, time) {
    for (const p of flames.burning()) this.strike(p.prev, p.pos, 0.4 * p.size, time);
  }

  pop(b, time) {
    b.alive = false;
    b.returning = false;     // it reappears at home
    b.root.visible = false;
    b.respawnAt = time + RESPAWN;
    this.score += 1;
    const centre = new THREE.Vector3();
    b.hit.forEach((h) => centre.add(h.world));
    centre.divideScalar(b.hit.length);
    this.audio.pop(centre);
    for (let k = 0; k < this.debrisCount; k++) {
      const mat = new THREE.MeshStandardMaterial({
        color: b.color, roughness: 0.25, side: THREE.DoubleSide, transparent: true,
      });
      const mesh = new THREE.Mesh(this.debrisGeos[k % this.debrisGeos.length], mat);
      const h = b.hit[k % b.hit.length];
      const dir = new THREE.Vector3().randomDirection();
      mesh.position.copy(h.world).addScaledVector(dir, h.r * Math.random());
      mesh.scale.setScalar(0.6 + Math.random() * 1.4);
      this.scene.add(mesh);
      this.debris.push({
        mesh, age: 0, life: 2.5 + Math.random() * 2,
        vel: dir.multiplyScalar(18 + Math.random() * 30),
        spin: new THREE.Vector3(Math.random() * 12 - 6, Math.random() * 12 - 6, 0),
      });
    }
    const puff = new THREE.Mesh(this.puffGeo, new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.7, depthWrite: false,
    }));
    puff.position.copy(centre);
    this.scene.add(puff);
    this.puffs.push({ mesh: puff, age: 0, size: 9 });
  }
}
