// Captain Gasbag, the balloon-rustling airship: the second baddy. A fat cartoon blimp in
// red-and-cream stripes, with big eyes, a moustache and a little pirate flag. He never
// harms the player; he steals balloons. He putters slowly to the nearest free balloon,
// climbing over the terrain ahead, hovers above it, lowers a hook and reels it up, and
// carries his haul dangling under the gondola (Combat.capture). When the player comes
// close he fires a slow missile from the gondola now and then (missile.js). Guns, dragon fire and
// rockets hit him through Combat.targets; at zero hit points he deflates with a raspberry,
// lets every balloon go home (Combat.release) and comes back from the map edge RESPAWN
// seconds later.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { segmentHitsSphere } from './combat.js';
import { fireStep, FIRST_SHOT } from './missile.js';

export const SPEED = 15;          // m/s, slow and stately
export const HOVER_ABOVE = 45;    // m, he hovers this far above the balloon he is stealing
const CLIMB = 6;                  // m/s, up or down
const TURN = 0.6;                 // rad/s
const CLEARANCE = 80;             // m above the terrain ahead while cruising
const LOOKAHEAD = [0, 100, 200, 300];   // m ahead where he checks the ground
const NEAR = 150;                 // m, closer than this to the balloon he stops looking ahead
export const ARRIVE = 2;          // m from the hover point where he starts lowering the hook
export const REACH_XZ = 8;        // m sideways the hook can reach
export const REACH_Y = 60;        // m of line
const LINE_SPEED = 8;             // m/s the hook goes down
const GRAB = 6;                   // m above a balloon's centre where the hook takes hold
export const REEL_TIME = 3;       // s to reel a hooked balloon up to its place in the haul
export const HP = 30;             // hit points
export const HIT_GAP = 0.1;       // s, bullet or flame hits closer together than this count once
export const BLAST_DAMAGE = 6;    // hit points a rocket blast takes
export const DEFLATE_TIME = 4;    // s of comic deflation
export const RESPAWN = 60;        // s after deflating until he comes back
export const ARRIVE_DIST = 2500;  // m from the player where he first appears
const SPAWN_HEIGHT = 300;         // m above the ground where he appears
const LENGTH = 28;                // m, half the envelope's length
const RADIUS = 11;                // m, the envelope's radius
const GONDOLA_Y = -15;            // m below the envelope's centre
const HOOK_Y = GONDOLA_Y - 1.5;   // the lines hang from the bottom of the gondola
const PUFFS = 6;                  // smoke puffs in the pool, one per hit
const PUFF_TIME = 0.9;            // s

const tmpV = new THREE.Vector3();

// A balloon he can go after: still up and not already in his haul.
export const isFree = (b) => b.alive && !b.captured;

// The free balloon nearest to `pos`, or null when there are none.
export function nearestFree(balloons, pos) {
  let best = null, bestDist = Infinity;
  for (const b of balloons) {
    if (!isFree(b)) continue;
    const d = b.root.position.distanceTo(pos);
    if (d < bestDist) { best = b; bestDist = d; }
  }
  return best;
}

// Can a hook lowered from `from` reach a balloon at `at`? Only straight down, within the line.
export function inReach(from, at) {
  const dy = from.y - at.y;
  return Math.hypot(from.x - at.x, from.z - at.z) <= REACH_XZ && dy >= 0 && dy <= REACH_Y;
}

// Where the k-th captured balloon hangs, in the airship's local space: a spiral of slots
// under the gondola, lines of three lengths so neighbours do not bump.
export function cargoSlot(k) {
  const a = k * 2.4, r = k ? 13 * Math.sqrt(k) : 0;
  return new THREE.Vector3(Math.sin(a) * r, HOOK_Y - 30 - 5 * (k % 3), Math.cos(a) * r);
}

// A random point on the edge of the square map, `size` metres across (y left at 0).
export function edgePoint(size, rand = Math.random) {
  const half = size / 2, t = rand() * 4, side = Math.floor(t) % 4, u = (t - Math.floor(t)) * size - half;
  const [x, z] = [[u, -half], [half, u], [u, half], [-half, u]][side];
  return new THREE.Vector3(x, 0, z);
}

// Where he first appears: ARRIVE_DIST from the player on a random bearing.
export function arrivalPoint(player, rand = Math.random) {
  const a = rand() * 2 * Math.PI;
  return new THREE.Vector3(player.x + Math.sin(a) * ARRIVE_DIST, 0, player.z + Math.cos(a) * ARRIVE_DIST);
}

