// Round, heading-up minimap: terrain, balloons in range as dots, and rim arrows
// pointing towards balloons out of range.

const RANGE = 2500;          // metres from centre to rim
const MAP_PX = 512;          // downscaled terrain image

// Screen offset (px) of a world point relative to the aeroplane, heading-up.
// World: x east, z south. heading: radians clockwise from north.
export function toMap(dx, dz, heading, scale) {
  const c = Math.cos(heading), s = Math.sin(heading);
  // rotate anticlockwise by the heading so the direction of flight points up (-y on screen)
  return { x: (dx * c + dz * s) * scale, y: (dz * c - dx * s) * scale };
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
  draw(plane, balloons) {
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
        // Arrow on the rim pointing towards the balloon.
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
        ctx.fillStyle = b.color;
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
        ctx.restore();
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

    // Rim.
    ctx.beginPath();
    ctx.arc(r, r, r - 2, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(20,20,20,0.8)';
    ctx.stroke();

    this.label.textContent = nearest
      ? `Nearest: ${nearest.name.replace(/\d+$/, '')} ${(nearest.dist / 1000).toFixed(1)} km`
      : 'All balloons popped!';
  }
}
