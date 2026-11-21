// Merge a model's meshes that share a material into one mesh each: fewer draw calls,
// same picture. Meshes whose attribute layouts differ stay in separate groups.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

function signature(geo) {
  return `${geo.index ? 'i' : 'n'}:${Object.keys(geo.attributes).sort().join(',')}`;
}

// Replaces the mesh children of `root` in place. Returns the number of meshes removed.
export function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const groups = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || Array.isArray(o.material)) return;
    const key = `${o.material.uuid}|${signature(o.geometry)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  });
  let removed = 0;
  for (const meshes of groups.values()) {
    if (meshes.length < 2) continue;
    const geos = meshes.map((m) => m.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(toRoot, m.matrixWorld)));
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;                       // incompatible attributes: leave them alone
    const first = meshes[0];
    const mesh = new THREE.Mesh(merged, first.material);
    mesh.name = first.name;
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.renderOrder = first.renderOrder;
    root.add(mesh);
    for (const m of meshes) m.removeFromParent();
    removed += meshes.length - 1;
  }
  return removed;
}
