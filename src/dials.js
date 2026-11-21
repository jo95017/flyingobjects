// Cockpit instrument faces drawn on 2D canvases.
// The game redraws these every frame as CanvasTextures; tools/dials.html uses
// the same code to bake PNGs for the Blender target render.

export const DIAL_NAMES = ['ASI', 'ATT', 'ALT', 'HDG', 'VSI', 'TRN'];

const FACE = '#141414';
const INK = '#f2ecd8';
const ACCENT = '#ff9a2e';

function bezel(ctx, s) {
  const c = s / 2;
  ctx.clearRect(0, 0, s, s);
  ctx.fillStyle = '#050505';
  ctx.fillRect(0, 0, s, s);
  ctx.beginPath();
  ctx.arc(c, c, c * 0.98, 0, Math.PI * 2);
  ctx.fillStyle = FACE;
  ctx.fill();
}

function glass(ctx, s) {
  const c = s / 2;
  const g = ctx.createLinearGradient(0, 0, s, s);
  g.addColorStop(0, 'rgba(255,255,255,0.16)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.02)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.beginPath();
  ctx.arc(c, c, c * 0.96, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = s * 0.03;
  ctx.strokeStyle = '#2a2a2a';
  ctx.stroke();
}

// Ticks and labels around a sweep. a0/a1 are angles in radians (0 = up, clockwise).
function scale(ctx, s, a0, a1, majors, minorsPer, labels, font = 0.11) {
  const c = s / 2;
  const n = majors * minorsPer;
  for (let i = 0; i <= n; i++) {
    const a = a0 + (a1 - a0) * (i / n);
    const major = i % minorsPer === 0;
    const r0 = c * (major ? 0.74 : 0.82);
    ctx.beginPath();
    ctx.moveTo(c + Math.sin(a) * r0, c - Math.cos(a) * r0);
    ctx.lineTo(c + Math.sin(a) * c * 0.9, c - Math.cos(a) * c * 0.9);
    ctx.lineWidth = s * (major ? 0.022 : 0.01);
    ctx.strokeStyle = INK;
    ctx.stroke();
  }
  ctx.fillStyle = INK;
  ctx.font = `bold ${Math.round(s * font)}px Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  labels.forEach((text, i) => {
    if (text === null) return;
    const a = a0 + (a1 - a0) * (i / majors);
    ctx.fillText(text, c + Math.sin(a) * c * 0.58, c - Math.cos(a) * c * 0.58);
  });
}

function needle(ctx, s, a, len = 0.82, width = 0.035, color = INK) {
  const c = s / 2;
  ctx.save();
  ctx.translate(c, c);
  ctx.rotate(a);
  ctx.beginPath();
  ctx.moveTo(-s * width, s * 0.08);
  ctx.lineTo(0, -c * len);
  ctx.lineTo(s * width, s * 0.08);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(c, c, s * 0.05, 0, Math.PI * 2);
  ctx.fillStyle = '#333';
  ctx.fill();
}

function caption(ctx, s, text, y = 0.72) {
  ctx.fillStyle = INK;
  ctx.font = `${Math.round(s * 0.07)}px Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(text, s / 2, s * y);
}

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// state: { speedKt, altFt, headingDeg, vsiFpm, pitchDeg, bankDeg, turnRate }
export function drawDial(ctx, name, state) {
  const s = ctx.canvas.width;
  const c = s / 2;
  bezel(ctx, s);

  switch (name) {
    case 'ASI': {
      scale(ctx, s, -2.6, 2.6, 8, 5, ['0', null, '100', null, '200', null, '300', null, '400']);
      caption(ctx, s, 'KNOTS', 0.36);
      needle(ctx, s, -2.6 + 5.2 * clamp(state.speedKt / 400, 0, 1));
      break;
    }
    case 'ALT': {
      scale(ctx, s, 0, TAU, 10, 5, ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', null]);
      caption(ctx, s, 'ALT FT', 0.34);
      const ft = Math.max(0, state.altFt);
      needle(ctx, s, TAU * ((ft / 10000) % 1), 0.5, 0.05);
      needle(ctx, s, TAU * ((ft / 1000) % 1), 0.84, 0.028);
      break;
    }
    case 'VSI': {
      scale(ctx, s, -Math.PI * 0.95, Math.PI * 0.95, 8, 4, ['4', '3', '2', '1', '0', '1', '2', '3', '4']);
      caption(ctx, s, 'CLIMB', 0.32);
      needle(ctx, s, Math.PI * 0.95 * clamp(state.vsiFpm / 4000, -1, 1));
      break;
    }
    case 'HDG': {
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate(-state.headingDeg * Math.PI / 180);
      ctx.translate(-c, -c);
      scale(ctx, s, 0, TAU, 12, 3, ['N', '3', '6', 'E', '12', '15', 'S', '21', '24', 'W', '30', '33', null], 0.085);
      ctx.restore();
      ctx.beginPath();
      ctx.moveTo(c, c * 0.32);
      ctx.lineTo(c - s * 0.05, c * 0.62);
      ctx.lineTo(c + s * 0.05, c * 0.62);
      ctx.closePath();
      ctx.fillStyle = ACCENT;
      ctx.fill();
      ctx.fillRect(c - s * 0.012, c * 0.6, s * 0.024, c * 0.9);
      ctx.fillRect(c - s * 0.15, c * 1.05, s * 0.3, s * 0.024);
      break;
    }
    case 'ATT': {
      ctx.save();
      ctx.beginPath();
      ctx.arc(c, c, c * 0.92, 0, TAU);
      ctx.clip();
      ctx.translate(c, c);
      ctx.rotate(-state.bankDeg * Math.PI / 180);
      const p = clamp(state.pitchDeg, -40, 40) * s * 0.009;
      ctx.fillStyle = '#2f7fd0';
      ctx.fillRect(-s, -s * 2 + p, s * 2, s * 2);
      ctx.fillStyle = '#7a4a22';
      ctx.fillRect(-s, p, s * 2, s * 2);
      ctx.strokeStyle = INK;
      ctx.lineWidth = s * 0.012;
      for (let k = -3; k <= 3; k++) {
        if (k === 0) continue;
        const y = p - k * 10 * s * 0.009;
        const w = s * (k % 2 === 0 ? 0.22 : 0.12);
        ctx.beginPath();
        ctx.moveTo(-w / 2, y);
        ctx.lineTo(w / 2, y);
        ctx.stroke();
      }
      ctx.lineWidth = s * 0.02;
      ctx.beginPath();
      ctx.moveTo(-s, p);
      ctx.lineTo(s, p);
      ctx.stroke();
      ctx.restore();
      // fixed aeroplane symbol
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = s * 0.03;
      ctx.beginPath();
      ctx.moveTo(c - s * 0.26, c);
      ctx.lineTo(c - s * 0.08, c);
      ctx.lineTo(c, c + s * 0.05);
      ctx.lineTo(c + s * 0.08, c);
      ctx.lineTo(c + s * 0.26, c);
      ctx.stroke();
      break;
    }
    case 'TRN': {
      scale(ctx, s, -1.2, 1.2, 4, 3, ['L', null, '', null, 'R']);
      caption(ctx, s, 'TURN', 0.34);
      needle(ctx, s, clamp(state.turnRate / 6, -1, 1) * 1.2, 0.8, 0.03);
      // slip ball
      ctx.fillStyle = '#222';
      ctx.fillRect(c - s * 0.2, c + s * 0.22, s * 0.4, s * 0.09);
      ctx.beginPath();
      ctx.arc(c, c + s * 0.265, s * 0.04, 0, TAU);
      ctx.fillStyle = '#ddd';
      ctx.fill();
      break;
    }
    default:
      throw new Error(`unknown dial ${name}`);
  }
  glass(ctx, s);
}

// Reflector gunsight reticle: transparent background, orange ring and pipper.
export function drawReticle(ctx) {
  const s = ctx.canvas.width;
  const c = s / 2;
  ctx.clearRect(0, 0, s, s);
  ctx.strokeStyle = 'rgba(255,150,40,1)';
  ctx.fillStyle = 'rgba(255,150,40,1)';
  ctx.lineWidth = s * 0.012;
  ctx.beginPath();
  ctx.arc(c, c, s * 0.36, 0, TAU);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(c, c, s * 0.018, 0, TAU);
  ctx.fill();
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * s * 0.08, c + Math.sin(a) * s * 0.08);
    ctx.lineTo(c + Math.cos(a) * s * 0.22, c + Math.sin(a) * s * 0.22);
    ctx.stroke();
  }
}
