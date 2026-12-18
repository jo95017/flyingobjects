// Camera views on number keys 1-9. Chase and cockpit mirror camera_pose() in tools/build_assets.py.

import * as THREE from 'three';
import { forward, up as upOf } from './flight.js';

export const VIEW_NAMES = {
  1: 'Cockpit', 2: 'Chase', 3: 'Left', 4: 'Front', 5: 'Right', 6: 'Above', 7: 'Below', 8: 'Fly-by', 9: 'Orbit',
};

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const f = new THREE.Vector3();
const flat = new THREE.Vector3();
const side = new THREE.Vector3();
const u = new THREE.Vector3();
const target = new THREE.Vector3();
const m = new THREE.Matrix4();

export class Views {
  constructor(camera, world) {
    this.camera = camera;
    this.pilotEye = new THREE.Vector3(...world.eye);
    this.pilotPitch = world.cockpitPitch * Math.PI / 180;
    this.eye = this.pilotEye;
    this.cockpitPitch = this.pilotPitch;
    this.fov = world.fov;
    this.view = 2;
    this.flyby = null;
    this.orbit = 0;
  }

  set(view) {
    this.view = view;
    this.flyby = null;
  }

  get isCockpit() { return this.view === 1; }

  // View 1 from a rider on the dragon's back (eye in model space, pitch in radians), or
  // back in the aeroplane's cockpit when called with no arguments.
  setRider(eye, pitch) {
    this.eye = eye ?? this.pilotEye;
    this.cockpitPitch = pitch ?? this.pilotPitch;
  }

  // While wrecked: a spectator camera at `offset` from `P` (the parachute or the falling
  // dragon), watching it, never under the ground.
  watch(P, offset, groundAt) {
    const cam = this.camera;
    cam.up.copy(WORLD_UP);
    cam.position.copy(P).add(offset);
    cam.position.y = Math.max(cam.position.y, groundAt(cam.position.x, cam.position.z) + 2);
    cam.lookAt(P);
    if (cam.fov !== 50 || cam.near !== 0.5) {
      cam.fov = 50;
      cam.near = 0.5;
      cam.updateProjectionMatrix();
    }
  }

  update(s, dt, groundAt) {
    const cam = this.camera;
    const P = s.pos;
    forward(s, f);
    flat.set(f.x, 0, f.z);
    if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1);
    flat.normalize();
    side.crossVectors(flat, WORLD_UP).normalize();   // points to the aeroplane's right
    let fov = 50;
    cam.up.copy(WORLD_UP);

    switch (this.view) {
      case 1: {
        upOf(s, u);
        cam.position.copy(this.eye).applyQuaternion(s.quat).add(P);
        const c = Math.cos(this.cockpitPitch), sn = Math.sin(this.cockpitPitch);
        const back = f.clone().multiplyScalar(c).addScaledVector(u, sn).negate();
        const camUp = u.clone().multiplyScalar(c).addScaledVector(f, -sn);
        const rightV = new THREE.Vector3().crossVectors(camUp, back);
        cam.quaternion.setFromRotationMatrix(m.makeBasis(rightV, camUp, back));
        fov = this.fov.cockpit;
        break;
      }
      case 2:
        cam.position.copy(P).addScaledVector(flat, -20).addScaledVector(WORLD_UP, 5);
        target.copy(P).addScaledVector(flat, 30).addScaledVector(WORLD_UP, 1);
        cam.lookAt(target);
        fov = this.fov.chase;
        break;
      case 3:
      case 5: {
        const sign = this.view === 3 ? -1 : 1;
        cam.position.copy(P).addScaledVector(side, 24 * sign).addScaledVector(WORLD_UP, 2).addScaledVector(flat, -2);
        cam.lookAt(P);
        break;
      }
      case 4:
        cam.position.copy(P).addScaledVector(flat, 26).addScaledVector(WORLD_UP, 3);
        cam.lookAt(P);
        break;
      case 6:
        cam.position.copy(P).addScaledVector(WORLD_UP, 34).addScaledVector(flat, -4);
        cam.up.copy(flat);
        cam.lookAt(P);
        break;
      case 7:
        cam.position.copy(P).addScaledVector(WORLD_UP, -26).addScaledVector(flat, -4);
        cam.up.copy(flat);
        cam.lookAt(P);
        break;
      case 8: {
        // Fixed spectator placed ahead and to the side; re-placed once the aeroplane is well past.
        if (!this.flyby || this.flyby.distanceTo(P) > 420) {
          this.flyby = P.clone().addScaledVector(f, 260).addScaledVector(side, 35);
          this.flyby.y = Math.max(this.flyby.y - 8, groundAt(this.flyby.x, this.flyby.z) + 4);
        }
        cam.position.copy(this.flyby);
        cam.lookAt(P);
        fov = 40;
        break;
      }
      case 9: {
        this.orbit += dt * 0.35;
        cam.position.copy(P).add(new THREE.Vector3(Math.cos(this.orbit) * 30, 7, Math.sin(this.orbit) * 30));
        cam.lookAt(P);
        break;
      }
      default:
        throw new Error(`unknown view ${this.view}`);
    }

    // Never let an external camera dip under the ground.
    if (this.view !== 1) {
      const floor = groundAt(cam.position.x, cam.position.z) + 2;
      if (cam.position.y < floor) {
        cam.position.y = floor;
        if (this.view !== 6 && this.view !== 7) cam.lookAt(P);
      }
    }
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    const nearPlane = this.view === 1 ? 0.05 : 0.5;
    if (cam.near !== nearPlane) {
      cam.near = nearPlane;
      cam.updateProjectionMatrix();
    }
  }
}
