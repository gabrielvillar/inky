/**
 * Looks that belong to an ink but are not part of its dye: sheen, shimmer, dark rims, and how its colour changes with thickness.
 * Ink from the pen in use follows the settings. When another pen starts to write, what is already on the sheet keeps the looks it had.
 */
import { createProgram } from "./gl.js";
import { describeThickInk, toLinearColor } from "./ink-properties.js";
import { KeptLayer } from "./kept-layer.js";
import { SheetLayer } from "./sheet-layer.js";
import { GRID_VERTEX } from "./wet-tiles.js";

/** How a cell's looks are put together from what it kept and the pen in use. The alpha of each kept texture is the share that was kept. */
export const THICK_INK = `
uniform bool u_hasKept;
uniform sampler2D u_keptStrength;
uniform sampler2D u_keptLean;
uniform float u_strength;
uniform float u_usualDye;
uniform float u_deepening;
uniform vec3 u_thickLean;

struct ThickInk {
  float strength;
  float usualDye;
  float deepening;
  vec3 lean;
};

ThickInk thickInkAt(ivec2 here) {
  vec3 strength = vec3(u_strength, u_usualDye, u_deepening);
  vec3 lean = u_thickLean;

  if (u_hasKept) {
    vec4 keptStrength = texelFetch(u_keptStrength, here, 0);
    vec4 keptLean = texelFetch(u_keptLean, here, 0);

    strength = keptStrength.rgb + strength * (1.0 - keptStrength.a);
    lean = keptLean.rgb + lean * (1.0 - keptLean.a);
  }

  return ThickInk(strength.x, strength.y, strength.z, lean);
}`;

const KEEP_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_sheenColor;
layout(location = 1) out vec4 o_shine;
layout(location = 2) out vec4 o_strength;
layout(location = 3) out vec4 o_lean;

uniform sampler2D u_mobile;
uniform vec3 u_sheenColor;
uniform float u_sheen;
uniform float u_shimmer;
uniform float u_rim;
uniform float u_strength;
uniform float u_usualDye;
uniform float u_deepening;
uniform vec3 u_thickLean;

void main() {
  if (texelFetch(u_mobile, ivec2(gl_FragCoord.xy), 0).a <= 0.0) {
    discard;
  }

  o_sheenColor = vec4(u_sheenColor, 1.0);
  o_shine = vec4(u_sheen, u_shimmer, u_rim, 1.0);
  o_strength = vec4(u_strength, u_usualDye, u_deepening, 1.0);
  o_lean = vec4(u_thickLean, 1.0);
}`;

// Weighted by the share of the cell with ink, so that bare paper beside a line does not change its looks from further away.
const SHOW_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_sheenColor;
layout(location = 1) out vec4 o_shine;

uniform sampler2D u_mobile;
uniform sampler2D u_keptSheenColor;
uniform sampler2D u_keptShine;
uniform vec3 u_sheenColor;
uniform float u_sheen;
uniform float u_shimmer;
uniform float u_rim;

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  float inked = clamp(texelFetch(u_mobile, here, 0).a, 0.0, 1.0);
  vec4 sheenColor = texelFetch(u_keptSheenColor, here, 0);
  vec4 shine = texelFetch(u_keptShine, here, 0);

  o_sheenColor = vec4(sheenColor.rgb + u_sheenColor * (1.0 - sheenColor.a), 1.0) * inked;
  o_shine = vec4(shine.rgb + vec3(u_sheen, u_shimmer, u_rim) * (1.0 - shine.a), 1.0) * inked;
}`;

/** What the renderer needs to know of the ink's finish. */
export function describeShine(settings) {
  return {
    u_rim: settings.edgeDarkening * 0.6,
    u_sheenColor: toLinearColor(settings.sheenColor),
    u_sheen: settings.sheen,
    u_shimmer: settings.shimmer,
  };
}

export class InkFinish {
  constructor(gl) {
    this.gl = gl;
    this.keepProgram = createProgram(gl, GRID_VERTEX, KEEP_FRAGMENT);
    this.showProgram = createProgram(gl, GRID_VERTEX, SHOW_FRAGMENT);
    // The last one can be below 0.
    this.kept = new KeptLayer(gl, [gl.RGBA8, gl.RGBA8, gl.RGBA16F, gl.RGBA16F]);
    this.shown = new SheetLayer(gl, [gl.RGBA8, gl.RGBA8], { filter: gl.LINEAR, mipmaps: true });
    /** False while all the ink on the sheet is from the pen in use. */
    this.hasKept = false;
  }

  /** Makes room for a grid of another size. `copy` draws the old textures into a target. */
  resize(width, height, copy) {
    this.kept.resize(width, height, copy);
    this.shown.resize(width, height);
  }

  clear() {
    this.kept.release();
    this.shown.release();
    this.hasKept = false;
  }

  /** Fixes the looks of all ink from the pen in use so far. `settings` are that pen's. */
  keep(simulation, settings) {
    this.hasKept = true;
    this.kept.fill(simulation, this.keepProgram, null, {
      u_mobile: simulation.state.textures[2],
      u_strength: settings.strength,
      ...describeShine(settings),
      ...describeThickInk(settings),
    });
  }

  describeThickInk(settings) {
    return {
      u_hasKept: this.hasKept,
      u_keptStrength: this.kept.textures[2],
      u_keptLean: this.kept.textures[3],
      u_strength: settings.strength,
      ...describeThickInk(settings),
    };
  }

  /** Gets the finish ready for the renderer, which uses the settings alone while nothing is kept. */
  show(simulation, area, settings) {
    if (!this.hasKept) {
      return;
    }

    const { gl } = this;

    // Nothing has been shown yet for the ink outside the area.
    const shownArea = this.shown.hasRoom ? area : null;

    this.shown.makeRoom();
    simulation.drawGrid(this.showProgram, this.shown.target, shownArea, {
      u_mobile: simulation.state.textures[2],
      u_keptSheenColor: this.kept.textures[0],
      u_keptShine: this.kept.textures[1],
      ...describeShine(settings),
    });

    for (const texture of this.shown.textures) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }
}
