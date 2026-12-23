/** Mouse jitter filtering and centripetal Catmull-Rom resampling for pointer samples. */

function clamp(value, lo, hi) {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Drops sub-threshold mouse jitter, allowing a bounded number of skipped samples before accepting the next move. */
export class MouseBalancer {
  constructor({ minDistance = 0.2, maxSkip = 4 } = {}) {
    this.minDistance = Math.max(0, minDistance);
    this.maxSkip = Math.max(0, maxSkip | 0);
    this.last = null;
    this.skipped = 0;
  }

  start(point) {
    this.last = { x: point.x, y: point.y };
    this.skipped = 0;
    return { x: point.x, y: point.y };
  }

  push(point) {
    if (!this.last) {
      return this.start(point);
    }

    const distance = Math.hypot(point.x - this.last.x, point.y - this.last.y);

    if (distance < this.minDistance && this.skipped < this.maxSkip) {
      this.skipped += 1;
      return null;
    }

    this.skipped = 0;
    this.last = { x: point.x, y: point.y };

    return { x: point.x, y: point.y };
  }

  reset() {
    this.last = null;
    this.skipped = 0;
  }
}

/** One centripetal Catmull-Rom point between p1 and p2. */
export function catmullRomPoint(p0, p1, p2, p3, t, alpha = 0.5) {
  const d01 = Math.max(1e-4, Math.hypot(p1.x - p0.x, p1.y - p0.y));
  const d12 = Math.max(1e-4, Math.hypot(p2.x - p1.x, p2.y - p1.y));
  const d23 = Math.max(1e-4, Math.hypot(p3.x - p2.x, p3.y - p2.y));
  const t0 = 0;
  const t1 = t0 + Math.pow(d01, alpha);
  const t2 = t1 + Math.pow(d12, alpha);
  const t3 = t2 + Math.pow(d23, alpha);
  const tt = t1 + (t2 - t1) * clamp(t, 0, 1);

  const interp = (a, b, ta, tb) => {
    const span = tb - ta;

    if (Math.abs(span) < 1e-9) {
      return (a + b) * 0.5;
    }

    return ((tb - tt) * a + (tt - ta) * b) / span;
  };
  const xA1 = interp(p0.x, p1.x, t0, t1), yA1 = interp(p0.y, p1.y, t0, t1);
  const xA2 = interp(p1.x, p2.x, t1, t2), yA2 = interp(p1.y, p2.y, t1, t2);
  const xA3 = interp(p2.x, p3.x, t2, t3), yA3 = interp(p2.y, p3.y, t2, t3);
  const xB1 = interp(xA1, xA2, t0, t2), yB1 = interp(yA1, yA2, t0, t2);
  const xB2 = interp(xA2, xA3, t1, t3), yB2 = interp(yA2, yA3, t1, t3);

  return { x: interp(xB1, xB2, t1, t2), y: interp(yB1, yB2, t1, t2) };
}

function extrapolate(before, after) {
  return { x: before.x + (before.x - after.x), y: before.y + (before.y - after.y) };
}

/** Streams pointer samples as centripetal Catmull-Rom segments at approximately a fixed spacing. */
export class PointerResampler {
  constructor({ spacing = 0.3, alpha = 0.5, maxSteps = 128 } = {}) {
    this.spacing = Math.max(1e-3, spacing);
    this.alpha = alpha;
    this.maxSteps = Math.max(1, maxSteps | 0);
    this.points = [];
    this.emitted = 0;
  }

  start(point) {
    this.points = [{ x: point.x, y: point.y }];
    this.emitted = 0;
  }

  segment(p0, p1, p2, p3) {
    const distance = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const steps = Math.min(this.maxSteps, Math.max(1, Math.ceil(distance / this.spacing)));
    const out = [];

    for (let step = 1; step <= steps; step += 1) {
      out.push(catmullRomPoint(p0, p1, p2, p3, step / steps, this.alpha));
    }

    return out;
  }

  push(point) {
    const last = this.points[this.points.length - 1];

    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 1e-5) {
      return [];
    }

    this.points.push({ x: point.x, y: point.y });

    const out = [];

    while (this.emitted + 2 < this.points.length) {
      const p1 = this.points[this.emitted];
      const p2 = this.points[this.emitted + 1];
      const p0 = this.points[this.emitted - 1] ?? extrapolate(p1, p2);
      const p3 = this.points[this.emitted + 2];

      out.push(...this.segment(p0, p1, p2, p3));
      this.emitted += 1;
    }

    return out;
  }

  finish() {
    const out = [];

    while (this.emitted < this.points.length - 1) {
      const p1 = this.points[this.emitted];
      const p2 = this.points[this.emitted + 1];
      const p0 = this.points[this.emitted - 1] ?? extrapolate(p1, p2);
      const p3 = this.points[this.emitted + 2] ?? extrapolate(p2, p1);

      out.push(...this.segment(p0, p1, p2, p3));
      this.emitted += 1;
    }

    return out;
  }
}
