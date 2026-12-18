// Round, heading-up minimap: terrain, balloons in range as dots, and rim arrows
// pointing towards balloons out of range. Each thundercloud shows as a grey cloud (or a
// grey arrow), and a zap fills the map with static for a few seconds. The airship shows as
// a grey blimp with a red rim, turned to its heading (or a red arrow), and its missiles
// as small red dots; while one is in the air the rim flashes red over a MISSILE warning.

const RANGE = 2500;          // metres from centre to rim
const MAP_PX = 512;          // downscaled terrain image
const WARN_FLASH_MS = 250;   // half-period of the missile warning flash

// Screen offset (px) of a world point relative to the aeroplane, heading-up.
// World: x east, z south. heading: radians clockwise from north.
export function toMap(dx, dz, heading, scale) {
  const c = Math.cos(heading), s = Math.sin(heading);
  // rotate anticlockwise by the heading so the direction of flight points up (-y on screen)
  return { x: (dx * c + dz * s) * scale, y: (dz * c - dx * s) * scale };
}

// A triangle on the rim at screen offset p (from the centre), pointing towards it.
function rimArrow(ctx, r, p, color) {
  const ang = Math.atan2(p.y, p.x);
  const rr = r - 10;
  ctx.save();
  ctx.translate(r + Math.cos(ang) * rr, r + Math.sin(ang) * rr);
  ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(7, 0);
  ctx.lineTo(-5, -5);
  ctx.lineTo(-5, 5);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.restore();
}

