/** A highlighter moves slowly and evenly, and writes nothing readable in small letters. */
export const HIGHLIGHTER_HAND = { pace: 0.6, pressureVariation: 0, letterSize: 14 };

/**
 * Pens and papers are chosen separately. Each starts from the default settings of its own kind and leaves the other alone,
 * along with the light and the view.
 */
export const PEN_PRESETS = [
  { name: "Water brush", values: { wetTool: "water" } },
  { name: "Smudge", values: { pen: "smudge" } },
  { name: "Blow", values: { wetTool: "blow" } },
  { name: "Royal blue", values: {} },
  {
    name: "Teal, red sheen",
    values: {
      inkColor: "#00aabf", strength: 1.05, thickColor: "#4f86a9", sheen: 0.95, sheenColor: "#e0284a", dryingTime: 13, edgeDarkening: 0.15, soaking: 0.67, spreading: 0.67,
      nibWidth: 0.95, flow: 0.45, flex: 0.3, letterSize: 6,
    },
  },
  {
    name: "Flex nib, iron gall",
    values: {
      inkColor: "#2b2a33", strength: 0.85, thickColor: "#808080", sheen: 0, dyeSplit: 0.1, edgeDarkening: 0.3, nibWidth: 0.5, flex: 1.35, flow: 0.2,
      pressureVariation: 1, slant: 24, pace: 0.8, letterSize: 6,
    },
  },
  {
    name: "Broad stub, burgundy",
    values: {
      inkColor: "#7c1233", strength: 0.75, thickColor: "#7c748f", sheen: 0.15, sheenColor: "#a88a2c", edgeDarkening: 0.2, nibWidth: 1.6, stub: 1, nibAngle: 52, flex: 0.1, flow: 0.25,
      slant: 4, pace: 0.75, letterSize: 8,
    },
  },
  { name: "Wet nib, dark blue", values: { inkColor: "#15307e", strength: 1, thickColor: "#ae5d73", sheen: 0, dyeSplit: 0.85, nibWidth: 0.7, flow: 0.45, pace: 1.25 } },
  { name: "Blue-black", values: { inkColor: "#1c2536", strength: 1, sheen: 0, edgeDarkening: 0.05, letterSize: 6 } },
  {
    name: "Violet, gold shimmer",
    values: {
      inkColor: "#4b2a86", strength: 1.15, thickColor: "#8041be", sheen: 0.3, sheenColor: "#c79a3a", shimmer: 0.85, dryingTime: 10, nibWidth: 1.2, stub: 0.6, flow: 0.38, letterSize: 7,
    },
  },
  { name: "Embossing tool", values: { pen: "embossing-tool", inkColor: "#d9d4c6", sheen: 0, recedingAngle: 0, nibWidth: 1.4, pressure: 0.8, pressureVariation: 0.3, letterSize: 8 } },
  { name: "Rollerball, black", values: describeRollerball("#17171c") },
  { name: "Rollerball, blue", values: describeRollerball("#5f86d8") },
  { name: "Gel, blue", values: describeGel("#1b368f") },
  { name: "Gel, pink", values: describeGel("#e0478f") },
  { name: "Gel, white", values: { ...describeGel("#f6f5f0"), opacity: 0.9, nibWidth: 0.7, flow: 0.4 } },
  { name: "Highlighter, yellow", nameInLink: "yellow-highlighter", values: describeHighlighter("#f3f768") },
  { name: "Highlighter, pink", nameInLink: "pink-highlighter", values: describeHighlighter("#ff9ccb") },
];

function describeRollerball(inkColor) {
  return { pen: "rollerball", inkColor, strength: 1, thickColor: "#808080", sheen: 0, dyeSplit: 0, recedingAngle: 0, dryingTime: 4, soaking: 1.6, nibWidth: 0.5, flow: 0.4 };
}

/** Gel is too thick to spread through paper, whatever the paper. */
function describeGel(inkColor) {
  return {
    pen: "gel", inkColor, opacity: 0.92, strength: 1, thickColor: "#808080", sheen: 0, dyeSplit: 0, recedingAngle: 0, dryingTime: 8, soaking: 0.8, spreading: 0, nibWidth: 0.45, flow: 0.3,
  };
}

/** Its ink is about as thin as that of a rollerball. */
function describeHighlighter(highlightColor) {
  return { ...describeRollerball("#17171c"), ...HIGHLIGHTER_HAND, pen: "highlighter", nibWidth: 5, highlightWidth: 5, inkColor: highlightColor, highlightColor, fluorescence: 0.8, soaking: 1, dryingTime: 3.5 };
}

export const PEN_PRESET_KEYS = [
  "pen", "opacity", "nibWidth", "stub", "nibAngle", "flex", "flow", "feedSpeed", "pressureFlow", "skipping", "impression", "inkColor", "strength", "deepening", "thickColor", "dryingTime",
  "recedingAngle", "edgeDarkening", "dyeSplit", "soaking", "spreading", "sheen", "sheenColor", "shimmer", "highlightWords", "highlightColor", "highlightWidth", "fluorescence", "smearing",
  "pressure", "pressureVariation", "downstrokes", "slant", "pace", "letterSize", "wetTool",
];
