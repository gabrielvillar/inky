import { BentSheet } from "./bent-sheet.js";
import { FELT, FeltTip } from "./felt-tip.js";
import { checkTargetSupport, createProgram, createTarget, createTexture, deleteTarget, setUniforms } from "./gl.js";
import { DRYING_INK, FLOWING_INK, HOLDING_INK, InkDrying } from "./ink-drying.js";
import { THICK_INK, InkFinish } from "./ink-finish.js";
import { FLUORESCENCE, INK_MIXING, describeHue } from "./ink-mixing.js";
import { FILM_UNIT_MM, ROUNDING_MM } from "./ink-properties.js";
import { InkedTiles } from "./inked-tiles.js";
import { LAID_LINES, NOISE } from "./paper-fibres.js";
import { PaperStrands } from "./paper-strands.js";
import { FIBRE_UPTAKE, SURFACE_TILE_MM, PaperSurface } from "./paper-surface.js";
import { TOUCHING } from "./pen-contact.js";
import { SheetLayer } from "./sheet-layer.js";
import { GRID_VERTEX, WetTiles } from "./wet-tiles.js";

/**
 * Ink on a grid covering the sheet. Each cell stores:
 *   water      film on the surface, saturation of the paper, doses in each unit of dye, share of the cell the film covers
 *   suspended  dye still floating in the film (hues), share of the dye that glows (alpha)
 *   mobile     dye soaked in but still able to move (hues), share of the cell ever inked (alpha)
 *   fixed      dye bound to the fibres (hues), doses dried on the surface (alpha)
 * Dye is stored as the hues of ink-mixing.js, which add up when inks mix. A strong ink has more of them in each dose, so doses are counted too.
 */
const STAMP_FLOATS = 7;
const MAX_STAMPS = 8192;

/** How far laid lines stand out on the roughest paper. */
export const LAID_RELIEF_MM = 0.063;

const A6_WIDTH_MM = 148;

const PAPER_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_paper;
uniform vec2 u_page;
uniform float u_fibres;
uniform float u_laid;
uniform sampler2D u_paperSurface;
uniform sampler2D u_strands;
uniform bool u_hasStrands;
uniform float u_cell;
${NOISE}
${LAID_LINES}

// Short curved fibres scattered at random angles. Returns the height of the tallest one here.
float fibreLayer(vec2 p, float cellSize, float seed) {
  vec2 q = p / cellSize;
  vec2 home = floor(q);
  float tallest = 0.0;

  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 cell = home + vec2(x, y);
      vec2 random = hash22(cell + seed);
      float angle = hash12(cell * 1.7 + seed) * 6.2832;
      vec2 offset = q - cell - random;
      vec2 along = vec2(cos(angle), sin(angle));
      float t = dot(offset, along);
      float across = dot(offset, vec2(-along.y, along.x)) + (random.x - 0.5) * t * t * 0.9;
      float width = 0.035 + 0.05 * random.y;
      float ridge = exp(-across * across / (width * width)) * smoothstep(0.95, 0.6, abs(t));
      tallest = max(tallest, ridge * (0.45 + 0.55 * random.x));
    }
  }

  return tallest;
}

void main() {
  vec2 p = v_uv * u_page;
  // The same bumps as on screen, from 0 in the hollows to 1 on the peaks of office paper.
  float bump = textureLod(u_paperSurface, p / ${SURFACE_TILE_MM}, log2(u_cell * float(textureSize(u_paperSurface, 0).x) / ${SURFACE_TILE_MM})).r;
  float grain = clamp(0.5 + bump * 40.0, 0.0, 1.0);

  float fibres = fibreLayer(p, 0.9, 11.0);
  fibres = max(fibres, fibreLayer(p + 3.1, 0.62, 37.0) * 0.9);
  fibres = max(fibres, fibreLayer(p + 7.7, 1.5, 71.0) * 0.85);

  float laid = laidLines(p);
  float height = grain + laid * u_laid * 0.9;

  // Ink runs along fibres more easily than between them.
  float permeability = mix(0.75 + 0.25 * grain, 0.12 + 1.5 * fibres + 0.25 * grain, u_fibres);
  float resistance = 0.08 + 0.3 * valueNoise(p * 5.0 + 20.0) * (1.0 - fibres * 0.8);

  // Ink races along a loose strand, which is a bundle of fibres with fine gaps between them.
  if (u_hasStrands) {
    float strand = textureLod(u_strands, v_uv, log2(max(u_cell * float(textureSize(u_strands, 0).x) / u_page.x, 1.0))).r;
    permeability = mix(permeability, 40.0, strand);
    resistance *= 1.0 - strand;
  }

  // Pulp gathers in loose clumps before the sheet forms. The fibres themselves repeat every few millimetres, and these do not.
  // Each layer is turned and bent so the noise grid never shows.
  mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
  vec2 q = turn * p + 1.3 * vec2(valueNoise(p * 0.7), valueNoise(p * 0.7 + 31.0));
  float clumps = 0.0;
  float weight = 0.5;
  float scale = 0.35;

  for (int layer = 0; layer < 3; layer++) {
    clumps += (valueNoise(q * scale + float(layer) * 7.3) - 0.5) * weight;
    q = turn * q;
    scale *= 2.1;
    weight *= 0.7;
  }

  o_paper = vec4(height, permeability, resistance, clumps);
}`;

const STAMP_VERTEX = `#version 300 es
layout(location = 0) in vec4 a_placement;
layout(location = 1) in vec3 a_contact;
uniform vec2 u_page;
uniform float u_cell;
out vec2 v_offset;
out vec2 v_point;
flat out vec4 v_shape;
flat out vec2 v_amount;

void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  float reach = max(a_placement.z, a_placement.w) + u_cell * 2.0;
  vec2 position = a_placement.xy + corner * reach;
  v_offset = corner * reach;
  v_point = position;
  v_shape = vec4(a_placement.zw, cos(a_contact.x), sin(a_contact.x));
  v_amount = a_contact.yz;
  gl_Position = vec4(position / (u_page * 0.5), 0.0, 1.0);
}`;

const STAMP_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_offset;
in vec2 v_point;
flat in vec4 v_shape;
flat in vec2 v_amount;
uniform vec2 u_page;
uniform float u_cell;
uniform float u_streaks;
uniform float u_wicking;
out vec4 o_contact;
${FIBRE_UPTAKE}

float streakNoise(float x) {
  float cell = floor(x);
  float f = fract(x);
  return mix(fract(sin(cell * 91.7) * 4375.5), fract(sin((cell + 1.0) * 91.7) * 4375.5), f * f * (3.0 - 2.0 * f));
}

void main() {
  vec2 local = vec2(
    v_offset.x * v_shape.z + v_offset.y * v_shape.w,
    -v_offset.x * v_shape.w + v_offset.y * v_shape.z
  );
  vec2 radii = max(v_shape.xy, vec2(u_cell * 0.7));
  vec2 scaled = local / radii;

  // A broad edge has square corners; a round nib does not.
  float squareness = mix(2.0, 7.0, smoothstep(0.6, 0.22, min(radii.x, radii.y) / max(radii.x, radii.y)));
  vec2 raised = pow(abs(scaled), vec2(squareness));
  float distance = pow(raised.x + raised.y, 1.0 / squareness);
  float edge = u_cell / min(radii.x, radii.y);

  // Liquid runs a little way out along each fibre it meets and stops short between them. The fibres stay put,
  // so every touch of the nib finds the same ragged outline.
  // The steepness turns millimetres into shares of the nib's shape, which differ along and across a broad edge.
  vec2 slope = pow(abs(scaled), vec2(squareness - 1.0)) / radii * pow(max(distance, 1e-3), 1.0 - squareness);
  float wicked = distance - u_wicking * 5.2 * (fibreUptake(v_point + 0.5 * u_page, 0.5 * u_cell) - 0.5) * length(slope);
  float touch = smoothstep(1.0 + edge, 0.82 - edge, wicked);
  float covered = smoothstep(1.0 + edge * 0.75, 1.0 - edge * 0.75, wicked);

  if (touch <= 0.0) {
    discard;
  }

  // Parts of a worn felt tip hold less ink, which leaves streaks along the line.
  float streak = 1.0 - u_streaks * (0.6 * streakNoise(local.x * 2.7 + 40.0) + 0.4 * streakNoise(local.x * 9.0 + 80.0));
  float seconds = v_amount.x * touch * streak;

  // A rounded tip sinks deepest in the middle, and the sheet bends down towards it. The power gives the width at half depth
  // of three grooves measured in paper, 0.35 to 0.46 of the whole.
  float pressed = pow(max(0.0, 1.0 - distance * distance), 3.0);

  // Seconds of contact, the same weighted by pressure, the hardest squeeze, and the share of the cell touched.
  o_contact = vec4(seconds, seconds * v_amount.y, v_amount.y * pressed, covered);
}`;

/**
 * The ink was matched to real ink with cells of this size, on High. How far the edge of a film blurs is kept at that size on every grid,
 * or a resting pen would leave more ink, and lines darker rims, the finer the grid.
 */
export const MATCHED_CELL = `
const float MATCHED_CELL_MM = ${A6_WIDTH_MM / 2304};`;

// Share of a cell that liquid can spread over: where a film already lies, and ink still damp from an earlier stroke.
export const WETTED_SHARE = `
float wettedShare(vec4 water, float inked) {
  return max(water.w, inked * smoothstep(0.01, 0.05, water.y));
}`;

/**
 * How far surface tension pulls nearby liquid over this cell: 1 in a narrow gap or sharp corner between strokes, 0 beside a straight line.
 * It depends on how much of the paper around it the nib has touched and left wet. A straight edge gives half, and the corner between two crossing lines three quarters.
 * Ink that was itself drawn in does not count, or a small loop would close bit by bit from its ends.
 * Nor does dry ink, or a pen would run all over old highlighter. Needs WETTED_SHARE, u_cell, u_dents, u_water and u_mobile.
 */
const DRAWN_IN = `
// Matched to the gaps left between strokes in scans of real ink on cream paper.
const float FILL_REACH_MM = 0.29;
const float FILLS_FROM = 0.6;

float drawnIn(ivec2 here) {
  vec2 size = vec2(textureSize(u_dents, 0));
  float apart = FILL_REACH_MM / (2.6 * u_cell);
  float touched = 0.0;
  float whole = 0.0;

  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      float weight = 1.0 - float(x * x + y * y) / 6.8;

      if (weight > 0.0) {
        vec2 place = (vec2(here) + 0.5 + vec2(x, y) * apart) / size;
        float wet = step(0.01, wettedShare(textureLod(u_water, place, 0.0), textureLod(u_mobile, place, 0.0).a));

        touched += weight * wet * textureLod(u_dents, place, 0.0).g;
        whole += weight;
      }
    }
  }

  return smoothstep(FILLS_FROM, FILLS_FROM + 0.08, touched / whole);
}`;

