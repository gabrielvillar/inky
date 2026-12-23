/**
 * A sheet on a soft mat, pushed down by a hard ball. The sheet and the mat push back until they carry the load, which spreads the dip well past
 * the ball. Behind the ball the sheet springs up again, and only what was bent past its elastic limit stays.
 * Going over a groove again as hard does not deepen it, and two grooves close together pull down the paper between them.
 */
import { FULLSCREEN_VERTEX, createProgram, createTarget, createTexture, deleteTarget, setUniforms } from "./gl.js";
import { findThickness } from "./ink-properties.js";

/** Bends are wider than ink cells, so they need fewer. */
const CELL_MM = 0.1;
/** A sheet about 0.1 mm thick cannot fold more sharply than this. It rounds off the ridge between two grooves. */
const ROUNDING_MM = 0.12;
/** A dip ends this many times its reach from the ball. */
const DIP_END = 5;

/** N per mm². Typical of office paper, between its two directions. It gives an 80 g sheet the stiffness of 0.3 mN·m that is usual for one. */
const ELASTIC_MODULUS = 3000;
const POISSON_RATIO = 0.3;
/** N per mm² for each mm down. A pad of paper or a craft mat. A guess. */
const MAT_STIFFNESS = 3;
/** N, pressing as hard as you can. A guess. */
const HARDEST_PUSH = 8;
/** How far the surface of the sheet stretches before it no longer springs back. Office paper tears at 0.018 to 0.047. A guess. */
const ELASTIC_STRAIN = 0.004;
/**
 * A sheet bent further than its own thickness has to stretch, and then resists far more. A round plate that only springs has about 0.4.
 * Paper past its limit gives more easily: braille stands 0.5 mm high on dots 1.5 mm wide. How much more is a guess.
 */
const STRETCH_RESISTANCE = 0.08;
/** The load spreads over part of the ball. A guess. */
const BALL_SHARE = 0.4;

/** Everything in mm. */
const SPRINGINESS = `
// Of what went past the elastic limit, the share that stays. A guess.
const float STAYS = 0.7;

// The shape of a plate on a springy bed under a point load, within 0.03 of the exact one.
float dipShape(float distance, float reach) {
  float q = distance / reach;

  return exp(-0.46 * (pow(q * q + 0.05, 0.75) - 0.1057));
}

// Paper has no sharp limit, so it starts to give gradually.
float staysBent(float pressed, float limit) {
  float past = max(pressed - limit, 0.0);

  return STAYS * past * past / (past + limit);
}`;

/** The dip under the ball, for anything that shows the sheet. Needs u_pressing: the place, depth and reach, and u_elasticLimit. */
export const SPRINGING_DIP = `
uniform vec4 u_pressing;
uniform float u_elasticLimit;
${SPRINGINESS}

// The part of the dip that goes with the ball.
float springingDip(vec2 point) {
  if (u_pressing.z <= 0.0) {
    return 0.0;
  }

  float pressed = u_pressing.z * dipShape(length(point - u_pressing.xy), u_pressing.w);

  return pressed - staysBent(pressed, u_elasticLimit);
}`;

const BEND_VERTEX = `#version 300 es
layout(location = 0) in vec4 a_press;
uniform vec2 u_page;
out vec2 v_offset;
flat out vec2 v_dip;

void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;

  v_offset = corner * a_press.w * ${DIP_END}.0;
  v_dip = a_press.zw;
  gl_Position = vec4((a_press.xy + v_offset) / (u_page * 0.5), 0.0, 1.0);
}`;

const BEND_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_offset;
flat in vec2 v_dip;
uniform float u_elasticLimit;
out vec4 o_bend;
${SPRINGINESS}

void main() {
  o_bend = vec4(staysBent(v_dip.x * dipShape(length(v_offset), v_dip.y), u_elasticLimit));
}`;

const ROUND_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_pressed;
uniform vec2 u_cells;
out vec4 o_bent;

const int REACH = ${Math.ceil((ROUNDING_MM / CELL_MM) * 3)};

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  ivec2 limit = ivec2(u_cells) - 1;
  vec2 sum = vec2(0.0);

  for (int y = -REACH; y <= REACH; y++) {
    for (int x = -REACH; x <= REACH; x++) {
      float weight = exp(-float(x * x + y * y) * ${(0.5 * (CELL_MM / ROUNDING_MM) ** 2).toFixed(6)});

      sum += weight * vec2(texelFetch(u_pressed, clamp(here + ivec2(x, y), ivec2(0), limit), 0).r, 1.0);
    }
  }

  o_bent = vec4(sum.x / sum.y);
}`;

