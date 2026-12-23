/**
 * Takes the ink off a sheet and puts it back exactly, wet or dry. Only blocks of cells that hold something are kept, as most of a sheet is bare.
 * On a finer or coarser grid the ink is redrawn at the new size, and on another size of sheet it stays the same distance from the middle.
 */
import { createTarget, createTexture, deleteTarget } from "./gl.js";

const BLOCK_CELLS = 16;

/** The textures that ink on the sheet depends on. Both targets of a pair must hold the same before the next step. */
function listLayers(simulation) {
  const { gl, state, spare, shape, spareShape, dents, bentSheet, cover, hasCover, finish, drying } = simulation;
  const layers = [
    { name: "state", targets: [state, spare], formats: [simulation.stateFormat, simulation.stateFormat, simulation.stateFormat, simulation.stateFormat] },
    { name: "shape", targets: [shape, spareShape], formats: [simulation.stateFormat] },
    { name: "dents", targets: [dents], formats: [gl.RG16F], options: { filter: gl.LINEAR } },
  ];

  if (bentSheet.isBent) {
    layers.push({ name: "bent", targets: [bentSheet.target], grid: bentSheet, formats: [gl.R16F] });
  }

  if (hasCover) {
    layers.push({ name: "cover", targets: [cover.target], formats: [gl.RGBA16F, gl.RGBA16F, gl.RGBA16F] });
  }

  if (finish.hasKept) {
    layers.push({ name: "finish", targets: [finish.kept.target], formats: [gl.RGBA8, gl.RGBA8, gl.RGBA16F, gl.RGBA16F] });
  }

  if (drying.hasKept) {
    layers.push({ name: "drying", targets: [drying.kept.target], formats: [gl.RGBA16F, gl.RGBA16F, gl.RGBA16F] });
  }

  return layers;
}

function formatBytes(gl, format) {
  if (format === gl.RGBA32F) return 16;
  if (format === gl.RGBA16F) return 8;
  if (format === gl.RGBA8) return 4;
  if (format === gl.RG32F) return 8;
  if (format === gl.R16F) return 2;
  if (format === gl.R32F) return 4;
  return 4;
}

export function estimateGpuSnapshotBytes(simulation) {
  let bytes = 0;

  for (const { formats = [], grid = simulation } of listLayers(simulation)) {
    for (const format of formats) {
      bytes += grid.width * grid.height * formatBytes(simulation.gl, format);
    }
  }

  return bytes;
}

function wholeSheetRuns(simulation) {
  const { page } = simulation;

  return simulation.inkedTiles.listRuns({ left: -page.width / 2, right: page.width / 2, bottom: -page.height / 2, top: page.height / 2 }, true);
}

/** The cells in each block, from the bottom left. Blocks at the far edges can be smaller. */
function measureBlock(block, width, height) {
  const across = Math.ceil(width / BLOCK_CELLS);
  const x = (block % across) * BLOCK_CELLS;
  const y = Math.floor(block / across) * BLOCK_CELLS;

  return { x, y, width: Math.min(BLOCK_CELLS, width - x), height: Math.min(BLOCK_CELLS, height - y) };
}

function holdsAnything(numbers, width, { x, y, width: blockWidth, height: blockHeight }, originX, originY) {
  for (let row = y; row < y + blockHeight; row += 1) {
    const start = ((row - originY) * width + (x - originX)) * 4;

    for (let index = start; index < start + blockWidth * 4; index += 1) {
      if (numbers[index] !== 0) {
        return true;
      }
    }
  }

  return false;
}

function packTexture(pixels, sheetWidth, sheetHeight, region) {
  const across = Math.ceil(sheetWidth / BLOCK_CELLS);
  const regionWidth = region.x1 - region.x0;
  const blocks = [];
  let length = 0;

  for (let blockY = Math.floor(region.y0 / BLOCK_CELLS); blockY <= Math.floor((region.y1 - 1) / BLOCK_CELLS); blockY += 1) {
    for (let blockX = Math.floor(region.x0 / BLOCK_CELLS); blockX <= Math.floor((region.x1 - 1) / BLOCK_CELLS); blockX += 1) {
      const block = blockY * across + blockX;
      const place = measureBlock(block, sheetWidth, sheetHeight);

      if (holdsAnything(pixels, regionWidth, place, region.x0, region.y0)) {
        blocks.push(block);
        length += place.width * place.height * 4;
      }
    }
  }

  const values = new Float32Array(length);
  let end = 0;

  for (const block of blocks) {
    const { x, y, width, height } = measureBlock(block, sheetWidth, sheetHeight);

    for (let row = y; row < y + height; row += 1) {
      const start = ((row - region.y0) * regionWidth + (x - region.x0)) * 4;

      values.set(pixels.subarray(start, start + width * 4), end);
      end += width * 4;
    }
  }

  return { blocks: Uint32Array.from(blocks), values };
}

