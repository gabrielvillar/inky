import { USUAL_DOSE, describeInkAbsorbance, toLinearColor } from "./ink-properties.js";

/** A rolling ball draws the same width in every direction, and barely wider when pressed. */
function ballFootprint(settings, pressure) {
  const across = (settings.nibWidth / 2) * (0.94 + 0.12 * pressure);

  return { across, along: across, dwell: 1, angle: 0 };
}

/** Ink keeps arriving until the liquid part is full, so a thick ink needs a shallower film for the same colour. */
function ballDelivery(settings, { liquidShare, pressureFlow, skipping, impression, cover }) {
  return {
    inkAbsorbance: describeInkAbsorbance(settings),
    dose: USUAL_DOSE,
    fluorescence: settings.fluorescence ?? 0,
    streaks: 0,
    fullFilm: (0.35 + settings.flow * 0.75) * liquidShare,
    feedRate: (70 + settings.flow * 90) * settings.feedSpeed,
    pressureFlow: settings.pressureFlow * pressureFlow,
    liquidShare,
    skipping: settings.skipping * skipping * Math.min(1, 0.2 + settings.tooth * 1.2),
    impression,
    cover,
  };
}

/** Thin pigment ink, as in a uni-ball eye. How the numbers here differ from a fountain pen is a guess. */
export const rollerball = {
  id: "rollerball",
  label: "Liquid rollerball",
  footprint: ballFootprint,

  delivery(settings) {
    return ballDelivery(settings, { liquidShare: 0.6, pressureFlow: 0.2, skipping: 0.6, impression: 0.9, cover: null });
  },
};

/** Thick ink that mostly stays where the ball leaves it. The numbers here are guesses. */
export const gelPen = {
  id: "gel",
  label: "Gel pen",
  footprint: ballFootprint,

  delivery(settings) {
    const cover = { color: toLinearColor(settings.inkColor), opacity: settings.opacity };

    return ballDelivery(settings, { liquidShare: 0.2, pressureFlow: 0.25, skipping: 1, impression: 1, cover });
  },
};
