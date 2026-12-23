import { FULLSCREEN_VERTEX, createProgram, createTarget, createTexture, setUniforms } from "./gl.js";
import { NOISE } from "./paper-fibres.js";

/** The surface of the sheet is one square that repeats, much finer than the ink grid, so bumps look the same at every quality level. */
export const SURFACE_TILE_MM = 16.384;
const TILE_TEXELS = 2048;
const TEXEL_MM = SURFACE_TILE_MM / TILE_TEXELS;
const SEGMENTS = 10;
export const LAYERS_OF_FIBRES = 7;

/**
 * Height in microns of the bumps in each band of sizes: waves of about 32 microns, then doubling up to 4 mm.
 * Fitted to the slopes of office paper at five pixel sizes in Liu and Wong 2020, figure 16.
 */
const OFFICE_PAPER_BANDS = [0.31, 0.66, 1.36, 1.97, 1.95, 1.6, 1.1, 0.7];
/** What is left of each band on Rhodia, against copy paper from the same scanner: pressing flattens the smallest bumps most. */
const PRESSED_BANDS = [0.3, 0.3, 0.34, 0.41, 0.56, 0.58, 0.68, 0.68];
/** How much the pile of fibres varies in each band by itself, so that it can be given the heights above. */
const PILE_VARIATION = [0.514, 0.711, 0.819, 0.705, 0.529, 0.384, 0.273, 0.178];
/** The same for the fibres lying on top, and how far they agree with the pile. Only small bumps show single fibres. */
const TOP_VARIATION = [0.0349, 0.0368, 0.0316];
const TOP_AGREEMENT = [0.22, 0.34, 0.42];
const TOP_SHARE = [1, 1, 0.6];
/** The sliders' values for office paper. */
const OFFICE_GRAIN_MM = 0.12;
const OFFICE_TOOTH = 0.5;

/** Pulp fibres: flat ribbons with a gentle bend, at places and angles picked from their number. */
const FIBRE_VERTEX = `#version 300 es
uniform float u_length;
uniform float u_width;
uniform float u_alignment;
uniform vec2 u_copy;
out float v_across;
flat out float v_level;
${NOISE}

void main() {
  vec2 key = vec2(float(gl_InstanceID % 512), float(gl_InstanceID / 512));
  vec2 place = hash22(key + 3.7);
  vec2 chance = hash22(key + 91.3);
  vec2 shape = hash22(key + 217.9);

  // Fibres lie more along the way the paper machine ran.
  float angle = chance.x * 3.14159;
  angle -= 0.5 * u_alignment * sin(2.0 * angle);
  float span = u_length * exp((chance.y - 0.5) * 1.4) * 0.5;
  float halfWidth = u_width * (0.6 + 0.8 * shape.x) * 0.5;
  float bend = (shape.y - 0.5) * 1.6;

  float t = float(gl_VertexID / 2) / float(${SEGMENTS}) * 2.0 - 1.0;
  float side = float(gl_VertexID % 2) * 2.0 - 1.0;
  float heading = angle + bend * t;
  vec2 along = vec2(cos(angle), sin(angle));
  vec2 middle = span * (along * t + vec2(-along.y, along.x) * 0.5 * bend * t * t);
  vec2 point = middle + vec2(-sin(heading), cos(heading)) * side * (halfWidth + ${TEXEL_MM});

  v_across = side * (1.0 + ${TEXEL_MM} / halfWidth);
  v_level = hash12(key + 401.1);
  gl_Position = vec4((place + point / ${SURFACE_TILE_MM} + u_copy) * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Red adds up the fibres here. Green keeps the highest, as each lies at its own level in the sheet.
 * Blue is how well ink runs along the top fibre, and alpha its square, so that averaged copies give its spread.
 */
const FIBRE_FRAGMENT = `#version 300 es
precision highp float;
in float v_across;
flat in float v_level;
out vec4 o_fibre;

