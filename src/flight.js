// Arcade flight model with automatic (coordinated) rudder.
// Three.js axes: x east, y up, z south. Aeroplane local axes: x = left, y = up, z = forward.

import { Quaternion, Vector3, Matrix4 } from 'three';

export const G = 9.81;
const DRAG = 0.0012;               // per metre
const MAX_THRUST = DRAG * 110 * 110; // full throttle: level top speed ~110 m/s
export const CRUISE_THROTTLE = (85 / 110) ** 2;   // level cruise ~85 m/s
const THROTTLE_RATE = 0.5;         // per second while = or - is held
const STALL = 40;                  // m/s, below this the nose drops
const PITCH_RATE = 0.9;            // rad/s at full stick
const ROLL_RATE = 2.2;
const STICK_LAG = 8;               // 1/s smoothing of the keyboard stick

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);
const tmpQ = new Quaternion();
const tmpV = new Vector3();

// Quaternion for heading (clockwise from north), pitch (nose up) and bank (right wing down), degrees.
export function poseQuat(heading, pitch, bank) {
  const ps = heading * Math.PI / 180, th = pitch * Math.PI / 180, ph = bank * Math.PI / 180;
  const f = new Vector3(Math.sin(ps) * Math.cos(th), Math.sin(th), -Math.cos(ps) * Math.cos(th));
  const u0 = new Vector3(-Math.sin(ps) * Math.sin(th), Math.cos(th), Math.cos(ps) * Math.sin(th));
  const r0 = new Vector3().crossVectors(f, u0);
  const u = u0.clone().multiplyScalar(Math.cos(ph)).addScaledVector(r0, Math.sin(ph));
  const r = r0.clone().multiplyScalar(Math.cos(ph)).addScaledVector(u0, -Math.sin(ph));
  const m = new Matrix4().makeBasis(r.negate(), u, f);
  return new Quaternion().setFromRotationMatrix(m);
}

export function createFlight({ pos, heading, pitch = 0, bank = 0, speed = 85 }) {
  return {
    pos: new Vector3(...pos),
    quat: poseQuat(heading, pitch, bank),
    speed,
    throttle: CRUISE_THROTTLE,
    vy: 0,
    turnRate: 0,
    stick: { pitch: 0, roll: 0 },
    crashed: false,
  };
}

export function forward(s, out = new Vector3()) { return out.copy(Z).applyQuaternion(s.quat); }
export function up(s, out = new Vector3()) { return out.copy(Y).applyQuaternion(s.quat); }
export function right(s, out = new Vector3()) { return out.copy(X).negate().applyQuaternion(s.quat); }

// Bank angle (rad, right wing down positive) and pitch angle (rad, nose up positive).
export function attitude(s) {
  const f = forward(s), r = right(s);
  const pitch = Math.asin(Math.max(-1, Math.min(1, f.y)));
  const bank = Math.atan2(-r.y, up(s).y);
  return { pitch, bank };
}

// input: { pitch: -1..1 (+1 nose up), roll: -1..1 (+1 roll right), throttle: -1, 0 or +1 (optional) }
// groundAt(x, z) gives the surface height under a point.
export function step(s, input, dt, groundAt) {
  if (s.crashed) return s;
  const k = Math.min(1, dt * STICK_LAG);
  s.stick.pitch += (input.pitch - s.stick.pitch) * k;
  s.stick.roll += (input.roll - s.stick.roll) * k;
  s.throttle = Math.max(0, Math.min(1, s.throttle + (input.throttle ?? 0) * THROTTLE_RATE * dt));

  let pitchRate = s.stick.pitch * PITCH_RATE;
  if (s.speed < STALL) pitchRate -= (STALL - s.speed) * 0.06;

  // Body rotations: nose up is a negative rotation about local +X; roll right is positive about +Z.
  s.quat.multiply(tmpQ.setFromAxisAngle(X, -pitchRate * dt));
  s.quat.multiply(tmpQ.setFromAxisAngle(Z, s.stick.roll * ROLL_RATE * dt));

  // Automatic rudder: a coordinated turn from the bank angle.
  const { pitch, bank } = attitude(s);
  const b = Math.max(-1.4, Math.min(1.4, bank));
  s.turnRate = (G * Math.tan(b) / Math.max(s.speed, 20)) * Math.cos(pitch);
  s.quat.premultiply(tmpQ.setFromAxisAngle(Y, -s.turnRate * dt)).normalize();

  s.speed += (MAX_THRUST * s.throttle - DRAG * s.speed * s.speed - G * Math.sin(pitch)) * dt;
  s.speed = Math.max(25, s.speed);

  forward(s, tmpV);
  s.vy = tmpV.y * s.speed;
  s.pos.addScaledVector(tmpV, s.speed * dt);

  if (s.pos.y - groundAt(s.pos.x, s.pos.z) < 1.2) s.crashed = true;
  return s;
}

export function instruments(s) {
  const f = forward(s);
  const { pitch, bank } = attitude(s);
  let heading = Math.atan2(f.x, -f.z) * 180 / Math.PI;
  if (heading < 0) heading += 360;
  return {
    speedKt: s.speed * 1.944,
    altFt: s.pos.y * 3.281,
    headingDeg: heading,
    vsiFpm: s.vy * 196.85,
    pitchDeg: pitch * 180 / Math.PI,
    bankDeg: bank * 180 / Math.PI,
    turnRate: s.turnRate * 180 / Math.PI,
  };
}