function activeRegion(simulation, grid) {
  const { inkedTiles, width, height, cell } = simulation;
  const { columns, rows, inked } = inkedTiles;
  let minColumn = columns;
  let maxColumn = -1;
  let minRow = rows;
  let maxRow = -1;

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      if (inked[row * columns + column]) {
        if (column < minColumn) minColumn = column;
        if (column > maxColumn) maxColumn = column;
        if (row < minRow) minRow = row;
        if (row > maxRow) maxRow = row;
      }
    }
  }

  if (maxColumn < 0) {
    return null;
  }

  const scaleX = grid.width / width;
  const scaleY = grid.height / height;
  const x0 = Math.max(0, Math.floor((minColumn * 2) / cell * scaleX));
  const y0 = Math.max(0, Math.floor((minRow * 2) / cell * scaleY));
  const x1 = Math.min(grid.width, Math.ceil(((maxColumn + 1) * 2) / cell * scaleX));
  const y1 = Math.min(grid.height, Math.ceil(((maxRow + 1) * 2) / cell * scaleY));

  if (x1 <= x0 || y1 <= y0) {
    return null;
  }

  return {
    x0: Math.floor(x0 / BLOCK_CELLS) * BLOCK_CELLS,
    y0: Math.floor(y0 / BLOCK_CELLS) * BLOCK_CELLS,
    x1: Math.min(grid.width, Math.ceil(x1 / BLOCK_CELLS) * BLOCK_CELLS),
    y1: Math.min(grid.height, Math.ceil(y1 / BLOCK_CELLS) * BLOCK_CELLS),
  };
}

function readTextures(gl, target, { width, height }, region, formats) {
  const packed = [];

  if (!region) {
    for (let index = 0; index < target.textures.length; index += 1) {
      packed.push({ blocks: new Uint32Array(0), values: new Float32Array(0) });
    }

    return packed;
  }

  const regionWidth = region.x1 - region.x0;
  const regionHeight = region.y1 - region.y0;
  const pixels = new Float32Array(regionWidth * regionHeight * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);

  for (const [index] of target.textures.entries()) {
    gl.readBuffer(gl.COLOR_ATTACHMENT0 + index);

    // Changed for Ink sketchbook: goes by each texture's own format. Asking the driver first depended on which target was bound.
    if (formats[index] === gl.RGBA8) {
      const bytes = new Uint8Array(pixels.length);

      gl.readPixels(region.x0, region.y0, regionWidth, regionHeight, gl.RGBA, gl.UNSIGNED_BYTE, bytes);

      for (let place = 0; place < bytes.length; place += 1) {
        pixels[place] = bytes[place] / 255;
      }
    } else {
      gl.readPixels(region.x0, region.y0, regionWidth, regionHeight, gl.RGBA, gl.FLOAT, pixels);
    }

    packed.push(packTexture(pixels, width, height, region));
  }

  gl.readBuffer(gl.COLOR_ATTACHMENT0);

  return packed;
}

const SNAPSHOT_TILE = 256;
export const SNAPSHOT_TILE_CELLS = SNAPSHOT_TILE;

function tileColumns(simulation) {
  return Math.max(1, Math.ceil(simulation.width / SNAPSHOT_TILE));
}

function tileRows(simulation) {
  return Math.max(1, Math.ceil(simulation.height / SNAPSHOT_TILE));
}

