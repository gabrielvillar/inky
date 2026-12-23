import { SAMPLES_PER_SECOND } from "./pressing.js";

/**
 * A pen pulled along behind the pointer by a spring, which takes the shake out of a line. The spring is a little underdamped,
 * which keeps fast letters taller than a critically damped one does.
 */
const PULL = 32400 / 11;
const DRAG = 72;
// A slow hand shakes most, so below these speeds in mm/s the pointer is averaged before the pen follows it.
const STEADIED_SECONDS = 0.04;
const STEADIED_BELOW = 13.1;
const LEFT_ALONE_ABOVE = 14.4;

const CLOSE_ENOUGH_MM = 0.02;
const MOST_FINISHING_STEPS = 100;
const SMALLEST_FINISHING_STEP = 1e-5;

/** How far along the step from one place to another is nearest to a point, from 0 to 1. */
function findNearest(from, to, point) {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const squared = x * x + y * y;

  return squared > 0 ? Math.min(1, Math.max(0, ((point.x - from.x) * x + (point.y - from.y) * y) / squared)) : 1;
}

export class SpringyPen {
  constructor({ x, y }) {
    this.x = x;
    this.y = y;
    this.velocityX = 0;
    this.velocityY = 0;
    this.pointer = { x, y };
    /** Where the pointer has been since the last frame. */
    this.waiting = [];
    this.recent = [];
  }

  follow({ x, y }) {
    this.waiting.push({ x, y });
  }

  /** Calls `onStep` with where each short step began and how long it took. The pen is then at its end. */
  move(seconds, onStep) {
    if (seconds <= 0) {
      return;
    }

    const steps = Math.max(1, Math.ceil(seconds * SAMPLES_PER_SECOND));
    const span = seconds / steps;
    const route = [this.pointer, ...this.waiting];

    this.waiting = [];

    for (let step = 1; step <= steps; step += 1) {
      const place = (step / steps) * (route.length - 1);
      const index = Math.min(route.length - 1, Math.floor(place));
      const next = route[Math.min(route.length - 1, index + 1)];
      const share = place - index;

      this.pointer = { x: route[index].x + (next.x - route[index].x) * share, y: route[index].y + (next.y - route[index].y) * share };
      this.take(this.pull(this.steady(span), span), span, onStep);
    }
  }

  /** Runs on to where the pointer let go, in ever smaller steps so as not to pass it. */
  finish(onStep) {
    let span = 1 / SAMPLES_PER_SECOND;

    this.pointer = this.waiting.at(-1) ?? this.pointer;
    this.waiting = [];

    for (let step = 0; step < MOST_FINISHING_STEPS && span > SMALLEST_FINISHING_STEP; step += 1) {
      if (Math.hypot(this.pointer.x - this.x, this.pointer.y - this.y) < CLOSE_ENOUGH_MM) {
        return;
      }

      const next = this.pull(this.pointer, span);

      if (findNearest(this, next, this.pointer) < 1) {
        span /= 2;
      } else {
        this.take(next, span, onStep);
      }
    }
  }

  steady(span) {
    const { recent, pointer } = this;

    recent.push({ ...pointer, span });

    let seconds = 0;
    let first = recent.length;

    while (first > 0 && seconds < STEADIED_SECONDS) {
      first -= 1;
      seconds += recent[first].span;
    }

    recent.splice(0, first);

    let x = 0;
    let y = 0;
    let travelled = 0;

    for (let index = 0; index < recent.length; index += 1) {
      const place = recent[index];

      x += place.x * place.span;
      y += place.y * place.span;
      travelled += index > 0 ? Math.hypot(place.x - recent[index - 1].x, place.y - recent[index - 1].y) : 0;
    }

    const speed = travelled / seconds;
    const trust = Math.min(1, Math.max(0, (speed - STEADIED_BELOW) / (LEFT_ALONE_ABOVE - STEADIED_BELOW)));

    return { x: x / seconds + (pointer.x - x / seconds) * trust, y: y / seconds + (pointer.y - y / seconds) * trust };
  }

  pull(target, span) {
    const velocityX = this.velocityX + (PULL * (target.x - this.x) - DRAG * this.velocityX) * span;
    const velocityY = this.velocityY + (PULL * (target.y - this.y) - DRAG * this.velocityY) * span;

    return { x: this.x + velocityX * span, y: this.y + velocityY * span, velocityX, velocityY };
  }

  take(next, span, onStep) {
    const from = { x: this.x, y: this.y };

    Object.assign(this, next);
    onStep(from, span);
  }
}