// Red and cream gores running nose to tail: a sphere stretched along z, one colour per
// pair of segments around it.
function envelopeGeometry([w, h]) {
  const g = new THREE.SphereGeometry(1, w, h).toNonIndexed().rotateX(Math.PI / 2).scale(RADIUS, RADIUS, LENGTH);
  const pos = g.attributes.position;
  const colours = new Float32Array(pos.count * 3);
  const red = new THREE.Color(0xc8323a), cream = new THREE.Color(0xf3e6c8);
  const gores = w / 2;
  for (let i = 0; i < pos.count; i += 3) {
    const x = pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2);
    const y = pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2);
    const gore = Math.floor((Math.atan2(y, x) + Math.PI) / (2 * Math.PI) * gores) % gores;
    const c = gore % 2 ? cream : red;
    for (let k = 0; k < 3; k++) c.toArray(colours, (i + k) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  return g;
}

// A point on the envelope's surface at local (x, y) on the front half, lifted by `lift`.
function onNose(x, y, lift = 0) {
  const z = LENGTH * Math.sqrt(1 - (x * x + y * y) / (RADIUS * RADIUS));
  const n = new THREE.Vector3(x / RADIUS ** 2, y / RADIUS ** 2, z / LENGTH ** 2).normalize();
  return new THREE.Vector3(x, y, z).addScaledVector(n, lift);
}

// The whole model. The envelope group (with the face, fins and flag) shrinks when he
// deflates; the gondola and propeller do not.
function buildModel([w, h]) {
  const root = new THREE.Group();
  const envelope = new THREE.Group();
  envelope.add(new THREE.Mesh(envelopeGeometry([w, h]), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 })));

  // Big cartoon eyes, looking ahead and a little down, and a handlebar moustache.
  const fw = Math.max(6, w / 2), fh = Math.max(4, h / 2);
  const ball = new THREE.SphereGeometry(1, fw, fh);
  const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const dark = new THREE.MeshBasicMaterial({ color: 0x1a1410 });
  const brown = new THREE.MeshStandardMaterial({ color: 0x3b2414, roughness: 0.9 });
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(ball, white);
    eye.position.copy(onNose(2.7 * side, 2.8));
    eye.scale.setScalar(2.7);
    const pupil = new THREE.Mesh(ball, dark);
    pupil.position.copy(onNose(2.4 * side, 2.3, 2.1));
    pupil.scale.setScalar(1.2);
    // Handlebar moustache: a droop out from the middle, then a tip turned up.
    const droop = new THREE.Mesh(ball, brown);
    droop.position.copy(onNose(2.2 * side, -1.6, 0.4));
    droop.scale.set(2.2, 0.8, 0.9);
    droop.rotation.set(0, 0.3 * side, -0.25 * side);
    const tip = new THREE.Mesh(ball, brown);
    tip.position.copy(onNose(4.6 * side, -0.9, 0.4));
    tip.scale.set(1.5, 0.55, 0.7);
    tip.rotation.set(0, 0.6 * side, 0.9 * side);
    envelope.add(eye, pupil, droop, tip);
  }

  // Four tail fins in a cross.
  const tail = -25, r = RADIUS * Math.sqrt(1 - (tail / LENGTH) ** 2), out = r + 3;
  const fins = mergeGeometries([
    new THREE.BoxGeometry(0.5, 7, 9).translate(0, out, tail), new THREE.BoxGeometry(0.5, 7, 9).translate(0, -out, tail),
    new THREE.BoxGeometry(7, 0.5, 9).translate(out, 0, tail), new THREE.BoxGeometry(7, 0.5, 9).translate(-out, 0, tail),
  ]);
  envelope.add(new THREE.Mesh(fins, new THREE.MeshStandardMaterial({ color: 0xa82830, roughness: 0.6 })));

  // A small black pirate flag on a pole on top, with a white skull spot on both sides.
  const flag = new THREE.Group();
  flag.position.set(0, RADIUS - 0.5, -6);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 6, 4).translate(0, 3, 0), dark);
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(4.5, 3).rotateY(Math.PI / 2).translate(0, 4.4, -2.25),
    new THREE.MeshBasicMaterial({ color: 0x111111, side: THREE.DoubleSide }));
  const skull = new THREE.CircleGeometry(0.75, 8);
  for (const side of [-1, 1]) {
    const s = new THREE.Mesh(skull, white);
    s.position.set(0.03 * side, 4.6, -2.25);
    s.rotation.y = side * Math.PI / 2;
    flag.add(s);
  }
  flag.add(pole, cloth);
  envelope.add(flag);
  root.add(envelope);

  // The gondola on four struts, with the propeller at its back.
  const wood = new THREE.MeshStandardMaterial({ color: 0x7a4a24, roughness: 0.8 });
  const gondola = new THREE.Mesh(new THREE.BoxGeometry(4.5, 3, 11), wood);
  gondola.position.y = GONDOLA_Y;
  const struts = [];
  for (const x of [-2, 2]) for (const z of [-4.5, 4.5]) struts.push(x, GONDOLA_Y + 1.5, z, x * 1.3, -10.4, z * 1.5);
  const strutGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(struts, 3));
  const prop = new THREE.Group();
  prop.position.set(0, GONDOLA_Y, -6.2);
  const blade = new THREE.BoxGeometry(0.5, 5.5, 0.15);
  const grey = new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.6 });
  prop.add(new THREE.Mesh(blade, grey), new THREE.Mesh(blade, grey).rotateZ(Math.PI / 2));
  root.add(gondola, new THREE.LineSegments(strutGeo, new THREE.LineBasicMaterial({ color: 0x2a2a2a })), prop);
  return { root, envelope, prop, flag };
}