export class Minimap {
  constructor(canvas, worldSize) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.worldSize = worldSize;
    this.terrain = null;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = MAP_PX;
      c.getContext('2d').drawImage(img, 0, 0, MAP_PX, MAP_PX);
      this.terrain = c;
    };
    img.src = 'assets/terrain/color.png';
    this.label = document.createElement('div');
    this.label.id = 'nearest';
    canvas.after(this.label);
  }

  // plane: { x, z, heading }  balloons: [{ name, x, z, alive, color (css) }]
  // clouds: [{ x, z, alive, scrambled }]  airship: { x, z, heading, alive } or null
  // (heading: radians clockwise from north, like the plane's)  missiles: [{ x, z }]
  draw(plane, balloons, clouds = [], airship = null, missiles = []) {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const size = this.canvas.clientWidth;
    if (size < 8) return;                  // hidden (?clean) or too small to draw
    if (this.canvas.width !== Math.round(size * dpr)) {
      this.canvas.width = this.canvas.height = Math.round(size * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const r = size / 2;
    const scale = (r - 4) / RANGE;
    ctx.clearRect(0, 0, size, size);

    ctx.save();
    ctx.beginPath();
    ctx.arc(r, r, r - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#5c7a4a';
    ctx.fillRect(0, 0, size, size);

    // Terrain, mirrored around the central tile like the world itself.
    if (this.terrain) {
      const W = this.worldSize;
      ctx.save();
      ctx.translate(r, r);
      ctx.rotate(-plane.heading);
      ctx.scale(scale, scale);
      ctx.translate(-plane.x, -plane.z);
      ctx.globalAlpha = 0.85;
      const ti = Math.round(plane.x / W), tj = Math.round(plane.z / W);
      for (let a = ti - 1; a <= ti + 1; a++) {
        for (let b = tj - 1; b <= tj + 1; b++) {
          ctx.save();
          ctx.translate(a * W, b * W);
          ctx.scale(a % 2 ? -1 : 1, b % 2 ? -1 : 1);
          ctx.drawImage(this.terrain, -W / 2, -W / 2, W, W);
          ctx.restore();
        }
      }
      ctx.restore();
    }
    // Range ring.
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(r, r, (r - 4) / 2, 0, Math.PI * 2);
    ctx.stroke();

    let nearest = null;
    for (const b of balloons) {
      if (!b.alive) continue;
      const dx = b.x - plane.x, dz = b.z - plane.z;
      const dist = Math.hypot(dx, dz);
      if (!nearest || dist < nearest.dist) nearest = { name: b.name, dist };
      const p = toMap(dx, dz, plane.heading, scale);
      if (dist <= RANGE) {
        ctx.beginPath();
        ctx.arc(r + p.x, r + p.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = b.color;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
      } else {
        rimArrow(ctx, r, p, b.color);
      }
    }
    for (const cloud of clouds) {
      if (!cloud.alive) continue;
      const dx = cloud.x - plane.x, dz = cloud.z - plane.z;
      const p = toMap(dx, dz, plane.heading, scale);
      if (Math.hypot(dx, dz) <= RANGE) {
        // Three overlapping puffs.
        ctx.beginPath();
        for (const [ox, oy, rad] of [[-5, 1, 4.5], [5, 1, 4.5], [0, -2, 6]]) {
          ctx.moveTo(r + p.x + ox + rad, r + p.y + oy);
          ctx.arc(r + p.x + ox, r + p.y + oy, rad, 0, Math.PI * 2);
        }
        ctx.fillStyle = '#80858f';
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#25272c';
        ctx.stroke();
      } else {
        rimArrow(ctx, r, p, '#80858f');
      }
    }
    if (airship && airship.alive) {
      const dx = airship.x - plane.x, dz = airship.z - plane.z;
      const p = toMap(dx, dz, plane.heading, scale);
      if (Math.hypot(dx, dz) <= RANGE) {
        // A cigar with a little tail fin, nose along its heading.
        ctx.save();
        ctx.translate(r + p.x, r + p.y);
        ctx.rotate(airship.heading - plane.heading);
        ctx.beginPath();
        ctx.ellipse(0, 0, 4.5, 10, 0, 0, Math.PI * 2);
        ctx.moveTo(-3.5, 8);
        ctx.lineTo(0, 14);
        ctx.lineTo(3.5, 8);
        ctx.closePath();
        ctx.fillStyle = '#9a9ea6';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#d0303a';
        ctx.stroke();
        ctx.restore();
      } else {
        rimArrow(ctx, r, p, '#d0303a');
      }
    }
    for (const m of missiles) {
      const dx = m.x - plane.x, dz = m.z - plane.z;
      if (Math.hypot(dx, dz) > RANGE) continue;
      const p = toMap(dx, dz, plane.heading, scale);
      ctx.beginPath();
      ctx.arc(r + p.x, r + p.y, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#ff2a2a';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
    if (clouds.some((c) => c.scrambled)) {
      // Static: a grey wash and random bright and dark streaks.
      ctx.fillStyle = 'rgba(50,50,55,0.7)';
      ctx.fillRect(0, 0, size, size);
      for (let k = 0; k < 40; k++) {
        const g = Math.floor(Math.random() * 255);
        ctx.fillStyle = `rgba(${g},${g},${g},0.8)`;
        ctx.fillRect(Math.random() * size, Math.random() * size, 4 + Math.random() * 30, 1 + Math.random() * 2);
      }
    }
    ctx.restore();

    // Aeroplane symbol, always pointing up.
    ctx.save();
    ctx.translate(r, r);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(7, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-7, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // North marker on the rim.
    const n = toMap(0, -1, plane.heading, 1);
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.lineWidth = 3;
    const nx = r + n.x * (r - 12), ny = r + n.y * (r - 12);
    ctx.strokeText('N', nx, ny);
    ctx.fillText('N', nx, ny);

    // Rim, flashing red with a warning while a missile is in the air.
    const warn = missiles.length > 0;
    const flash = warn && Math.floor(performance.now() / WARN_FLASH_MS) % 2 === 0;
    ctx.beginPath();
    ctx.arc(r, r, r - 2, 0, Math.PI * 2);
    ctx.lineWidth = flash ? 5 : 3;
    ctx.strokeStyle = flash ? '#ff2a2a' : 'rgba(20,20,20,0.8)';
    ctx.stroke();
    if (warn) {
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.fillStyle = flash ? '#ff2a2a' : '#fff';
      ctx.strokeText('MISSILE', r, size - 22);
      ctx.fillText('MISSILE', r, size - 22);
    }

    this.label.textContent = nearest
      ? `Nearest: ${nearest.name.replace(/\d+$/, '')} ${(nearest.dist / 1000).toFixed(1)} km`
      : 'All balloons popped!';
  }
}