/** Adds every snapshot tile touched by a rectangle of ink cells. */
export function addTilesForArea(simulation, area, out = new Set()) {
  if (!area) {
    return out;
  }

  const cols = tileColumns(simulation);
  const x0 = Math.max(0, Math.floor(area.x));
  const y0 = Math.max(0, Math.floor(area.y));
  const x1 = Math.min(simulation.width, Math.ceil(area.x + area.width));
  const y1 = Math.min(simulation.height, Math.ceil(area.y + area.height));

  if (x1 <= x0 || y1 <= y0) {
    return out;
  }

  const firstX = Math.floor(x0 / SNAPSHOT_TILE);
  const lastX = Math.floor((x1 - 1) / SNAPSHOT_TILE);
  const firstY = Math.floor(y0 / SNAPSHOT_TILE);
  const lastY = Math.floor((y1 - 1) / SNAPSHOT_TILE);

  for (let ty = firstY; ty <= lastY; ty += 1) {
    for (let tx = firstX; tx <= lastX; tx += 1) {
      out.add(ty * cols + tx);
    }
  }

  return out;
}

export function addAllTiles(simulation, out = new Set()) {
  const cols = tileColumns(simulation);
  const rows = tileRows(simulation);

  for (let ty = 0; ty < rows; ty += 1) {
    for (let tx = 0; tx < cols; tx += 1) {
      out.add(ty * cols + tx);
    }
  }

  return out;
}

function tilesForRuns(simulation, runs) {
  const tiles = new Set();
  const { width, height, page } = simulation;

  for (let index = 0; index < runs.length; index += 4) {
    const x0 = Math.max(0, Math.floor((runs[index] + page.width / 2) / page.width * width));
    const x1 = Math.min(width, Math.ceil((runs[index + 1] + page.width / 2) / page.width * width));
    const y0 = Math.max(0, Math.floor((runs[index + 2] + page.height / 2) / page.height * height));
    const y1 = Math.min(height, Math.ceil((runs[index + 3] + page.height / 2) / page.height * height));

    if (x1 > x0 && y1 > y0) {
      addTilesForArea(simulation, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, tiles);
    }
  }

  return tiles;
}

function tileRect(simulation, index) {
  const cols = tileColumns(simulation);
  const tx = index % cols;
  const ty = Math.floor(index / cols);
  const x = tx * SNAPSHOT_TILE;
  const y = ty * SNAPSHOT_TILE;
  const width = Math.min(SNAPSHOT_TILE, simulation.width - x);
  const height = Math.min(SNAPSHOT_TILE, simulation.height - y);

  if (width <= 0 || height <= 0) {
    return null;
  }

  return { tx, ty, x, y, width, height };
}

function retainTile(entry) {
  entry.refs += 1;
}

/** Hands GL objects to the idle trash instead of deleting them in the middle of a stroke or snapshot push. */
function retireTarget(simulation, target) {
  if (!target) {
    return;
  }

  (simulation.gpuTrash ??= []).push(target);
}

/** Deletes queued GL targets for a little while; call from the page's idle time. */
export function drainGpuTrash(simulation, milliseconds = 1) {
  const trash = simulation?.gpuTrash;

  if (!trash?.length) {
    return false;
  }

  const deadline = performance.now() + milliseconds;

  do {
    deleteTarget(simulation.gl, trash.pop());
  } while (trash.length > 0 && performance.now() < deadline);

  return trash.length > 0;
}

function releaseTile(simulation, entry) {
  entry.refs -= 1;

  if (entry.refs > 0 || entry.disposed) {
    return;
  }

  entry.disposed = true;

  for (const target of Object.values(entry.targets)) {
    retireTarget(simulation, target);
  }

  simulation.historyBytes -= entry.bytes;
}

function addHistoryBytes(simulation, bytes) {
  simulation.historyBytes = (simulation.historyBytes ?? 0) + bytes;
}

function snapshotMeta(simulation, extra) {
  return {
    width: simulation.width,
    height: simulation.height,
    page: simulation.page,
    clock: simulation.clock,
    wetAreas: structuredClone(simulation.wetAreas),
    weakSpots: structuredClone(simulation.weakSpots),
    inkedPlaces: structuredClone(simulation.inkedPlaces),
    inkedRuns: wholeSheetRuns(simulation),
    markedMargin: simulation.markedMargin,
    hasCover: simulation.hasCover,
    bentGrid: simulation.bentSheet.isBent ? { width: simulation.bentSheet.width, height: simulation.bentSheet.height } : null,
    hasKeptFinish: simulation.finish.hasKept,
    hasKeptDrying: simulation.drying.hasKept,
    hasDents: simulation.hasDents,
    ...extra,
  };
}

