/** A soft, inkless felt tip that lifts wet ink as it passes and lets it go behind, dragging the ink along. */
export const smudge = {
  id: "smudge",
  label: "Smudge",

  footprint(settings) {
    const across = Math.max(0.5, (settings.wetRadius ?? 5) / 2);

    return { across, along: across, dwell: 2.6, angle: 0 };
  },

  delivery(settings) {
    const strength = Math.max(0.1, settings.wetStrength ?? 1);

    return {
      inkAbsorbance: [0, 0, 0],
      dose: 1,
      fluorescence: 0,
      streaks: 0,
      fullFilm: 0,
      feedRate: 0,
      pressureFlow: 0,
      liquidShare: 1,
      layering: 1,
      skipping: 0,
      impression: 0,
      felt: { seepage: 0, lifting: 75 * strength, releasing: 26, scrubbing: 0 },
      cover: null,
    };
  },
};