/**
 * The height a film would settle to inside its outline, relaxed a little further each step: an arch across a pen line,
 * flat further from the edge than the rounding distance.
 *
 * The second channel is how steep the film's edge is, as a share of the angle at which it lets go. It is averaged over nearby liquid,
 * because surface tension does not let a film thin out in spots much smaller than the line. The third is the share of nearby liquid that still holds on,
 * which rises towards the ink that a released film draws back into.
 *
 * The last channel is -1 at a weak spot, where the pen landed or pressed lightest, and reaches 1 where the film has let go.
 * A weak spot lets go once it is thin enough. The edge then slows as it deepens the ink ahead of it, and waits while that ink is steep enough to hold on.
 */
const SHAPE_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_shape;
uniform vec2 u_page;
uniform vec3 u_weakSpot;
uniform float u_dt;
uniform sampler2D u_shape;
uniform sampler2D u_water;
uniform sampler2D u_mobile;
uniform float u_cell;
uniform float u_rounding;
uniform sampler2D u_dents;
${HOLDING_INK}
${MATCHED_CELL}
${WETTED_SHARE}
${DRAWN_IN}

vec4 shapeAt(ivec2 cell) {
  return texelFetch(u_shape, clamp(cell, ivec2(0), textureSize(u_shape, 0) - 1), 0);
}

// What a neighbour adds to the averages. Dry cells add nothing, and ink that has let go says nothing about the steepness of ink that has not.
vec2 averagesBeside(vec4 other, vec4 own) {
  if (other.r <= 0.0) {
    return own.gb;
  }

  return vec2((other.a >= 1.0) == (own.a >= 1.0) ? other.g : own.g, other.b);
}

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 water = texelFetch(u_water, here, 0);
  float wetted = wettedShare(water, texelFetch(u_mobile, here, 0).a);

  vec4 right = shapeAt(here + ivec2(1, 0));
  vec4 left = shapeAt(here - ivec2(1, 0));
  vec4 above = shapeAt(here + ivec2(0, 1));
  vec4 below = shapeAt(here - ivec2(0, 1));

  if (wetted < 1.0 && max(max(right.r, left.r), max(above.r, below.r)) > 0.0) {
    wetted = max(wetted, drawnIn(here));
  }

  if (wetted <= 0.0) {
    // A released cell that has dried still counts while the ink beside it is wet, or the edge would stop there.
    bool besideWet = max(max(right.r, left.r), max(above.r, below.r)) > 0.0;
    o_shape = vec4(vec3(0.0), shapeAt(here).a >= 1.0 && besideWet ? 1.0 : 0.0);
    return;
  }

  vec4 around = right + left + above + below;
  float across = u_cell / u_rounding;
  // The arch comes down to nothing half a matched cell beyond the last wet cell.
  float drySides = dot(vec4(lessThanEqual(vec4(right.r, left.r, above.r, below.r), vec4(0.0))), vec4(1.0));
  float beyond = (MATCHED_CELL_MM - u_cell) / (MATCHED_CELL_MM + u_cell);
  float settled = wetted * (around.r + u_cell * u_cell) / (4.0 + across * across - beyond * drySides * wetted);
  HoldingInk hold = holdingInkAt(here);
  float near = u_cell * u_cell / (hold.reach * hold.reach);
  vec4 before = shapeAt(here);
  float released = before.a;

  if (released == 0.0 && distance(gl_FragCoord.xy * u_cell - u_page * 0.5, u_weakSpot.xy) < u_weakSpot.z) {
    released = -1.0;
  }

  vec2 own = vec2(min(4.0, water.x / max(hold.pressure * settled, 1e-6)), released < 1.0 ? 1.0 : 0.0);

  if (before.r <= 0.0) {
    before.gb = own;
  }

  vec2 beside = averagesBeside(right, before) + averagesBeside(left, before) + averagesBeside(above, before) + averagesBeside(below, before);
  vec2 averages = (beside + near * own) / (4.0 + near);
  bool besideReleased = max(max(right.a, left.a), max(above.a, below.a)) >= 1.0;

  if (released < 0.0) {
    released = hold.pressure > 0.0 && (besideReleased || averages.x < 1.0) ? 1.0 : -1.0;
  } else if (released < 1.0) {
    // Surface tension pulls in slivers left behind at the sides. At a straight edge half the liquid nearby still holds on.
    float sliver = 1.0 - smoothstep(0.2, 0.4, averages.y);
    float speed = hold.retreat * max(sliver, 1.0 - averages.x * averages.x * averages.x);
    released = besideReleased ? min(1.0, released + speed * u_dt / u_cell) : 0.0;
  }

  o_shape = vec4(settled, averages, released);
}`;

/**
 * How much liquid crosses into a cell from one beside it in a step, on top of the paper and inside it.
 * Positive arrives, negative leaves. Needs MATCHED_CELL.
 */
export const INK_FLOW = `
uniform float u_dt;
uniform float u_cell;
uniform float u_levelling;
uniform float u_deepFlow;
uniform float u_stain;
uniform sampler2D u_depths;
uniform bool u_isBent;
${FLOWING_INK}

const float WET = 0.002;
const float PINNED_DEPTH = 1.1;
const float DAMP = 0.0015;
// The most of a released film that can move on in one step.
const float FASTEST_DRAWING_BACK = 0.2;
// The same for a film that runs into a groove.
const float FASTEST_SINKING = 0.1;
const vec2 STILL_INSIDE = vec2(0.8, 0.97);
const float RUNNING_INSIDE = 0.1;

// Height of the settled film where liquid crosses between two cells: the lower of the two on the matched grid.
float shapeBetween(float shape, float otherShape) {
  if (min(shape, otherShape) <= 0.0) {
    return 0.0;
  }

  return max(0.0, 0.5 * (shape + otherShape - abs(shape - otherShape) * MATCHED_CELL_MM / u_cell));
}

// How far the film stands above the height it would settle to. Liquid runs from where this is high to where it is low.
float pressure(float film, float shape) {
  return film / max(shape, 1e-7);
}

// How far down the sheet is bent, and how much that changes from one cell to the next, in the same unit as the film.
vec2 bentAt(ivec2 cell) {
  return texelFetch(u_depths, cell, 0).rg / ${FILM_UNIT_MM};
}

// Far from any outline, liquid hardly runs: 1 near one, as in all lines of a usual width.
// Otherwise strokes laid over each other sweep dye together into dark lines. How far from it, and how little, are guesses.
float easeOfRunning(float shape, float otherShape, ivec2 here, ivec2 there) {
  // A film without an outline nearby settles to this height.
  float inside = min(shape, otherShape) / ${(ROUNDING_MM ** 2).toFixed(6)};
  float still = smoothstep(STILL_INSIDE.x, STILL_INSIDE.y, inside);

  // Ink still has to find its level in a groove.
  if (u_isBent && still > 0.0) {
    still *= 1.0 - smoothstep(0.0, 0.5, max(bentAt(here).x, bentAt(there).x));
  }

  return mix(1.0, RUNNING_INSIDE, still);
}

// Each cell gives its film, the share of it that is wetted, its row of u_shape, its row of u_paper and how its ink flows.
float filmFlow(float film, float otherFilm, float coverage, float otherCoverage, vec4 shapes, vec4 otherShapes, vec4 paper, vec4 otherPaper,
  FlowingInk ink, FlowingInk otherInk, float ease) {
  float levelling = ease * min(0.24, u_levelling * (u_dt / (u_cell * u_cell)));
  float shape = shapes.r;
  float otherShape = otherShapes.r;
  bool released = shapes.a >= 1.0;

  // Cells at the rim are only partly covered. Comparing depth rather than amount keeps them that way,
  // so the edge stays where the nib left it until the film bulges enough to spill over.
  float depth = film / max(coverage, 0.04);
  float otherDepth = otherFilm / max(otherCoverage, 0.04);
  float shared = min(coverage, otherCoverage);
  float pin = PINNED_DEPTH + 0.25 * (paper.r + otherPaper.r);
  float spilling = (1.0 - shared) * smoothstep(pin, pin + 0.4, max(depth, otherDepth));

  float push = pressure(otherFilm, otherShape) - pressure(film, shape);
  float giving = push > 0.0 ? otherFilm : film;
  float taking = push > 0.0 ? film : otherFilm;

  // Fibres hold back the front of a film creeping over damp ink, so it stops along a ragged line.
  float grip = 0.5 * (paper.b + otherPaper.b);
  float open = mix(smoothstep(grip, grip + 0.15, giving), 1.0, smoothstep(0.0, 0.04, taking));

  // Surface tension keeps the film arched, so what the thin edge loses is replaced from inside.
  // That one flow also carries the dye outwards, which leaves a darker rim.
  // A film that has let go draws back towards the ink that still holds on, and is not refilled from there.
  // It leaves a stain, with a sharp border where it stopped.
  bool otherReleased = otherShapes.a >= 1.0;
  float drawnBack = 0.0;

  if (released || otherReleased) {
    bool leavingHere = released && (!otherReleased || otherShapes.b > shapes.b);
    bool arrivingHere = otherReleased && (!released || shapes.b > otherShapes.b);
    float fromShape = leavingHere ? shape : otherShape;
    float toShape = leavingHere ? otherShape : shape;
    // Along the line, not out over its edge.
    float along = smoothstep(0.5, 0.9, toShape / max(fromShape, 1e-7));
    float leaving = max(0.0, (leavingHere ? film : otherFilm) - u_stain * fromShape);
    // A bulge pushes back, or a notch between two lines would collect a black bead.
    float room = 1.0 - smoothstep(0.5, 0.9, (leavingHere ? otherFilm / max(otherInk.fullFilm, 1e-3) : film / max(ink.fullFilm, 1e-3)));

    // Ink that has let go only gathers against ink that still holds. Otherwise it would leave dark blotches on the way there.
    if (released && otherReleased) {
      room *= 1.0 - smoothstep(1.0, 1.05, leavingHere ? otherFilm / max(film, 1e-4) : film / max(otherFilm, 1e-4));
    }

    // No faster than the film's own edge, or it would pile up before it can level out.
    float pace = min(FASTEST_DRAWING_BACK, (leavingHere ? ink.retreat : otherInk.retreat) * u_dt / u_cell);

    push = 0.0;
    drawnBack = leavingHere || arrivingHere ? along * room * pace * leaving * (leavingHere ? -1.0 : 1.0) : 0.0;
  }

  float running = min(0.24, levelling * (1.0 + u_deepFlow * pow(max(film, otherFilm), 3.0)));

  return running * shapeBetween(shape, otherShape) * push * open * (1.0 - spilling) + levelling * (otherFilm - film) * spilling + drawnBack;
}

