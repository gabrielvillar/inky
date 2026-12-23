// A light, fast nib rides over the high points and misses the hollows.
export const TOUCHING = `
float touchingShare(vec4 contact, float height, float skipping) {
  float reach = height + contact.y / contact.x * 0.5 + contact.x * 14.0;

  return mix(1.0, smoothstep(0.42, 0.78, reach), skipping);
}`;

/** Presses the pen along a short straight piece of line, as overlapping touches of the nib. */
export function putPenDown(simulation, footprint, from, to, seconds, pressure) {
  const spacing = Math.max(0.02, Math.min(footprint.across, footprint.along) * 0.3);
  const pieces = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / spacing));

  for (let piece = 0; piece < pieces; piece += 1) {
    const t = (piece + 0.5) / pieces;

    simulation.addStamp(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, footprint, (seconds * footprint.dwell) / pieces, pressure);
  }
}

/** The part of the nib that touches the paper, with the pen turned by this many degrees from how it is usually held. */
export function findFootprint(medium, settings, pressure, turn) {
  const footprint = medium.footprint(settings, pressure);

  return { ...footprint, angle: footprint.angle + (turn * Math.PI) / 180 };
}

/** A broad edge has square corners; a round nib does not. Follows STAMP_FRAGMENT: 2 is an ellipse, and higher is squarer. */
function findSquareness({ across, along }) {
  const flatness = Math.min(1, Math.max(0, (0.6 - Math.min(across, along) / Math.max(across, along)) / 0.38));

  return 2 + 5 * flatness * flatness * (3 - 2 * flatness);
}

const OUTLINE_POINTS = 72;

/** Points around the part of the nib that touches the paper, in mm from its middle. */
export function outlineFootprint(footprint) {
  const { across, along, angle } = footprint;
  const power = 2 / findSquareness(footprint);
  const points = [];

  for (let index = 0; index < OUTLINE_POINTS; index += 1) {
    const turn = (index / OUTLINE_POINTS) * 2 * Math.PI;
    const x = across * Math.sign(Math.cos(turn)) * Math.pow(Math.abs(Math.cos(turn)), power);
    const y = along * Math.sign(Math.sin(turn)) * Math.pow(Math.abs(Math.sin(turn)), power);

    points.push({ x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle) });
  }

  return points;
}

/**
 * The line a nib leaves at this moment: its width in mm, and how deep fresh ink lies in the middle of it on dry paper, in the simulation's film units.
 * Follows the shape in STAMP_FRAGMENT and the feed in STEP_FRAGMENT, without skipping.
 */
export function describeLine({ across, along, dwell, angle }, delivery, { x, y, speed, pressure }) {
  const turn = Math.atan2(y, x) - angle;
  const forward = Math.abs(Math.cos(turn));
  const sideways = Math.abs(Math.sin(turn));
  const squareness = findSquareness({ across, along });
  const widening = squareness / (squareness - 1);
  const width = 2 * Math.pow(Math.pow(across * sideways, widening) + Math.pow(along * forward, widening), 1 / widening);
  const length = 2 / Math.pow(Math.pow(forward / across, squareness) + Math.pow(sideways / along, squareness), 1 / squareness);

  const bearing = pressure * 2 - 1;
  const opened = Math.max(0.15, 1 + delivery.pressureFlow * (bearing > 0 ? 0.5 * bearing : bearing));
  const contactSeconds = (dwell * length) / Math.max(speed, 0.01);
  const depth = ((delivery.fullFilm * opened) / delivery.liquidShare) * (1 - Math.exp(-contactSeconds * delivery.feedRate));

  return { width, depth };
}
