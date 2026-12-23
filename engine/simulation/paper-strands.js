import { createRandom } from "../random.js";
import { createTexture } from "./gl.js";

const TEXELS_PER_MM = 24;
const STEP_MM = 0.4;
/** Bundles of bark fibres that never came apart. In photos of washi they are about 8 to 40 mm long, and up to about 0.5 mm wide. */
const SHORTEST_MM = 8;
const LONGEST_MM = 40;
const MOST_FILAMENTS = 45;
const FILAMENT_WIDTH_MM = 0.03;

/** A path that wanders, and now and then curls round, as strands do when they settle out of water. */
function layPath(random, page) {
  const length = SHORTEST_MM * (LONGEST_MM / SHORTEST_MM) ** random.next();
  const points = [];
  let x = random.between(-5, page.width + 5);
  let y = random.between(-5, page.height + 5);
  let heading = random.between(0, 2 * Math.PI);
  let bend = random.between(-0.12, 0.12);

  for (let along = 0; along <= length; along += STEP_MM) {
    points.push({ x, y, heading });
    bend += random.between(-0.05, 0.05) - bend * 0.06;
    heading += bend * STEP_MM;
    x += Math.cos(heading) * STEP_MM;
    y += Math.sin(heading) * STEP_MM;
  }

  return points;
}

/** Filaments start and stop at different places, so the bundle thins out and frays at its ends. */
function drawFilament(context, random, path, halfWidth) {
  const first = Math.floor(random.next() ** 1.5 * path.length * 0.4);
  const last = path.length - Math.floor(random.next() ** 1.5 * path.length * 0.4);
  const side = random.between(-1, 1);
  const turns = random.between(0.5, 2);
  const phase = random.between(0, 2 * Math.PI);

  context.beginPath();

  for (let index = first; index < last; index += 1) {
    const { x, y, heading } = path[index];
    const share = index / path.length;
    const fray = 1 + 2.5 * (2 * share - 1) ** 6;
    const offset = halfWidth * fray * (0.7 * side + 0.3 * Math.sin(phase + turns * share * 2 * Math.PI));

    context.lineTo(x - Math.sin(heading) * offset, y + Math.cos(heading) * offset);
  }

  context.stroke();
}

/** Long loose strands in the sheet, as a texture of how much of each place they cover. They cover the whole page, so none repeat. */
export class PaperStrands {
  constructor(gl) {
    this.gl = gl;
    this.texture = createTexture(gl, 1, 1, gl.R8, { filter: gl.LINEAR });
    this.drawn = "";
  }

  /** strands: how many for each square centimetre. */
  make(page, { strands }) {
    const wanted = strands > 0 ? [page.width, page.height, strands].join() : "";

    if (wanted === this.drawn) {
      return;
    }

    this.drawn = wanted;

    if (wanted) {
      this.draw(page, strands);
    }
  }

  draw(page, strands) {
    const { gl } = this;
    const width = Math.round(page.width * TEXELS_PER_MM);
    const height = Math.round(page.height * TEXELS_PER_MM);
    const context = new OffscreenCanvas(width, height).getContext("2d", { alpha: false });
    const count = Math.round((strands * page.width * page.height) / 100);

    context.scale(TEXELS_PER_MM, TEXELS_PER_MM);
    context.strokeStyle = "#fff";
    context.lineWidth = FILAMENT_WIDTH_MM;
    context.lineJoin = "round";

    for (let strand = 0; strand < count; strand += 1) {
      const random = createRandom(strand + 1);
      const path = layPath(random, page);
      const filaments = Math.ceil(MOST_FILAMENTS ** random.next());

      const halfWidth = 0.022 * Math.sqrt(filaments) * random.between(0.8, 1.6);

      // Strands deeper in the sheet show less.
      context.globalAlpha = random.between(0.2, 0.75);

      for (let filament = 0; filament < filaments; filament += 1) {
        drawFilament(context, random, path, halfWidth);
      }
    }

    gl.deleteTexture(this.texture);
    this.texture = createTexture(gl, width, height, gl.R8, { filter: gl.LINEAR, mipmaps: true });
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RED, gl.UNSIGNED_BYTE, context.canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
}
