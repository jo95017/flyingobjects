// The green dragon model from dragon.glb: body merged by material, wings left as
// separate groups hinged at the shoulders so they can flap.

import { Vector3 } from 'three';
import { mergeByMaterial } from './merge.js';

const FLAP_AMPLITUDE = 0.55;     // radians either side of the rest pose
// View 1 on the dragon: sitting on top of its head, just in front of the horns and
// ahead of every spine, looking out over the snout (model space: x left, y up, z forward).
export const RIDER_EYE = new Vector3(0, 2.8, 3.3);
export const RIDER_PITCH = -11 * Math.PI / 180;

export class DragonModel {
  constructor(gltfScene) {
    this.root = gltfScene.getObjectByName('Dragon');
    const find = (name) => {
      const o = this.root.getObjectByName(name);
      if (!o) throw new Error(`dragon.glb is missing ${name}`);
      return o;
    };
    this.wingL = find('WingL');
    this.wingR = find('WingR');
    this.mouth = find('Mouth');
    for (const group of [find('DragonBody'), this.wingL, this.wingR]) mergeByMaterial(group);
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
    });
  }

  // phase in radians; 0 is the rest pose the target renders use.
  setFlap(phase) {
    const a = FLAP_AMPLITUDE * Math.sin(phase);
    this.wingL.rotation.z = a;       // +z is forward: positive lifts the left (+x) wing
    this.wingR.rotation.z = -a;
  }
}
