// Balloon targets, guns, tracers, hit detection and pop explosions.

import * as THREE from 'three';

const MUZZLE_SPEED = 820;      // m/s
const FIRE_INTERVAL = 0.07;    // s between rounds (alternating guns)
const BULLET_LIFE = 1.6;       // s
const RESPAWN = 25;            // s until a popped balloon reappears
const CONVERGE = 220;          // m, guns converge on the boresight here
// Wing gun muzzles, aeroplane local space (x left, y up, z forward).
const GUNS = [new THREE.Vector3(2.04, -0.17, 1.88), new THREE.Vector3(-2.04, -0.17, 1.88)];

// Segment p0->p1 against a sphere: true if they touch.
export function segmentHitsSphere(p0, p1, c, r) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  let t = len2 > 0 ? ((c.x - p0.x) * dx + (c.y - p0.y) * dy + (c.z - p0.z) * dz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = p0.x + dx * t - c.x, qy = p0.y + dy * t - c.y, qz = p0.z + dz * t - c.z;
  return qx * qx + qy * qy + qz * qz <= r * r;
}

class Sound {
  constructor() { this.ctx = null; }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  burst(duration, freq, gain, q = 1) {
    const ctx = this.ensure();
    if (!ctx) return;
    const len = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filt = ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = freq;
    filt.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(filt).connect(g).connect(ctx.destination);
    src.start();
  }

  gun() { this.burst(0.06, 900, 0.25, 0.8); }
  pop() { this.burst(0.25, 1400, 0.9, 0.6); this.burst(0.5, 300, 0.5, 0.5); }
}

export class Combat {
  constructor(scene, balloonsGltf, world) {
    this.scene = scene;
    this.sound = new Sound();
    this.score = 0;
    this.cooldown = 0;
    this.gunIndex = 0;
    this.bullets = [];
    this.debris = [];
    this.puffs = [];
    this.balloons = world.balloons.map((b) => {
      const model = balloonsGltf.getObjectByName(`Balloon_${b.name}`);
      if (!model) throw new Error(`balloons.glb has no Balloon_${b.name}`);
      model.removeFromParent();
      const root = new THREE.Group();
      root.add(model);
      root.position.set(b.pos[0], b.pos[2], -b.pos[1]);
      root.rotation.y = -b.yaw * Math.PI / 180;
      let color = new THREE.Color(1, 1, 1);
      model.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          if (o.name.endsWith('Body')) color = o.material.color.clone();
        }
      });
      scene.add(root);
      return {
        name: b.name, root, home: root.position.clone(), color,
        hit: b.hit.map(([x, y, z, r]) => ({ local: new THREE.Vector3(x, y, z), r, world: new THREE.Vector3() })),
        alive: true, respawnAt: 0, phase: Math.random() * 10, grow: 1,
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

  get remaining() { return this.balloons.filter((b) => b.alive).length; }

  fire(s, dt, firing) {
    this.cooldown -= dt;
    if (!firing || s.crashed) return;
    while (this.cooldown <= 0) {
      this.cooldown += FIRE_INTERVAL;
      const local = GUNS[this.gunIndex];
      this.gunIndex = 1 - this.gunIndex;
      const muzzle = local.clone().applyQuaternion(s.quat).add(s.pos);
      // Aim each gun at the convergence point straight ahead of the nose.
      const aim = new THREE.Vector3(0, 0, CONVERGE).applyQuaternion(s.quat).add(s.pos);
      const dir = aim.sub(muzzle).normalize();
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(s.quat);
      const vel = dir.multiplyScalar(MUZZLE_SPEED).addScaledVector(fwd, s.speed);
      const mesh = new THREE.Mesh(this.tracerGeo, this.tracerMat);
      mesh.position.copy(muzzle);
      mesh.lookAt(muzzle.clone().add(vel));
      this.scene.add(mesh);
      this.bullets.push({ pos: muzzle, prev: muzzle.clone(), vel, age: 0, mesh });
      this.sound.gun();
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
        b.root.position.copy(b.home);
        b.root.position.y += Math.sin(time * 0.6 + b.phase) * 1.5;
        b.root.rotation.z = Math.sin(time * 0.45 + b.phase) * 0.05;
        b.root.scale.setScalar(Math.max(0.01, b.grow));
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
      let dead = u.age > BULLET_LIFE || u.pos.y < groundAt(u.pos.x, u.pos.z);
      if (!dead) {
        for (const b of this.balloons) {
          if (!b.alive) continue;
          const sc = b.root.scale.x;
          if (b.hit.some((h) => segmentHitsSphere(u.prev, u.pos, h.world, h.r * sc))) {
            this.pop(b, time);
            dead = true;
            break;
          }
        }
      }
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

  pop(b, time) {
    b.alive = false;
    b.root.visible = false;
    b.respawnAt = time + RESPAWN;
    this.score += 1;
    this.sound.pop();
    const centre = new THREE.Vector3();
    b.hit.forEach((h) => centre.add(h.world));
    centre.divideScalar(b.hit.length);
    for (let k = 0; k < 140; k++) {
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
