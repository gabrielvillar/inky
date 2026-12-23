/**
 * Ink that a wet felt tip, or the ball of an embossing tool, lifts off the page and carries along, leaving streaks and darker ends.
 * A wet film comes away almost at once, and damp ink partly. Once dry, only dye on top of the paper comes loose:
 * dye among the fibres holds, and so does the paste of ball pens.
 */

import { FULLSCREEN_VERTEX, createProgram, createTarget, createTexture, setUniforms } from "./gl.js";

const STRIPS = 64;

/**
 * Shared with the ink's own step, so that the tip gains what the page loses, and the page what the tip lets go.
 * The tip holds ink in two ways: some clings to its face and trails a little way behind each letter,
 * the rest soaks into the felt and tints the line for whole words.
 */
export const FELT = `
const float CLINGING_SHARE = 0.35;
const float CLINGING_LETS_GO = 8.0;
// Against dry ink. Guesses.
const float WET_GIVES_WAY = 5.0;
const float DAMP_GIVES_WAY = 1.0;
// 1 for a tip that also gets at damp and dry ink, 0 for one that only drags what is wet.
uniform float u_scrubbing;

// Felt touches unevenly from one bundle of fibres to the next, always in the same places. Strips run from -1 to 1 across the tip.
float bundles(float place) {
  vec2 ends = fract(sin(vec2(floor(place), floor(place) + 1.0) * 127.1) * 43758.5453);

  return mix(ends.x, ends.y, smoothstep(0.0, 1.0, fract(place)));
}

float feltGrip(float strip) {
  float uneven = 0.65 * bundles(strip * 2.3 + 11.7) + 0.35 * bundles(strip * 11.0 + 47.2);

  return 0.1 + 3.4 * uneven * uneven;
}

// Wet ink only moves into the tip where another pen left it, and where the page holds more of it than the tip.
// Without that, the tip would take back what it has just let go.
float wetInkFreeToMove(vec3 hues, vec3 own, float carried) {
  float amount = dot(hues, vec3(1.0));
  vec3 difference = hues / max(amount, 1e-6) - own / max(dot(own, vec3(1.0)), 1e-6);

  return smoothstep(0.08, 0.65, dot(abs(difference), vec3(1.0))) * clamp(1.0 - carried / max(amount, 1e-6), 0.0, 1.0);
}

// All the dye that a strip of the tip holds.
float carriedBy(sampler2D carried, float strip) {
  float across = 0.5 * strip + 0.5;

  return dot(textureLod(carried, vec2(across, 0.25), 0.0).rgb + textureLod(carried, vec2(across, 0.75), 0.0).rgb, vec3(1.0));
}

// Shares of the dye that come away: from the film, from damp fibres, and from what has dried.
vec3 liftedShares(vec3 filmDye, vec3 soakedDye, vec4 fixedDye, float dosesPerDye, vec3 own, float carried, float pull, float strip) {
  float grip = feltGrip(strip);
  float loose = clamp(fixedDye.a / max(dot(fixedDye.rgb, vec3(1.0)) * dosesPerDye, 1e-6), 0.0, 1.0);

  return vec3(
    wetInkFreeToMove(filmDye, own, carried) * (1.0 - exp(-pull * WET_GIVES_WAY * mix(1.0, grip, 0.5))),
    u_scrubbing * wetInkFreeToMove(soakedDye, own, carried) * (1.0 - exp(-pull * DAMP_GIVES_WAY * grip)),
    u_scrubbing * loose * (1.0 - exp(-pull * grip))
  );
}

// Shares of the clinging and the soaked ink that stay in the tip.
vec2 keptInTip(float seconds, float releasing) {
  return exp(-seconds * releasing * vec2(CLINGING_LETS_GO, 1.0));
}`;

const CARRY_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location = 0) out vec4 o_carried;
layout(location = 1) out vec4 o_average;

uniform sampler2D u_carried;
uniform sampler2D u_average;
uniform sampler2D u_contact;
uniform sampler2D u_water;
uniform sampler2D u_suspended;
uniform sampler2D u_mobile;
uniform sampler2D u_fixed;
uniform vec3 u_inkHues;
uniform vec2 u_page;
uniform vec4 u_tip;
uniform vec2 u_tipSize;
uniform vec2 u_moved;
uniform float u_seconds;
uniform float u_lifting;
uniform float u_releasing;
${FELT}

const int SAMPLES = 48;

