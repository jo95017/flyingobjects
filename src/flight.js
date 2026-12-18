// Three flight models sharing one state, all with an automatic (coordinated) rudder:
//  - arcade (default): the aeroplane flies exactly where the nose points;
//  - realistic: lift and drag from angle of attack, a real stall with wing drop and
//    spin, control authority that grows with airspeed. Toggle with setRealistic();
//  - dragon: throttle sets the airspeed down to a hover; it never stalls. When slow it
//    levels itself, the stick climbs or descends and left/right turns on the spot.
//    Toggle with setDragon(); it takes precedence over realistic;
//  - helicopter (the Cobra): the throttle is the collective (half holds a hover), the stick
//    tilts the rotor and the helicopter goes the way it leans, levelling itself when let go.
//    In a hover left/right turns on the spot; at speed it banks into turns. A gentle
//    touchdown lands on the skids. Toggle with setHeli(); it takes precedence over both.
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

// Realistic model: a light fighter, 3000 kg, 22 m2 wing.
const MASS = 3000;
const WING_AREA = 22;
const CL0 = 0.15;                  // lift coefficient at zero angle of attack
const CL_SLOPE = 5.0;              // per radian
export const ALPHA_CRIT = 0.26;    // rad (~15 deg): the wing stalls beyond this
const CD0 = 0.025;
const K_INDUCED = 0.045;
const T_MAX = 4620;                // N, static thrust at full throttle, falling with speed
const Q_REF = 0.5 * 1.1 * 85 * 85; // dynamic pressure at cruise: control authority scale
const ALPHA_TRIM = 0.04;           // hands-off angle of attack: about level cruise
const ALPHA_STICK = 0.32;          // full back stick asks for ALPHA_TRIM + this: holding it stalls the wing
const SUBSTEP = 1 / 120;

// Dragon.
export const DRAGON_MAX_SPEED = 45;   // m/s at full throttle
const DRAGON_ACCEL = 0.7;          // 1/s, how quickly airspeed follows the throttle
const DRAGON_CLIMB = 8;            // m/s straight up or down at full stick in a hover
const DRAGON_SPIN = 1.1;           // rad/s turning on the spot at full stick

// Helicopter.
export const HOVER_COLLECTIVE = 0.5;
export const HELI_MAX_SPEED = 80;  // m/s (155 kt), level flight with the stick held fully forward
const HELI_CRUISE = 40;            // m/s, the most speed carried over when switching to it
const HELI_TILT_RATE = 1.0;        // rad/s at full stick; with the levelling below, full stick holds 0.5 rad
const HELI_BANK_RATE = 1.6;        // full stick at speed holds 0.8 rad of bank
const HELI_LEVEL = 2.0;            // 1/s, how hard it levels itself
const HELI_SPIN = 1.2;             // rad/s turning on the spot at full stick in a hover
const HELI_KV = 1.0;               // 1/s vertical damping: climb or sink ~10 m/s at full or no collective
const HELI_KSIDE = 1.5;            // 1/s sideslip damping
const HELI_DRAG = G * Math.tan(HELI_TILT_RATE / HELI_LEVEL) / (HELI_MAX_SPEED * HELI_MAX_SPEED);
export const HELI_SKID = 1.45;     // m from the model origin down to the bottom of the skids
const LAND_SINK = 4;               // m/s, the fastest descent that lands rather than crashes
const LAND_SPEED = 12;             // m/s across the ground
const LAND_TILT = 0.35;            // rad of pitch or bank

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);
const tmpQ = new Quaternion();
const tmpV = new Vector3();
const tmpU = new Vector3();
const tmpF = new Vector3();
const tmpR = new Vector3();
const tmpA = new Vector3();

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
    realistic: false,
    vel: new Vector3(0, 0, 1).applyQuaternion(poseQuat(heading, pitch, bank)).multiplyScalar(speed),
    rates: { pitch: 0, roll: 0, yaw: 0 },   // body rates, rad/s: nose up, roll right, yaw right
    alpha: 0,
    stall: 0,                               // 0 = flying, 1 = fully stalled
    dropDir: 0,                             // which wing drops in a stall: +1 right, -1 left
    dragon: false,
    climb: 0,                               // dragon: vertical speed from flapping in a hover, m/s
    hover: 0,                               // dragon and helicopter: 0 = flying, 1 = hovering
    heli: false,
    landed: false,                          // helicopter: resting on its skids
    damage: 0,                              // lightning zaps taken (see damage.js); a restart clears it
  };
}

