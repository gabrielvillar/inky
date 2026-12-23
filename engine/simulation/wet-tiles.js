/**
 * Finds which small tiles of the grid can still change, so that the rest is skipped. Even on a full page, only a few cells in a hundred are wet.
 * The graphics card finds them and skips the others itself, so nothing has to be read back. It looks at blocks of cells first and then at
 * tiles of blocks, as one search through all the cells of a tile takes longer than the skipping saves.
 */
import { createProgram, createTarget, createTexture, deleteTarget, setUniforms } from "./gl.js";

const BLOCK_CELLS = 4;
const TILE_CELLS = 16;
/** The optics average the ink this many cells around each one. */
const OPTICS_REACH = 2;

/** Whether a tile was wet in this frame or the last. The frame after a tile dries, its last values settle in every texture. */
const TILE_IS_WET = `
uniform sampler2D u_wetNow;
uniform sampler2D u_wetBefore;

bool tileIsWet(ivec2 tile) {
  return texelFetch(u_wetNow, tile, 0).r + texelFetch(u_wetBefore, tile, 0).r > 0.0;
}`;

/** Draws the grid whole, as a triangle of three vertices, or as tiles without the dry ones, as a strip of four vertices for each. */
export const GRID_VERTEX = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
out vec2 v_uv;
uniform bool u_skipDry;
uniform vec2 u_grid;
uniform vec2 u_firstTile;
uniform int u_tilesAcross;
${TILE_IS_WET}

