// Dragon fire: a stream of glowing particles from the mouth, drawn as one point cloud
// with premultiplied blending. Combat tests each live particle against the balloons.

import * as THREE from 'three';

const SPEED = 70;            // m/s out of the mouth, on top of the dragon's own velocity
const DRAG = 1.2;            // 1/s: the stream slows and spreads (range ~40 m)
const LIFE = 0.9;            // s
const SIZE0 = 1.0, SIZE1 = 4.0;  // m, particle diameter at birth and death
const SPREAD = 0.07;         // rad, cone half-angle jitter
export const BURN_UNTIL = 0.75;  // fraction of life during which a particle can pop a balloon

// Distance (m) a particle travels relative to the mouth in t seconds.
export function flameReach(t) {
  return SPEED * (1 - Math.exp(-DRAG * t)) / DRAG;
}

const vertexShader = /* glsl */`
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute float size;
  attribute float heat;
  uniform float scale;
  varying float vHeat;
  void main() {
    vHeat = heat;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = size * scale / max(-mv.z, 0.1);
    #include <logdepthbuf_vertex>
  }`;

const fragmentShader = /* glsl */`
  #include <common>
  #include <logdepthbuf_pars_fragment>
  varying float vHeat;
  void main() {
    #include <logdepthbuf_fragment>
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d) * 2.0;
    if (r > 1.0) discard;
    float soft = pow(1.0 - r, 1.4);
    // yellow core when fresh, through orange to a dark red as it cools
    vec3 hot = vec3(1.0, 0.78, 0.3), mid = vec3(1.0, 0.36, 0.04), cool = vec3(0.45, 0.06, 0.01);
    vec3 c = vHeat > 0.6 ? mix(mid, hot, (vHeat - 0.6) / 0.4) : mix(cool, mid, vHeat / 0.6);
    // Premultiplied: covers the sky with flame colour instead of adding up to white;
    // the extra brightness on the hot core still glows.
    float a = soft * min(1.0, 1.6 * sqrt(vHeat));
    gl_FragColor = vec4(c * a * (1.0 + 0.8 * vHeat), a);
  }`;

export class Flames {
  constructor(scene, { max = 240, rate = 200, light = true } = {}) {
    this.max = max;
    this.rate = rate;
    this.particles = [];
    this.carry = 0;
    this.positions = new Float32Array(max * 3);
    this.sizes = new Float32Array(max);
    this.heats = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('heat', new THREE.BufferAttribute(this.heats, 1).setUsage(THREE.DynamicDrawUsage));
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
    // Glow on the dragon's head while it breathes fire. Always in the scene (intensity 0
    // when idle) so switching it on does not recompile every material.
    this.light = light ? new THREE.PointLight(0xff8a2a, 0, 40, 1.6) : null;
    if (this.light) scene.add(this.light);
  }

  get active() { return this.particles.length > 0; }

  // Pixel size of a 1 m particle at 1 m: drawing-buffer height over the view height.
  setScale(camera, bufferHeight) {
    this.material.uniforms.scale.value = bufferHeight / (2 * Math.tan(camera.fov * Math.PI / 360));
  }

  // mouth: world position; dir: unit forward; baseVel: the dragon's velocity.
  emit(mouth, dir, baseVel, dt) {
    this.carry += this.rate * dt;
    const side = new THREE.Vector3();
    while (this.carry >= 1) {
      this.carry -= 1;
      if (this.particles.length >= this.max) this.particles.shift();
      side.randomDirection().multiplyScalar(SPREAD * Math.random());
      const vel = dir.clone().add(side).normalize().multiplyScalar(SPEED * (0.85 + 0.3 * Math.random())).add(baseVel);
      // Spread the births over the frame so the stream does not come out in clumps.
      const age = Math.random() * dt;
      const pos = mouth.clone().addScaledVector(vel, age);
      this.particles.push({
        pos, prev: pos.clone(), vel, age, life: LIFE * (0.8 + 0.4 * Math.random()), grow: 0.7 + 0.6 * Math.random(),
      });
    }
  }

  update(dt, time, breathing, mouth) {
    const ps = this.particles;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.prev.copy(p.pos);
      p.age += dt;
      if (p.age >= p.life) {
        ps.splice(i, 1);
        continue;
      }
      p.vel.multiplyScalar(Math.exp(-DRAG * dt));
      p.vel.y += 3.0 * dt;                       // hot gas rises
      p.vel.x += (Math.random() - 0.5) * 60 * dt;  // and churns
      p.vel.y += (Math.random() - 0.5) * 60 * dt;
      p.vel.z += (Math.random() - 0.5) * 60 * dt;
      p.pos.addScaledVector(p.vel, dt);
    }
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      const t = p.age / p.life;
      p.size = (SIZE0 + (SIZE1 - SIZE0) * Math.sqrt(t)) * p.grow;
      this.positions.set([p.pos.x, p.pos.y, p.pos.z], i * 3);
      this.sizes[i] = p.size;
      this.heats[i] = 1 - t;
    }
    const geo = this.points.geometry;
    geo.setDrawRange(0, ps.length);
    for (const name of ['position', 'size', 'heat']) geo.attributes[name].needsUpdate = true;

    if (this.light) {
      this.light.position.copy(mouth);
      this.light.intensity = breathing ? 120 * (0.8 + 0.2 * Math.sin(time * 37) * Math.sin(time * 23)) : 0;
    }
  }

  // Particles young enough to burn, as segments for hit testing.
  *burning() {
    for (const p of this.particles) if (p.age < BURN_UNTIL * p.life) yield p;
  }
}