// Switch models in flight, carrying the current speed over.
export function setRealistic(s, on) {
  if (on === s.realistic) return;
  if (s.dragon || s.heli) {    // only remembered; it applies when the aeroplane is back
    s.realistic = on;
    return;
  }
  if (on) {
    forward(s, s.vel).multiplyScalar(s.speed);
    s.rates.pitch = s.rates.roll = s.rates.yaw = 0;
  } else {
    s.speed = Math.max(25, s.vel.length());
    s.alpha = s.stall = s.dropDir = 0;
  }
  s.realistic = on;
}

// Swap between the aeroplane and the dragon in flight. The dragon keeps the speed
// (up to its maximum); the aeroplane leaves a hover at cruise speed.
export function setDragon(s, on) {
  if (on === s.dragon) return;
  if (on) {
    s.speed = Math.min(s.realistic ? s.vel.length() : s.speed, DRAGON_MAX_SPEED);
    s.throttle = s.speed / DRAGON_MAX_SPEED;
    s.climb = 0;
  } else {
    s.speed = Math.max(s.speed, 85);
    s.throttle = CRUISE_THROTTLE;
    forward(s, s.vel).multiplyScalar(s.speed);
    s.rates.pitch = s.rates.roll = s.rates.yaw = 0;
    s.hover = 0;
  }
  s.alpha = s.stall = s.dropDir = 0;
  s.dragon = on;
}

// Swap between the aeroplane (or the dragon) and the helicopter in flight. The helicopter
// keeps the current speed up to HELI_CRUISE, level and with the collective at hover; the
// aeroplane leaves it at cruise speed.
export function setHeli(s, on) {
  if (on === s.heli) return;
  if (on) {
    const speed = Math.min(s.realistic && !s.dragon ? s.vel.length() : s.speed, HELI_CRUISE);
    flatForward(s, tmpF);
    s.vel.copy(tmpF).multiplyScalar(speed);
    s.speed = speed;
    s.throttle = HOVER_COLLECTIVE;
    s.dragon = false;
    s.climb = 0;
    s.landed = false;
  } else {
    s.speed = Math.max(s.speed, 85);
    s.throttle = CRUISE_THROTTLE;
    forward(s, s.vel).multiplyScalar(s.speed);
    s.rates.pitch = s.rates.roll = s.rates.yaw = 0;
    s.hover = 0;
    s.landed = false;
  }
  s.alpha = s.stall = s.dropDir = 0;
  s.heli = on;
}

const smoothstep = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Lift and drag coefficients against angle of attack, with a stall past ALPHA_CRIT
// that falls back to flat-plate lift.
export function aero(alpha) {
  const stall = smoothstep(ALPHA_CRIT, ALPHA_CRIT + 0.08, Math.abs(alpha));
  const cl = (CL0 + CL_SLOPE * alpha) * (1 - stall) + 1.1 * Math.sin(2 * alpha) * stall;
  const cd = CD0 + K_INDUCED * cl * cl + 1.3 * Math.sin(alpha) ** 2 * stall;
  return { cl, cd, stall };
}

export function forward(s, out = new Vector3()) { return out.copy(Z).applyQuaternion(s.quat); }
export function up(s, out = new Vector3()) { return out.copy(Y).applyQuaternion(s.quat); }
export function right(s, out = new Vector3()) { return out.copy(X).negate().applyQuaternion(s.quat); }

// Horizontal unit vector along the nose (north if the nose points straight up or down).
function flatForward(s, out) {
  forward(s, out).setY(0);
  return out.lengthSq() > 1e-6 ? out.normalize() : out.set(0, 0, -1);
}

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
  if (s.heli) return stepHeli(s, dt, groundAt);
  if (s.dragon) return stepDragon(s, dt, groundAt);
  return s.realistic ? stepRealistic(s, dt, groundAt) : stepArcade(s, dt, groundAt);
}