void main() {
  v_uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);

  if (u_skipDry) {
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    ivec2 tile = ivec2(u_firstTile) + ivec2(gl_InstanceID % u_tilesAcross, gl_InstanceID / u_tilesAcross);

    v_uv = min((vec2(tile) + corner) * ${TILE_CELLS}.0 / u_grid, 1.0);

    if (!tileIsWet(tile)) {
      v_uv = vec2(0.0);
    }
  }

  gl_Position = vec4(v_uv * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Whether anything wet lies within u_changeReach mm of a block, given in mm from the corner of the sheet. */
export const NEAR_WET_TILE = `
uniform float u_tileMm;
uniform float u_changeReach;
${TILE_IS_WET}

bool nearWetTile(vec2 start, vec2 end) {
  ivec2 limit = textureSize(u_wetNow, 0) - 1;
  ivec2 first = clamp(ivec2(floor((start - u_changeReach) / u_tileMm)), ivec2(0), limit);
  ivec2 last = clamp(ivec2(floor((end + u_changeReach) / u_tileMm)), ivec2(0), limit);

  for (int y = first.y; y <= last.y; y++) {
    for (int x = first.x; x <= last.x; x++) {
      if (tileIsWet(ivec2(x, y))) {
        return true;
      }
    }
  }

  return false;
}`;

// Covers each tile that has to be searched. Only tiles close to one that was wet in the last frame, or under the pen, can be wet now.
const SEARCH_VERTEX = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D u_wetBefore;
uniform vec2 u_firstTile;
uniform int u_tilesAcross;
uniform vec4 u_touched;
uniform vec2 u_tiles;
uniform int u_tileReach;

bool canBeWet(ivec2 tile) {
  if (all(greaterThanEqual(vec2(tile), u_touched.xy)) && all(lessThanEqual(vec2(tile), u_touched.zw))) {
    return true;
  }

  ivec2 limit = textureSize(u_wetBefore, 0) - 1;

  for (int y = -u_tileReach; y <= u_tileReach; y++) {
    for (int x = -u_tileReach; x <= u_tileReach; x++) {
      if (texelFetch(u_wetBefore, clamp(tile + ivec2(x, y), ivec2(0), limit), 0).r > 0.0) {
        return true;
      }
    }
  }

  return false;
}

void main() {
  ivec2 tile = ivec2(u_firstTile) + ivec2(gl_InstanceID % u_tilesAcross, gl_InstanceID / u_tilesAcross);
  vec2 place = canBeWet(tile) ? (vec2(tile) + vec2(gl_VertexID & 1, gl_VertexID >> 1)) / u_tiles : vec2(0.0);

  gl_Position = vec4(place * 2.0 - 1.0, 0.0, 1.0);
}`;

const BLOCK_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 o_wet;
uniform sampler2D u_water;
uniform sampler2D u_contact;
uniform bool u_depositing;

// The step leaves a cell alone if it and the four beside it hold less than 5 times this.
const float DRY = 2e-6;

void main() {
  ivec2 limit = textureSize(u_water, 0) - 1;
  ivec2 start = ivec2(gl_FragCoord.xy) * ${BLOCK_CELLS};
  float wettest = 0.0;

  for (int y = 0; y < ${BLOCK_CELLS}; y++) {
    for (int x = 0; x < ${BLOCK_CELLS}; x++) {
      ivec2 cell = min(start + ivec2(x, y), limit);
      vec2 water = texelFetch(u_water, cell, 0).xy;

      wettest = max(wettest, water.x + water.y);

      if (u_depositing) {
        wettest = max(wettest, texelFetch(u_contact, cell, 0).x > 0.0 ? 1.0 : 0.0);
      }
    }
  }

  o_wet = vec4(wettest > DRY ? 1.0 : 0.0);
}`;

const TILE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 o_wet;
uniform sampler2D u_blocks;
uniform int u_reach;

void main() {
  ivec2 limit = textureSize(u_blocks, 0) - 1;
  ivec2 start = ivec2(gl_FragCoord.xy) * ${TILE_CELLS / BLOCK_CELLS};
  float wettest = 0.0;

  for (int y = -u_reach; y < ${TILE_CELLS / BLOCK_CELLS} + u_reach; y++) {
    for (int x = -u_reach; x < ${TILE_CELLS / BLOCK_CELLS} + u_reach; x++) {
      wettest = max(wettest, texelFetch(u_blocks, clamp(start + ivec2(x, y), ivec2(0), limit), 0).r);
    }
  }

  o_wet = vec4(wettest);
}`;

export class WetTiles {
  constructor(gl) {
    this.gl = gl;
    this.blockProgram = createProgram(gl, SEARCH_VERTEX, BLOCK_FRAGMENT);
    this.tileProgram = createProgram(gl, SEARCH_VERTEX, TILE_FRAGMENT);
    this.emptyArray = gl.createVertexArray();
    this.blocks = null;
    this.now = null;
    this.before = null;
  }

  resize(width, height, cell) {
    const { gl } = this;

    for (const target of [this.blocks, this.now, this.before]) {
      if (target) {
        deleteTarget(gl, target);
      }
    }

    this.cell = cell;
    this.grid = [width, height];
    this.columns = Math.ceil(width / TILE_CELLS);
    this.rows = Math.ceil(height / TILE_CELLS);
    this.blocks = createTarget(gl, [createTexture(gl, (this.columns * TILE_CELLS) / BLOCK_CELLS, (this.rows * TILE_CELLS) / BLOCK_CELLS, gl.R8)]);
    this.now = createTarget(gl, [createTexture(gl, this.columns, this.rows, gl.R8)]);
    this.before = createTarget(gl, [createTexture(gl, this.columns, this.rows, gl.R8)]);
    this.fill(1);
  }

  /** Marks every tile as wet with 1, or as dry with 0. */
  fill(wet) {
    const { gl } = this;

    for (const target of [this.now, this.before]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.clearColor(wet, wet, wet, wet);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  listTiles(area) {
    const firstColumn = Math.floor(area.x / TILE_CELLS);
    const firstRow = Math.floor(area.y / TILE_CELLS);

    return {
      firstColumn,
      firstRow,
      across: Math.ceil((area.x + area.width) / TILE_CELLS) - firstColumn,
      up: Math.ceil((area.y + area.height) / TILE_CELLS) - firstRow,
    };
  }

  /**
   * Call once the pen's touches are drawn, and before the ink moves on. Ink crosses at most one cell in each step.
   * `touched` is the box around the touches in cells, or null.
   */
  find(area, steps, { water, contact, touched }) {
    const reach = Math.ceil((steps + OPTICS_REACH) / BLOCK_CELLS);
    const { firstColumn, firstRow, across, up } = this.listTiles(area);

    [this.now, this.before] = [this.before, this.now];

    const uniforms = {
      u_water: water,
      u_contact: contact,
      u_depositing: touched !== null,
      u_touched: touched ? this.findTouchedTiles(touched, reach * BLOCK_CELLS) : [0, 0, -1, -1],
      u_wetBefore: this.before.textures[0],
      u_firstTile: [firstColumn, firstRow],
      u_tilesAcross: across,
      u_tiles: [this.columns, this.rows],
      u_blocks: this.blocks.textures[0],
      u_reach: reach,
      u_tileReach: Math.ceil((reach * BLOCK_CELLS) / TILE_CELLS),
    };

    this.search(this.blockProgram, this.blocks, TILE_CELLS / BLOCK_CELLS, uniforms, across * up);
    this.search(this.tileProgram, this.now, 1, uniforms, across * up);
  }

  findTouchedTiles({ left, right, bottom, top }, reach) {
    return [left - reach, bottom - reach, right + reach, top + reach].map((cell) => Math.floor(cell / TILE_CELLS));
  }

  /** What is not searched is dry. */
  search(program, target, size, uniforms, tiles) {
    const { gl } = this;

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, this.columns * size, this.rows * size);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program.program);
    setUniforms(gl, program, uniforms);
    gl.bindVertexArray(this.emptyArray);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, tiles);
  }

  /** For TILE_IS_WET and NEAR_WET_TILE. */
  describe() {
    return { u_wetNow: this.now.textures[0], u_wetBefore: this.before.textures[0], u_tileMm: TILE_CELLS * this.cell };
  }

  /** Draws with a program whose vertex shader is GRID_VERTEX. */
  draw(program, area) {
    const { gl } = this;
    const { firstColumn, firstRow, across, up } = this.listTiles(area);

    setUniforms(gl, program, {
      u_skipDry: true,
      u_grid: this.grid,
      u_firstTile: [firstColumn, firstRow],
      u_tilesAcross: across,
    });
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, across * up);
  }
}
