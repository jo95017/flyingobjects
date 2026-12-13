// The AH-1W SuperCobra model from cobra.glb: body merged by material, rotors left as
// separate groups so they can spin, faint blur discs that fade in as the rotors run up,
// and empties at the gun muzzle and the two rocket pods.

import { Vector3 } from 'three';
import { mergeByMaterial } from './merge.js';

export const MAIN_ROTOR_HZ = 5.4;    // revolutions per second (about 324 rpm, as the real one)
export const TAIL_ROTOR_HZ = 27;
export const BLUR_OPACITY = 0.16;    // blur discs at full rotor speed
const SPIN_UP = 0.8;                 // fraction of full speed per second
const SPIN_DOWN = 0.25;
// View 1 on the Cobra: the gunner's seat in the front cockpit (model space: x left, y up, z forward).
export const GUNNER_EYE = new Vector3(0, 0.68, 2.95);
export const GUNNER_PITCH = -8 * Math.PI / 180;

export class CobraModel {
  constructor(gltfScene) {
    this.root = gltfScene.getObjectByName('Cobra');
    if (!this.root) throw new Error('cobra.glb is missing Cobra');
    const find = (name) => {
      const o = this.root.getObjectByName(name);
      if (!o) throw new Error(`cobra.glb is missing ${name}`);
      return o;
    };
    this.mainRotor = find('MainRotor');
    this.tailRotor = find('TailRotor');
    this.muzzle = find('GunMuzzle');
    this.pods = [find('RocketL'), find('RocketR')];
    const blurs = [find('MainRotorBlur'), find('TailRotorBlur')];
    for (const group of [find('CobraBody'), this.mainRotor, this.tailRotor]) mergeByMaterial(group);
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      if (['CobraGlass', 'CobraRotorBlur'].includes(o.material.name)) {
        o.material.transparent = true;
        o.material.depthWrite = false;
        o.castShadow = false;
        o.renderOrder = 2;
      }
    });
    this.blurMaterial = blurs[0].material;      // both discs share it
    this.spin = 1;                              // rotor speed, fraction of full
  }

  // Run the rotors up (running) or let them wind down, and turn them for dt seconds.
  update(dt, running) {
    this.spin = running
      ? Math.min(1, this.spin + SPIN_UP * dt)
      : Math.max(0, this.spin - SPIN_DOWN * dt);
    const turn = 2 * Math.PI * this.spin * dt;
    // Anticlockwise seen from above: positive about the model's up axis.
    this.mainRotor.rotation.y = (this.mainRotor.rotation.y + turn * MAIN_ROTOR_HZ) % (2 * Math.PI);
    this.tailRotor.rotation.x = (this.tailRotor.rotation.x + turn * TAIL_ROTOR_HZ) % (2 * Math.PI);
    this.blurMaterial.opacity = BLUR_OPACITY * this.spin;
  }
}