void main() {
  float ribbon = smoothstep(1.15, 0.65, abs(v_across));
  float uptake = ribbon * smoothstep(0.7, 1.0, v_level);
  o_fibre = vec4(ribbon, ribbon * (0.35 + 0.65 * v_level), uptake, uptake * uptake);
}`;

/**
 * How far ink gets along the fibres lying on top, about 0.53 on average whatever the pulp. Takes mm from the corner of the
 * page, and the width to average over. The average and spread are those of the pattern that the ragged edges were fitted to scans with.
 */
export const FIBRE_UPTAKE = `uniform sampler2D u_pile;

float fibreUptake(vec2 corner, float width) {
  float level = log2(max(width / ${TEXEL_MM}, 1.0));
  vec2 whole = textureLod(u_pile, vec2(0.5), 20.0).ba;
  float spread = sqrt(max(whole.y - whole.x * whole.x, 1e-4));

  return 0.53 + 0.125 * (textureLod(u_pile, corner / ${SURFACE_TILE_MM}, level).b - whole.x) / spread;
}`;

/** Splits the pile of fibres into bands of sizes and adds them up again with the height measured for each. */
const HEIGHT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_height;
uniform sampler2D u_fibres;
uniform float u_pileBands[8];
uniform float u_topBands[8];

// Cubic B-spline filtering, so that coarse copies do not show their texels.
vec2 smoothCopy(int level) {
  vec2 size = vec2(textureSize(u_fibres, level));
  vec2 position = v_uv * size - 0.5;
  vec2 f = fract(position);
  vec2 cell = floor(position) + 0.5;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 low = w0 + w1;
  vec2 high = w2 + w3;
  vec2 from = (cell - 1.0 + w1 / low) / size;
  vec2 to = (cell + 1.0 + w3 / high) / size;
  float lod = float(level);

  return low.y * (low.x * textureLod(u_fibres, from, lod).rg + high.x * textureLod(u_fibres, vec2(to.x, from.y), lod).rg) +
    high.y * (low.x * textureLod(u_fibres, vec2(from.x, to.y), lod).rg + high.x * textureLod(u_fibres, to, lod).rg);
}

void main() {
  vec2 finer = texture(u_fibres, v_uv).rg;
  float height = 0.0;

  for (int band = 0; band < 8; band++) {
    vec2 coarser = smoothCopy(band);
    vec2 part = finer - coarser;
    height += u_pileBands[band] * part.r + u_topBands[band] * part.g;
    finer = coarser;
  }

  o_height = vec4(height, 0.0, 0.0, 1.0);
}`;

/** Height in mm, slope both ways, and slope squared. Averaged copies of the last tell how bumpy a pixel is inside. */
const SLOPE_FRAGMENT = `#version 300 es
precision highp float;
out vec4 o_surface;
uniform sampler2D u_height;

float heightAt(ivec2 texel) {
  return texelFetch(u_height, (texel + ${TILE_TEXELS}) % ${TILE_TEXELS}, 0).r;
}

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec2 slope = vec2(
    heightAt(here + ivec2(1, 0)) - heightAt(here - ivec2(1, 0)),
    heightAt(here + ivec2(0, 1)) - heightAt(here - ivec2(0, 1))
  ) / (2.0 * ${TEXEL_MM});
  o_surface = vec4(heightAt(here), slope, dot(slope, slope));
}`;

/**
 * Bands for a coarser grain are those of office paper, moved to larger sizes and raised by the square root of the change.
 * That is a guess, as no rough art paper was measured: raising them in full gives craters, and not at all gives flat paper.
 */
function chooseHeights({ tooth, toothSize, pressing }) {
  const ratio = toothSize / OFFICE_GRAIN_MM;
  const shift = Math.log2(ratio);
  const last = OFFICE_PAPER_BANDS.length - 1;
  const heights = [];

  for (let band = 0; band <= last; band += 1) {
    const from = Math.min(Math.max(band - shift, 0), last);
    const lower = Math.floor(from);
    const upper = Math.min(lower + 1, last);
    const between = OFFICE_PAPER_BANDS[lower] + (OFFICE_PAPER_BANDS[upper] - OFFICE_PAPER_BANDS[lower]) * (from - lower);
    // Finer than anything measured: keep halving, as the smallest measured bands do.
    const microns = between * 2 ** Math.min(0, band - shift);

    heights.push((microns / 1000) * Math.sqrt(ratio) * (tooth / OFFICE_TOOTH) * (1 + (PRESSED_BANDS[band] - 1) * pressing));
  }

  return heights;
}

