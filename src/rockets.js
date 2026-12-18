// Cobra rockets: unlimited 2.75-inch rockets from the two stub-wing pods, fired on F in
// turn. Each one boosts for about a second with a glowing motor and a smoke trail, then
// coasts; it bursts on a balloon, on the ground or at the end of its flight, popping every
// balloon within the blast radius. Motor glow, smoke and fireballs share one point cloud.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { carrierVelocity } from './combat.js';

const INTERVAL = 0.25;           // s between rockets
const LAUNCH_SPEED = 40;         // m/s off the rail, on top of the helicopter's velocity
const BOOST = 280;               // m/s/s while the motor burns
export const BURN = 0.9;         // s
export const LIFE = 4.5;         // s, then it bursts in the air
export const BLAST_RADIUS = 10;  // m
const CONVERGE = 400;            // m ahead of the nose, where the two pods' lines cross
const G = 9.81;

const vertexShader = /* glsl */`
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute float size;
  attribute vec4 rgba;
  uniform float scale;
  varying vec4 vRgba;
  void main() {
    vRgba = rgba;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = size * scale / max(-mv.z, 0.1);
    #include <logdepthbuf_vertex>
  }`;

const fragmentShader = /* glsl */`
  #include <common>
  #include <logdepthbuf_pars_fragment>
  varying vec4 vRgba;
  void main() {
    #include <logdepthbuf_fragment>
    float r = length(gl_PointCoord - 0.5) * 2.0;
    if (r > 1.0) discard;
    gl_FragColor = vRgba * pow(1.0 - r, 1.3);   // premultiplied colour, soft edge
  }`;

const HOT = new THREE.Color(1.0, 0.78, 0.3), MID = new THREE.Color(1.0, 0.36, 0.04), COOL = new THREE.Color(0.45, 0.06, 0.01);
const tmpC = new THREE.Color();