export class Airship {
  // combat: balloons, capture() and release(); audio: setPutter(), raspberry();
  // missiles: launch() and count; segments: [width, height] of the envelope sphere;
  // mapSize: metres across the map.
  constructor(scene, combat, audio, missiles, { segments = [24, 16], mapSize = 8000 } = {}) {
    this.combat = combat;
    this.missiles = missiles;
    this.trigger = { cooldown: FIRST_SHOT };
    this.audio = audio;
    this.mapSize = mapSize;
    this.pos = null;                       // placed on the first update, far from the player
    this.heading = 0;                      // rad, 0 faces +z
    this.alive = true;
    this.state = 'cruise';                 // cruise, hook, reel, deflate or gone
    this.target = null;                    // the balloon he is going for
    this.cargo = [];                       // captured balloons, in slot order
    this.reeling = null;                   // { b, from, age } while a balloon comes up
    this.line = 0;                         // m of hook line out
    this.hp = HP;
    this.lastHit = -Infinity;
    this.deflations = 0;                   // times the player has deflated him
    this.respawnAt = 0;
    this.deflateAge = 0;
    this.phase = Math.random() * 10;

    const model = buildModel(segments);
    this.root = model.root;
    this.envelope = model.envelope;
    this.prop = model.prop;
    this.flag = model.flag;
    this.root.visible = false;
    scene.add(this.root);

    // Hook line plus one line per balloon in the haul, in world space.
    const lines = combat.balloons.length + 1;
    this.linePos = new Float32Array(lines * 6);
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(this.linePos, 3).setUsage(THREE.DynamicDrawUsage));
    this.lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: 0x2a2620 }));
    this.lines.frustumCulled = false;
    this.hook = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.22, 4, 8, Math.PI * 1.5), new THREE.MeshStandardMaterial({ color: 0x55585e, metalness: 0.6, roughness: 0.4 }));
    this.hook.visible = false;
    scene.add(this.lines, this.hook);

    // Grey smoke puffs where hits land.
    const puffGeo = new THREE.SphereGeometry(1, 8, 6);
    this.puffs = Array.from({ length: PUFFS }, () => {
      const mesh = new THREE.Mesh(puffGeo, new THREE.MeshBasicMaterial({ color: 0x8a8d92, transparent: true, depthWrite: false }));
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, age: Infinity };
    });
    this.nextPuff = 0;
  }

  // Where the lines hang from: under the gondola.
  get hookFrom() { return tmpV.set(0, HOOK_Y, 0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.heading).add(this.root.position); }

  // Combat target: does the segment p0->p1, thickened by `radius`, touch the envelope?
  // Three spheres along its length stand in for it.
  touches(p0, p1, radius) {
    if (!this.alive || this.pos === null) return false;
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    for (const z of [-LENGTH * 0.55, 0, LENGTH * 0.55]) {
      const c = tmpV.copy(this.root.position).add({ x: fx * z, y: 0, z: fz * z });
      if (segmentHitsSphere(p0, p1, c, RADIUS + radius)) return true;
    }
    return false;
  }

  // Combat target: kind 'blast' (a rocket) takes BLAST_DAMAGE; anything else one point,
  // with bullets and flames closer together than HIT_GAP counting once.
  struck(time, kind) {
    if (!this.alive) return;
    if (kind === 'blast') {
      this.hp -= BLAST_DAMAGE;
    } else {
      if (time - this.lastHit < HIT_GAP) return;
      this.lastHit = time;
      this.hp -= 1;
    }
    this.puff();
    if (this.hp <= 0) this.deflate(time);
  }

  // Out of puff: every balloon goes home, a raspberry, and back in RESPAWN seconds.
  deflate(time) {
    this.hp = 0;
    this.alive = false;
    this.deflations++;
    this.state = 'deflate';
    this.deflateAge = 0;
    this.respawnAt = time + RESPAWN;
    if (this.reeling) this.combat.release(this.reeling.b);
    for (const b of this.cargo) this.combat.release(b);
    this.cargo = [];
    this.reeling = null;
    this.target = null;
    this.line = 0;
    this.lines.visible = this.hook.visible = false;
    this.audio.raspberry(this.root.position);
  }

  // Put him at ground x, z, SPAWN_HEIGHT up, ready to go again.
  place(at, groundAt) {
    this.pos = at.setY(groundAt(at.x, at.z) + SPAWN_HEIGHT);
    this.envelope.scale.setScalar(1);
    this.root.rotation.set(0, this.heading, 0);
    this.root.position.copy(this.pos);
  }

  // s: the player's flight state.
  update(dt, time, s, groundAt) {
    this.updatePuffs(dt);
    if (this.pos === null) this.place(arrivalPoint(s.pos), groundAt);
    if (!this.alive) {
      if (this.state === 'deflate') this.deflating(dt);
      this.audio.setPutter(this.root.position, false);
      if (time < this.respawnAt) return;
      this.alive = true;
      this.hp = HP;
      this.state = 'cruise';
      this.trigger.cooldown = FIRST_SHOT;
      this.place(edgePoint(this.mapSize), groundAt);
    }
    this.fly(dt, groundAt);
    this.pose(dt, time);
    this.carry(dt, time);
    this.shoot(dt, s);
    this.audio.setPutter(this.root.position, true);
  }

  // Now and then, a missile from the gondola at a player who has come close.
  shoot(dt, s) {
    const from = tmpV.set(0, GONDOLA_Y - 2.5, 0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.heading).add(this.root.position);
    if (!fireStep(this.trigger, from.distanceTo(s.pos), this.missiles.count, !s.crashed, dt)) return;
    this.missiles.launch(from, s.pos.clone().sub(from));
  }

  // Head for the hover point over the target, over the terrain, then hook it.
  fly(dt, groundAt) {
    if (this.target && !isFree(this.target)) {   // popped (or gone) before he got it
      this.target = null;
      this.state = 'cruise';
      this.line = 0;
    }
    if (this.state === 'cruise' && !this.target) this.target = nearestFree(this.combat.balloons, this.pos);
    const t = this.state === 'reel' ? null : this.target;   // he holds still while reeling in

    const goal = t ? t.root.position : this.pos;
    const dx = goal.x - this.pos.x, dz = goal.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1e-6) {
      const move = Math.min(SPEED * dt, dist);
      this.pos.x += dx / dist * move;
      this.pos.z += dz / dist * move;
    }
    if (dist > 1) {
      let turn = Math.atan2(dx, dz) - this.heading;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      this.heading += Math.max(-TURN * dt, Math.min(TURN * dt, turn));
    }

    // Height: over the balloon, but well clear of the ground ahead until he is close.
    let want = t ? goal.y + HOVER_ABOVE : this.pos.y;
    if (dist > NEAR) {
      for (const s of LOOKAHEAD) want = Math.max(want, groundAt(this.pos.x + dx / dist * s, this.pos.z + dz / dist * s) + CLEARANCE);
    }
    want = Math.max(want, groundAt(this.pos.x, this.pos.z) + 30);
    this.pos.y += Math.max(-CLIMB * dt, Math.min(CLIMB * dt, want - this.pos.y));

    if (this.state === 'cruise' && t && dist < ARRIVE && Math.abs(want - this.pos.y) < 3) this.state = 'hook';
    if (this.state !== 'hook') return;
    const from = this.hookFrom;
    if (!inReach(from, t.root.position)) {       // it drifted off: try again
      this.state = 'cruise';
      this.line = 0;
      return;
    }
    this.line = Math.min(REACH_Y, this.line + LINE_SPEED * dt);
    if (from.y - this.line > t.root.position.y + GRAB) return;
    this.combat.capture(t);
    this.reeling = { b: t, from: t.root.position.clone(), age: 0 };
    this.state = 'reel';
    this.target = null;
  }

  // Bob gently, sway, spin the propeller and flutter the flag.
  pose(dt, time) {
    const r = this.root;
    r.visible = true;
    r.position.copy(this.pos);
    r.position.y += Math.sin(time * 0.5 + this.phase) * 1.2;
    r.rotation.set(0.02 * Math.sin(time * 0.37 + this.phase), this.heading, 0.03 * Math.sin(time * 0.45 + this.phase));
    this.prop.rotation.z += dt * 14;
    this.flag.rotation.y = 0.15 * Math.sin(time * 3 + this.phase);
  }

  // Reel the hooked balloon up, keep the haul hanging in its slots, and draw the lines.
  carry(dt, time) {
    const from = this.hookFrom.clone();
    let n = 0;
    const line = (a, b) => {
      this.linePos.set([a.x, a.y, a.z, b.x, b.y, b.z], n * 6);
      n++;
    };
    const slot = (k) => cargoSlot(k).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.heading).add(this.root.position);
    const top = (b) => tmpV.copy(b.root.position).setY(b.root.position.y + GRAB);

    this.hook.visible = this.state === 'hook';
    if (this.state === 'hook') {
      const end = from.clone().setY(from.y - this.line);
      line(from, end);
      this.hook.position.copy(end);
      this.hook.rotation.y = this.heading;
    }
    if (this.reeling) {
      const rl = this.reeling;
      rl.age += dt;
      const k = Math.min(1, rl.age / REEL_TIME);
      rl.b.root.position.lerpVectors(rl.from, slot(this.cargo.length), k * k * (3 - 2 * k));
      line(from, top(rl.b));
      if (k >= 1) {
        this.cargo.push(rl.b);
        this.reeling = null;
        this.state = 'cruise';
        this.line = 0;
      }
    }
    this.cargo.forEach((b, k) => {
      b.root.position.copy(slot(k));
      b.root.position.x += Math.sin(time * 0.9 + k) * 0.8;     // a little swing
      line(from, top(b));
    });
    this.lines.visible = n > 0;
    this.lines.geometry.setDrawRange(0, n * 2);
    this.lines.geometry.attributes.position.needsUpdate = true;
  }

  // Shrink and wobble, spin faster and faster and sink, then vanish.
  deflating(dt) {
    this.deflateAge += dt;
    const t = this.deflateAge / DEFLATE_TIME;
    if (t >= 1) {
      this.root.visible = false;
      this.state = 'gone';
      return;
    }
    const wobble = 1 + 0.15 * Math.sin(this.deflateAge * 28) * (1 - t);
    const girth = Math.max(0.12, 1 - 0.88 * t) * wobble;
    this.envelope.scale.set(girth, girth / wobble ** 2, Math.max(0.3, 1 - 0.6 * t) * wobble);
    this.heading += dt * (1 + 7 * t);
    this.pos.y -= dt * (3 + 25 * t);
    this.root.position.copy(this.pos);
    this.root.rotation.set(0.25 * Math.sin(this.deflateAge * 7), this.heading, 0.35 * Math.sin(this.deflateAge * 9));
    this.prop.rotation.z += dt * 14 * (1 - t);
  }

  // A grey smoke puff at a random spot on the envelope.
  puff() {
    const p = this.puffs[this.nextPuff];
    this.nextPuff = (this.nextPuff + 1) % PUFFS;
    const a = Math.random() * 2 * Math.PI, z = (Math.random() * 2 - 1) * 0.7 * LENGTH;
    const r = RADIUS * Math.sqrt(1 - (z / LENGTH) ** 2);
    this.root.updateMatrixWorld();
    p.mesh.position.set(Math.cos(a) * r, Math.sin(a) * r, z).applyMatrix4(this.root.matrixWorld);
    p.age = 0;
  }

  updatePuffs(dt) {
    for (const p of this.puffs) {
      p.age += dt;
      const t = p.age / PUFF_TIME;
      p.mesh.visible = t < 1;
      if (t >= 1) continue;
      p.mesh.position.y += 3 * dt;
      p.mesh.scale.setScalar(1.5 + 4 * t);
      p.mesh.material.opacity = 0.75 * (1 - t);
    }
  }
}
