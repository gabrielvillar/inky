/**
 * Undo that only remembers the parts of the sheet a stroke touches. Just before a stroke reaches a tile, that tile is copied.
 * Tiles that were still bare paper cost nothing. Undoing swaps the copies with the sheet, so the same entry can redo.
 */
import { createTarget, createTexture, deleteTarget } from "../engine/simulation/gl.js";

const TILE = 128;
const LIGHT_REACH_MM = 1.6;

function listLayers(sim) {
  const { gl, state, spare, shape, spareShape, dents, cover, finish, drying, stateFormat: S } = sim;
  const layers = [
    { name: "state", targets: [state, spare], formats: [S, S, S, S] },
    { name: "shape", targets: [shape, spareShape], formats: [S] },
    { name: "dents", targets: [dents], formats: [gl.RG16F] },
  ];

  if (sim.hasCover) layers.push({ name: "cover", targets: [cover.target], formats: [gl.RGBA16F, gl.RGBA16F, gl.RGBA16F] });
  if (finish.hasKept) layers.push({ name: "finish", targets: [finish.kept.target], formats: [gl.RGBA8, gl.RGBA8, gl.RGBA16F, gl.RGBA16F] });
  if (drying.hasKept) layers.push({ name: "drying", targets: [drying.kept.target], formats: [gl.RGBA16F, gl.RGBA16F, gl.RGBA16F] });

  return layers;
}

export class Undo {
  constructor(sim) {
    this.sim = sim;
    this.budget = 96e6;
    this.done = [];
    this.undone = [];
    this.open = null;
    this.pool = new Map();
    this.bytes = 0;
  }

  get canUndo() { return this.done.length > 0; }
  get canRedo() { return this.undone.length > 0; }

  clear() {
    for (const entry of [...this.done, ...this.undone, ...(this.open ? [this.open] : [])]) this.drop(entry);
    this.done = [];
    this.undone = [];
    this.open = null;
    for (const list of this.pool.values()) for (const target of list) deleteTarget(this.sim.gl, target);
    this.pool.clear();
    this.bytes = 0;
  }

  begin(facts) {
    for (const entry of this.undone) this.drop(entry);
    this.undone = [];
    this.open = { ...facts, tiles: new Map(), box: null };
  }

  finish(facts) {
    const entry = this.open;

    this.open = null;
    if (!entry || entry.tiles.size === 0) return;
    Object.assign(entry, facts);
    this.done.push(entry);
    while (this.bytes > this.budget && this.done.length > 1) this.drop(this.done.shift());
  }

  /** Call before the stroke's next touches change the ink. `touched` is a box in cells. */
  capture(touched, physics) {
    const { sim, open } = this;

    if (!open) return;

    const margin = Math.ceil((sim.findMargin(physics) + LIGHT_REACH_MM) / sim.cell);
    const left = Math.max(0, touched.left - margin), right = Math.min(sim.width - 1, touched.right + margin);
    const bottom = Math.max(0, touched.bottom - margin), top = Math.min(sim.height - 1, touched.top + margin);

    if (left > right || bottom > top) return;

    const box = open.box ??= { left, right, bottom, top };

    box.left = Math.min(box.left, left); box.right = Math.max(box.right, right);
    box.bottom = Math.min(box.bottom, bottom); box.top = Math.max(box.top, top);

    for (let row = Math.floor(bottom / TILE); row <= Math.floor(top / TILE); row += 1) {
      for (let column = Math.floor(left / TILE); column <= Math.floor(right / TILE); column += 1) {
        const key = `${column},${row}`;

        if (!open.tiles.has(key)) open.tiles.set(key, this.isBare(column, row) ? null : this.copy(column, row));
      }
    }
  }

  isBare(column, row) {
    const { sim } = this;
    const { left, right, bottom, top } = sim.measureArea({ x: column * TILE, y: row * TILE, width: TILE, height: TILE });
    const { firstColumn, lastColumn, firstRow, lastRow } = sim.inkedTiles.findTiles({ left, right, bottom, top });

    for (let y = firstRow; y <= lastRow; y += 1) {
      for (let x = firstColumn; x <= lastColumn; x += 1) if (sim.inkedTiles.inked[y * sim.inkedTiles.columns + x]) return false;
    }

    return true;
  }

  take(name, formats) {
    const spare = this.pool.get(name)?.pop();

    if (spare) return spare;

    const { gl } = this.sim;

    return createTarget(gl, formats.map((format) => createTexture(gl, TILE, TILE, format)));
  }

  sizeOf(formats) {
    const { gl } = this.sim;
    const each = { [gl.RGBA32F]: 16, [gl.RGBA16F]: 8, [gl.RGBA8]: 4, [gl.RG16F]: 4 };

    return formats.reduce((sum, format) => sum + each[format], 0) * TILE * TILE;
  }

  copy(column, row) {
    const parts = {};
    let bytes = 0;

    for (const { name, targets, formats } of listLayers(this.sim)) {
      const target = this.take(name, formats);

      this.sim.copySubrect(targets[0].textures, target, column * TILE, row * TILE, [0, 0, Math.min(TILE, this.sim.width - column * TILE), Math.min(TILE, this.sim.height - row * TILE)]);
      parts[name] = target;
      bytes += this.sizeOf(formats);
    }

    this.bytes += bytes;

    return { parts, bytes };
  }

  release(tile) {
    if (!tile) return;
    this.bytes -= tile.bytes;

    for (const [name, target] of Object.entries(tile.parts)) {
      const list = this.pool.get(name) ?? this.pool.set(name, []).get(name);

      if (list.length < 12) list.push(target);
      else deleteTarget(this.sim.gl, target);
    }
  }

  drop(entry) {
    for (const tile of entry.tiles.values()) this.release(tile);
    entry.tiles.clear();
  }

  put(column, row, tile) {
    const { sim } = this;
    const { gl } = sim;
    const x = column * TILE, y = row * TILE;
    const width = Math.min(TILE, sim.width - x), height = Math.min(TILE, sim.height - y);

    for (const { name, targets } of listLayers(sim)) {
      for (const target of targets) {
        if (tile?.parts[name]) {
          sim.copySubrect(tile.parts[name].textures, target, -x, -y, [x, y, width, height]);
        } else {
          gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(x, y, width, height);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.disable(gl.SCISSOR_TEST);
        }
      }
    }
  }

  /** Swaps an entry's copies with what is on the sheet now. */
  swap(entry) {
    const { sim } = this;

    for (const [key, tile] of entry.tiles) {
      const [column, row] = key.split(",").map(Number);
      const now = this.copy(column, row);

      this.put(column, row, tile);
      this.release(tile);
      entry.tiles.set(key, now);
    }

    // Ink that was still wet when it was copied has to go on drying from there.
    const { left, right, bottom, top } = sim.measureArea({ x: entry.box.left, y: entry.box.bottom, width: entry.box.right - entry.box.left, height: entry.box.top - entry.box.bottom });

    sim.wetAreas.push({ left, right, bottom, top, startedAt: sim.clock - 2, touchedAt: sim.clock });
    sim.wetTiles.fill(1);
    sim.feltTip.clean();
    sim.wetTouch = null;
    sim.stampCount = 0;
    sim.stroke = null;
    sim.weakSpots = [];
    sim.lastStamp = { x: 0, y: 0, at: -Infinity };
  }

  undo() {
    const entry = this.done.pop();

    if (!entry) return null;
    this.swap(entry);
    this.undone.push(entry);

    return entry;
  }

  redo() {
    const entry = this.undone.pop();

    if (!entry) return null;
    this.swap(entry);
    this.done.push(entry);

    return entry;
  }
}
