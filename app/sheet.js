/** One sheet of paper on the engine: strokes go in, ink flows and dries, and a picture comes out. Says when there is nothing left to do. */
import { PENS } from "../engine/simulation/pens.js";
import { findFootprint, putPenDown } from "../engine/simulation/pen-contact.js";
import { describeInkPhysics } from "../engine/simulation/ink-properties.js";
import { InkSimulation } from "../engine/simulation/ink-simulation.js";
import { SheetRecording, countSteps, replaySheet } from "../engine/simulation/sheet-recording.js";
import { putInkBack, takeInk } from "../engine/simulation/ink-snapshot.js";
import { SceneRenderer } from "../engine/renderer/scene-renderer.js";
import { describeScene } from "../engine/renderer/scene-description.js";
import { SpringyPen } from "../engine/hand/springy-pen.js";
import { PointerResampler } from "../engine/hand/pointer-resampling.js";
import { PressureSmoother } from "../engine/hand/pointer-conditioning.js";
import { bearDown, pressWith } from "../engine/hand/pressing.js";
import { BASE } from "./pens.js";
import { Undo } from "./undo.js";

/** detail: ink cells for each 148 mm. megapixels: the most drawn on screen. undo: bytes. The level is always fixed, never raised by itself. */
export const DETAIL = {
  standard: { detail: 1200, steps: 2, scatterTaps: 6, megapixels: 2.4, undo: 96e6 },
  fine: { detail: 1600, steps: 4, scatterTaps: 8, megapixels: 3.6, undo: 160e6 },
};

/** Usual speed of a brush, in mm a second. */
const BRUSH_SPEED = 70;
const NOTHING = new Float64Array(0);