/** Copies the live layers into sparse GPU tiles, sharing unchanged tiles with the previous snapshot. */
export function beginGpuSnapshot(simulation, { previous = null, dirtyTiles = null } = {}) {
  const runs = wholeSheetRuns(simulation);

  if (runs.length === 0 && !simulation.hasDents) {
    const ink = snapshotMeta(simulation, {
      layers: {},
      regions: {},
      tiles: new Map(),
      tiled: true,
      tileSize: SNAPSHOT_TILE,
      cols: tileColumns(simulation),
      rows: tileRows(simulation),
      gpu: true,
      blank: true,
      bytes: 0,
    });

    return { simulation, ink, done: true, indices: [], cursor: 0 };
  }

  const tileLayers = [];
  let bent = null;

  for (const layer of listLayers(simulation)) {
    if (layer.name === "bent") {
      bent = layer;
    } else if (layer.name === "dents" && !simulation.hasDents) {
      continue;
    } else {
      tileLayers.push(layer);
    }
  }

  const previousValid = previous?.tiled &&
    !previous.disposed &&
    previous.width === simulation.width &&
    previous.height === simulation.height &&
    previous.page.width === simulation.page.width &&
    previous.page.height === simulation.page.height &&
    previous.tileSize === SNAPSHOT_TILE;

  const indices = tilesForRuns(simulation, runs);

  if (previousValid && dirtyTiles) {
    for (const index of dirtyTiles) {
      indices.add(index);
    }
  }

  const cols = tileColumns(simulation);
  const tiles = new Map();
  const pending = [];
  let bytes = 0;

  for (const index of indices) {
    if (!tileRect(simulation, index)) {
      continue;
    }

    if (previousValid && !dirtyTiles?.has(index) && previous.tiles.has(index)) {
      const entry = previous.tiles.get(index);

      retainTile(entry);
      tiles.set(index, entry);
      bytes += entry.bytes;
    } else {
      pending.push(index);
    }
  }

  const ink = snapshotMeta(simulation, {
    layers: {},
    regions: {},
    tiles,
    tiled: true,
    tileSize: SNAPSHOT_TILE,
    cols,
    rows: tileRows(simulation),
    gpu: true,
    bytes,
  });

  return {
    simulation,
    gl: simulation.gl,
    ink,
    tileLayers,
    bent,
    indices: pending,
    cursor: 0,
    bytes,
    done: pending.length === 0 && !bent,
    failed: false,
  };
}

function captureSnapshotTile(job, index) {
  const { simulation, gl } = job;
  const rect = tileRect(simulation, index);

  if (!rect) {
    return;
  }

  const entry = { width: rect.width, height: rect.height, targets: {}, bytes: 0, refs: 1, disposed: false };

  for (const { name, targets, formats = [], options = {} } of job.tileLayers) {
    const target = createTarget(gl, formats.map((format) => createTexture(gl, rect.width, rect.height, format, options)), { check: false });

    entry.targets[name] = target;
    simulation.copySubrect(targets[0].textures, target, rect.x, rect.y, [0, 0, rect.width, rect.height]);
    entry.bytes += rect.width * rect.height * formats.reduce((sum, format) => sum + formatBytes(gl, format), 0);
  }

  addHistoryBytes(simulation, entry.bytes);
  job.ink.tiles.set(index, entry);
  job.bytes += entry.bytes;
  job.ink.bytes = job.bytes;
}

function finishSnapshotBent(job) {
  if (!job.bent || job.ink.layers.bent) {
    return;
  }

  const { simulation, gl } = job;
  const bent = job.bent;
  const target = createTarget(gl, bent.formats.map((format) => createTexture(gl, bent.grid.width, bent.grid.height, format, bent.options ?? {})), { check: false });

  simulation.copyTextures(bent.targets[0].textures, target, simulation.page, bent.grid, true);

  const bentBytes = bent.grid.width * bent.grid.height * bent.formats.reduce((sum, format) => sum + formatBytes(gl, format), 0);

  job.ink.layers.bent = {
    target,
    width: bent.grid.width,
    height: bent.grid.height,
    formats: [...bent.formats],
    options: bent.options ?? {},
    bytes: bentBytes,
  };
  addHistoryBytes(simulation, bentBytes);
}

