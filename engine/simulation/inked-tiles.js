const TILE_MM = 2;

/** Which parts of the sheet may have ink on them or close by, so that the rest can be drawn as plain paper. */
export class InkedTiles {
  constructor(page) {
    this.page = page;
    this.columns = Math.ceil(page.width / TILE_MM);
    this.rows = Math.ceil(page.height / TILE_MM);
    this.inked = new Uint8Array(this.columns * this.rows);
  }

  /** Takes mm from the middle of the sheet, and returns the tiles touched. */
  findTiles({ left, right, bottom, top }) {
    const { page, columns, rows } = this;

    return {
      firstColumn: Math.max(0, Math.floor((left + page.width / 2) / TILE_MM)),
      lastColumn: Math.min(columns - 1, Math.floor((right + page.width / 2) / TILE_MM)),
      firstRow: Math.max(0, Math.floor((bottom + page.height / 2) / TILE_MM)),
      lastRow: Math.min(rows - 1, Math.floor((top + page.height / 2) / TILE_MM)),
    };
  }

  mark(area) {
    const { firstColumn, lastColumn, firstRow, lastRow } = this.findTiles(area);

    for (let row = firstRow; row <= lastRow; row += 1) {
      this.inked.fill(1, row * this.columns + firstColumn, row * this.columns + lastColumn + 1);
    }
  }

  clear() {
    this.inked.fill(0);
  }

  /**
   * Left, right, bottom and top in mm for each row of neighbouring tiles that are all inked, or all blank, within an area.
   * `longest` limits the tiles in each.
   */
  listRuns(area, wantInked, longest = Infinity) {
    const { page, columns, inked } = this;
    const { firstColumn, lastColumn, firstRow, lastRow } = this.findTiles(area);
    const wanted = wantInked ? 1 : 0;
    const runs = [];

    for (let row = firstRow; row <= lastRow; row += 1) {
      const bottom = row * TILE_MM - page.height / 2;
      const top = (row + 1) * TILE_MM - page.height / 2;
      let start = -1;

      for (let column = firstColumn; column <= lastColumn + 1; column += 1) {
        const matches = column <= lastColumn && inked[row * columns + column] === wanted;

        if (matches && start < 0) {
          start = column;
        } else if (start >= 0 && (!matches || column - start >= longest)) {
          runs.push(start * TILE_MM - page.width / 2, column * TILE_MM - page.width / 2, bottom, top);
          start = matches ? column : -1;
        }
      }
    }

    return runs;
  }
}