// Soft round particles: 'fire' runs from a yellow core through orange to dark red and
// glows; 'smoke' is grey and fades in then out.
class Cloud {
  constructor(scene, max) {
    this.max = max;
    this.ps = [];
    this.positions = new Float32Array(max * 3);
    this.sizes = new Float32Array(max);
    this.colours = new Float32Array(max * 4);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('rgba', new THREE.BufferAttribute(this.colours, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: { scale: { value: 500 } },
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      depthWrite: false, transparent: true,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  // p: { pos, vel, life, size0, size1, kind, drag = 1, rise = 0, shade = 0.7, fadeIn = 0.12 s,
  //      opacity = 0.6 (smoke's peak) }
  add(p) {
    if (this.ps.length >= this.max) this.ps.shift();       // oldest goes first
    this.ps.push({ drag: 1, rise: 0, shade: 0.7, fadeIn: 0.12, opacity: 0.6, ...p, age: 0 });
  }

  update(dt) {
    const ps = this.ps;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.age += dt;
      if (p.age >= p.life) {
        ps.splice(i, 1);
        continue;
      }
      p.vel.multiplyScalar(Math.exp(-p.drag * dt));
      p.vel.y += p.rise * dt;
      p.pos.addScaledVector(p.vel, dt);
    }
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      const t = p.age / p.life;
      this.positions.set([p.pos.x, p.pos.y, p.pos.z], i * 3);
      this.sizes[i] = p.size0 + (p.size1 - p.size0) * Math.sqrt(t);
      let a;
      if (p.kind === 'fire') {
        const heat = 1 - t;
        if (heat > 0.6) tmpC.copy(MID).lerp(HOT, (heat - 0.6) / 0.4);
        else tmpC.copy(COOL).lerp(MID, heat / 0.6);
        a = Math.min(1, 1.6 * Math.sqrt(heat));
        tmpC.multiplyScalar(a * (1 + 0.8 * heat));
      } else {
        a = p.opacity * Math.min(1, p.age / p.fadeIn) * (1 - t) ** 1.5;
        tmpC.setRGB(p.shade, p.shade, p.shade).multiplyScalar(a);
      }
      this.colours.set([tmpC.r, tmpC.g, tmpC.b, a], i * 4);
    }
    const geo = this.points.geometry;
    geo.setDrawRange(0, ps.length);
    for (const name of ['position', 'size', 'rgba']) geo.attributes[name].needsUpdate = true;
  }
}

// A 2.75-inch rocket, 1.1 m long, pointing along +z: body, nose cone and four tail fins.
function rocketGeometry() {
  const body = new THREE.CylinderGeometry(0.035, 0.035, 0.9, 10).rotateX(Math.PI / 2);
  const nose = new THREE.ConeGeometry(0.035, 0.2, 10).rotateX(Math.PI / 2).translate(0, 0, 0.55);
  const fins = [0, 1, 2, 3].map((k) => new THREE.BoxGeometry(0.004, 0.09, 0.12)
    .translate(0, 0.06, -0.38).rotateZ(k * Math.PI / 2 + Math.PI / 4));
  return mergeGeometries([body, nose, ...fins].map((g) => g.toNonIndexed()));
}

export class Rockets {
  // combat: hit tests and blasts; audio: sounds. trailSpacing: metres between smoke puffs.
  constructor(scene, combat, audio, { maxParticles = 1500, trailSpacing = 3, light = true } = {}) {
    this.scene = scene;
    this.combat = combat;
    this.audio = audio;
    this.trailSpacing = trailSpacing;
    this.cloud = new Cloud(scene, maxParticles);
    this.geometry = rocketGeometry();
    this.material = new THREE.MeshStandardMaterial({ color: 0xd9d7cc, roughness: 0.5 });
    this.rockets = [];
    this.cooldown = 0;
    this.pod = 0;
    // One flash for the latest burst. Always in the scene (intensity 0 when idle) so it
    // never forces every material to recompile.
    this.light = light ? new THREE.PointLight(0xffa040, 0, 160, 1.6) : null;
    if (this.light) scene.add(this.light);
    this.flashAge = Infinity;
  }

  get count() { return this.rockets.length; }

  setScale(camera, bufferHeight) {
    this.cloud.material.uniforms.scale.value = bufferHeight / (2 * Math.tan(camera.fov * Math.PI / 360));
  }

  // pods: launch points in the helicopter's local space, used in turn. The first rocket
  // leaves as soon as F is pressed; held, one every INTERVAL.
  fire(s, dt, firing, pods) {
    if (!firing || s.crashed) {
      this.cooldown = Math.max(0, this.cooldown - dt);
      return;
    }
    this.cooldown -= dt;
    while (this.cooldown <= 0) {
      this.cooldown += INTERVAL;
      const start = pods[this.pod].clone().applyQuaternion(s.quat).add(s.pos);
      this.pod = (this.pod + 1) % pods.length;
      const dir = new THREE.Vector3(0, 0, CONVERGE).applyQuaternion(s.quat).add(s.pos).sub(start).normalize();
      const vel = carrierVelocity(s).addScaledVector(dir, LAUNCH_SPEED);
      const mesh = new THREE.Mesh(this.geometry, this.material);
      mesh.position.copy(start);
      mesh.lookAt(start.clone().add(dir));
      this.scene.add(mesh);
      this.rockets.push({ pos: start.clone(), prev: start.clone(), vel, dir, age: 0, mesh, trail: 0 });
      for (let k = 0; k < 3; k++) {                    // brief flash at the pod
        this.cloud.add({ pos: start.clone(), vel: vel.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(3)),
          life: 0.08, size0: 0.9, size1: 0.4, kind: 'fire', drag: 4 });
      }
      this.audio.rocket(start);
    }
  }