/** Shares each band between the pile of fibres and those lying on top, keeping its height. */
function shareBands(settings) {
  const pile = [];
  const top = [];

  for (const [band, height] of chooseHeights(settings).entries()) {
    const share = settings.fibres * (TOP_SHARE[band] ?? 0);
    const rest = 1 - share;
    const together = Math.sqrt(share ** 2 + rest ** 2 + 2 * share * rest * (TOP_AGREEMENT[band] ?? 0));

    pile.push((height * rest) / together / PILE_VARIATION[band]);
    top.push(share > 0 ? (height * share) / together / TOP_VARIATION[band] : 0);
  }

  return { u_pileBands: pile, u_topBands: top };
}

export class PaperSurface {
  constructor(gl) {
    this.gl = gl;
    this.fibreProgram = createProgram(gl, FIBRE_VERTEX, FIBRE_FRAGMENT);
    this.heightProgram = createProgram(gl, FULLSCREEN_VERTEX, HEIGHT_FRAGMENT);
    this.slopeProgram = createProgram(gl, FULLSCREEN_VERTEX, SLOPE_FRAGMENT);
    this.emptyArray = gl.createVertexArray();
    this.fibres = this.createTile(gl.RGBA16F, true);
    this.height = this.createTile(gl.RGBA16F, false);
    this.surface = this.createTile(gl.RGBA16F, true);
    this.drawnFibres = "";
  }

  get texture() {
    return this.surface.textures[0];
  }

  /** Red holds how many fibres lie on top of each other, which is how much pulp there is. */
  get pile() {
    return this.fibres.textures[0];
  }

  createTile(format, mipmaps) {
    const { gl } = this;
    const texture = createTexture(gl, TILE_TEXELS, TILE_TEXELS, format, { filter: mipmaps ? gl.LINEAR : gl.NEAREST, mipmaps });

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    return createTarget(gl, [texture]);
  }

  make(settings) {
    const { gl } = this;

    this.layFibres(settings);
    this.fill(this.heightProgram, this.height, {
      u_fibres: this.fibres.textures[0],
      ...shareBands(settings),
    });
    this.fill(this.slopeProgram, this.surface, { u_height: this.height.textures[0] });
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  fill(program, target, uniforms) {
    const { gl } = this;

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, TILE_TEXELS, TILE_TEXELS);
    gl.useProgram(program.program);
    setUniforms(gl, program, uniforms);
    gl.bindVertexArray(this.emptyArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  layFibres({ fibreLength, fibreWidth, fibreAlignment }) {
    const { gl } = this;
    const wanted = [fibreLength, fibreWidth, fibreAlignment].join();

    if (wanted === this.drawnFibres) {
      return;
    }

    this.drawnFibres = wanted;

    const width = fibreWidth / 1000;
    const count = Math.round((LAYERS_OF_FIBRES * SURFACE_TILE_MM ** 2) / (fibreLength * width));

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fibres.framebuffer);
    gl.viewport(0, 0, TILE_TEXELS, TILE_TEXELS);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.fibreProgram.program);
    gl.bindVertexArray(this.emptyArray);

    for (const [equation, adding] of [[gl.FUNC_ADD, true], [gl.MAX, false]]) {
      gl.blendEquation(equation);
      gl.colorMask(adding, !adding, !adding, !adding);

      // Fibres that cross an edge come back in on the other side.
      for (const copy of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        setUniforms(gl, this.fibreProgram, { u_length: fibreLength, u_width: width, u_alignment: fibreAlignment, u_copy: copy });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (SEGMENTS + 1) * 2, count);
      }
    }

    gl.colorMask(true, true, true, true);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, this.fibres.textures[0]);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
}