function stepArcade(s, dt, groundAt) {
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

function stepDragon(s, dt, groundAt) {
  const h = 1 - smoothstep(4, 16, s.speed);           // hover blend
  s.hover = h;
  let { pitch, bank } = attitude(s);

  // On the wing it flies like the arcade aeroplane; in a hover the nose and wings level
  // themselves and the stick works the climb and the spin instead.
  const pitchRate = s.stick.pitch * PITCH_RATE * (1 - 0.8 * h) - h * 1.5 * pitch;
  const rollRate = s.stick.roll * 1.8 * (1 - h) - h * 2.5 * bank;
  s.quat.multiply(tmpQ.setFromAxisAngle(X, -pitchRate * dt));
  s.quat.multiply(tmpQ.setFromAxisAngle(Z, rollRate * dt));
  ({ pitch, bank } = attitude(s));
  const b = clamp(bank, -1.4, 1.4);
  s.turnRate = (1 - h) * (G * Math.tan(b) / Math.max(s.speed, 12)) * Math.cos(pitch) + h * s.stick.roll * DRAGON_SPIN;
  s.quat.premultiply(tmpQ.setFromAxisAngle(Y, -s.turnRate * dt)).normalize();

  // Airspeed follows the throttle; diving adds a little, climbing costs a little.
  const target = s.throttle * DRAGON_MAX_SPEED;
  s.speed += ((target - s.speed) * DRAGON_ACCEL - 0.5 * G * Math.sin(pitch) * (1 - h)) * dt;
  s.speed = clamp(s.speed, 0, DRAGON_MAX_SPEED * 1.4);
  s.climb += (h * s.stick.pitch * DRAGON_CLIMB - s.climb) * Math.min(1, dt * 3);

  forward(s, tmpV);
  s.pos.addScaledVector(tmpV, s.speed * dt);
  s.pos.y += s.climb * dt;
  s.vy = tmpV.y * s.speed + s.climb;
  s.alpha = s.stall = 0;

  if (s.pos.y - groundAt(s.pos.x, s.pos.z) < 1.5) s.crashed = true;
  return s;
}

function stepHeli(s, dt, groundAt) {
  const vh = Math.hypot(s.vel.x, s.vel.z);
  const h = 1 - smoothstep(8, 20, vh);                // hover blend
  s.hover = h;
  let { pitch, bank } = attitude(s);

  // Attitude: the stick asks for a tilt and it levels itself when let go. In a hover the
  // wings stay level and left/right works the tail rotor instead. On the skids it sits level.
  const stick = s.landed ? 0 : 1;
  const pitchRate = stick * s.stick.pitch * HELI_TILT_RATE - HELI_LEVEL * pitch;
  const rollRate = stick * s.stick.roll * HELI_BANK_RATE * (1 - h) - HELI_LEVEL * bank;
  s.quat.multiply(tmpQ.setFromAxisAngle(X, -pitchRate * dt));
  s.quat.multiply(tmpQ.setFromAxisAngle(Z, rollRate * dt));
  ({ pitch, bank } = attitude(s));
  const b = clamp(bank, -1.4, 1.4);
  s.turnRate = stick * ((1 - h) * G * Math.tan(b) / Math.max(vh, 12) + h * s.stick.roll * HELI_SPIN);
  s.quat.premultiply(tmpQ.setFromAxisAngle(Y, -s.turnRate * dt)).normalize();

  // Rotor thrust along the body's up axis, scaled so the collective alone sets the climb
  // whatever the tilt (arcade); the tilt then pushes it the way it leans.
  up(s, tmpU);
  const thrust = G * (s.throttle / HOVER_COLLECTIVE) / Math.max(tmpU.y, 0.5);
  tmpA.copy(tmpU).multiplyScalar(thrust);
  tmpA.y -= G;
  flatForward(s, tmpF);
  tmpR.crossVectors(tmpF, Y);                          // horizontal, to the right
  const vf = s.vel.dot(tmpF), vr = s.vel.dot(tmpR);
  tmpA.addScaledVector(tmpF, -HELI_DRAG * Math.abs(vf) * vf);
  tmpA.addScaledVector(tmpR, -(HELI_KSIDE + HELI_DRAG * Math.abs(vr)) * vr);
  tmpA.y -= HELI_KV * s.vel.y;
  s.vel.addScaledVector(tmpA, dt);
  s.pos.addScaledVector(s.vel, dt);

  // Ground: a gentle, level touchdown lands on the skids; anything else is a crash.
  const floor = groundAt(s.pos.x, s.pos.z) + HELI_SKID;
  if (s.pos.y < floor) {
    const gentle = s.vel.y > -LAND_SINK && vh < LAND_SPEED
      && Math.abs(pitch) < LAND_TILT && Math.abs(bank) < LAND_TILT;
    if (gentle) {
      s.pos.y = floor;
      s.vel.y = Math.max(0, s.vel.y);
      const friction = Math.exp(-4 * dt);
      s.vel.x *= friction;
      s.vel.z *= friction;
      s.landed = true;
    } else {
      s.crashed = true;
    }
  } else {
    s.landed = s.landed && s.pos.y < floor + 0.05;
  }
  s.speed = s.vel.length();
  s.vy = s.vel.y;
  return s;
}

const qInv = new Quaternion();
const vb = new Vector3();
const vhat = new Vector3();
const leftW = new Vector3();
const fwdW = new Vector3();
const liftDir = new Vector3();
const acc = new Vector3();

function stepRealistic(s, dt, groundAt) {
  const n = Math.max(1, Math.ceil(dt / SUBSTEP));
  const h = dt / n;
  const headingBefore = Math.atan2(s.vel.x, -s.vel.z);
  for (let i = 0; i < n && !s.crashed; i++) {
    const v = Math.max(s.vel.length(), 1);
    vhat.copy(s.vel).divideScalar(v);
    vb.copy(s.vel).applyQuaternion(qInv.copy(s.quat).invert());
    const alpha = Math.atan2(-vb.y, vb.z);
    const beta = Math.atan2(vb.x, vb.z);           // + = sliding towards the left wing
    const rho = 1.225 * Math.exp(-s.pos.y / 8500);
    const qbar = 0.5 * rho * v * v;
    const qn = Math.max(qbar / Q_REF, 0.03);
    const { cl, cd, stall } = aero(alpha);

    // Forces (world frame).
    leftW.copy(X).applyQuaternion(s.quat);
    fwdW.copy(Z).applyQuaternion(s.quat);
    liftDir.crossVectors(vhat, leftW).normalize();
    const thrust = s.throttle * T_MAX * clamp(1.4 - v / 200, 0.3, 1.4);
    acc.copy(fwdW).multiplyScalar(thrust)
      .addScaledVector(liftDir, cl * qbar * WING_AREA)
      .addScaledVector(vhat, -cd * qbar * WING_AREA)
      .addScaledVector(leftW, -0.8 * beta * qbar * WING_AREA)
      .divideScalar(MASS);
    acc.y -= G;
    s.vel.addScaledVector(acc, h);
    s.pos.addScaledVector(s.vel, h);

    // Stall: one wing drops (and keeps dropping, a spin) until the angle of attack comes down.
    if (stall > 0.2 && s.dropDir === 0) {
      s.dropDir = Math.abs(s.rates.roll) > 0.05 ? Math.sign(s.rates.roll)
        : Math.abs(beta) > 0.01 ? -Math.sign(beta) : (Math.random() < 0.5 ? -1 : 1);
    } else if (stall < 0.05) {
      s.dropDir = 0;
    }

    // Moments: the elevator asks for an angle of attack, the wing and tail push back;
    // authority and damping scale with dynamic pressure.
    const r = s.rates;
    const alphaCmd = ALPHA_TRIM + s.stick.pitch * ALPHA_STICK;
    const sq = Math.sqrt(qn);
    r.pitch += (qn * 30 * (alphaCmd - alpha) - 7 * sq * r.pitch) * h;
    r.roll += (qn * 12.6 * s.stick.roll - 6 * sq * (1 - 2.2 * stall) * r.roll + s.dropDir * qn * 25 * stall) * h;
    // Automatic rudder: limited authority to cancel sideslip, which a spin can overpower.
    r.yaw += (qn * clamp(-25 * beta, -3, 3) - 3 * sq * r.yaw + s.dropDir * qn * 6 * stall) * h;
    r.pitch = clamp(r.pitch, -2, 2);
    r.roll = clamp(r.roll, -4, 4);
    r.yaw = clamp(r.yaw, -2, 2);
    s.quat.multiply(tmpQ.setFromAxisAngle(X, -r.pitch * h));
    s.quat.multiply(tmpQ.setFromAxisAngle(Y, -r.yaw * h));
    s.quat.multiply(tmpQ.setFromAxisAngle(Z, r.roll * h)).normalize();

    s.alpha = alpha;
    s.stall = stall;
    if (s.pos.y - groundAt(s.pos.x, s.pos.z) < 1.2) s.crashed = true;
  }
  s.speed = s.vel.length();
  s.vy = s.vel.y;
  let dpsi = Math.atan2(s.vel.x, -s.vel.z) - headingBefore;
  dpsi = Math.atan2(Math.sin(dpsi), Math.cos(dpsi));
  s.turnRate = dt > 0 ? dpsi / dt : 0;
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
