const TOUCH_NUMBERS = 7;
/** Few enough that the page stays quick while a sheet is made again. */
const STEPS_AT_ONCE = 12;

/** Ink steps for a frame of `seconds`, with more when time runs faster. */
export function countSteps({ steps }, seconds) {
  return Math.min(steps * 4, steps * Math.max(1, (seconds * 60) / 1.5));
}

/** Everything that has happened to a sheet since it was clean, so that the same ink can be made again on a finer grid. */
export class SheetRecording {
  constructor() {
    this.paper = null;
    this.clear();
  }

  /** The paper stays when the ink goes. */
  clear() {
    this.firstPaper = this.paper;
    this.events = [];
    this.touches = [];
    this.ink = null;
    this.inkText = "";
    /** False for a drawing that was saved without its recording. */
    this.complete = true;
  }

  changePaper(settings) {
    this.paper = { ...settings };

    if (this.events.length === 0) {
      this.firstPaper = this.paper;
    }

    this.events.push({ kind: "paper", settings: this.paper });
  }

  addTouch(x, y, { across, along, angle }, seconds, pressure) {
    this.touches.push(x, y, across, along, angle, seconds, pressure);
  }

  endTouches() {
    if (this.touches.length > 0) {
      this.events.push({ kind: "touches", numbers: Float64Array.from(this.touches) });
      this.touches = [];
    }
  }

  keepInk(settings, physics, delivery) {
    this.endTouches();
    this.events.push({ kind: "keep", settings: { ...settings }, physics, delivery });
  }

  /** The ink seldom changes between steps, so they share one description of it. */
  step(seconds, physics, delivery) {
    this.endTouches();

    const text = JSON.stringify([physics, delivery]);

    if (text !== this.inkText) {
      this.ink = { physics, delivery };
      this.inkText = text;
    }

    this.events.push({ kind: "step", seconds, ink: this.ink });
  }

  /** Time with nothing wet on the sheet. */
  wait(seconds, physics, delivery) {
    const last = this.events.at(-1);

    if (last?.kind === "wait" && this.touches.length === 0) {
      last.seconds += seconds;
      return;
    }

    this.step(seconds, physics, delivery);
    this.events.at(-1).kind = "wait";
  }

  take() {
    const { firstPaper, events, complete } = this;

    return { firstPaper, events, complete };
  }

  /** Carries on with a recording from a saved drawing, or with none if it was saved without. */
  resume(recording) {
    this.clear();

    if (recording) {
      Object.assign(this, recording);
    } else {
      this.complete = false;
    }
  }
}

/** Waits until the graphics card has caught up. */
async function catchUp(gl) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);

  gl.flush();

  do {
    await new Promise((resolve) => setTimeout(resolve));
  } while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED);

  gl.deleteSync(fence);
}

function touchAgain(simulation, numbers) {
  for (let start = 0; start < numbers.length; start += TOUCH_NUMBERS) {
    const [x, y, across, along, angle, seconds, pressure] = numbers.subarray(start, start + TOUCH_NUMBERS);

    simulation.addStamp(x, y, { across, along, angle }, seconds, pressure);
  }
}

/** Makes the ink of a recording again on a clean sheet. `onProgress` gets the share that is done. */
export async function replaySheet(simulation, { firstPaper, events }, quality, onProgress) {
  const { gl } = simulation;
  let paper = firstPaper;
  let steps = 0;

  function layPaper() {
    if (paper) {
      simulation.makePaper(paper);
      paper = null;
    }
  }

  layPaper();

  for (const [index, event] of events.entries()) {
    if (event.kind === "paper") {
      // Made only once ink meets it, as a slider leaves a long row of these.
      paper = event.settings;
      continue;
    }

    layPaper();

    if (event.kind === "touches") {
      touchAgain(simulation, event.numbers);
    } else if (event.kind === "keep") {
      simulation.keepInk(event.settings, event.physics, event.delivery);
    } else {
      simulation.advance(event.seconds, countSteps(quality, event.seconds), event.ink.physics, event.ink.delivery);
      steps += 1;
    }

    if (steps >= STEPS_AT_ONCE) {
      steps = 0;
      await catchUp(gl);
      onProgress(index / events.length);
    }
  }

  layPaper();
}