function join(a, b) {
  if (!a || !b) return a ?? b;

  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);

  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export class Sheet {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!this.gl) throw new Error("This browser has no WebGL2, which the ink needs.");
    this.sim = new InkSimulation(this.gl);
    this.renderer = new SceneRenderer(this.gl, () => {});
    this.undoing = new Undo(this.sim);
    this.view = { x: 0, y: 0, zoom: 1 };
    this.paper = null;
    this.pen = null;
    this.lastPen = null;
    this.stroke = null;
    this.area = null;
    this.redrawAll = true;
    this.viewMoved = true;
    /** Counts how many times the stored ink has been brought up to date, which starts the list of events afresh. */
    this.epoch = 0;
    /** How long ink takes to dry, next to usual. */
    this.drying = 1;
    this.stepsRun = 0;
    this.picturesDrawn = 0;
  }

  get events() { return this.sim.recording?.events ?? []; }
  get page() { return this.sim.page; }

  setDetail(name) {
    this.detail = DETAIL[name] ?? DETAIL.standard;
    this.undoing.budget = this.detail.undo;
  }

  /** Lays a clean sheet, or one with stored ink. */
  async lay({ page, paper, lastPen = null, ink = null, events = [], epoch = 0 }, onProgress = () => {}) {
    const { sim } = this;
    const same = sim.page && Math.abs(sim.page.width - page.width) + Math.abs(sim.page.height - page.height) < 0.01;

    this.stroke = null;
    this.undoing.clear();
    sim.recording = null;
    sim.setSheet(same ? sim.page : page, this.detail.detail);
    sim.clear();
    sim.makePaper({ ...BASE, ...paper });
    this.paper = paper;
    this.lastPen = lastPen;
    this.view = { x: 0, y: 0, zoom: 1 };

    if (ink) putInkBack(sim, structuredClone(ink));
    if (events.length) await replaySheet(sim, { firstPaper: null, events }, this.detail, onProgress);

    sim.recording = new SheetRecording();
    sim.recording.events = events;
    sim.takeChangedAreas();
    this.epoch = epoch;
    this.redrawAll = true;
    this.fitPixels();
  }

  changePaper(paper) {
    this.paper = paper;
    this.sim.makePaper({ ...BASE, ...paper });
    this.redrawAll = true;
  }

  /** The canvas gets only as many pixels as the detail level allows. */
  fitPixels() {
    const { canvas } = this;
    const width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight);
    const scale = Math.min(window.devicePixelRatio || 1, Math.sqrt((this.detail.megapixels * 1e6) / (width * height)));
    const across = Math.round(width * scale), up = Math.round(height * scale);

    if (canvas.width !== across || canvas.height !== up) {
      canvas.width = across;
      canvas.height = up;
      this.viewMoved = true;
    }
  }

  /** The last stroke still belongs to the pen that made it. */
  setPen(pen) {
    this.settle();
    this.pen = pen;
  }

  /** Spreads the ink over a finer or coarser grid. Undo starts afresh, as its copies no longer fit. */
  changeDetail(name) {
    this.settle();
    this.setDetail(name);
    this.undoing.clear();

    const { sim } = this;
    const { recording } = sim;

    sim.recording = null;
    sim.setSheet(sim.page, this.detail.detail);
    sim.makePaper({ ...BASE, ...this.paper });
    sim.wetTiles.fill(1);
    sim.recording = recording;
    this.redrawAll = true;
    this.fitPixels();
  }

  look(pen) {
    const all = { ...BASE, ...this.paper, ...pen };

    // Ink dries by going into the air and into the paper. The second goes with the square of how well it soaks.
    return { ...all, dryingTime: all.dryingTime * this.drying, soaking: all.soaking / Math.sqrt(this.drying) };
  }

  findPoint(clientX, clientY) {
    const box = this.canvas.getBoundingClientRect();
    const { x, y, zoom } = this.view;

    return {
      x: x + (((clientX - box.left) / box.width - 0.5) * this.page.width) / zoom,
      y: y + ((0.5 - (clientY - box.top) / box.height) * this.page.height) / zoom,
    };
  }

  setView({ x, y, zoom }) {
    const size = Math.min(8, Math.max(1, zoom));
    const reachX = (this.page.width / 2) * (1 - 1 / size), reachY = (this.page.height / 2) * (1 - 1 / size);

    this.view = { zoom: size, x: Math.max(-reachX, Math.min(reachX, x)), y: Math.max(-reachY, Math.min(reachY, y)) };
    this.viewMoved = true;
  }

  /** `pressure` is null for a finger or mouse, and the hand's pressure is then made up from how it moves. */
  begin(point, pressure) {
    if (this.stroke) this.end();
    if (this.sim.stampCount > 0) this.step(1 / 60);
    this.undoing.begin({ epoch: this.epoch, from: this.events.length, penBefore: this.lastPen ?? this.pen });

    const settings = this.look(this.pen);
    const first = pressure ?? pressWith(settings, 0);
    const resampler = new PointerResampler({ spacing: 0.3 });

    resampler.start(point);
    this.stroke = { motion: new SpringyPen(point), resampler, pressure: first, wanted: pressure, bearing: 0, heading: null, smoother: new PressureSmoother(0.05, first), settings, medium: PENS[settings.pen] };
  }

  follow(point, pressure) {
    const { stroke } = this;

    if (!stroke) return;
    if (pressure !== null) stroke.wanted = pressure;
    for (const place of stroke.resampler.push(point)) stroke.motion.follow(place);
  }

  end() {
    const { stroke } = this;

    if (!stroke) return;
    for (const place of stroke.resampler.finish()) stroke.motion.follow(place);
    stroke.motion.move(1 / 120, (from, span) => this.press(from, span));
    stroke.motion.finish((from, span) => this.press(from, span));

    // A brush that was only set down leaves the shape of its tip.
    if (stroke.medium.follows && !stroke.heading) {
      stroke.heading = { x: 0, y: -1 };
      this.press({ x: stroke.motion.x, y: stroke.motion.y }, 1 / 30);
    }

    this.stroke = null;
    this.ending = true;
  }

  press(from, span) {
    const { stroke } = this;
    const { motion, settings, medium } = stroke;

    stroke.bearing = bearDown(stroke.bearing, motion.velocityY, span);
    stroke.pressure = stroke.smoother.step(stroke.wanted ?? pressWith(settings, stroke.bearing * settings.downstrokes), span);

    if (medium.follows) {
      const x = motion.x - from.x, y = motion.y - from.y, moved = Math.hypot(x, y);

      if (moved > 1e-4) {
        // Hair needs about its own width to swing round.
        const share = Math.min(1, moved / Math.max(0.4, settings.nibWidth * 0.35));
        const heading = stroke.heading ?? { x: x / moved, y: y / moved };
        const next = { x: heading.x + (x / moved - heading.x) * share, y: heading.y + (y / moved - heading.y) * share };

        stroke.heading = Math.hypot(next.x, next.y) > 0.05 ? next : { x: x / moved, y: y / moved };
      }
    }

    // Until it moves, there is no telling which way a brush will turn.
    if (medium.follows && !stroke.heading) return;

    const turn = stroke.heading ? (Math.atan2(stroke.heading.y, stroke.heading.x) * 180) / Math.PI + 90 : 0;

    // A brush leaves as much paint for each mm whatever its speed. Paint that went by time would show every change of pace as a band.
    const laying = medium.follows ? Math.hypot(motion.x - from.x, motion.y - from.y) / BRUSH_SPEED || span : span;

    putPenDown(this.sim, findFootprint(medium, settings, stroke.pressure, turn), from, { x: motion.x, y: motion.y }, laying, stroke.pressure);
  }

  /** Moves the ink on. Returns false once the pen is up and everything is dry. */
  step(seconds) {
    const { sim } = this;

    this.stroke?.motion.move(seconds, (from, span) => this.press(from, span));

    if (sim.stampCount > 0) {
      const { pen } = this;

      if (this.lastPen && JSON.stringify(this.lastPen) !== JSON.stringify(pen)) {
        const earlier = this.look(this.lastPen);

        sim.keepInk(earlier, describeInkPhysics(earlier), PENS[earlier.pen].delivery(earlier));
        this.redrawAll = true;
      }

      this.lastPen = pen;
      this.undoing.capture(sim.findTouched(), describeInkPhysics(this.look(pen)));
    }

    const look = this.look(this.lastPen ?? this.pen);
    const changed = sim.advance(seconds, countSteps(this.detail, seconds), describeInkPhysics(look), PENS[look.pen].delivery(look));

    sim.takeChangedAreas();
    this.stepsRun += 1;
    this.area = join(this.area, changed);

    if (this.ending && !this.stroke) {
      this.ending = false;
      this.undoing.finish({ to: this.events.length, penAfter: this.lastPen });
    }

    return Boolean(this.stroke || changed);
  }

  get needsDrawing() { return Boolean(this.redrawAll || this.viewMoved || this.area); }

  draw(view = this.view) {
    const { sim } = this;
    const look = this.look(this.lastPen ?? this.pen);
    const changed = this.redrawAll || this.viewMoved || !this.area ? null : sim.measureArea(this.area);

    if (this.redrawAll || this.area) sim.updateOptics(this.redrawAll ? null : this.area, look);

    this.renderer.draw(sim, describeScene(look, { view, scatterTaps: this.detail.scatterTaps }), "everything", changed);
    this.redrawAll = false;
    this.viewMoved = false;
    this.area = null;
    this.picturesDrawn += 1;
  }

  settle() {
    if (this.stroke) this.end();
    if (this.sim.stampCount > 0 || this.ending) this.step(1 / 60);
  }

  /** Takes a stroke out of the list of events, or puts it back, so that a sheet made again from the list matches. */
  mend(entry, away) {
    if (entry.epoch !== this.epoch) return null;

    if (away) entry.touches = [];
    for (let index = entry.from, at = 0; index < entry.to; index += 1) {
      const event = this.events[index];

      if (event?.kind !== "touches") continue;
      if (away) { entry.touches.push(event.numbers); event.numbers = NOTHING; } else { event.numbers = entry.touches[at]; at += 1; }
    }

    return { from: entry.from, to: entry.to };
  }

  /** Returns what changed in the list of events, or `stale` when that part is no longer in it. */
  undo() {
    this.settle();

    const entry = this.undoing.undo();

    return entry && this.swapped(entry, entry.penBefore, true);
  }

  /** Takes back the stroke being drawn, as if it had never begun. */
  discard() {
    if (!this.stroke) return null;

    const before = this.undoing.done.length;
    const open = this.undoing.open;

    this.settle();
    // A stroke that never reached the sheet leaves nothing to take back.
    if (this.undoing.done.at(-1) !== open || (before === 0 && !this.undoing.canUndo)) return null;

    const range = this.undo();

    this.undoing.drop(this.undoing.undone.pop());

    return range;
  }

  redo() {
    this.settle();

    const entry = this.undoing.redo();

    return entry && this.swapped(entry, entry.penAfter, false);
  }

  swapped(entry, pen, away) {
    this.lastPen = pen;
    this.redrawAll = true;

    const range = this.mend(entry, away);

    return range ?? { stale: true };
  }

  /** Whether every stroke has been undone. */
  isBlank() {
    return this.undoing.done.length === 0 && this.undoing.undone.length > 0;
  }

  /** The ink itself, to be stored, or null if it could not be read. From here on the list of events starts afresh. */
  takeInk() {
    this.settle();

    const { gl } = this;

    while (gl.getError() !== gl.NO_ERROR && !gl.isContextLost());

    const { layers, ...facts } = takeInk(this.sim);
    const read = gl.getError() === gl.NO_ERROR && !gl.isContextLost();

    // The list of events is only let go once the ink is known to have been read, or a drawing could be stored blank.
    if (!read || (this.lastPen && facts.inkedRuns.length > 0 && !this.isBlank() && layers.state.every(({ blocks }) => blocks.length === 0))) return null;

    this.sim.recording.events = [];
    this.sim.recording.inkText = "";
    this.epoch += 1;

    return { ...structuredClone(facts), layers };
  }

  /** The whole sheet as a picture this many pixels along its longer side. */
  picture(longest) {
    const { canvas, page } = this;
    const { width, height } = canvas;
    const scale = longest / Math.max(page.width, page.height);
    const copy = document.createElement("canvas");

    copy.width = Math.round(page.width * scale);
    copy.height = Math.round(page.height * scale);
    canvas.width = copy.width;
    canvas.height = copy.height;
    this.viewMoved = true;
    this.draw({ x: 0, y: 0, zoom: 1 });
    copy.getContext("2d").drawImage(canvas, 0, 0);
    canvas.width = width;
    canvas.height = height;
    this.viewMoved = true;
    this.draw();

    return copy;
  }
}
