/** Taken unchanged from src/hand/pen-motion.js in Wet Ink, so that its planned hand does not have to be loaded. MIT, see engine/LICENSE.txt. */
export const SAMPLES_PER_SECOND = 500;
const BEARING_DOWN_SECONDS = 0.05;

/** How far the hand bears down, from -1 to 1. It follows downstrokes gradually. Speed is in mm per second, upwards. */
export function bearDown(bearing, verticalSpeed, seconds) {
  const downstroke = Math.max(-1, Math.min(1, -verticalSpeed / 60));

  return bearing + (downstroke - bearing) * Math.min(1, seconds / BEARING_DOWN_SECONDS);
}

export function pressWith(settings, sway) {
  return Math.max(0.04, Math.min(1, settings.pressure * (1 + sway * settings.pressureVariation * 1.6)));
}
