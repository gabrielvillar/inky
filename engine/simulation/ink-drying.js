/**
 * How each ink runs, soaks in and dries. Ink from the pen in use follows the settings. Ink still wet when another pen starts to write
 * goes on drying as it would have.
 */
import { createProgram } from "./gl.js";
import { KeptLayer } from "./kept-layer.js";
import { GRID_VERTEX } from "./wet-tiles.js";

/** How fast water and dye cross between cells. Both cells of a pair must agree, or ink would be made or lost. */
export const FLOWING_INK = `
uniform bool u_hasKeptDrying;
uniform sampler2D u_keptFlow;
uniform float u_spread;
uniform float u_fullFilm;
uniform float u_dyeSplit;
uniform sampler2D u_keptHold;
uniform float u_retreat;

struct FlowingInk {
  float spread;
  float fullFilm;
  float dyeSplit;
  float retreat;
};

FlowingInk flowingInkAt(ivec2 cell) {
  vec3 flow = vec3(u_spread, u_fullFilm, u_dyeSplit);
  float retreat = u_retreat;

  if (u_hasKeptDrying) {
    vec4 kept = texelFetch(u_keptFlow, cell, 0);
    flow = kept.rgb + flow * (1.0 - kept.a);
    retreat = texelFetch(u_keptHold, cell, 0).g + retreat * (1.0 - kept.a);
  }

  return FlowingInk(flow.x, flow.y, flow.z, retreat);
}`;

/** How fast water leaves the film. Needs FLOWING_INK. */
export const DRYING_INK = `
uniform sampler2D u_keptDrying;
uniform float u_filmDrying;
uniform float u_absorption;
uniform float u_edgeDrying;

struct DryingInk {
  float film;
  float absorption;
  float edge;
};

DryingInk dryingInkAt(ivec2 cell) {
  vec3 drying = vec3(u_filmDrying, u_absorption, u_edgeDrying);

  if (u_hasKeptDrying) {
    vec4 kept = texelFetch(u_keptDrying, cell, 0);
    drying = kept.rgb + drying * (1.0 - kept.a);
  }

  return DryingInk(drying.x, drying.y, drying.z);
}`;

/** When a film lets go of the paper. */
export const HOLDING_INK = `
uniform bool u_hasKeptDrying;
uniform sampler2D u_keptHold;
uniform float u_holdPressure;
uniform float u_retreat;
uniform float u_reach;

struct HoldingInk {
  float pressure;
  float retreat;
  float reach;
};

HoldingInk holdingInkAt(ivec2 cell) {
  vec3 hold = vec3(u_holdPressure, u_retreat, u_reach);

  if (u_hasKeptDrying) {
    vec4 kept = texelFetch(u_keptHold, cell, 0);
    hold = kept.rgb + hold * (1.0 - kept.a);
  }

  return HoldingInk(hold.x, hold.y, hold.z);
}`;

// Wet ink can still run on, so bare paper close to it keeps the values too.
const KEEP_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_flow;
layout(location = 1) out vec4 o_drying;
layout(location = 2) out vec4 o_hold;

uniform sampler2D u_water;
uniform float u_cell;
uniform float u_spread;
uniform float u_fullFilm;
uniform float u_dyeSplit;
uniform float u_filmDrying;
uniform float u_absorption;
uniform float u_edgeDrying;
uniform float u_holdPressure;
uniform float u_retreat;
uniform float u_reach;

const float RUNS_ON_MM = 0.3;

bool besideWetInk(ivec2 here) {
  ivec2 limit = textureSize(u_water, 0) - 1;
  int reach = int(ceil(RUNS_ON_MM / u_cell));

  for (int y = -reach; y <= reach; y++) {
    for (int x = -reach; x <= reach; x++) {
      vec2 water = texelFetch(u_water, clamp(here + ivec2(x, y), ivec2(0), limit), 0).xy;

      if (water.x + water.y > 0.0) {
        return true;
      }
    }
  }

  return false;
}

void main() {
  if (!besideWetInk(ivec2(gl_FragCoord.xy))) {
    discard;
  }

  o_flow = vec4(u_spread, u_fullFilm, u_dyeSplit, 1.0);
  o_drying = vec4(u_filmDrying, u_absorption, u_edgeDrying, 1.0);
  o_hold = vec4(u_holdPressure, u_retreat, u_reach, 1.0);
}`;

export class InkDrying {
  constructor(gl) {
    this.keepProgram = createProgram(gl, GRID_VERTEX, KEEP_FRAGMENT);
    this.kept = new KeptLayer(gl, [gl.RGBA16F, gl.RGBA16F, gl.RGBA16F]);
    /** True while ink from an earlier pen is still wet. */
    this.hasKept = false;
  }

  clear() {
    this.kept.release();
    this.hasKept = false;
  }

  /** Fixes how all wet ink from the pen in use goes on drying. `area` holds all the wet ink. */
  keep(simulation, area, physics, delivery) {
    // What earlier ink left behind once it was dry would otherwise stay in the way.
    if (!this.hasKept) {
      this.kept.blank();
    }

    this.hasKept = true;
    this.kept.fill(simulation, this.keepProgram, area, {
      u_water: simulation.state.textures[0],
      u_cell: simulation.cell,
      u_spread: physics.spread,
      u_fullFilm: delivery.fullFilm,
      u_dyeSplit: physics.dyeSplit,
      u_filmDrying: physics.filmDrying,
      u_absorption: physics.absorption,
      u_edgeDrying: physics.edgeDrying,
      u_holdPressure: physics.holdPressure,
      u_retreat: physics.retreat,
      u_reach: physics.reach,
    });
  }

  describe() {
    const [flow, drying, hold] = this.kept.textures;

    return { u_hasKeptDrying: this.hasKept, u_keptFlow: flow, u_keptDrying: drying, u_keptHold: hold };
  }
}
