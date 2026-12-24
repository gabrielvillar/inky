/** The pens, inks and papers on offer, built from the engine's own presets. */
import { DEFAULT_PARAMETERS } from "../engine/presets/default-parameters.js";
import { PEN_PRESETS } from "../engine/presets/pen-presets.js";
import { BRUSH_LIST } from "./brushes.js";
import { PAPER_PRESETS, PAPER_PRESET_KEYS } from "../engine/presets/paper-presets.js";

// Lit by the engine's drawn window, so no room photo has to be loaded.
export const BASE = { ...DEFAULT_PARAMETERS, room: "window", wetRadius: 4, wetStrength: 1 };

const PEN_KEYS = [
  "pen", "opacity", "nibWidth", "stub", "nibAngle", "flex", "layering", "flow", "feedSpeed", "pressureFlow", "skipping", "impression", "inkColor", "strength", "soaking", "spreading",
  "deepening", "thickColor", "dryingTime", "recedingAngle", "edgeDarkening", "dyeSplit", "sheen", "sheenColor", "shimmer",
  "highlightColor", "highlightWidth", "fluorescence", "smearing", "pressure", "pressureVariation", "downstrokes", "wetRadius", "wetStrength",
];

const OFFERED = [
  ["fountain", "Fountain pen", "Royal blue", [0.25, 1.6]],
  ["flex", "Flexible nib", "Flex nib, iron gall", [0.25, 1.4]],
  ["stub", "Broad stub", "Broad stub, burgundy", [0.8, 3.5]],
  ["sheen", "Sheening ink", "Teal, red sheen", [0.4, 2.4]],
  ["shimmer", "Shimmer ink", "Violet, gold shimmer", [0.5, 2.8]],
  ["roller", "Rollerball", "Rollerball, black", [0.25, 1.2]],
  ["gel", "Gel pen", "Gel, pink", [0.25, 1.4]],
  ["highlighter", "Highlighter", "Highlighter, yellow", [2, 9]],
  ["smudge", "Smudge", "Smudge", [2, 10]],
];

export const PEN_LIST = OFFERED.map(([id, name, preset, range]) => {
  const values = PEN_PRESETS.find((one) => one.name === preset).values;
  const all = { ...BASE, ...values };

  return { id, name, range, width: id === "smudge" ? BASE.wetRadius : id === "highlighter" ? all.highlightWidth : all.nibWidth, colour: all.inkColor, values: all };
}).concat(BRUSH_LIST.map((brush) => ({ ...brush, brush: true, width: brush.values.nibWidth, colour: brush.values.inkColor, values: { ...BASE, ...brush.values } })));

/** Everything the engine needs to know about one pen, with the width and colour chosen for it. */
export function describePen(id, { width, colour } = {}) {
  const pen = PEN_LIST.find((one) => one.id === id) ?? PEN_LIST[0];
  const values = Object.fromEntries(PEN_KEYS.map((key) => [key, pen.values[key]]));

  if (width) {
    if (id === "smudge") values.wetRadius = width;
    else values.nibWidth = values.highlightWidth = width;
  }

  if (colour) values.inkColor = values.highlightColor = colour;

  return values;
}

export const INKS = ["#1d429c", "#1c2536", "#17171c", "#7c1233", "#c4342b", "#d9731a", "#00808f", "#2f6b3a", "#4b2a86", "#e0478f", "#7a5230", "#f6f5f0"];
export const HIGHLIGHTS = ["#f3f768", "#ff9ccb", "#9be8ff", "#ffc46b", "#a9f09a"];

export const PAPERS = PAPER_PRESETS.map(({ name, values }) => ({ name, color: values.paperColor ?? BASE.paperColor }));
export const RULINGS = [["none", "Plain"], ["lines", "Lines"], ["dots", "Dots"], ["grid", "Grid"]];

export function describePaper(name, ruling = "none") {
  const values = PAPER_PRESETS.find((one) => one.name === name)?.values ?? {};
  const paper = Object.fromEntries(PAPER_PRESET_KEYS.map((key) => [key, values[key] ?? BASE[key]]));

  return { ...paper, ruling };
}