  update(dt, time, groundAt) {
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      r.prev.copy(r.pos);
      r.age += dt;
      const burning = r.age < BURN;
      if (burning) r.vel.addScaledVector(r.dir, BOOST * dt);
      else r.vel.y -= G * dt;
      r.pos.addScaledVector(r.vel, dt);
      r.mesh.position.copy(r.pos);
      r.mesh.lookAt(r.pos.clone().add(r.vel));
      if (burning) this.exhaust(r, dt);

      const ground = groundAt(r.pos.x, r.pos.z);
      if (r.pos.y <= ground) {
        r.pos.y = ground + 0.5;
        this.burst(r, i, time);
      } else if (this.combat.touches(r.prev, r.pos, 0.3) || r.age >= LIFE) {
        this.burst(r, i, time);
      }
    }
    this.cloud.update(dt);
    if (this.light) {
      this.flashAge += dt;
      this.light.intensity = this.flashAge < 0.6 ? 6000 * Math.exp(-this.flashAge * 9) : 0;
    }
  }

  // Motor glow at the tail every frame, and smoke puffs every trailSpacing metres along
  // the path flown this frame.
  exhaust(r, dt) {
    const back = r.vel.clone().normalize();
    const tail = r.pos.clone().addScaledVector(back, -0.6);
    this.cloud.add({ pos: tail, vel: r.vel.clone().multiplyScalar(0.2), life: 0.07, size0: 1.4, size1: 0.6, kind: 'fire', drag: 0 });
    const step = r.pos.distanceTo(r.prev);
    r.trail += step;
    while (r.trail >= this.trailSpacing) {
      r.trail -= this.trailSpacing;
      const at = r.prev.clone().lerp(r.pos, 1 - r.trail / Math.max(step, 1e-6)).addScaledVector(back, -0.8);
      this.cloud.add({ pos: at, vel: new THREE.Vector3().randomDirection().multiplyScalar(1.5), life: 2.2 + Math.random(),
        size0: 1.0, size1: 6.5, kind: 'smoke', drag: 0.8, rise: 0.6, shade: 0.72 + 0.1 * Math.random() });
    }
  }

  // The rocket bursts: fireball and boom at its position, popping balloons in range.
  burst(r, index, time) {
    this.scene.remove(r.mesh);
    this.rockets.splice(index, 1);
    this.fireball(r.pos);
    this.combat.blast(r.pos, BLAST_RADIUS, time);
  }

  // Fireball, smoke, flash (high detail) and boom at `at`. Also used when an aircraft breaks up.
  fireball(at) {
    // Smoke first so the fire draws over it; it fades in as the fireball dies.
    for (let k = 0; k < 22; k++) {
      this.cloud.add({ pos: at.clone(), vel: new THREE.Vector3().randomDirection().multiplyScalar(4 + 10 * Math.random()),
        life: 2 + 1.5 * Math.random(), size0: 4, size1: 15, kind: 'smoke', drag: 1.5, rise: 2, shade: 0.22 + 0.12 * Math.random(), fadeIn: 0.5 });
    }
    // Speeds from nothing up to ~35 m/s so the fireball is solid, not a hollow shell,
    // with a few large slow particles as its bright core.
    for (let k = 0; k < 36; k++) {
      this.cloud.add({ pos: at.clone(), vel: new THREE.Vector3().randomDirection().multiplyScalar(35 * Math.random() ** 0.7),
        life: 0.55 + 0.5 * Math.random(), size0: 5, size1: 14, kind: 'fire', drag: 3, rise: 4 });
    }
    for (let k = 0; k < 4; k++) {
      this.cloud.add({ pos: at.clone(), vel: new THREE.Vector3().randomDirection().multiplyScalar(3),
        life: 0.35 + 0.15 * Math.random(), size0: 9, size1: 18, kind: 'fire', drag: 2, rise: 3 });
    }
    if (this.light) {
      this.light.position.copy(at);
      this.flashAge = 0;
    }
    this.audio.explosion(at);
  }
}
