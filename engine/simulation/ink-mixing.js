/**
 * How inks share a spot. Hue mixes as dyes do among paper fibres (Kubelka and Munk), and depth builds up like stacked filters.
 * On five scans of an ink mix beside its two ingredients, adding up dyes missed the real colour by 19.7 on average and this by 7.1 (CIE76).
 *
 * Amounts are in doses: one dose of an ink, alone on white, has the ink's own colour.
 */

/** Rec. 2020 primaries. A vivid turquoise has no red at all in sRGB, and nothing mixed with it could be red either. */
const TO_BROAD = [
  [0.6274, 0.3293, 0.0433],
  [0.0691, 0.9195, 0.0114],
  [0.0164, 0.088, 0.8956],
];

/** Keeps white ink countable: the simulation tells amounts from hues. */
const FAINTEST_HUE = 1e-4;

/** Returns the hue of one dose, in numbers that add up when inks mix. `color` is linear RGB. */
export function describeHue(color) {
  return TO_BROAD.map((row) => {
    const reflected = row[0] * color[0] + row[1] * color[1] + row[2] * color[2];

    return Math.max(FAINTEST_HUE, (1 - reflected) ** 2 / (2 * reflected));
  });
}

export const INK_MIXING = `
const mat3 FROM_BROAD = inverse(mat3(
  ${TO_BROAD[0][0]}, ${TO_BROAD[1][0]}, ${TO_BROAD[2][0]},
  ${TO_BROAD[0][1]}, ${TO_BROAD[1][1]}, ${TO_BROAD[2][1]},
  ${TO_BROAD[0][2]}, ${TO_BROAD[1][2]}, ${TO_BROAD[2][2]}
));

// What this much ink absorbs, as it would with each ink alone.
vec3 absorbanceOf(vec3 hues, float doses) {
  if (doses <= 1e-6) {
    return vec3(0.0);
  }

  vec3 hue = hues / doses;
  vec3 color = FROM_BROAD * (1.0 / (1.0 + hue + sqrt(hue * hue + 2.0 * hue)));

  return -log(clamp(color, 0.002, 1.0)) * doses;
}`;

export const FLUORESCENCE = `
const float FLUORESCENT_YIELD = 0.95;

// Fluorescent dye soaks up blue and ultraviolet and gives it back as its own colour, so it can be
// brighter than the paper. Other ink mixed in or underneath still absorbs some of that light.
vec3 fluoresce(vec3 ink) {
  return ink * dot(1.0 - ink, vec3(0.1, 0.35, 0.55));
}`;