export function stepGpuSnapshot(job, milliseconds = 2) {
  if (job.done) {
    return true;
  }

  const deadline = performance.now() + milliseconds;
  let processed = false;

  try {
    while (job.cursor < job.indices.length && (!processed || performance.now() < deadline)) {
      captureSnapshotTile(job, job.indices[job.cursor]);
      job.cursor += 1;
      processed = true;
    }

    if (job.cursor < job.indices.length) {
      return false;
    }

    finishSnapshotBent(job);
  } catch (error) {
    cancelGpuSnapshot(job);
    throw error;
  }

  job.done = true;
  return true;
}

export function finishGpuSnapshot(job) {
  if (job.done) {
    return job.ink;
  }

  try {
    while (job.cursor < job.indices.length) {
      captureSnapshotTile(job, job.indices[job.cursor]);
      job.cursor += 1;
    }

    finishSnapshotBent(job);
  } catch (error) {
    cancelGpuSnapshot(job);
    throw error;
  }

  job.done = true;
  return job.ink;
}

export function cancelGpuSnapshot(job) {
  if (!job || job.done) {
    return;
  }

  for (const entry of job.ink.tiles.values()) {
    releaseTile(job.simulation, entry);
  }

  job.ink.tiles.clear();

  if (job.ink.layers.bent?.target) {
    retireTarget(job.simulation, job.ink.layers.bent.target);
    job.simulation.historyBytes -= job.ink.layers.bent.bytes ?? 0;
    job.ink.layers.bent = undefined;
  }

  job.ink.disposed = true;
  job.done = true;
}

export function takeGpuInk(simulation, options = {}) {
  const job = beginGpuSnapshot(simulation, options);

  return job.done ? job.ink : finishGpuSnapshot(job);
}

export function deleteGpuInk(simulation, ink) {
  if (!ink?.gpu || ink.disposed) return;

  ink.disposed = true;

  for (const entry of ink.tiles?.values() ?? []) {
    releaseTile(simulation, entry);
  }

  for (const layer of Object.values(ink.layers ?? {})) {
    if (layer.target) {
      retireTarget(simulation, layer.target);
      simulation.historyBytes -= layer.bytes ?? 0;
    }
  }
}