// The depth under every ink cell, and how much it changes from one cell to the next. Ink gathers in the slightest crease, so this is a smooth curve through the coarser grid, with exact weights:
// the graphics card's own are too rough.
const DEPTH_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_bent;
uniform vec2 u_cells;
uniform vec2 u_inkCells;
out vec4 o_depth;

vec4 weigh(float f) {
  float g = 1.0 - f;

  return vec4(g * g * g, 4.0 - 6.0 * f * f + 3.0 * f * f * f, 4.0 - 6.0 * g * g + 3.0 * g * g * g, f * f * f) / 6.0;
}

// How fast those weights change.
vec4 weighSlope(float f) {
  float g = 1.0 - f;

  return vec4(-g * g, 3.0 * f * f - 4.0 * f, 4.0 * g - 3.0 * g * g, f * f) / 2.0;
}

void main() {
  vec2 place = gl_FragCoord.xy / u_inkCells * u_cells - 0.5;
  ivec2 start = ivec2(floor(place)) - 1;
  ivec2 limit = ivec2(u_cells) - 1;
  vec4 across = weigh(fract(place.x));
  vec4 up = weigh(fract(place.y));
  vec4 acrossSlope = weighSlope(fract(place.x));
  vec4 upSlope = weighSlope(fract(place.y));
  float depth = 0.0;
  vec2 slope = vec2(0.0);

  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      float bent = texelFetch(u_bent, clamp(start + ivec2(x, y), ivec2(0), limit), 0).r;

      depth += up[y] * across[x] * bent;
      slope += vec2(up[y] * acrossSlope[x], upSlope[y] * across[x]) * bent;
    }
  }

  o_depth = vec4(depth, length(slope * u_cells / u_inkCells), 0.0, 0.0);
}`;

/** How a sheet gives way to a ball of this radius, in mm and N. */
export function describeBending({ paperWeight, softness, impression }, ballRadius) {
  const thickness = findThickness(paperWeight);
  const stiffness = (ELASTIC_MODULUS * thickness ** 3) / (12 * (1 - POISSON_RATIO ** 2));
  const naturalReach = (stiffness / MAT_STIFFNESS) ** 0.25;
  const reach = Math.hypot(naturalReach, BALL_SHARE * ballRadius);

  return {
    thickness,
    reach,
    // How far a full push would bend a sheet that could not stretch. At the usual softness, the last part is 1.
    fullDip: ((HARDEST_PUSH * impression) / (8 * Math.sqrt(stiffness * MAT_STIFFNESS))) * (naturalReach / reach) ** 2 * (0.4 + 1.7 * softness),
    // The middle of the dip curves by about 0.7 of its depth over its reach squared.
    elasticLimit: (ELASTIC_STRAIN * reach ** 2) / (0.7 * (thickness / 2)),
  };
}

/** How far down the ball goes before the sheet and the mat carry it. */
export function findDip({ fullDip, thickness }, pressure) {
  const unstretched = fullDip * pressure;
  const resistance = STRETCH_RESISTANCE / thickness ** 2;
  let dip = Math.min(unstretched, Math.cbrt(unstretched / resistance));

  for (let round = 0; round < 6; round += 1) {
    dip -= (dip + resistance * dip ** 3 - unstretched) / (1 + 3 * resistance * dip ** 2);
  }

  return dip;
}

export class BentSheet {
  constructor(gl) {
    this.gl = gl;
    this.program = createProgram(gl, BEND_VERTEX, BEND_FRAGMENT);
    this.array = gl.createVertexArray();
    this.buffer = gl.createBuffer();
    this.roundProgram = createProgram(gl, FULLSCREEN_VERTEX, ROUND_FRAGMENT);
    this.depthProgram = createProgram(gl, FULLSCREEN_VERTEX, DEPTH_FRAGMENT);
    this.emptyArray = gl.createVertexArray();
    this.depthFormat = gl.getExtension("EXT_color_buffer_float") ? gl.RG32F : gl.RG16F;
    this.page = null;
    this.isBent = false;
    this.setGrid(1, 1);
    this.depths = this.createDepths(1, 1);
    this.lift();

    gl.bindVertexArray(this.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(null);
  }

  setGrid(width, height) {
    const { gl } = this;

    this.width = width;
    this.height = height;

    for (const target of [this.target, this.rounded]) {
      if (target) {
        deleteTarget(gl, target);
      }
    }

    /** How far each place was bent by the hardest push on it. */
    this.target = createTarget(gl, [createTexture(gl, width, height, gl.R16F)]);
    /** The same, as a sheet can really lie. */
    this.rounded = createTarget(gl, [createTexture(gl, width, height, gl.R16F, { filter: gl.LINEAR })]);
    this.changeAll();
  }

  createDepths(width, height) {
    const { gl } = this;

    return { width, height, ...createTarget(gl, [createTexture(gl, width, height, this.depthFormat)]) };
  }

  /** Call when something else has drawn into the target. */
  changeAll() {
    this.changed = { left: -Infinity, right: Infinity, bottom: -Infinity, top: Infinity };
  }

  /** Makes the sheet flat. It takes up a single cell until something bends it. */
  flatten(page) {
    this.page = page;
    this.lift();

    if (this.isBent) {
      deleteTarget(this.gl, this.depths);
      this.depths = this.createDepths(1, 1);
      this.setGrid(1, 1);
      this.isBent = false;
    }
  }

  /** Call before drawing into the target. */
  makeRoom() {
    if (!this.isBent) {
      this.setGrid(Math.round(this.page.width / CELL_MM), Math.round(this.page.height / CELL_MM));
      this.isBent = true;
    }
  }

  /** The ball has left the sheet, which springs back. */
  lift() {
    this.pressing = [0, 0, 0, 1];
    this.elasticLimit = 1;
  }

  /** Takes every place the ball has been since the last call, with how hard it pressed there. */
  press(touches, bending) {
    const { gl, page } = this;
    const { reach, elasticLimit } = bending;
    const dips = touches.flatMap(({ x, y, pressure }) => [x, y, findDip(bending, pressure), reach]);

    this.makeRoom();
    this.pressing = dips.slice(-4);
    this.elasticLimit = elasticLimit;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.program.program);
    setUniforms(gl, this.program, { u_page: [page.width, page.height], u_elasticLimit: elasticLimit });
    gl.bindVertexArray(this.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(dips), gl.STREAM_DRAW);
    // Paper that has given way only gives further under a harder push.
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, touches.length);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);

    const room = reach * DIP_END + ROUNDING_MM * 3 + CELL_MM * 3;

    for (const { x, y } of touches) {
      this.changed = {
        left: Math.min(this.changed?.left ?? Infinity, x - room),
        right: Math.max(this.changed?.right ?? -Infinity, x + room),
        bottom: Math.min(this.changed?.bottom ?? Infinity, y - room),
        top: Math.max(this.changed?.top ?? -Infinity, y + room),
      };
    }
  }

  /** Draws the part of a target that has changed. */
  drawChanged(program, { framebuffer }, { width, height }, uniforms) {
    const { gl, page, changed } = this;
    const left = Math.max(0, Math.floor((changed.left / page.width + 0.5) * width));
    const right = Math.min(width, Math.ceil((changed.right / page.width + 0.5) * width));
    const bottom = Math.max(0, Math.floor((changed.bottom / page.height + 0.5) * height));
    const top = Math.min(height, Math.ceil((changed.top / page.height + 0.5) * height));

    if (right <= left || top <= bottom) {
      return;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(0, 0, width, height);
    gl.useProgram(program.program);
    setUniforms(gl, program, { ...uniforms, u_cells: [this.width, this.height] });
    gl.bindVertexArray(this.emptyArray);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(left, bottom, right - left, top - bottom);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
  }

  /** Call before ink flows or the sheet is shown. Takes the size of the grid of ink cells. */
  settle({ width, height }) {
    if (!this.isBent) {
      return;
    }

    if (this.depths.width !== width || this.depths.height !== height) {
      deleteTarget(this.gl, this.depths);
      this.depths = this.createDepths(width, height);
      this.changeAll();
    }

    if (!this.changed) {
      return;
    }

    this.drawChanged(this.roundProgram, this.rounded, this, { u_pressed: this.target.textures[0] });
    this.drawChanged(this.depthProgram, this.depths, this.depths, { u_bent: this.rounded.textures[0], u_inkCells: [width, height] });
    this.changed = null;
  }

  /** For shaders that move ink, with a depth for each ink cell. */
  describeDepths() {
    return { u_depths: this.depths.textures[0], u_isBent: this.isBent };
  }

  /** For shaders that show the sheet. */
  describe() {
    return { u_bent: this.rounded.textures[0], u_isBent: this.isBent, u_pressing: this.pressing, u_elasticLimit: this.elasticLimit };
  }
}