// Ink runs down into a groove where the sheet was bent, until its surface is level. A pen's own dents are too shallow to matter.
float sinkingFlow(float film, float otherFilm, float coverage, float otherCoverage, ivec2 here, ivec2 there) {
  if (!u_isBent) {
    return 0.0;
  }

  vec2 bent = bentAt(here);
  vec2 otherBent = bentAt(there);
  float deeper = bent.x - otherBent.x;
  bool arriving = deeper > 0.0;
  float giving = arriving ? otherFilm : film;
  float steepest = max(arriving ? otherBent.y : bent.y, abs(deeper));
  float running = min(0.24, u_levelling * (u_dt / (u_cell * u_cell)));

  // The limit is on the whole flow. With one for each direction, ink would run along the grid instead of straight down the slope.
  return (arriving ? coverage : otherCoverage) * deeper * min(running, FASTEST_SINKING * giving / max(steepest, 1e-9));
}

// Each cell gives how soaked it is, its row of u_paper, how deeply it is dented and how its ink flows.
float soakedFlow(float saturation, float otherSaturation, vec4 paper, vec4 otherPaper, float dent, float otherDent, FlowingInk ink, FlowingInk otherInk) {
  float channel = sqrt(paper.g * otherPaper.g) * (1.0 - 0.3 * (dent + otherDent));
  float resistance = 0.5 * (paper.b + otherPaper.b);
  float open = smoothstep(resistance, resistance + 0.15, max(saturation, otherSaturation));

  return min(0.2, 0.5 * (ink.spread + otherInk.spread) * (u_dt / (u_cell * u_cell)) * channel) * (otherSaturation - saturation) * open;
}`;

const STEP_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_water;
layout(location = 1) out vec4 o_suspended;
layout(location = 2) out vec4 o_mobile;
layout(location = 3) out vec4 o_fixed;

uniform sampler2D u_water;
uniform sampler2D u_suspended;
uniform sampler2D u_mobile;
uniform sampler2D u_fixed;
uniform sampler2D u_paper;
uniform sampler2D u_contact;
uniform sampler2D u_shape;
uniform sampler2D u_dents;

uniform int u_depositing;

// In each unit of film.
uniform vec3 u_inkHues;
uniform float u_inkDoses;
uniform float u_fluorescence;
uniform float u_feedRate;
uniform float u_pressureFlow;
uniform float u_liquidShare;
uniform float u_layering;

// Only for felt tips.
uniform float u_seepage;
uniform float u_lifting;
uniform float u_releasing;
uniform sampler2D u_carried;
uniform vec2 u_page;
uniform vec4 u_tip;
uniform vec2 u_tipSize;
uniform float u_resting;
${FELT}
uniform float u_skipping;

uniform float u_dyeDiffusion;
uniform float u_fixing;
uniform vec4 u_windStroke;
uniform float u_windRadius;
uniform float u_windStrength;

// Water leaves the paper this much more slowly than the film.
const float PAPER_DRYING = 0.8;

// How fast dried dye spreads under fresh ink, in mm² per second. Faster than it would in still water, as the nib stirs it. A guess.
const float LOOSENING = 0.002;

// Width of the strip along the outline that dries faster.
const float EDGE_MM = 0.1;
${MATCHED_CELL}
${INK_FLOW}
${DRYING_INK}
${WETTED_SHARE}
${DRAWN_IN}
${TOUCHING}

// Inks that split into colours leave some of their dye behind as they soak on.
vec3 dyeMobility(float dyeSplit) {
  return 0.8 + dyeSplit * vec3(0.2, -0.25, -0.6);
}

float total(vec3 hues) {
  return dot(hues, vec3(1.0));
}

// 1 where the ink here is the one in the pen, 0 where it is quite another.
float sameInk(vec3 hue) {
  vec3 own = u_inkHues / max(u_inkDoses, 1e-6);

  return 1.0 - smoothstep(0.15, 0.5, total(abs(hue - own)) / max(total(hue + own), 1e-6));
}

// Dye that comes loose again under fresh ink of the same kind. Only ink that has dried before left any on top of the paper, which is the last part, in doses.
vec4 looseDye(vec4 fixedDye, float dosesPerDye) {
  float doses = total(fixedDye.rgb) * dosesPerDye;

  if (u_layering >= 1.0 || fixedDye.a <= 0.0 || doses < 1e-6) {
    return vec4(0.0);
  }

  return fixedDye * min(1.0, 4.0 * fixedDye.a / doses) * sameInk(fixedDye.rgb / doses);
}

vec2 windAt(vec2 p) {
  vec2 ab = u_windStroke.zw - u_windStroke.xy;
  float lengthAB = length(ab);

  if (lengthAB < 1e-5 || u_windStrength <= 0.0) {
    return vec2(0.0);
  }

  vec2 dir = ab / lengthAB;
  float t = clamp(dot(p - u_windStroke.xy, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  float fall = 1.0 - smoothstep(0.0, u_windRadius, length(p - (u_windStroke.xy + ab * t)));
  return dir * u_windStrength * fall * 180.0;
}

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  ivec2 limit = textureSize(u_water, 0) - 1;
  ivec2 offsets[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));

  vec4 water = texelFetch(u_water, here, 0);
  vec4 suspended = texelFetch(u_suspended, here, 0);
  vec4 mobile = texelFetch(u_mobile, here, 0);
  vec4 fixedDye = texelFetch(u_fixed, here, 0);
  vec4 contact = u_depositing == 1 ? texelFetch(u_contact, here, 0) : vec4(0.0);

  vec4 waters[4];
  float nearbyWater = water.x + water.y + contact.x;

  for (int i = 0; i < 4; i++) {
    waters[i] = texelFetch(u_water, clamp(here + offsets[i], ivec2(0), limit), 0);
    nearbyWater += waters[i].x + waters[i].y;
  }

  if (nearbyWater < 1e-5) {
    // A trace too small to move or dry would keep its tile among the wet ones.
    o_water = vec4(0.0, 0.0, water.zw);
    o_suspended = suspended;
    o_mobile = mobile;
    o_fixed = fixedDye;
    return;
  }

  vec4 paper = texelFetch(u_paper, here, 0);
  float perCellArea = u_dt / (u_cell * u_cell);

  float film = water.x;
  float saturation = water.y;
  float coverage = wettedShare(water, mobile.a);
  vec3 filmDye = suspended.rgb;
  vec3 soakedDye = mobile.rgb;

  float filmChange = 0.0;
  float saturationChange = 0.0;
  vec3 filmDyeChange = vec3(0.0);
  vec3 soakedDyeChange = vec3(0.0);
  vec4 fixedDyeChange = vec4(0.0);
  vec4 loose = looseDye(fixedDye, water.z);
  float dryNeighbours = 0.0;

  // Doses in the dye here, and the share of them that fluoresces, kept up to date as dye arrives from elsewhere.
  float dosesPerDye = water.z;
  float dyeHere = total(suspended.rgb + mobile.rgb + fixedDye.rgb);
  float dyeArriving = 0.0;
  float dosesArriving = 0.0;
  float glowArriving = 0.0;
  float dent = texelFetch(u_dents, here, 0).r;

  vec4 shapes = texelFetch(u_shape, here, 0);
  FlowingInk ink = flowingInkAt(here);
  DryingInk drying = dryingInkAt(here);

  // Every flow below is equal and opposite for the two cells it joins, so no ink is created or lost.
  for (int i = 0; i < 4; i++) {
    ivec2 there = clamp(here + offsets[i], ivec2(0), limit);
    float otherFilm = waters[i].x;
    float otherSaturation = waters[i].y;
    vec4 otherPaper = texelFetch(u_paper, there, 0);
    FlowingInk otherInk = flowingInkAt(there);

    float thick = max(film, otherFilm);
    float thin = min(film, otherFilm);
    vec2 offset = vec2(offsets[i]);
    vec2 pageCentre = (gl_FragCoord.xy / vec2(limit + 1) - 0.5) * u_page;
    float wind = dot(windAt(pageCentre + offset * 0.5 * u_cell), offset);

    if (thick > WET) {
      vec4 otherSuspended = texelFetch(u_suspended, there, 0);
      vec3 otherFilmDye = otherSuspended.rgb;

      float otherCoverage = wettedShare(waters[i], texelFetch(u_mobile, there, 0).a);
      vec4 otherShapes = texelFetch(u_shape, there, 0);
      float ease = easeOfRunning(shapes.r, otherShapes.r, here, there);
      float flow = filmFlow(film, otherFilm, coverage, otherCoverage, shapes, otherShapes, paper, otherPaper, ink, otherInk, ease);
      flow += sinkingFlow(film, otherFilm, coverage, otherCoverage, here, there);
      float windTransport = min(0.14, abs(wind) * u_dt / max(u_cell, 1e-5));
      flow -= sign(wind) * windTransport * (wind >= 0.0 ? film : otherFilm);

      filmChange += flow;

      // Liquid carries the dye of the cell it leaves, which blurs the dye by half a cell. The other cell's share makes up the difference.
      vec3 dyeInFilm = filmDye / max(film, 1e-4);
      vec3 otherDyeInFilm = otherFilmDye / max(otherFilm, 1e-4);
      float blur = thin > WET ? clamp(MATCHED_CELL_MM / u_cell, 0.5, 2.0) : 1.0;
      filmDyeChange += 0.5 * (flow * (dyeInFilm + otherDyeInFilm) + abs(flow) * blur * (otherDyeInFilm - dyeInFilm));

      float mixing = min(0.12, u_dyeDiffusion * perCellArea) * thin;
      float arriving = (max(flow, 0.0) + mixing) * total(otherDyeInFilm);
      dyeArriving += arriving;
      dosesArriving += arriving * waters[i].z;
      glowArriving += arriving * waters[i].z * otherSuspended.a;

      filmDyeChange += mixing * (otherDyeInFilm - dyeInFilm);

      // The rim of a dried line holds more dye. Unless fresh ink loosens it, it stays behind as a dark line under every later coat.
      if (thin > WET) {
        vec4 otherLoose = looseDye(texelFetch(u_fixed, there, 0), waters[i].z);
        float spreading = min(0.12, LOOSENING * perCellArea);
        float loosened = spreading * total(otherLoose.rgb);

        fixedDyeChange += spreading * (otherLoose - loose);
        dyeArriving += loosened;
        dosesArriving += loosened * waters[i].z;
        glowArriving += loosened * waters[i].z * otherSuspended.a;
      }

      dryNeighbours += otherFilm < film ? 1.0 - min(coverage, otherCoverage) : 0.0;
    }

    if (u_windStrength > 0.0 && abs(wind) > 0.0) {
      vec4 otherFixed = texelFetch(u_fixed, there, 0);
      float dust = min(0.025, abs(wind) * u_dt / max(u_cell, 1e-5) * 0.06);

      fixedDyeChange -= sign(wind) * dust * (wind >= 0.0 ? fixedDye : otherFixed);
    }

    float damper = max(saturation, otherSaturation);

    if (damper > DAMP) {
      vec3 otherSoakedDye = texelFetch(u_mobile, there, 0).rgb;
      float flow = soakedFlow(saturation, otherSaturation, paper, otherPaper, dent, texelFetch(u_dents, there, 0).r, ink, otherInk);
      vec3 mobility = dyeMobility(flow > 0.0 ? otherInk.dyeSplit : ink.dyeSplit);
      float share = clamp(abs(flow) / max(damper, 1e-4), 0.0, 0.2);

      saturationChange += flow;

      if (flow > 0.0) {
        float arriving = share * dot(mobility, otherSoakedDye);
        dyeArriving += arriving;
        dosesArriving += arriving * waters[i].z;
        glowArriving += arriving * waters[i].z * texelFetch(u_suspended, there, 0).a;
      }

      soakedDyeChange += mobility * (flow > 0.0 ? share * otherSoakedDye : -share * soakedDye);
    }
  }

  film = max(0.0, film + filmChange);
  saturation = max(0.0, saturation + saturationChange);
  filmDye = max(vec3(0.0), filmDye + filmDyeChange);
  soakedDye = max(vec3(0.0), soakedDye + soakedDyeChange);
  fixedDye = max(vec4(0.0), fixedDye + fixedDyeChange);

  if (contact.x > 0.0) {
    float pressure = contact.y / contact.x;

    float reached = contact.a * touchingShare(contact, paper.r, u_skipping);
    // Pressing opens the slit in the nib, which then leaves a deeper film.
    // Easing off starves the line more than bearing down floods it.
    float bearing = pressure * 2.0 - 1.0;
    float opened = max(0.15, 1.0 + u_pressureFlow * (bearing > 0.0 ? 0.5 * bearing : bearing));
    vec2 fromTip = (gl_FragCoord.xy / vec2(limit + 1) - 0.5) * u_page - u_tip.xy;
    vec2 onTip = vec2(dot(fromTip, u_tip.zw), dot(fromTip, vec2(-u_tip.w, u_tip.z))) / u_tipSize;
    // A hand rests on one end of the tip, and liquid gathers there in a rounded pool.
    float pooling = mix(1.0, 1.8 * smoothstep(1.0, 0.35, length(vec2((onTip.x + 0.25) / 0.75, 0.9 * onTip.y))), u_resting);
    // Real ink stays wet for many seconds, so a nib crossing an earlier line only tops it up. Ours dries sooner, and would get a second full dose of dye.
    // Dye whose water has gone counts as ink still there. Ink this stroke has just laid down still has its water, so it does not.
    // Another ink goes on in full, as it would over a line written long ago.
    float dosesBound = total(soakedDye + fixedDye.rgb) * dosesPerDye;
    float dosesAfloat = total(filmDye) * dosesPerDye;
    float withoutWater = dosesBound + max(0.0, dosesAfloat - film * u_inkDoses);
    float alreadyInked = clamp(withoutWater / max(u_fullFilm * u_inkDoses, 1e-4), 0.0, 1.0);
    alreadyInked *= sameInk((soakedDye + fixedDye.rgb + filmDye) / max(dosesBound + dosesAfloat, 1e-6));
    // Plain water on the paper should not stop the nib laying ink down; a film already carrying ink still limits how much more it takes.
    float wanted = u_fullFilm * opened * reached;
    float inkHere = total(filmDye) + total(soakedDye) + total(fixedDye.rgb);
    float plainWater = 1.0 - smoothstep(0.0005, 0.01, inkHere);
    float needed = max(max(0.0, wanted - film), wanted * (1.0 - alreadyInked) * plainWater);
    float taken = needed / u_liquidShare * (1.0 - exp(-contact.x * u_feedRate));
    taken += u_seepage * contact.x * reached * pooling;
    float laid = taken * mix(1.0, u_layering, alreadyInked);
    vec3 dye = laid * u_inkHues;
    coverage = max(coverage, reached);
    dyeArriving += total(dye);
    dosesArriving += laid * u_inkDoses;
    glowArriving += laid * u_inkDoses * u_fluorescence;

    if (u_lifting > 0.0) {
      float carried = carriedBy(u_carried, onTip.x);
      vec3 shares = liftedShares(suspended.rgb, mobile.rgb, fixedDye, dosesPerDye, u_inkHues, carried, contact.x * u_lifting, onTip.x);
      vec2 letGo = 1.0 - keptInTip(contact.x * pooling, u_releasing);
      vec4 left = texture(u_carried, vec2(0.5 * onTip.x + 0.5, 0.25)) * letGo.x;
      left += texture(u_carried, vec2(0.5 * onTip.x + 0.5, 0.75)) * letGo.y;

      if (u_scrubbing == 0.0) {
        // A bare tip moves the liquid along with its dye. Felt is always wet.
        film += left.a / u_inkDoses - film * shares.x;
      }

      dyeHere -= total(mat3(filmDye, soakedDye, fixedDye.rgb) * shares);
      filmDye *= 1.0 - shares.x;
      soakedDye *= 1.0 - shares.y;
      fixedDye -= vec4(fixedDye.rgb, total(fixedDye.rgb) * dosesPerDye) * shares.z;
      dye += left.rgb;
      dyeArriving += total(left.rgb);
      dosesArriving += left.a;
      glowArriving += left.a * u_fluorescence;
    }

    film += taken * u_liquidShare;
    filmDye += dye * u_liquidShare;
    fixedDye.rgb += dye * (1.0 - u_liquidShare);
  }

  if (film > 0.0) {
    float soaked = min(film, drying.absorption * (0.5 + 0.5 * paper.g) * (1.0 - 0.6 * dent) * max(0.0, coverage - saturation) * u_dt);
    float share = soaked / film;

    film -= soaked;
    saturation += soaked * 0.9;
    soakedDye += filmDye * share;
    filmDye -= filmDye * share;
    // Air carries water away fastest at the edge: a set amount for each mm of outline, whatever the cell size.
    float edgeDrying = drying.edge * EDGE_MM / u_cell * min(dryNeighbours, 1.0);
    film = max(0.0, film - drying.film * (1.0 + edgeDrying) * coverage * u_dt);
  }

  float dosesHere = dyeHere * dosesPerDye;
  dosesPerDye = (dosesHere + dosesArriving) / max(dyeHere + dyeArriving, 1e-9);

  // Dye left behind by a film that has dried stays on top of the paper, where it can sheen.
  float settling = clamp((1.0 - smoothstep(0.0, 0.06, film / max(coverage, 0.04))) * 7.0 * u_dt, 0.0, 1.0);
  vec3 settled = filmDye * settling;
  filmDye -= settled;
  fixedDye.rgb += settled;
  fixedDye.a += total(settled) * dosesPerDye;

  saturation = max(0.0, saturation - PAPER_DRYING * drying.film * (film > WET ? 0.15 : 1.0) * u_dt);

  float binding = clamp((u_fixing + 6.0 * (1.0 - smoothstep(0.0, 0.12, saturation))) * u_dt, 0.0, 1.0);
  vec3 bound = soakedDye * binding;
  soakedDye -= bound;
  fixedDye.rgb += bound;

  if (film > WET && coverage < 1.0) {
    coverage = max(coverage, drawnIn(here));
  }

  coverage = film > 0.0 ? clamp(max(coverage, film / PINNED_DEPTH), 0.0, 1.0) : 0.0;

  float inked = min(1.0, max(mobile.a, coverage) + max(saturationChange, 0.0) * 6.0);

  o_water = vec4(film, saturation, dosesPerDye, coverage);
  o_suspended = vec4(filmDye, (dosesHere * suspended.a + glowArriving) / max(dosesHere + dosesArriving, 1e-6));
  o_mobile = vec4(soakedDye, inked);
  o_fixed = fixedDye;
}`;