function clearTargetRect(gl, target, rect) {
  if (!rect) {
    return;
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(rect.x, rect.y, rect.width, rect.height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.SCISSOR_TEST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

function putTiledInkBack(simulation, ink, fromInk = null) {
  const { gl } = simulation;
  const page = simulation.page;

  if (ink.width !== simulation.width || ink.height !== simulation.height || ink.page.width !== page.width || ink.page.height !== page.height) {
    return false;
  }

  const structuralSame = Boolean(
    fromInk?.tiled &&
    !fromInk.disposed &&
    fromInk.width === ink.width &&
    fromInk.height === ink.height &&
    fromInk.page.width === page.width &&
    fromInk.page.height === page.height &&
    fromInk.hasCover === ink.hasCover &&
    fromInk.hasKeptFinish === ink.hasKeptFinish &&
    fromInk.hasKeptDrying === ink.hasKeptDrying &&
    fromInk.hasDents === ink.hasDents,
  );

  const changed = new Set();

  if (structuralSame) {
    const indices = new Set([...ink.tiles.keys(), ...fromInk.tiles.keys()]);

    for (const index of indices) {
      if (ink.tiles.get(index) !== fromInk.tiles.get(index)) {
        changed.add(index);
      }
    }
  } else {
    const oldTiles = fromInk?.tiled && !fromInk.disposed
      ? fromInk.tiles.keys()
      : tilesForRuns(simulation, wholeSheetRuns(simulation));

    for (const index of oldTiles) {
      changed.add(index);
    }

    for (const index of ink.tiles.keys()) {
      changed.add(index);
    }
  }

  const copyTile = (index, entry) => {
    const tile = tileRect(simulation, index);

    if (!tile) {
      return;
    }

    const viewport = [tile.x, tile.y, tile.width, tile.height];

    for (const [name, source] of Object.entries(entry.targets)) {
      const copy = (target) => simulation.copySubrect(source.textures, target, -tile.x, -tile.y, viewport);

      if (name === "state") {
        copy(simulation.state);
        copy(simulation.spare);
      } else if (name === "shape") {
        copy(simulation.shape);
        copy(simulation.spareShape);
      } else if (name === "dents") {
        copy(simulation.dents);
      } else if (name === "cover" && ink.hasCover) {
        copy(simulation.cover.target);
      } else if (name === "finish" && ink.hasKeptFinish) {
        copy(simulation.finish.kept.target);
      } else if (name === "drying" && ink.hasKeptDrying) {
        copy(simulation.drying.kept.target);
      }
    }
  };

  if (structuralSame) {
    for (const index of changed) {
      const tile = tileRect(simulation, index);

      if (!tile) {
        continue;
      }

      for (const target of [simulation.state, simulation.spare, simulation.shape, simulation.spareShape, simulation.dents]) {
        clearTargetRect(gl, target, tile);
      }

      if (ink.hasCover) clearTargetRect(gl, simulation.cover.target, tile);
      if (ink.hasKeptFinish) clearTargetRect(gl, simulation.finish.kept.target, tile);
      if (ink.hasKeptDrying) clearTargetRect(gl, simulation.drying.kept.target, tile);
    }
  } else {
    let rect = null;

    for (const index of changed) {
      const tile = tileRect(simulation, index);

      if (!tile) continue;

      if (!rect) {
        rect = { x: tile.x, y: tile.y, width: tile.width, height: tile.height };
      } else {
        const right = Math.max(rect.x + rect.width, tile.x + tile.width);
        const top = Math.max(rect.y + rect.height, tile.y + tile.height);

        rect.x = Math.min(rect.x, tile.x);
        rect.y = Math.min(rect.y, tile.y);
        rect.width = right - rect.x;
        rect.height = top - rect.y;
      }
    }

    if (!rect && (simulation.hasDents || simulation.hasCover || simulation.finish.hasKept || simulation.drying.hasKept || ink.hasDents || ink.hasCover || ink.hasKeptFinish || ink.hasKeptDrying)) {
      rect = { x: 0, y: 0, width: simulation.width, height: simulation.height };
    }

    if (rect) {
      for (const target of [simulation.state, simulation.spare, simulation.shape, simulation.spareShape, simulation.dents]) {
        clearTargetRect(gl, target, rect);
      }
    }

    if (ink.hasCover) {
      simulation.cover.makeRoom();
      if (rect) clearTargetRect(gl, simulation.cover.target, rect);
    } else {
      simulation.hasCover = false;
      simulation.cover.release();
    }

    if (ink.hasKeptFinish) {
      if (!simulation.finish.hasKept) {
        simulation.finish.clear();
        simulation.finish.hasKept = true;
        simulation.finish.kept.makeRoom();
      } else if (rect) {
        clearTargetRect(gl, simulation.finish.kept.target, rect);
      }

      simulation.finish.shown.release();
    } else {
      simulation.finish.clear();
    }

    if (ink.hasKeptDrying) {
      if (!simulation.drying.hasKept) {
        simulation.drying.clear();
        simulation.drying.hasKept = true;
        simulation.drying.kept.makeRoom();
      } else if (rect) {
        clearTargetRect(gl, simulation.drying.kept.target, rect);
      }
    } else {
      simulation.drying.clear();
    }
  }

  for (const index of changed) {
    const entry = ink.tiles.get(index);

    if (entry) {
      copyTile(index, entry);
    }
  }

  simulation.bentSheet.flatten(page);

  if (ink.bentGrid && ink.layers.bent) {
    simulation.bentSheet.makeRoom();
    simulation.copyTextures(ink.layers.bent.target.textures, simulation.bentSheet.target, page, simulation.bentSheet, true);
  }

  simulation.bentSheet.changeAll();
  simulation.hasCover = ink.hasCover;
  simulation.finish.hasKept = ink.hasKeptFinish;
  simulation.drying.hasKept = ink.hasKeptDrying;
  simulation.hasDents = Boolean(ink.hasDents);
  simulation.clock = ink.clock;
  simulation.wetAreas = ink.wetAreas;
  simulation.weakSpots = ink.weakSpots;
  simulation.inkedPlaces = ink.inkedPlaces;
  simulation.markedMargin = ink.markedMargin;
  simulation.wetTiles.fill(1);
  simulation.recording?.clear();
  simulation.feltTip.clean();
  simulation.wetTouch = null;
  simulation.stampCount = 0;
  simulation.stroke = null;
  simulation.lastStamp = { x: 0, y: 0, at: -Infinity };
  simulation.inkedTiles.clear();

  for (let index = 0; index < ink.inkedRuns.length; index += 4) {
    const [left, right, bottom, top] = ink.inkedRuns.slice(index, index + 4);
    simulation.inkedTiles.mark({ left: left + 0.01, right: right - 0.01, bottom: bottom + 0.01, top: top - 0.01 });
  }

  return true;
}

export function putGpuInkBack(simulation, ink, fromInk = null) {
  return putTiledInkBack(simulation, ink, fromInk);
}

function makeTexture(gl, { blocks, values, chunks }, sheetWidth, sheetHeight) {
  const texture = createTexture(gl, sheetWidth, sheetHeight, gl.RGBA32F);
  let start = 0;

  for (let index = 0; index < blocks.length; index += 1) {
    const { x, y, width, height } = measureBlock(blocks[index], sheetWidth, sheetHeight);

    if (chunks) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, gl.RGBA, gl.FLOAT, chunks[index]);
    } else {
      const length = width * height * 4;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, gl.RGBA, gl.FLOAT, values.subarray(start, start + length));
      start += length;
    }
  }

  return texture;
}

