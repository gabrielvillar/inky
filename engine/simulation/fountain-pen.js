import { USUAL_DOSE, describeInkAbsorbance } from "./ink-properties.js";

/**
 * A medium says how one kind of pen puts colour on paper. The simulation and
 * renderer only use what is returned here, so gel, ballpoint, watercolour,
 * pencil or crayon can each be another object with the same two functions.
 */
export const fountainPen = {
  id: "fountain-pen",
  label: "Fountain pen",

  /** Nib contact patch in millimetres for a given pressure (0 to 1). */
  footprint(settings, pressure) {
    const spread = Math.max(0.35, 1 + settings.flex * (pressure - 0.5) * 2.2);
    const across = (settings.nibWidth / 2) * spread;
    const along = across * (1 - settings.stub * 0.8);

    // Fine lines get as much ink per area as broad ones, though the nib covers each spot for less time.
    const dwell = Math.min(3, Math.max(1, settings.nibWidth / 2 / across));

    // 0 is an upright edge; -90 and 90 lay it flat, so either side is horizontal.
    return { across, along, dwell, angle: ((90 - settings.nibAngle) * Math.PI) / 180 };
  },

  /** How the ink behaves once it leaves the nib. Rates are per second. */
  delivery(settings) {
    return {
      inkAbsorbance: describeInkAbsorbance(settings),
      dose: USUAL_DOSE,
      fluorescence: settings.fluorescence ?? 0,
      streaks: 0,
      // The nib keeps feeding until the film on the paper is as thick as this.
      // With the flow at zero it has run dry and only presses.
      fullFilm: (0.35 + settings.flow * 0.75) * Math.min(1, settings.flow / 0.08),
      feedRate: (70 + settings.flow * 90) * settings.feedSpeed,
      pressureFlow: settings.pressureFlow,
      // All of the ink arrives as liquid. A gel or wax would put part of it straight onto the fibres.
      liquidShare: 1,
      layering: settings.layering,
      // Smooth paper has no hollows to miss.
      skipping: settings.skipping * Math.min(1, 0.2 + settings.tooth * 1.2),
      // The same force on a finer point presses harder on each fibre.
      impression: settings.impression * Math.min(1.5, Math.pow(0.6 / (settings.nibWidth * (1 - settings.stub * 0.5)), 0.8)),
      cover: null,
    };
  },
};
