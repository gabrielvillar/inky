/** Pointer pressure, speed and orientation conditioning for freehand mouse and stylus input. */

export function clamp01(value) {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function applySoftMin(pressure, minimum) {
  if (minimum <= 0) {
    return pressure;
  }

  const knee = Math.min(2 * minimum, 1);

  if (pressure <= 0) {
    return minimum;
  }

  if (pressure >= knee) {
    return pressure;
  }

  const share = pressure / knee;

  return clamp01(minimum + share * share * ((2 * knee - 3 * minimum) + (2 * minimum - knee) * share));
}

/** Shapes raw pressure with gain, softness, inversion, and a soft minimum. */
export function shapePressure(rawPressure, settings = {}) {
  if (!Number.isFinite(rawPressure)) {
    return null;
  }

  const gain = Math.max(0, settings.pressureGain ?? 1);
  const softness = Math.max(-0.9, Math.min(0.9, settings.pressureSoftness ?? 0));
  const invert = Boolean(settings.pressureInvert);
  const minimum = Math.max(0, Math.min(0.9, settings.pressureMin ?? 0));
  const maximum = Math.max(0.05, Math.min(1, settings.pressureMax ?? 1));

  let pressure = clamp01(rawPressure) * gain;

  if (softness >= 0) {
    pressure = Math.pow(Math.max(pressure, 0), 1 - softness);
  } else {
    pressure = Math.pow(Math.max(pressure, 0), 1 / (1 + softness));
  }

  if (invert) {
    pressure = 1 - pressure;
  }

  pressure = Math.min(applySoftMin(pressure, minimum), maximum);

  return clamp01(pressure);
}

/** Exponential pressure smoothing with a time constant in seconds. */
export class PressureSmoother {
  constructor(tau = 0.05, initial = null) {
    this.tau = Math.max(0, tau);
    this.value = Number.isFinite(initial) ? initial : 0;
    this.started = Number.isFinite(initial);
  }

  reset(initial = null) {
    this.value = Number.isFinite(initial) ? initial : 0;
    this.started = Number.isFinite(initial);
  }

  step(target, dt) {
    if (!Number.isFinite(target)) {
      return this.value;
    }

    if (!this.started) {
      this.value = target;
      this.started = true;
      return this.value;
    }

    if (!(dt > 0) || this.tau <= 0) {
      this.value = target;
      return this.value;
    }

    const alpha = this.tau / (dt + this.tau);

    this.value += alpha * (target - this.value);

    return this.value;
  }
}

function wrapDegrees(angle) {
  let wrapped = angle % 360;

  if (wrapped > 180) wrapped -= 360;
  if (wrapped < -180) wrapped += 360;

  return wrapped;
}

/** Wrap-aware shortest-path smoother for stylus twist/tilt orientation, in degrees. */
export class OrientationFilter {
  constructor(initial = 0, oldWeight = 0.5) {
    this.value = wrapDegrees(initial);
    this.weight = Math.max(0, Math.min(0.995, oldWeight));
  }

  step(rawAngle) {
    if (!Number.isFinite(rawAngle)) {
      return this.value;
    }

    const wrapped = wrapDegrees(rawAngle);
    const difference = wrapDegrees(this.value - wrapped);

    this.value = wrapDegrees(wrapped + this.weight * difference);

    return this.value;
  }
}

/** Stylus orientation in degrees from twist or tilt, or null when the pointer has none. */
export function orientationFromPointer(event) {
  if (!event || event.pointerType !== "pen") {
    return null;
  }

  if (Number.isFinite(event.twist) && event.twist !== 0) {
    return event.twist;
  }

  if (Number.isFinite(event.tiltX) && Number.isFinite(event.tiltY) && (event.tiltX !== 0 || event.tiltY !== 0)) {
    return (Math.atan2(event.tiltY, event.tiltX) * 180) / Math.PI;
  }

  return null;
}

export const POINTER_TYPE = Object.freeze({
  PEN: 3,
  TOUCH: 2,
  MOUSE: 4,
  POINTER: 1,
  TOUCHPAD: 5,
});

export function pointerTypeCode(pointerType) {
  if (Number.isFinite(pointerType)) {
    return pointerType;
  }

  if (pointerType === "pen") return POINTER_TYPE.PEN;
  if (pointerType === "touch") return POINTER_TYPE.TOUCH;
  if (pointerType === "mouse") return POINTER_TYPE.MOUSE;

  return POINTER_TYPE.POINTER;
}

/** Timestamped pointer velocity with candidate list scaling for pen, touch and mouse. */
export class VelocityMeasure {
  constructor({ pointerType = POINTER_TYPE.PEN, historySize = 16, windowSeconds = 0.05, maxSpeed = Infinity, smoothing = null } = {}) {
    this.historySize = Math.max(2, historySize | 0);
    this.windowSeconds = Math.max(1e-4, windowSeconds);
    this.maxSpeed = maxSpeed;
    this.customSmoothing = smoothing;
    this.setPointerType(pointerTypeCode(pointerType));
    this.reset();
  }

  setPointerType(pointerType) {
    this.pointerType = pointerType;
    this.scale = pointerType === POINTER_TYPE.PEN ? 0.005 : 0.002;
    this.smoothing = this.customSmoothing ?? (pointerType === POINTER_TYPE.PEN ? 0.75 : 0.45);
  }

  reset() {
    this.ring = [];
    this.smoothedSpeed = 0;
    this.rawSpeed = 0;
    this.acceleration = 0;
    this.distance = 0;
    this.dt = 0;
    this.lastSample = null;
    this.sampleCount = 0;
  }

  addSample(x, y, t, pressure = 1) {
    if (![x, y, t].every(Number.isFinite)) {
      return this.measure();
    }

    const sample = { x, y, t, pressure };
    this.sampleCount += 1;

    if (!this.lastSample) {
      this.ring.push(sample);
      this.lastSample = sample;
      return this.measure();
    }

    const dt = t - this.lastSample.t;
    const distance = Math.hypot(x - this.lastSample.x, y - this.lastSample.y);
    const previousSpeed = this.smoothedSpeed;

    if (dt > 0) {
      this.dt = dt;
      this.distance = distance;
    }

    this.ring.push(sample);
    while (this.ring.length > this.historySize) {
      this.ring.shift();
    }

    const latest = this.ring[this.ring.length - 1];

    this.lastSample = sample;
    this.sampleCount += 0;

    // Average over the recent window to keep jitter out of the measured speed.
    let start = 0;

    if (this.ring.length === this.historySize) {
      const cutoff = latest.t - this.windowSeconds;

      for (let index = 0; index < this.ring.length - 1; index += 1) {
        if (this.ring[index].t >= cutoff) {
          start = index;
          break;
        }
      }
    }

    const base = this.ring[start];
    const span = latest.t - base.t;
    const travelled = Math.hypot(latest.x - base.x, latest.y - base.y);
    const windowSpeed = span > 0 ? (travelled / span) * this.scale : 0;
    const instant = dt > 0 ? (distance / dt) * this.scale : windowSpeed;
    let raw = windowSpeed * 0.65 + instant * 0.35;

    if (Number.isFinite(this.maxSpeed)) {
      raw = Math.min(this.maxSpeed, raw);
    }

    this.rawSpeed = raw;
    this.smoothedSpeed += this.smoothing * (raw - this.smoothedSpeed);

    if (dt > 0) {
      this.acceleration += 0.5 * (((this.smoothedSpeed - previousSpeed) / dt) - this.acceleration);
    }

    return this.measure();
  }

  /** Direction of travel over the recent window, in degrees, or null when there has not been enough movement. */
  direction() {
    if (this.ring.length < 2) {
      return null;
    }

    const latest = this.ring[this.ring.length - 1];
    const cutoff = latest.t - Math.max(this.windowSeconds, 0.025);
    let start = this.ring.length - 2;

    for (let index = 0; index < this.ring.length - 1; index += 1) {
      if (this.ring[index].t >= cutoff) {
        start = index;
        break;
      }
    }

    const base = this.ring[start];
    const dx = latest.x - base.x;
    const dy = latest.y - base.y;

    if (Math.hypot(dx, dy) < 1e-4) {
      return null;
    }

    return (Math.atan2(dy, dx) * 180) / Math.PI;
  }

  measure() {
    return {
      speed: this.smoothedSpeed,
      rawSpeed: this.rawSpeed,
      acceleration: this.acceleration,
      distance: this.distance,
      dt: this.dt,
      sampleCount: this.sampleCount,
      pointerType: this.pointerType,
    };
  }
}

/** Per-stroke wrapper: shapes pressure, filters orientation, follows movement direction and measures pointer speed. */
export class PointerConditioner {
  constructor(settings = {}, pointerType = "mouse") {
    this.settings = settings;
    this.pointerType = pointerType;
    this.velocity = new VelocityMeasure({ pointerType: pointerTypeCode(pointerType) });
    this.travel = new OrientationFilter(0, settings.orientationSmoothing ?? 0.7);
    this.orientation = new OrientationFilter(0, settings.orientationSmoothing ?? 0.7);
    this.pressure = null;
    this.manualTurn = 0;
    this.turn = 0;
    this.travelSpeed = 0;
    this.lastPoint = null;
    this.time = 0;
    this.started = false;
  }

  start(point, { pressure = null, orientation = null, time = 0 } = {}) {
    this.started = true;
    this.time = time;
    this.lastPoint = { x: point.x, y: point.y };
    this.travelSpeed = 0;
    this.velocity.reset();
    this.velocity.addSample(point.x, point.y, time, pressure ?? 0.5);

    if (Number.isFinite(orientation)) {
      this.orientation = new OrientationFilter(orientation, this.settings.orientationSmoothing ?? 0.7);
      this.travel = new OrientationFilter(orientation, this.settings.orientationSmoothing ?? 0.7);
      this.manualTurn = this.orientation.value;
    } else {
      this.orientation = new OrientationFilter(0, this.settings.orientationSmoothing ?? 0.7);
      this.travel = new OrientationFilter(0, this.settings.orientationSmoothing ?? 0.7);
      this.manualTurn = 0;
    }

    this.turn = this.blendTurn(this.manualTurn);
    this.pressure = this.applyPressure(pressure);

    return this.values();
  }

  follow(point, { pressure = null, orientation = null, time = 0 } = {}) {
    const dt = time - this.time;

    this.time = time;
    const measured = this.velocity.addSample(point.x, point.y, time, pressure ?? 0.5);

    if (this.lastPoint) {
      const dx = point.x - this.lastPoint.x;
      const dy = point.y - this.lastPoint.y;
      const distance = Math.hypot(dx, dy);
      const direction = this.velocity.direction();

      if (distance > 1e-4 && direction !== null) {
        this.travel.step(direction);
      }

      if (dt > 0) {
        const instantaneous = distance / dt;
        this.travelSpeed += 0.35 * (instantaneous - this.travelSpeed);
      }
    }

    this.lastPoint = { x: point.x, y: point.y };

    if (Number.isFinite(orientation)) {
      this.manualTurn = this.orientation.step(orientation);
    }

    this.turn = this.blendTurn(this.manualTurn);
    this.pressure = this.applyPressure(pressure);

    return { ...this.values(), speed: measured.speed };
  }

  refreshTurn() {
    if (this.started) {
      this.turn = this.blendTurn(this.manualTurn);
    }

    return this.turn;
  }

  blendTurn(manualTurn) {
    const amount = Math.max(0, Math.min(1, this.settings.strokeTurn ?? 0));

    if (amount === 0) {
      return wrapDegrees(manualTurn);
    }

    return wrapDegrees(manualTurn + wrapDegrees(this.travel.value - manualTurn) * amount);
  }

  applyPressure(rawPressure) {
    if (!Number.isFinite(rawPressure)) {
      return null;
    }

    let shaped = shapePressure(rawPressure, this.settings);
    const influence = Math.max(-1, Math.min(1, this.settings.speedPressure ?? 0));

    if (shaped !== null && influence !== 0) {
      const speedShare = Math.min(1, this.travelSpeed / 160);
      const factor = Math.pow(2, influence * speedShare);

      shaped = clamp01(shaped * factor);
    }

    return shaped;
  }

  shape(rawPressure) {
    return this.applyPressure(rawPressure);
  }

  values() {
    return { pressure: this.pressure, turn: this.turn, speed: this.velocity.measure().speed };
  }
}
