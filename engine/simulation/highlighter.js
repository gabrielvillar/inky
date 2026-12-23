import { toLinearColor } from "./ink-properties.js";

const FULL_FILM = 0.34;
/** Dry ink looks deeper than its dye alone, because light crosses it more than once. This makes one sweep the colour in the picker. */
const DRY_DEPTH = 1.4;
const TIP_ANGLE = (79 * Math.PI) / 180;

/**
 * Wet felt goes on seeping while it rests, so ends come out darker. Film units a second.
 * It also lifts dried ink and lets it go again, both as shares a second.
 */
const SEEPAGE = 2.5;
const FASTEST_LIFTING = 50;
const RELEASING = 5;

/** A felt chisel-tip pen with fluorescent ink: a broad band, the same width whatever the pressure. */
export const highlighter = {
  id: "highlighter",
  label: "Highlighter",
  band: true,

  footprint(settings) {
    const across = settings.nibWidth / 2;

    return { across, along: across * 0.22, dwell: 1, angle: TIP_ANGLE };
  },

  delivery(settings) {
    const inkAbsorbance = [];

    for (const channel of toLinearColor(settings.highlightColor)) {
      inkAbsorbance.push(-Math.log(Math.max(channel, 0.02)) / FULL_FILM / DRY_DEPTH);
    }

    return {
      inkAbsorbance,
      dose: FULL_FILM,
      fluorescence: settings.fluorescence,
      streaks: 0.65,
      fullFilm: FULL_FILM,
      feedRate: 190,
      felt: { seepage: SEEPAGE, lifting: FASTEST_LIFTING * settings.smearing, releasing: RELEASING, scrubbing: 1 },
      pressureFlow: 0,
      liquidShare: 1,
      skipping: settings.tooth * 0.35,
      impression: 0.05,
      cover: null,
    };
  },
};
