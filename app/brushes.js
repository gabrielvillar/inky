/**
 * Paint brushes, made for this app in the same shape as the engine's own pens. Hair bends: a light touch draws with the point, and pressing
 * spreads it out. `follows` turns the brush with the line, so that the streaks its hairs leave run along the stroke.
 */
import { PENS } from "../engine/simulation/pens.js";
import { USUAL_DOSE, describeInkAbsorbance, toLinearColor } from "../engine/simulation/ink-properties.js";

/**
 * The engine lets a tip reach deeper into the paper the longer it touches in one frame, which would band a broad brush at every frame.
 * A brush counts as touching briefly and feeding faster instead, so only its pressure decides how deep it reaches.
 */
const BRIEFLY = 0.06;

function makeBrush({ id, label, point, belly, length, wetness, feed, streaks, skipping, pressureFlow, liquidShare = 1, covers = false }) {
  return {
    id,
    label,
    follows: true,

    footprint(settings, pressure) {
      const across = (settings.nibWidth / 2) * (point + belly * Math.pow(pressure, 1.3));

      return { across, along: across * length, dwell: BRIEFLY, angle: 0 };
    },

    delivery(settings) {
      return {
        inkAbsorbance: describeInkAbsorbance(settings),
        dose: USUAL_DOSE,
        fluorescence: 0,
        streaks,
        fullFilm: wetness * liquidShare,
        feedRate: feed / BRIEFLY,
        pressureFlow,
        liquidShare,
        // Each dry layer of paint deepens the one below it.
        layering: settings.layering,
        skipping: skipping * Math.min(1, 0.35 + settings.tooth * 1.2),
        impression: 0,
        cover: covers ? { color: toLinearColor(settings.inkColor), opacity: settings.opacity } : null,
      };
    },
  };
}

const BRUSHES = [
  makeBrush({ id: "brush-watercolour", label: "Watercolour", point: 0.16, belly: 1.25, length: 0.75, wetness: 0.7, feed: 90, streaks: 0.3, skipping: 0.1, pressureFlow: 0.15 }),
  makeBrush({ id: "brush-ink", label: "Ink brush", point: 0.05, belly: 1.5, length: 0.85, wetness: 0.5, feed: 320, streaks: 0.1, skipping: 0.3, pressureFlow: 0.2 }),
  makeBrush({ id: "brush-flat", label: "Flat brush", point: 0.8, belly: 0.3, length: 0.2, wetness: 0.6, feed: 48, streaks: 0.9, skipping: 0.55, pressureFlow: 0.3, liquidShare: 0.3, covers: true }),
  makeBrush({ id: "brush-dry", label: "Dry brush", point: 0.6, belly: 0.6, length: 0.35, wetness: 0.45, feed: 34, streaks: 0.97, skipping: 1, pressureFlow: 0.8, liquidShare: 0.4 }),
];

for (const brush of BRUSHES) PENS[brush.id] = brush;

const PAINT = { sheen: 0, shimmer: 0, thickColor: "#808080", recedingAngle: 0, stub: 0, flex: 0, pressureVariation: 0.7 };

/** What the app offers: id, name, widths in mm, and the settings that differ from an ordinary pen's. */
export const BRUSH_LIST = [
  { id: "watercolour", name: "Watercolour", range: [1, 16], values: { ...PAINT, pen: "brush-watercolour", nibWidth: 6, inkColor: "#2c6fa8", strength: 0.36, layering: 0.9, dryingTime: 13, edgeDarkening: 1, dyeSplit: 0.35, soaking: 0.8, spreading: 2.2 } },
  { id: "inkbrush", name: "Ink brush", range: [0.8, 10], values: { ...PAINT, pen: "brush-ink", nibWidth: 3.5, inkColor: "#17171c", strength: 1, dryingTime: 7, edgeDarkening: 0.1, dyeSplit: 0.1, spreading: 1.3 } },
  { id: "flat", name: "Flat brush", range: [2, 20], values: { ...PAINT, pen: "brush-flat", nibWidth: 8, inkColor: "#c4342b", strength: 1, opacity: 0.94, layering: 0.6, dryingTime: 6, dyeSplit: 0, soaking: 0.6, spreading: 0 } },
  { id: "drybrush", name: "Dry brush", range: [2, 20], values: { ...PAINT, pen: "brush-dry", nibWidth: 7, inkColor: "#7a5230", strength: 0.9, layering: 0.7, dryingTime: 3, dyeSplit: 0, soaking: 1, spreading: 0.2 } },
];