const OPTICS_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_transmission;
layout(location = 1) out vec4 o_surface;
layout(location = 2) out vec4 o_extent;
layout(location = 3) out vec4 o_cover;

uniform sampler2D u_water;
uniform sampler2D u_suspended;
uniform sampler2D u_mobile;
uniform sampler2D u_fixed;
uniform sampler2D u_dents;
uniform sampler2D u_coverColor;
uniform sampler2D u_coverAmounts;
uniform sampler2D u_coverBelow;
uniform bool u_hasCover;

// Doses dried on the surface where sheen starts and where it is complete.
const vec2 SHEEN_DEPOSIT = vec2(0.6, 0.85);
// The last drops of a drying film leave specks smaller than any sheen in the scans, so the deposit is averaged this far.
const float DEPOSIT_SPREAD_MM = 0.09;
uniform float u_cell;
${INK_MIXING}
${FLUORESCENCE}
${THICK_INK}

// Doses dried on the surface per inked area, so bare paper beside a line does not thin its rim.
float depositAround(ivec2 here) {
  ivec2 limit = textureSize(u_fixed, 0) - 1;
  float closeness = 0.5 * u_cell * u_cell / (DEPOSIT_SPREAD_MM * DEPOSIT_SPREAD_MM);
  float dye = 0.0;
  float area = 0.0;

  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      ivec2 there = clamp(here + ivec2(x, y), ivec2(0), limit);
      float weight = exp(-float(x * x + y * y) * closeness);
      dye += weight * texelFetch(u_fixed, there, 0).a;
      area += weight * clamp(texelFetch(u_mobile, there, 0).a, 0.0, 1.0);
    }
  }

  return dye / max(area, 0.04);
}

/**
 * Real inks are not one dye. As ink gets thicker, the colours it absorbs least catch up with those it absorbs most,
 * so thin ink is vivid and thick ink is deeper and greyer. Fitted to scans of 58 inks.
 */
