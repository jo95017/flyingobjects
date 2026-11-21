// Landscape: terrain tiles, water, trees, houses, sky, sun and fog.
// All data comes from assets/ produced by tools/terrain.py and tools/build_assets.py.

import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

// Fog = 1 - exp(-density * distance), mixed in linear light before tone mapping
// (the Blender target uses the same formula in every material). Distance is taken per
// fragment: interpolating a per-vertex distance badly overestimates it on large triangles.
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\n  varying vec3 vFogPos;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\n  vFogPos = mvPosition.xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform float fogDensity;
  varying vec3 vFogPos;
#endif`;
THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
  float fogFactor = 1.0 - exp( - fogDensity * length( vFogPos ) );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`;

async function fetchChecked(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`failed to load ${url}: ${res.status}`);
  return res;
}

export async function loadJSON(url) {
  return (await fetchChecked(url)).json();
}

async function loadF32(url) {
  return new Float32Array(await (await fetchChecked(url)).arrayBuffer());
}

function loadTexture(url) {
  return new Promise((resolve, reject) => new THREE.TextureLoader().load(url, resolve, undefined,
    () => reject(new Error(`failed to load ${url}`))));
}

// Height lookup over the mirrored, infinitely repeating terrain.
export class Heightfield {
  constructor(data, n, size, water) {
    this.data = data;
    this.n = n;
    this.size = size;
    this.water = water;
  }

  fold(v) {
    const period = 2 * this.size;
    let u = ((v + this.size / 2) % period + period) % period;
    if (u > this.size) u = period - u;
    return u;
  }

  // Three.js x, z (z points south).
  terrainAt(x, z) {
    const m = this.n - 1;
    const fx = Math.min(this.fold(x) / this.size * m, m - 1e-4);
    const fy = Math.min(this.fold(-z) / this.size * m, m - 1e-4);
    const i = Math.floor(fx), j = Math.floor(fy);
    const tx = fx - i, ty = fy - j;
    const d = this.data, n = this.n;
    return d[j * n + i] * (1 - tx) * (1 - ty) + d[j * n + i + 1] * tx * (1 - ty)
      + d[(j + 1) * n + i] * (1 - tx) * ty + d[(j + 1) * n + i + 1] * tx * ty;
  }

  groundAt(x, z) {
    return Math.max(this.terrainAt(x, z), this.water);
  }
}

function terrainGeometry(h, n, size, stride) {
  const g = Math.floor((n - 1) / stride) + 1;
  const pos = new Float32Array(g * g * 3);
  const uv = new Float32Array(g * g * 2);
  for (let j = 0; j < g; j++) {
    for (let i = 0; i < g; i++) {
      const si = i * stride, sj = j * stride;
      const k = j * g + i;
      pos[k * 3] = -size / 2 + si / (n - 1) * size;
      pos[k * 3 + 1] = h[sj * n + si];
      pos[k * 3 + 2] = -(-size / 2 + sj / (n - 1) * size);
      uv[k * 2] = si / (n - 1);
      uv[k * 2 + 1] = sj / (n - 1);
    }
  }
  const idx = new Uint32Array((g - 1) * (g - 1) * 6);
  let p = 0;
  for (let j = 0; j < g - 1; j++) {
    for (let i = 0; i < g - 1; i++) {
      const a = j * g + i;
      idx.set([a, a + 1, a + g + 1, a, a + g + 1, a + g], p);
      p += 6;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function terrainMaterial(colorMap, detailMap, size, anisotropy) {
  colorMap.colorSpace = THREE.SRGBColorSpace;
  colorMap.anisotropy = anisotropy;
  detailMap.wrapS = detailMap.wrapT = THREE.RepeatWrapping;
  detailMap.anisotropy = anisotropy;
  const mat = new THREE.MeshStandardMaterial({ map: colorMap, roughness: 0.95, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.detailMap = { value: detailMap };
    shader.uniforms.detailRepeat = { value: size / 64 };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\nuniform sampler2D detailMap;\nuniform float detailRepeat;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        diffuseColor.rgb *= 0.7 + 0.6 * texture2D( detailMap, vMapUv * detailRepeat ).r;`);
  };
  return mat;
}

const dummy = new THREE.Object3D();
const CELL = 1000;   // metres: scatter is split into square cells that can be culled by distance

