import { describeBending } from "./bent-sheet.js";
import { USUAL_DOSE } from "./ink-properties.js";

/** A ball spreads the load, so it flattens the fibres less than a nib does. Against a fountain pen. A guess. */
const CRUSHING = 0.4;

/** Shares a second of a wet film that cling to the ball, and that it lets go again. Guesses. */
const LIFTING = 12;
const RELEASING = 2;

/** A steel ball on a handle. It has no ink of its own, but drags wet ink along, and bends the sheet into a groove that ink runs into. */
export const embossingTool = {
  id: "embossing-tool",
  label: "Embossing tool",

  /** The harder it presses, the further the ball sinks in. */
  footprint(settings, pressure) {
    const across = (settings.nibWidth / 2) * (0.8 + 0.4 * pressure);

    return { across, along: across, dwell: 1, angle: 0 };
  },

  delivery(settings) {
    return {
      inkAbsorbance: [0, 0, 0],
      dose: USUAL_DOSE,
      fluorescence: 0,
      streaks: 0,
      fullFilm: 0,
      feedRate: 0,
      // Smooth steel only moves ink that is wet.
      felt: { seepage: 0, lifting: LIFTING, releasing: RELEASING, scrubbing: 0 },
      pressureFlow: 0,
      liquidShare: 1,
      skipping: 0,
      impression: settings.impression * CRUSHING,
      bending: describeBending(settings, settings.nibWidth / 2),
      cover: null,
    };
  },
};