vec3 deepen(vec3 dye, float share, ThickInk thick) {
  float amount = dot(dye, vec3(1.0 / 3.0));

  if (amount < 1e-4) {
    return dye;
  }

  vec3 strength = max(dye / amount, 0.05);
  vec3 growth = clamp(1.0 + thick.deepening * (0.5 * (inversesqrt(strength) - 1.0) - thick.lean), 0.1, 2.5) - 1.0;

  return dye * pow(vec3(clamp(amount / thick.usualDye, 0.1, 4.0)), growth * share);
}

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 water = texelFetch(u_water, here, 0);
  vec4 fixedDye = texelFetch(u_fixed, here, 0);
  vec4 mobile = texelFetch(u_mobile, here, 0);
  vec4 suspended = texelFetch(u_suspended, here, 0);
  vec3 hues = suspended.rgb + mobile.rgb + fixedDye.rgb;
  float doses = dot(hues, vec3(1.0)) * water.z;
  vec3 dye = absorbanceOf(hues, doses);
  float inked = clamp(mobile.a, 0.04, 1.0);
  ThickInk thick = thickInkAt(here);

  // A half-covered cell is half ink and half bare paper, not a paler ink all over. Fluorescent dye keeps its colour.
  o_transmission = vec4(mix(vec3(1.0), exp(-deepen(dye / inked, 1.0 - clamp(suspended.a, 0.0, 1.0), thick)), inked), water.x);

  // Fresh ink merges with damp ink but stands on dry ink as it does on paper, so only damp ink counts towards its outline.
  float damp = clamp(mobile.a, 0.0, 1.0) * smoothstep(0.0, 0.02, water.x + water.y);
  // Only the thickest dried ink shines, so sheen forms ribbons along outlines. It is decided here, cell by cell, because
  // averaging the dye first would lose them when the page is seen from further away.
  float shining = 0.0;

  if (fixedDye.a > 0.0) {
    shining = smoothstep(SHEEN_DEPOSIT.x, SHEEN_DEPOSIT.y, depositAround(here) * thick.strength) * clamp(mobile.a, 0.0, 1.0);
  }

  float driedDye = fixedDye.a * dot(dye, vec3(1.0 / 3.0)) / max(doses, 1e-6);
  o_surface = vec4(shining, 0.0, driedDye, damp);
  o_extent = vec4(clamp(mobile.a, 0.0, 1.0), clamp(water.y, 0.0, 1.0), suspended.a * clamp(mobile.a, 0.0, 1.0), texelFetch(u_dents, here, 0).r);
  o_cover = vec4(0.0);

  if (u_hasCover) {
    vec4 cover = texelFetch(u_coverColor, here, 0);

    if (cover.a > 0.01) {
      // Ink that came later lies on top of the pigment and tints it.
      vec3 huesAbove = max(vec3(0.0), hues - texelFetch(u_coverBelow, here, 0).rgb / cover.a);
      vec3 amounts = texelFetch(u_coverAmounts, here, 0).rgb / cover.a;
      float dosesAbove = max(0.0, doses - amounts.y);
      float glow = clamp((doses * suspended.a - amounts.z) / max(dosesAbove, 1e-3), 0.0, 1.0);
      vec3 ink = exp(-absorbanceOf(huesAbove, dosesAbove));

      o_cover = vec4(cover.rgb / cover.a * (ink + fluoresce(ink) * glow * FLUORESCENT_YIELD), 1.0) * amounts.x * cover.a;
    }
  }
}`;

// Fibres crush under the nib and stay crushed, whether or not any ink comes out. Kept apart from the ink, because only the nib changes them.
const DENT_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
out vec4 o_dent;

uniform sampler2D u_contact;
uniform sampler2D u_water;
uniform sampler2D u_paper;
uniform float u_impression;
uniform float u_softness;
uniform float u_skipping;
uniform bool u_inking;
// A guess: no source measured how depth varies along a groove.
const float UNEVEN_GIVE = 1.2;
${TOUCHING}

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 contact = texelFetch(u_contact, here, 0);

  if (contact.x <= 0.0) {
    discard;
  }

  // Thick clumps of pulp give way less than the thin places between them, so a groove is uneven along its length. Damp paper gives more.
  vec4 paper = texelFetch(u_paper, here, 0);
  float give = clamp(1.0 + UNEVEN_GIVE * (paper.a - 0.5), 0.5, 1.5);
  float squeeze = contact.z * u_impression * u_softness * give * (1.0 + 0.4 * min(texelFetch(u_water, here, 0).y, 1.0));
  // Pulp gets harder to press the flatter it is, so the deepest grooves level off instead of stopping at a flat floor.
  float dent = squeeze / pow(1.0 + pow(squeeze, 4.0), 0.25);
  // The share of the cell a pen has put ink on, whatever the ink did afterwards.
  float touched = u_inking ? contact.a * touchingShare(contact, paper.r, u_skipping) : 0.0;

  o_dent = vec4(dent, touched, 0.0, 0.0);
}`;

// Pigment that hides what is under it: its colour, then its opacity with the doses and glowing doses that were here when it went on, then the hues that were here.
// Ink that comes later is the difference, and tints it.
// Each is mixed in by the share of the cell the pen touched, which is the alpha.
const COVER_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_color;
layout(location = 1) out vec4 o_amounts;
layout(location = 2) out vec4 o_below;

uniform sampler2D u_contact;
uniform sampler2D u_paper;
uniform sampler2D u_water;
uniform sampler2D u_suspended;
uniform sampler2D u_mobile;
uniform sampler2D u_fixed;
uniform float u_skipping;
uniform vec3 u_color;
uniform float u_opacity;
${TOUCHING}

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 contact = texelFetch(u_contact, here, 0);

  if (contact.x <= 0.0) {
    discard;
  }

  float touched = contact.a * touchingShare(contact, texelFetch(u_paper, here, 0).r, u_skipping);
  vec4 suspended = texelFetch(u_suspended, here, 0);
  vec3 hues = suspended.rgb + texelFetch(u_mobile, here, 0).rgb + texelFetch(u_fixed, here, 0).rgb;

  float doses = dot(hues, vec3(1.0)) * texelFetch(u_water, here, 0).z;

  o_color = vec4(u_color, 1.0) * touched;
  o_amounts = vec4(u_opacity, doses, doses * suspended.a, 1.0) * touched;
  o_below = vec4(hues, 1.0) * touched;
}`;

const COPY_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 v_uv;
layout(location = 0) out vec4 o_water;
layout(location = 1) out vec4 o_suspended;
layout(location = 2) out vec4 o_mobile;
layout(location = 3) out vec4 o_fixed;
uniform sampler2D u_water;
uniform sampler2D u_suspended;
uniform sampler2D u_mobile;
uniform sampler2D u_fixed;
uniform bool u_exact;
uniform vec2 u_offset;

void main() {
  if (u_exact) {
    ivec2 here = ivec2(gl_FragCoord.xy + u_offset);

    o_water = texelFetch(u_water, here, 0);
    o_suspended = texelFetch(u_suspended, here, 0);
    o_mobile = texelFetch(u_mobile, here, 0);
    o_fixed = texelFetch(u_fixed, here, 0);
  } else {
    o_water = texture(u_water, v_uv);
    o_suspended = texture(u_suspended, v_uv);
    o_mobile = texture(u_mobile, v_uv);
    o_fixed = texture(u_fixed, v_uv);
  }
}`;

const WET_TOOL_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_water;
layout(location = 1) out vec4 o_suspended;
layout(location = 2) out vec4 o_mobile;
layout(location = 3) out vec4 o_fixed;

uniform sampler2D u_water;
uniform sampler2D u_suspended;
uniform sampler2D u_mobile;
uniform sampler2D u_fixed;
uniform sampler2D u_paper;
uniform vec2 u_page;
uniform vec4 u_waterStroke;
uniform float u_radius;
uniform float u_amount;
uniform float u_dt;
uniform float u_absorbency;
uniform int u_wetMode;

