// Status tags drawn over things in the 3D view: each baddy's state floats just above it
// while it is in front of the camera and within range. A pool of absolutely placed divs,
// reused frame to frame; any not shown in a frame are hidden at end().

import { Vector3 } from 'three';

export const LABEL_RANGE = 1500;   // m, tags further away than this are not shown

const v = new Vector3();

export class Labels {
  constructor(parent) {
    this.parent = parent;
    this.pool = [];
    this.used = 0;
  }

  // Start a frame.
  begin(camera) {
    this.camera = camera;
    this.used = 0;
  }

  // Tag the world point `at` with `text`; `tone` ('', 'warn' or 'alert') sets the colour.
  show(at, text, tone = '') {
    const dist = at.distanceTo(this.camera.position);
    if (dist > LABEL_RANGE) return;
    v.copy(at).project(this.camera);
    if (v.z > 1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) return;   // behind or off screen
    let el = this.pool[this.used];
    if (!el) {
      el = document.createElement('div');
      el.className = 'tag';
      this.parent.appendChild(el);
      this.pool.push(el);
    }
    this.used++;
    if (el.textContent !== text) el.textContent = text;
    el.dataset.tone = tone;
    el.style.display = '';
    el.style.transform = `translate(${((v.x + 1) / 2 * window.innerWidth).toFixed(1)}px, ${((1 - v.y) / 2 * window.innerHeight).toFixed(1)}px) translate(-50%, -100%)`;
    // Fade out over the last third of the range.
    el.style.opacity = Math.min(1, 3 * (1 - dist / LABEL_RANGE)).toFixed(2);
  }

  // Hide the tags not used this frame.
  end() {
    for (let k = this.used; k < this.pool.length; k++) this.pool[k].style.display = 'none';
  }
}