export function takeInk(simulation) {
  const { width, height, page, clock, wetAreas, weakSpots, inkedPlaces, inkedTiles, markedMargin, hasCover, bentSheet, finish, drying } = simulation;
  const layers = {};

  for (const { name, targets, formats, grid = simulation } of listLayers(simulation)) {
    layers[name] = readTextures(simulation.gl, targets[0], grid, activeRegion(simulation, grid), formats);
  }

  const wholeSheet = { left: -page.width / 2, right: page.width / 2, bottom: -page.height / 2, top: page.height / 2 };

  return {
    width,
    height,
    page,
    clock,
    wetAreas,
    weakSpots,
    inkedPlaces,
    inkedRuns: inkedTiles.listRuns(wholeSheet, true),
    markedMargin,
    hasCover,
    bentGrid: bentSheet.isBent ? { width: bentSheet.width, height: bentSheet.height } : null,
    hasKeptFinish: finish.hasKept,
    hasKeptDrying: drying.hasKept,
    layers,
  };
}

export function putInkBack(simulation, ink) {
  const { gl } = simulation;

  simulation.clear();
  simulation.hasCover = ink.hasCover;
  simulation.finish.hasKept = ink.hasKeptFinish;
  simulation.drying.hasKept = ink.hasKeptDrying;

  if (ink.bentGrid) {
    simulation.bentSheet.makeRoom();
  }

  if (ink.hasCover) {
    simulation.cover.makeRoom();
  }

  if (ink.hasKeptFinish) {
    simulation.finish.kept.makeRoom();
  }

  if (ink.hasKeptDrying) {
    simulation.drying.kept.makeRoom();
  }

  for (const { name, targets, grid } of listLayers(simulation)) {
    const { width, height } = grid ? ink.bentGrid : ink;
    const textures = ink.layers[name].map((packed) => makeTexture(gl, packed, width, height));
    const exact = width === (grid?.width ?? simulation.width) && height === (grid?.height ?? simulation.height) && ink.page.width === simulation.page.width && ink.page.height === simulation.page.height;

    for (const target of targets) {
      simulation.copyTextures(textures, target, ink.page, grid, exact);
    }

    for (const texture of textures) {
      gl.deleteTexture(texture);
    }
  }

  simulation.bentSheet.changeAll();
  simulation.clock = ink.clock;
  simulation.wetAreas = ink.wetAreas;
  simulation.weakSpots = ink.weakSpots;
  simulation.inkedPlaces = ink.inkedPlaces;
  simulation.markedMargin = ink.markedMargin;
  simulation.wetTiles.fill(1);

  for (let index = 0; index < ink.inkedRuns.length; index += 4) {
    const [left, right, bottom, top] = ink.inkedRuns.slice(index, index + 4);

    // Ends just inside the last tile, so that the next one is not marked too.
    simulation.inkedTiles.mark({ left: left + 0.01, right: right - 0.01, bottom: bottom + 0.01, top: top - 0.01 });
  }
}