vec4 sampleCells(sampler2D textureAt, vec2 at) {
  ivec2 limit = textureSize(textureAt, 0) - 1;
  ivec2 base = ivec2(floor(at));
  vec2 f = clamp(at - vec2(base), 0.0, 1.0);
  vec4 a = texelFetch(textureAt, clamp(base, ivec2(0), limit), 0);
  vec4 b = texelFetch(textureAt, clamp(base + ivec2(1, 0), ivec2(0), limit), 0);
  vec4 c = texelFetch(textureAt, clamp(base + ivec2(0, 1), ivec2(0), limit), 0);
  vec4 d = texelFetch(textureAt, clamp(base + ivec2(1, 1), ivec2(0), limit), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 water = texelFetch(u_water, here, 0);
  vec4 suspended = texelFetch(u_suspended, here, 0);
  vec4 mobile = texelFetch(u_mobile, here, 0);
  vec4 fixedDye = texelFetch(u_fixed, here, 0);

  vec2 size = vec2(textureSize(u_water, 0));
  vec2 p = (gl_FragCoord.xy / size - 0.5) * u_page;
  vec2 ab = u_waterStroke.zw - u_waterStroke.xy;
  float t = clamp(dot(p - u_waterStroke.xy, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  float fall = 1.0 - smoothstep(0.0, u_radius, length(p - (u_waterStroke.xy + ab * t)));

  if (fall <= 0.0 || u_amount <= 0.0) {
    o_water = water;
    o_suspended = suspended;
    o_mobile = mobile;
    o_fixed = fixedDye;
    return;
  }

  if (u_wetMode == 0) {
    float rate = u_amount * fall * u_dt * 5.0;
    float absorbed = 0.45 + 1.6 * clamp(u_absorbency, 0.0, 1.0);

    float film = min(1.5, water.x + rate * 0.75);
    float saturation = min(1.0, water.y + rate * absorbed * 0.9);
    float rewet = clamp(rate * (0.5 + 0.8 * clamp(u_absorbency, 0.0, 1.0)), 0.0, 0.65);

    vec3 moved = fixedDye.rgb * rewet;
    vec3 soaked = mobile.rgb + moved;
    fixedDye.rgb -= moved;
    fixedDye.a *= 1.0 - rewet;

    float coverage = water.w;
    if (rate > 0.0) {
      coverage = max(coverage, clamp(fall * min(1.0, u_amount * 0.8 + rate * 3.0), 0.0, 1.0));
      mobile.a = max(mobile.a, clamp(rewet * 1.4, 0.05, 0.5));
    }

    o_water = vec4(film, saturation, water.z, coverage);
    o_suspended = suspended;
    o_mobile = vec4(soaked, mobile.a);
    o_fixed = fixedDye;
    return;
  }

  // Smudge and blow carry the wet film and its dye along the drag direction.
  float reach = u_wetMode == 2 ? 1.35 : 0.85;
  vec2 delta = ab * fall * clamp(u_amount * reach, 0.0, 1.0);
  float span = length(delta);
  float longest = u_radius * 0.8;

  if (span > longest) {
    delta *= longest / span;
  }

  vec2 source = (p - delta) / u_page + 0.5;
  vec2 at = source * size - 0.5;

  o_water = sampleCells(u_water, at);
  o_suspended = sampleCells(u_suspended, at);
  o_mobile = sampleCells(u_mobile, at);
  o_fixed = u_wetMode == 2 ? sampleCells(u_fixed, at) : fixedDye;
}`;

function createStateTarget(gl, width, height, format) {
  const textures = [];

  for (let index = 0; index < 4; index += 1) {
    textures.push(createTexture(gl, width, height, format));
  }

  return createTarget(gl, textures);
}

// The pen has eased off, or is pressing again, once its pressure changes by this share.
const LIGHTENED = 0.85;
// Longer than ink takes to dry.
const REMEMBERED_SECONDS = 40;
/** Below about this many mm a second, a felt tip counts as resting. */
const RESTING_SPEED = 8;

const LIGHT_REACH_MM = 1.5;

export class InkSimulation {
  constructor(gl) {
    this.gl = gl;
    this.page = null;
    this.stateFormat = gl.getExtension("EXT_color_buffer_float") ? gl.RGBA32F : gl.RGBA16F;
    gl.getExtension("EXT_color_buffer_half_float");

    // Check each format once on tiny textures; checking the real grids makes drivers allocate them synchronously.
    for (const formats of [
      [this.stateFormat, this.stateFormat, this.stateFormat, this.stateFormat],
      [gl.RGBA16F, gl.RGBA16F, gl.RGBA16F, gl.RGBA16F],
      [gl.RGBA16F, gl.RGBA16F, gl.RGBA8],
      [gl.RGBA8],
      [gl.RG16F],
      [gl.R16F],
      [gl.R8],
    ]) {
      checkTargetSupport(gl, formats);
    }

    this.paperProgram = createProgram(gl, GRID_VERTEX, PAPER_FRAGMENT);
    this.stampProgram = createProgram(gl, STAMP_VERTEX, STAMP_FRAGMENT);
    this.shapeProgram = createProgram(gl, GRID_VERTEX, SHAPE_FRAGMENT);
    this.stepProgram = createProgram(gl, GRID_VERTEX, STEP_FRAGMENT);
    this.opticsProgram = createProgram(gl, GRID_VERTEX, OPTICS_FRAGMENT);
    this.copyProgram = createProgram(gl, GRID_VERTEX, COPY_FRAGMENT);
    this.waterProgram = createProgram(gl, GRID_VERTEX, WET_TOOL_FRAGMENT);
    this.feltTip = new FeltTip(gl);
    this.finish = new InkFinish(gl);
    this.drying = new InkDrying(gl);
    this.wetTiles = new WetTiles(gl);
    this.dentProgram = createProgram(gl, GRID_VERTEX, DENT_FRAGMENT);
    this.coverProgram = createProgram(gl, GRID_VERTEX, COVER_FRAGMENT);

    this.paperSurface = new PaperSurface(gl);
    this.paperStrands = new PaperStrands(gl);
    this.cover = new SheetLayer(gl, [gl.RGBA16F, gl.RGBA16F, gl.RGBA16F]);
    this.hasCover = false;
    this.hasDents = false;
    this.historyBytes = 0;
    this.changedAreas = [];
    this.bentSheet = new BentSheet(gl);
    this.emptyArray = gl.createVertexArray();
    this.stampArray = gl.createVertexArray();
    this.stampBuffer = gl.createBuffer();
    this.stampData = new Float32Array(MAX_STAMPS * STAMP_FLOATS);
    this.stampCount = 0;

    gl.bindVertexArray(this.stampArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stampBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.stampData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, STAMP_FLOATS * 4, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, STAMP_FLOATS * 4, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    /** Set to a SheetRecording to keep what happens to the sheet. */
    this.recording = null;
    this.wetAreas = [];
    this.wetTouch = null;
    /** What decides how fast ink runs, as of the last step. */
    this.flowing = null;
    this.clock = 0;
    this.width = 0;
    this.height = 0;
  }

  /**
   * Sets the sheet size and how fine the grid is. `detail` is the number of cells across an A6 sheet.
   * A finer grid keeps the ink already on the page; a different sheet starts blank.
   */
  setSheet(page, detail) {
    const { gl } = this;
    const cell = A6_WIDTH_MM / detail;
    const width = Math.round(page.width / cell);
    const height = Math.round(page.height / cell);
    const samePage = this.page === page;

    if (samePage && width === this.width) {
      return;
    }

    this.page = page;

    const previous = this.state;
    const next = createStateTarget(gl, width, height, this.stateFormat);
    const spare = createStateTarget(gl, width, height, this.stateFormat);
    const dents = createTarget(gl, [createTexture(gl, width, height, gl.RG16F, { filter: gl.LINEAR })]);

    this.width = width;
    this.height = height;
    this.cell = page.width / width;
    this.wetTiles.resize(width, height, this.cell);

    if (previous) {
      this.copyTextures(previous.textures, next);
      this.copyTextures(previous.textures, spare);
      this.copyTextures(this.dents.textures, dents);

      for (const target of [previous, this.dents, this.spare, this.shape, this.spareShape, this.paperTarget, this.contactTarget, this.opticsTarget]) {
        deleteTarget(gl, target);
      }
    }

    this.state = next;
    this.spare = spare;
    this.dents = dents;
    this.shape = createTarget(gl, [createTexture(gl, width, height, this.stateFormat)]);
    this.spareShape = createTarget(gl, [createTexture(gl, width, height, this.stateFormat)]);
    this.paperTarget = createTarget(gl, [createTexture(gl, width, height, gl.RGBA16F, { filter: gl.LINEAR, mipmaps: true })]);
    this.contactTarget = createTarget(gl, [createTexture(gl, width, height, gl.RGBA16F)]);

    this.opticsTarget = this.createOpticsTarget();
    this.cover.resize(width, height, (textures, target) => this.copyTextures(textures, target));
    this.finish.resize(width, height, (textures, target) => this.copyTextures(textures, target));
    this.drying.kept.resize(width, height, (textures, target) => this.copyTextures(textures, target));

    if (!previous || !samePage) {
      this.inkedTiles = new InkedTiles(page);
      this.clear();
    }
  }

  /** The last texture is only there once the sheet has pigment that hides what is under it. */
  createOpticsTarget() {
    const { gl, width, height } = this;
    const formats = [gl.RGBA16F, gl.RGBA16F, gl.RGBA8];

    if (this.hasCover) {
      formats.push(gl.RGBA16F);
    }

    return createTarget(gl, formats.map((format) => createTexture(gl, width, height, format, { filter: gl.LINEAR, mipmaps: true })));
  }

  /** Takes up to four textures. Those from a sheet of another size, `from`, go in the middle. `grid` is the size of the target. */
  copyTextures([first, second = first, third = first, fourth = first], target, from = this.page, grid = this, exact = false) {
    const width = (grid.width * from.width) / this.page.width;
    const height = (grid.height * from.height) / this.page.height;
    const viewport = [(grid.width - width) / 2, (grid.height - height) / 2, width, height].map(Math.round);

    // Every slot is set, because one left over from an earlier draw can hold the texture that is being written.
    this.drawGrid(this.copyProgram, target, null, { u_water: first, u_suspended: second, u_mobile: third, u_fixed: fourth, u_exact: exact ? 1 : 0, u_offset: [0, 0] }, viewport);
  }

  /** Copies a same-size part of one target into another, adding an offset to the destination coordinates. */
  copySubrect([first, second = first, third = first, fourth = first], target, offsetX, offsetY, viewport) {
    const { gl } = this;

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(...viewport);
    gl.useProgram(this.copyProgram.program);
    setUniforms(gl, this.copyProgram, {
      u_water: first,
      u_suspended: second,
      u_mobile: third,
      u_fixed: fourth,
      u_exact: 1,
      u_offset: [offsetX, offsetY],
    });
    gl.bindVertexArray(this.emptyArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Draws all of a target the size of the grid, or only the tiles within `area` that are wet. */
  drawGrid(program, target, area, uniforms, viewport = [0, 0, this.width, this.height]) {
    const { gl } = this;

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(...viewport);
    gl.useProgram(program.program);
    setUniforms(gl, program, { ...uniforms, ...this.wetTiles.describe(), u_skipDry: false });
    gl.bindVertexArray(this.emptyArray);

    if (!area) {
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return;
    }

    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(area.x, area.y, area.width, area.height);
    this.wetTiles.draw(program, area);
    gl.disable(gl.SCISSOR_TEST);
  }

  makePaper(settings) {
    const { gl } = this;

    this.recording?.changePaper(settings);

    this.paperSurface.make(settings);
    this.paperStrands.make(this.page, settings);
    this.drawGrid(this.paperProgram, this.paperTarget, null, {
      u_page: [this.page.width, this.page.height],
      u_fibres: settings.fibres,
      u_laid: settings.laid,
      u_paperSurface: this.paperSurface.texture,
      u_strands: this.paperStrands.texture,
      u_hasStrands: Number(settings.strands > 0),
      u_cell: this.cell,
    });
    gl.bindTexture(gl.TEXTURE_2D, this.paperTarget.textures[0]);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  clear() {
    const { gl } = this;

    for (const target of [this.state, this.spare, this.dents, this.shape, this.spareShape]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    this.recording?.clear();
    this.hasCover = false;
    this.hasDents = false;
    this.changedAreas = [];
    this.bentSheet.flatten(this.page);
    this.cover.release();
    this.finish.clear();
    this.drying.clear();
    this.wetTiles.fill(0);
    this.feltTip.clean();
    this.inkedTiles.clear();
    this.markedMargin = 0;
    this.wetAreas = [];
    this.wetTouch = null;
    this.stampCount = 0;
    this.weakSpots = [];
    this.inkedPlaces = [];
    this.stroke = null;
    this.lastStamp = { x: 0, y: 0, at: -Infinity };
  }

  /**
   * Notes where a drying film would let go first: where a stroke starts, and where the pen pressed lightest on the way, such as over an arch.
   * The line as a whole decides this. Left to single cells, the film tears in specks along the paper's grain.
   */
  findWeakSpots(x, y, footprint, pressure) {
    const { lastStamp } = this;
    const moved = Math.hypot(x - lastStamp.x, y - lastStamp.y);
    // A little more than the nib, because ink creeps past it.
    const spot = [x, y, footprint.across * 1.9];

    if (!this.stroke || this.clock - lastStamp.at > 0.1 || moved > footprint.across * 2) {
      this.inkedPlaces = this.inkedPlaces.filter((place) => this.clock - place.at < REMEMBERED_SECONDS);

      // A stroke that starts on another line joins it, and has no free end.
      const joins = this.inkedPlaces.some((place) => Math.hypot(x - place.x, y - place.y) < footprint.across * 2);

      this.stroke = { waiting: joins ? [] : [{ spots: [spot], from: 0 }], travelled: 0, heaviest: pressure, lightest: null };
      this.inkedPlaces.push({ x, y, at: this.clock });
      return;
    }

    const { stroke } = this;

    stroke.travelled += moved;

    const lastPlace = this.inkedPlaces.at(-1);

    if (Math.hypot(x - lastPlace.x, y - lastPlace.y) > footprint.across) {
      this.inkedPlaces.push({ x, y, at: this.clock });
    }

    // Ink needs enough line to draw back into. Without this, dots would break up and short tails would end in a black bead.
    if (stroke.waiting.length > 0 && stroke.travelled - stroke.waiting[0].from > footprint.across * 6) {
      this.weakSpots.push(...stroke.waiting.shift().spots);
    }

    if (!stroke.lightest) {
      stroke.heaviest = Math.max(stroke.heaviest, pressure);

      if (pressure < stroke.heaviest * LIGHTENED) {
        stroke.lightest = { pressure, spots: [spot] };
      }

      return;
    }

    const { lightest } = stroke;

    if (pressure < lightest.pressure) {
      stroke.lightest = { pressure, spots: [spot] };
      return;
    }

    const [lastX, lastY] = lightest.spots.at(-1);

    // The weak stretch lasts until the pen bears down again, so a tip just after the lightest point is not cut off from the line.
    if (Math.hypot(x - lastX, y - lastY) > footprint.across) {
      lightest.spots.push(spot);
    }

    if (pressure * LIGHTENED > lightest.pressure) {
      stroke.waiting.push({ spots: lightest.spots, from: stroke.travelled });
      stroke.lightest = null;
      stroke.heaviest = pressure;
    }
  }

  addStamp(x, y, footprint, seconds, pressure) {
    if (this.stampCount >= MAX_STAMPS) {
      return;
    }

    this.recording?.addTouch(x, y, footprint, seconds, pressure);

    if (this.stampCount === 0) {
      this.touch = { from: { x, y }, to: { x, y }, footprint, seconds: 0 };
    }

    this.touch.to = { x, y };
    this.touch.seconds += seconds;

    this.findWeakSpots(x, y, footprint, pressure);
    this.lastStamp = { x, y, at: this.clock };

    this.stampData.set(
      [x, y, footprint.across, footprint.along, footprint.angle, seconds, pressure],
      this.stampCount * STAMP_FLOATS,
    );
    this.stampCount += 1;

    const reach = Math.max(footprint.across, footprint.along) + 1;
    const current = this.wetAreas[this.wetAreas.length - 1];

    if (current && this.clock - current.startedAt < 1) {
      current.left = Math.min(current.left, x - reach);
      current.right = Math.max(current.right, x + reach);
      current.bottom = Math.min(current.bottom, y - reach);
      current.top = Math.max(current.top, y + reach);
      current.touchedAt = this.clock;
    } else {
      this.wetAreas.push({
        left: x - reach,
        right: x + reach,
        bottom: y - reach,
        top: y + reach,
        startedAt: this.clock,
        touchedAt: this.clock,
      });
    }
  }

  /** How far in mm ink can run from where the pen left it. */
  findMargin(physics) {
    return 1.5 + Math.sqrt(physics.spread * physics.dryingSeconds) * 2.5;
  }

  /** Marks the tiles that fresh ink can reach, and those it can tint with light that spreads inside the paper. */
  markInkedTiles(physics) {
    const margin = this.findMargin(physics) + LIGHT_REACH_MM;

    // More feathering also lets ink run further that is already wet.
    if (margin > this.markedMargin) {
      for (const { left, right, bottom, top } of this.wetAreas) {
        this.inkedTiles.mark({ left: left - margin, right: right + margin, bottom: bottom - margin, top: top + margin });
      }

      this.markedMargin = margin;
    }

    for (let stamp = 0; stamp < this.stampCount; stamp += 1) {
      const [x, y, across, along] = this.stampData.subarray(stamp * STAMP_FLOATS, stamp * STAMP_FLOATS + 4);
      const reach = Math.max(across, along) + margin;

      this.inkedTiles.mark({ left: x - reach, right: x + reach, bottom: y - reach, top: y + reach });
    }
  }

  /** The part of the grid that can still change, or null once everything is dry. */
  findWetArea(physics) {
    const stillWet = [];
    let left = Infinity;
    let right = -Infinity;
    let bottom = Infinity;
    let top = -Infinity;

    for (const area of this.wetAreas) {
      const ownPhysics = area.physics ?? physics;

      if (this.clock - area.touchedAt > ownPhysics.dryingSeconds) {
        continue;
      }

      const margin = this.findMargin(ownPhysics);
      const areaLeft = area.left - margin;
      const areaRight = area.right + margin;
      const areaBottom = area.bottom - margin;
      const areaTop = area.top + margin;

      stillWet.push(area);
      left = Math.min(left, areaLeft);
      right = Math.max(right, areaRight);
      bottom = Math.min(bottom, areaBottom);
      top = Math.max(top, areaTop);

      const areaX = Math.max(0, Math.floor((areaLeft + this.page.width / 2) / this.cell));
      const areaY = Math.max(0, Math.floor((areaBottom + this.page.height / 2) / this.cell));
      const areaEndX = Math.min(this.width, Math.ceil((areaRight + this.page.width / 2) / this.cell));
      const areaEndY = Math.min(this.height, Math.ceil((areaTop + this.page.height / 2) / this.cell));

      if (areaEndX > areaX && areaEndY > areaY) {
        this.changedAreas.push({ x: areaX, y: areaY, width: areaEndX - areaX, height: areaEndY - areaY });
      }
    }

    this.wetAreas = stillWet;

    if (stillWet.length === 0) {
      return null;
    }

    const x = Math.max(0, Math.floor((left + this.page.width / 2) / this.cell));
    const y = Math.max(0, Math.floor((bottom + this.page.height / 2) / this.cell));
    const endX = Math.min(this.width, Math.ceil((right + this.page.width / 2) / this.cell));
    const endY = Math.min(this.height, Math.ceil((top + this.page.height / 2) / this.cell));

    if (endX <= x || endY <= y) {
      return null;
    }

    return { x, y, width: endX - x, height: endY - y };
  }

  /**
   * Call when another pen has touched the sheet, before its ink goes on. The ink already there keeps its looks, and dries as it would have.
   * All three describe the pen it came from.
   */
  keepInk(settings, physics, delivery) {
    this.recording?.keepInk(settings, physics, delivery);

    if (!this.inkedTiles.inked.includes(1)) {
      return;
    }

    this.finish.keep(this, settings);

    const wetArea = this.findWetArea(physics);

    if (!wetArea) {
      return;
    }

    this.drying.keep(this, wetArea, physics, delivery);

    // The new pen's first touches are already in the last area, so it counts for both.
    const last = this.wetAreas[this.wetAreas.length - 1];

    for (const area of this.wetAreas) {
      area.physics ??= physics;
    }

    this.wetAreas.push({ ...last, physics: null });
  }

  /** Turns a part of the grid into mm from the middle of the sheet. */
  measureArea({ x, y, width, height }) {
    return {
      left: x * this.cell - this.page.width / 2,
      right: (x + width) * this.cell - this.page.width / 2,
      bottom: y * this.cell - this.page.height / 2,
      top: (y + height) * this.cell - this.page.height / 2,
    };
  }

  /** The box around the touches to be drawn, in cells, with the same room around each as its stamp. */
  findTouched() {
    const touched = { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity };

    for (let stamp = 0; stamp < this.stampCount; stamp += 1) {
      const [x, y, across, along] = this.stampData.subarray(stamp * STAMP_FLOATS, stamp * STAMP_FLOATS + 4);
      const reach = Math.max(across, along) + this.cell * 2;

      touched.left = Math.min(touched.left, (x - reach + this.page.width / 2) / this.cell);
      touched.right = Math.max(touched.right, (x + reach + this.page.width / 2) / this.cell);
      touched.bottom = Math.min(touched.bottom, (y - reach + this.page.height / 2) / this.cell);
      touched.top = Math.max(touched.top, (y + reach + this.page.height / 2) / this.cell);
    }

    return touched;
  }

  drawStamps(area, physics, delivery) {
    const { gl } = this;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.contactTarget.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(area.x, area.y, area.width, area.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.stampBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.stampData, 0, this.stampCount * STAMP_FLOATS);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.blendEquationSeparate(gl.FUNC_ADD, gl.MAX);
    gl.useProgram(this.stampProgram.program);
    setUniforms(gl, this.stampProgram, {
      u_page: [this.page.width, this.page.height],
      u_cell: this.cell,
      u_pile: this.paperSurface.pile,
      u_streaks: delivery.streaks,
      u_wicking: physics.wicking * delivery.liquidShare,
    });
    gl.bindVertexArray(this.stampArray);
    gl.colorMask(true, true, false, true);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.stampCount);

    // Contact time adds up, but a dent is only as deep as the hardest squeeze.
    gl.blendEquation(gl.MAX);
    gl.colorMask(false, false, true, false);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.stampCount);
    gl.colorMask(true, true, true, true);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);

    this.stampCount = 0;
  }

  dentPaper(area, physics, delivery) {
    const { gl } = this;

    if (delivery.impression > 0) {
      this.hasDents = true;
    }

    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    this.drawGrid(this.dentProgram, this.dents, area, {
      u_contact: this.contactTarget.textures[0],
      u_water: this.state.textures[0],
      u_paper: this.paperTarget.textures[0],
      u_impression: delivery.impression,
      u_softness: physics.softness,
      u_skipping: delivery.skipping,
      u_inking: Number(delivery.fullFilm > 0),
    });
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
  }

  /** Call once the ink itself is down, so that it does not tint its own pigment. */
  layCover(area, delivery) {
    const { gl } = this;
    const [water, suspended, mobile, fixed] = this.state.textures;

    this.hasCover = true;
    this.cover.makeRoom();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.drawGrid(this.coverProgram, this.cover.target, area, {
      u_contact: this.contactTarget.textures[0],
      u_paper: this.paperTarget.textures[0],
      u_water: water,
      u_suspended: suspended,
      u_mobile: mobile,
      u_fixed: fixed,
      u_skipping: delivery.skipping,
      u_color: delivery.cover.color,
      u_opacity: delivery.cover.opacity,
    });
    gl.disable(gl.BLEND);
  }

  /** Where the tip was in this step: its middle and the direction across it, its half sizes, and how far it moved. */
  describeTouch() {
    const { from, to, footprint, seconds } = this.touch;
    const speed = Math.hypot(to.x - from.x, to.y - from.y) / Math.max(seconds, 1e-4);

    return {
      tip: [(from.x + to.x) / 2, (from.y + to.y) / 2, Math.cos(footprint.angle), Math.sin(footprint.angle)],
      size: [footprint.across, footprint.along],
      moved: [to.x - from.x, to.y - from.y],
      resting: Math.exp(-speed / RESTING_SPEED),
    };
  }

  bendSheet({ bending }) {
    if (!bending || this.stampCount === 0) {
      this.bentSheet.lift();
      return;
    }

    const touches = [];

    for (let stamp = 0; stamp < this.stampCount; stamp += 1) {
      const start = stamp * STAMP_FLOATS;

      touches.push({ x: this.stampData[start], y: this.stampData[start + 1], pressure: this.stampData[start + 6] });
    }

    this.bentSheet.press(touches, bending);
  }

  /** Applies a wet-tool stroke: water brush, smudge, or blow. */
  applyWetStroke({ mode = "water", from, to, seconds, radius, amount, absorbency = 0.2 }) {
    if (!this.page || !(seconds > 0) || !(radius > 0) || !(amount > 0)) {
      return null;
    }

    const [water, suspended, mobile, fixed] = this.state.textures;
    const page = [this.page.width, this.page.height];
    const code = mode === "smudge" ? 1 : mode === "blow" ? 2 : 0;

    this.drawGrid(this.waterProgram, this.spare, null, {
      u_water: water,
      u_suspended: suspended,
      u_mobile: mobile,
      u_fixed: fixed,
      u_paper: this.paperTarget.textures[0],
      u_page: page,
      u_waterStroke: [from.x, from.y, to.x, to.y],
      u_radius: radius,
      u_amount: amount,
      u_dt: Math.min(0.05, seconds),
      u_absorbency: absorbency,
      u_wetMode: code,
    });
    [this.state, this.spare] = [this.spare, this.state];

    const travel = Math.hypot(to.x - from.x, to.y - from.y) * (code === 2 ? 1.5 : 0.9);
    const left = Math.min(from.x, to.x) - radius - travel;
    const right = Math.max(from.x, to.x) + radius + travel;
    const bottom = Math.min(from.y, to.y) - radius - travel;
    const top = Math.max(from.y, to.y) + radius + travel;
    const current = this.wetAreas[this.wetAreas.length - 1];

    if (current && this.clock - current.startedAt < 1) {
      current.left = Math.min(current.left, left);
      current.right = Math.max(current.right, right);
      current.bottom = Math.min(current.bottom, bottom);
      current.top = Math.max(current.top, top);
      current.touchedAt = this.clock;
    } else {
      this.wetAreas.push({ left, right, bottom, top, startedAt: this.clock, touchedAt: this.clock });
    }

    this.inkedTiles.mark({ left: left - 2, right: right + 2, bottom: bottom - 2, top: top + 2 });
    this.markWetTouch(left, right, bottom, top);
    this.markedMargin = 0;
    return { left, right, bottom, top };
  }

  applyWaterStroke(options) {
    return this.applyWetStroke({ ...options, mode: "water" });
  }

  /** Marks the cells around a wet-tool stroke so the wet-tile search looks there. */
  markWetTouch(left, right, bottom, top) {
    const { page, cell } = this;
    const box = {
      left: Math.max(0, Math.floor((left + page.width / 2) / cell)),
      right: Math.min(this.width - 1, Math.ceil((right + page.width / 2) / cell)),
      bottom: Math.max(0, Math.floor((bottom + page.height / 2) / cell)),
      top: Math.min(this.height - 1, Math.ceil((top + page.height / 2) / cell)),
    };

    if (!this.wetTouch) {
      this.wetTouch = box;
    } else {
      this.wetTouch.left = Math.min(this.wetTouch.left, box.left);
      this.wetTouch.right = Math.max(this.wetTouch.right, box.right);
      this.wetTouch.bottom = Math.min(this.wetTouch.bottom, box.bottom);
      this.wetTouch.top = Math.max(this.wetTouch.top, box.top);
    }
  }

  /** Sets the wind field for the next advance, in mm from the middle of the sheet. */
  setBlow({ from, to, radius, strength }) {
    if (strength <= 0 || !this.page) {
      return;
    }

    this.blow = { stroke: [from.x, from.y, to.x, to.y], radius, strength };
    const left = Math.min(from.x, to.x) - radius;
    const right = Math.max(from.x, to.x) + radius;
    const bottom = Math.min(from.y, to.y) - radius;
    const top = Math.max(from.y, to.y) + radius;
    const current = this.wetAreas[this.wetAreas.length - 1];

    if (current && this.clock - current.startedAt < 1) {
      current.left = Math.min(current.left, left);
      current.right = Math.max(current.right, right);
      current.bottom = Math.min(current.bottom, bottom);
      current.top = Math.max(current.top, top);
      current.touchedAt = this.clock;
    } else {
      this.wetAreas.push({ left, right, bottom, top, startedAt: this.clock, touchedAt: this.clock });
    }

    this.inkedTiles.mark({ left: left - 2, right: right + 2, bottom: bottom - 2, top: top + 2 });
    this.markWetTouch(left, right, bottom, top);
  }

  takeChangedAreas() {
    const areas = this.changedAreas;

    this.changedAreas = [];
    return areas;
  }

  /** Moves the ink on by `seconds`. Returns the area that changed, or null. */
  advance(seconds, steps, physics, delivery) {
    const blow = this.blow ?? { stroke: [0, 0, 0, 0], radius: 1, strength: 0 };

    this.blow = null;
    this.clock += seconds;
    this.bendSheet(delivery);
    this.bentSheet.settle(this);

    const area = this.findWetArea(physics);

    this.drying.hasKept &&= this.wetAreas.some((wetArea) => wetArea.physics);

    if (!area) {
      this.recording?.wait(seconds, physics, delivery);
      this.stampCount = 0;
      return null;
    }

    this.recording?.step(seconds, physics, delivery);

    const depositing = this.stampCount > 0;

    this.markInkedTiles(physics);

    const touched = depositing ? this.findTouched() : this.wetTouch;

    this.wetTouch = null;

    if (depositing) {
      this.drawStamps(area, physics, delivery);
    }

    // An even number of steps always finishes in the same texture, so cells outside the area stay correct.
    const evenSteps = Math.max(2, Math.ceil(steps / 2) * 2);

    this.wetTiles.find(area, evenSteps, { water: this.state.textures[0], contact: this.contactTarget.textures[0], touched });

    if (depositing) {
      this.dentPaper(area, physics, delivery);

      if (this.drying.hasKept && delivery.fullFilm > 0) {
        this.drying.kept.writeOver(this, area, delivery);
      }
    }

    const hue = describeHue(delivery.inkAbsorbance.map((absorbance) => Math.exp(-absorbance * delivery.dose)));
    const inkHues = hue.map((part) => (delivery.fullFilm > 0 ? part / delivery.dose : 0));
    const felt = depositing && delivery.felt;
    const page = [this.page.width, this.page.height];
    const touch = felt ? this.describeTouch() : { tip: [0, 0, 1, 0], size: [1, 1], resting: 0 };

    if (felt) {
      const [water, suspended, mobile, fixed] = this.state.textures;
      const contact = this.contactTarget.textures[0];

      this.feltTip.carry({ page, contact, water, suspended, mobile, fixed }, touch, this.touch.seconds, inkHues, delivery);
    }

    // Kept for the overlay, which shows where the ink is going.
    this.flowing = {
      u_dt: seconds / evenSteps,
      u_cell: this.cell,
      u_fullFilm: delivery.fullFilm,
      u_levelling: physics.levelling,
      u_deepFlow: physics.deepFlow,
      u_stain: physics.stain,
      u_retreat: physics.retreat,
      u_spread: physics.spread,
      u_dyeSplit: physics.dyeSplit,
      ...this.bentSheet.describeDepths(),
      ...this.drying.describe(),
    };

    const weakSpot = this.weakSpots.shift() ?? [0, 0, 0];

    for (let step = 0; step < evenSteps; step += 1) {
      const [water, suspended, mobile, fixed] = this.state.textures;

      this.drawGrid(this.shapeProgram, this.spareShape, area, {
        u_shape: this.shape.textures[0],
        u_water: water,
        u_mobile: mobile,
        u_dents: this.dents.textures[0],
        u_cell: this.cell,
        u_rounding: physics.rounding,
        u_reach: physics.reach,
        u_page: [this.page.width, this.page.height],
        u_weakSpot: weakSpot,
        u_dt: seconds / evenSteps,
        u_holdPressure: physics.holdPressure,
        u_retreat: physics.retreat,
        ...this.drying.describe(),
      });

      [this.shape, this.spareShape] = [this.spareShape, this.shape];

      this.drawGrid(this.stepProgram, this.spare, area, {
        u_water: water,
        u_suspended: suspended,
        u_mobile: mobile,
        u_fixed: fixed,
        u_paper: this.paperTarget.textures[0],
        u_contact: this.contactTarget.textures[0],
        u_shape: this.shape.textures[0],
        u_depositing: depositing && step === 0 ? 1 : 0,
        u_dents: this.dents.textures[0],
        ...this.flowing,
        u_inkHues: inkHues,
        u_inkDoses: 1 / delivery.dose,
        u_fluorescence: delivery.fluorescence,
        u_feedRate: delivery.feedRate,
        u_pressureFlow: delivery.pressureFlow,
        u_liquidShare: delivery.liquidShare,
        u_layering: delivery.layering ?? 1,
        u_skipping: delivery.skipping,
        u_seepage: felt ? felt.seepage : 0,
        u_lifting: felt ? felt.lifting : 0,
        u_releasing: felt ? felt.releasing : 0,
        u_scrubbing: felt ? (felt.scrubbing ?? 1) : 0,
        // What the tip held before this step. With what it lifts now, a smear would start ahead of the line it comes from.
        u_carried: this.feltTip.spare.textures[0],
        u_page: page,
        u_tip: touch.tip,
        u_tipSize: touch.size,
        u_resting: touch.resting,
        u_edgeDrying: physics.edgeDrying,
        u_filmDrying: physics.filmDrying,
        u_absorption: physics.absorption,
        u_dyeDiffusion: physics.dyeDiffusion,
        u_fixing: physics.fixing,
        u_windStroke: blow.stroke,
        u_windRadius: blow.radius,
        u_windStrength: blow.strength,
      });

      [this.state, this.spare] = [this.spare, this.state];
    }

    // Highlighter is clear, so the looks of the ink under it still show.
    if (depositing && this.finish.hasKept && !delivery.felt) {
      this.finish.kept.writeOver(this, area, delivery);
    }

    if (depositing && delivery.cover) {
      this.layCover(area, delivery);
    }

    return area;
  }

  /** Turns the ink state into what the renderer needs: transmission, film, sheen, damp share, inked share, damp, glow and dents. `settings` are those of the pen in use. */
  updateOptics(area, settings) {
    this.bentSheet.settle(this);
    this.finish.show(this, area, settings);

    const { gl } = this;
    const [water, suspended, mobile, fixed] = this.state.textures;
    const showsCover = this.opticsTarget.textures.length === 4;
    let changed = area;

    if (showsCover !== this.hasCover) {
      deleteTarget(gl, this.opticsTarget);
      this.opticsTarget = this.createOpticsTarget();
      changed = null;
    }

    this.drawGrid(this.opticsProgram, this.opticsTarget, changed, {
      u_water: water,
      u_suspended: suspended,
      u_mobile: mobile,
      u_fixed: fixed,
      u_dents: this.dents.textures[0],
      u_coverColor: this.cover.textures[0],
      u_coverAmounts: this.cover.textures[1],
      u_coverBelow: this.cover.textures[2],
      u_hasCover: this.hasCover,
      u_cell: this.cell,
      ...this.finish.describeThickInk(settings),
    });

    for (const texture of this.opticsTarget.textures) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }

  /** Total dye on the page, for checking that the simulation neither makes nor loses ink. */
  measureDye() {
    const { gl } = this;
    const pixels = new Float32Array(this.width * this.height * 4);
    let total = 0;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.state.framebuffer);

    for (let layer = 1; layer < 4; layer += 1) {
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + layer);
      gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.FLOAT, pixels);

      for (let index = 0; index < pixels.length; index += 4) {
        total += pixels[index] + pixels[index + 1] + pixels[index + 2];
      }
    }

    gl.readBuffer(gl.COLOR_ATTACHMENT0);

    return total * this.cell * this.cell;
  }
}