// Trees or houses as InstancedMeshes, one set per CELL x CELL cell so distant cells can be
// hidden and off-screen cells frustum-culled. `tinted` names the materials that take the
// per-instance tint.
function scatter(proto, rows, tinted, shadows) {
  const group = new THREE.Group();
  const cells = new Map();
  for (let k = 0; k < rows.length / 8; k++) {
    const key = `${Math.floor(rows[k * 8] / CELL)},${Math.floor(rows[k * 8 + 1] / CELL)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(k);
  }
  const meshes = [];
  proto.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const col = new THREE.Color();
  const out = [];
  for (const [key, idx] of cells) {
    const [ci, cj] = key.split(',').map(Number);
    const cell = new THREE.Group();
    for (const src of meshes) {
      const inst = new THREE.InstancedMesh(src.geometry, src.material, idx.length);
      const tint = tinted.includes(src.material.name);
      idx.forEach((k, i) => {
        const r = rows.subarray(k * 8, k * 8 + 8);
        dummy.position.set(r[0], r[2], -r[1]);
        dummy.rotation.set(0, r[4], 0);
        dummy.scale.setScalar(r[3]);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
        if (tint) inst.setColorAt(i, col.setRGB(r[5], r[6], r[7]));
      });
      inst.castShadow = shadows;
      inst.receiveShadow = false;
      inst.computeBoundingSphere();
      cell.add(inst);
    }
    group.add(cell);
    out.push({ group: cell, x: (ci + 0.5) * CELL, z: -(cj + 0.5) * CELL });
  }
  return { group, cells: out };
}

// quality: { terrainStride, farStride, shadows, scatterRadius (m), broadleaf: prop name }
export async function buildWorld(scene, renderer, props, quality) {
  const world = await loadJSON('assets/world.json');
  const info = await loadJSON('assets/terrain/terrain.json');
  const [heights, conifer, broadleaf, houses, colorMap, detailMap, sky] = await Promise.all([
    loadF32('assets/terrain/height.bin'),
    loadF32('assets/terrain/conifer.bin'),
    loadF32('assets/terrain/broadleaf.bin'),
    loadF32('assets/terrain/houses.bin'),
    loadTexture('assets/terrain/color.png'),
    loadTexture('assets/terrain/detail.png'),
    new HDRLoader().loadAsync('assets/sky.hdr'),
  ]);
  const { hn: n, world: size, water } = info;
  if (heights.length !== n * n) throw new Error(`height.bin has ${heights.length} samples, expected ${n * n}`);

  // Sky: equirectangular HDR rendered by Blender. Blender's panorama centre looks north
  // (three -Z); three's equirect centre is +X, so turn the sphere a quarter turn.
  sky.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = sky;
  scene.environment = sky;
  scene.backgroundRotation.set(0, Math.PI / 2, 0);
  scene.environmentRotation.set(0, Math.PI / 2, 0);

  const fogColor = new THREE.Color().setRGB(...world.fog.color);
  scene.fog = new THREE.FogExp2(fogColor, world.fog.sigma);

  const aniso = renderer.capabilities.getMaxAnisotropy();
  const tmat = terrainMaterial(colorMap, detailMap, size, aniso);
  const near = new THREE.Mesh(terrainGeometry(heights, n, size, quality.terrainStride), tmat);
  near.receiveShadow = true;
  scene.add(near);
  const farGeo = terrainGeometry(heights, n, size, quality.farStride);
  for (const ta of [-1, 0, 1]) {
    for (const tb of [-1, 0, 1]) {
      if (!ta && !tb) continue;
      const m = new THREE.Mesh(farGeo, tmat);
      m.position.set(ta * size, 0, -tb * size);
      m.scale.set(ta ? -1 : 1, 1, tb ? -1 : 1);
      scene.add(m);
    }
  }

  const waterMat = new THREE.MeshStandardMaterial({ roughness: 0.06, metalness: 0 });
  waterMat.color.setRGB(...srgbToLinear([0x1c, 0x3a, 0x44]));
  const waterMesh = new THREE.Mesh(new THREE.PlaneGeometry(3 * size, 3 * size), waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.y = water;
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  const scatters = [
    scatter(props.getObjectByName('Conifer'), conifer, ['Needles'], quality.shadows),
    scatter(props.getObjectByName(quality.broadleaf), broadleaf, ['Leaves'], quality.shadows),
    scatter(props.getObjectByName('House'), houses, ['Roof'], quality.shadows),
  ];
  for (const sct of scatters) scene.add(sct.group);
  const cells = scatters.flatMap((sct) => sct.cells);
  const reach = quality.scatterRadius + CELL * Math.SQRT1_2;

  const sunDir = new THREE.Vector3(...world.sun.dirThree).normalize();
  const sun = new THREE.DirectionalLight(0xffffff, world.sun.strength);
  sun.castShadow = quality.shadows;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -120;
  sc.right = sc.top = 120;
  sc.near = 1;
  sc.far = 2000;
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  return {
    world,
    heightfield: new Heightfield(heights, n, size, water),
    // Keep the shadow box centred on what the camera is looking at.
    followSun(focus) {
      sun.target.position.copy(focus);
      sun.position.copy(focus).addScaledVector(sunDir, 1000);
    },
    // Hide tree and house cells beyond the quality's scatter radius.
    cullScatter(eye) {
      for (const c of cells) c.group.visible = Math.hypot(c.x - eye.x, c.z - eye.z) < reach;
    },
  };
}

export function srgbToLinear(rgb) {
  return rgb.map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
}
