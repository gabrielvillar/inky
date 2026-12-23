import { gelPen, rollerball } from "./ball-pens.js";
import { embossingTool } from "./embossing-tool.js";
import { fountainPen } from "./fountain-pen.js";
import { highlighter } from "./highlighter.js";
import { smudge } from "./smudge.js";

export const PENS = {
  [fountainPen.id]: fountainPen,
  [rollerball.id]: rollerball,
  [gelPen.id]: gelPen,
  [highlighter.id]: highlighter,
  [smudge.id]: smudge,
  [embossingTool.id]: embossingTool,
};

/** Whether this pen lays down a broad band rather than a round stroke. */
export function isBandPen(medium) {
  return medium.band === true;
}

/** The setting that holds this pen's ink colour. Most pens use the shared ink colour. */
export function inkColourKeyOf(medium) {
  return medium.colourKey ?? "inkColor";
}

export function inkColourOf(medium, settings) {
  return settings[inkColourKeyOf(medium)] ?? settings.inkColor;
}

/** The setting that holds this pen's line width. A band tip uses its own width, not nib width. */
export function widthKeyOf(medium) {
  return medium.widthKey ?? "nibWidth";
}