void main() {
  vec2 across = u_tip.zw;
  vec2 along = vec2(-across.y, across.x);
  float strip = gl_FragCoord.x / ${STRIPS}.0 * 2.0 - 1.0;
  float advanced = dot(u_moved, along);
  float reach = u_tipSize.y + 0.5 * abs(advanced);
  vec2 slant = across * 0.5 * dot(u_moved, across) * (advanced < 0.0 ? -1.0 : 1.0);
  vec4 gained = vec4(0.0);
  float carried = carriedBy(u_carried, strip);

  for (int i = 0; i < SAMPLES; i++) {
    float share = (float(i) + 0.5) / float(SAMPLES) * 2.0 - 1.0;
    vec2 uv = (u_tip.xy + across * strip * u_tipSize.x + along * share * reach + slant * share) / u_page + 0.5;
    float dosesPerDye = textureLod(u_water, uv, 0.0).z;
    vec3 filmDye = textureLod(u_suspended, uv, 0.0).rgb;
    vec3 soakedDye = textureLod(u_mobile, uv, 0.0).rgb;
    vec4 fixedDye = textureLod(u_fixed, uv, 0.0);
    float pull = textureLod(u_contact, uv, 0.0).x * u_lifting;
    vec3 lifted = mat3(filmDye, soakedDye, fixedDye.rgb) * liftedShares(filmDye, soakedDye, fixedDye, dosesPerDye, u_inkHues, carried, pull, strip);

    gained += vec4(lifted, dot(lifted, vec3(1.0)) * dosesPerDye);
  }

  // Dye per area of the tip.
  gained *= reach / u_tipSize.y / float(SAMPLES);

  // Keep a smoothed pickup colour with a 50 ms time constant so crossing a new ink does not snap the tip colour.
  vec4 previous = texelFetch(u_average, ivec2(gl_FragCoord.xy), 0);
  float gainedAmount = dot(gained.rgb, vec3(1.0));
  vec3 average = previous.rgb;

  if (gainedAmount > 1e-5) {
    vec3 picked = gained.rgb / max(gainedAmount, 1e-6);
    float alpha = dot(previous.rgb, vec3(1.0)) > 1e-5 ? 1.0 - exp(-u_seconds / 0.05) : 1.0;

    average = mix(previous.rgb, picked, alpha);
    average /= max(dot(average, vec3(1.0)), 1e-6);
    gained.rgb = average * gainedAmount;
  }

  o_average = vec4(average, previous.a > 0.5 || gainedAmount > 1e-5 ? 1.0 : 0.0);

  bool clinging = gl_FragCoord.y < 1.0;
  vec2 kept = keptInTip(u_seconds, u_releasing);
  o_carried = texelFetch(u_carried, ivec2(gl_FragCoord.xy), 0) * (clinging ? kept.x : kept.y);
  o_carried += gained * (clinging ? CLINGING_SHARE : 1.0 - CLINGING_SHARE);
}`;

export class FeltTip {
  constructor(gl) {
    this.gl = gl;
    this.program = createProgram(gl, FULLSCREEN_VERTEX, CARRY_FRAGMENT);
    this.carried = this.createStrips();
    this.spare = this.createStrips();
    this.clean();
  }

  createStrips() {
    const { gl } = this;

    return createTarget(gl, [
      createTexture(gl, STRIPS, 2, gl.RGBA16F, { filter: gl.LINEAR }),
      createTexture(gl, STRIPS, 2, gl.RGBA16F, { filter: gl.LINEAR }),
    ]);
  }

  clean() {
    const { gl } = this;

    this.ink = null;

    for (const target of [this.carried, this.spare]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  /** Call before the ink's own step, while the page still holds what the tip will lift. */
  carry({ page, contact, water, suspended, mobile, fixed }, touch, seconds, inkHues, { inkAbsorbance, felt: { lifting, releasing, scrubbing = 1 } }) {
    const { gl, program } = this;
    const ink = inkAbsorbance.join();

    // Another colour is another pen, with a clean tip.
    if (this.ink !== ink) {
      this.clean();
      this.ink = ink;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.spare.framebuffer);
    gl.viewport(0, 0, STRIPS, 2);
    gl.useProgram(program.program);
    setUniforms(gl, program, {
      u_carried: this.carried.textures[0],
      u_average: this.carried.textures[1],
      u_contact: contact,
      u_water: water,
      u_suspended: suspended,
      u_mobile: mobile,
      u_fixed: fixed,
      u_inkHues: inkHues,
      u_page: page,
      u_tip: touch.tip,
      u_tipSize: touch.size,
      u_moved: touch.moved,
      u_seconds: seconds,
      u_lifting: lifting,
      u_releasing: releasing,
      u_scrubbing: scrubbing,
    });
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Until the next call, the spare one holds what the tip carried before this.
    [this.carried, this.spare] = [this.spare, this.carried];
  }
}
