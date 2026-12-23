export function toLinearColor(hex) {
  const channels = [];

  for (const start of [1, 3, 5]) {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    channels.push(value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));
  }

  return channels;
}

/** Film of a normal line, in which ink has about the colour in the picker. */
export const USUAL_DOSE = 0.5;

export function describeInkAbsorbance(settings) {
  const inkAbsorbance = [];

  for (const channel of toLinearColor(settings.inkColor)) {
    // Chosen so a normal line dries to the colour in the picker, with fast strokes lighter and pools darker.
    inkAbsorbance.push((-Math.log(Math.max(channel, 0.004)) / 0.95) * settings.strength);
  }

  return inkAbsorbance;
}

/** How colour changes with thickness. At the usual amount of dye, about what a normal line holds, the ink has the colour in the picker. */
export function describeThickInk(settings) {
  const absorbance = toLinearColor(settings.inkColor).map((channel) => -Math.log(Math.max(channel, 0.004)));
  const lean = [1, 3, 5].map((start) => parseInt(settings.thickColor.slice(start, start + 2), 16) / 255);
  const grey = (lean[0] + lean[1] + lean[2]) / 3;

  return {
    u_usualDye: Math.max(0.02, ((absorbance[0] + absorbance[1] + absorbance[2]) / 3) * 0.53),
    u_deepening: settings.deepening,
    u_thickLean: lean.map((channel) => channel - grey),
  };
}

export const ROUNDING_MM = 0.2;
export const FILM_UNIT_MM = 0.055;

/** Grams per cubic metre, from copy paper of 70.5 g/m² that is 90 microns thick and 80.3 g/m² that is 110. */
const PAPER_DENSITY = 750_000;

/** In mm, for a weight in g/m². */
export function findThickness(paperWeight) {
  return (paperWeight / PAPER_DENSITY) * 1000;
}

/**
 * When a film lets go of the paper, and how fast it then draws back in mm per second. Its edge gets flatter as it thins,
 * and it lets go once the edge is flatter than the receding angle. Viscosity in mPa·s, surface tension in mN/m.
 */
function describeRetreat({ recedingAngle, viscosity, surfaceTension, nibWidth }) {
  const angle = (recedingAngle * Math.PI) / 180;
  const edgeSlope = FILM_UNIT_MM * ROUNDING_MM * Math.tanh(nibWidth / 2 / ROUNDING_MM);

  return {
    holdPressure: angle / edgeSlope,
    // Cox and Voinov's law for a moving edge, with the usual 10 for the log of the sizes involved.
    retreat: ((surfaceTension / viscosity) * 1000 * angle ** 3) / 90,
  };
}

/** Turns the 0 to 1 sliders into rates per second and millimetres for the simulation. */
export function describeInkPhysics(settings) {
  const absorbency = settings.absorbency * settings.soaking;
  const feathering = settings.feathering * settings.spreading;

  return {
    softness: settings.softness,
    // How fast liquid runs to even out the film, in mm² per second. Any faster, and fresh ink runs along the damp lines it crosses,
    // which real pen lines do not show.
    levelling: settings.levelling ?? 0.045,
    rounding: ROUNDING_MM,
    ...describeRetreat(settings),
    // Half a line's width.
    reach: settings.nibWidth / 2,
    stain: settings.stain / ROUNDING_MM ** 2,
    deepFlow: settings.deepFlow ?? 0,
    edgeDrying: settings.edgeDarkening,
    dyeDiffusion: settings.dyeDiffusion,
    filmDrying: 1 / settings.dryingTime,
    absorption: 0.01 + 3.2 * absorbency * absorbency,
    spread: 0.6 * feathering * feathering,
    wicking: settings.wicking,
    fixing: 0.12,
    dyeSplit: settings.dyeSplit,
    dryingSeconds: settings.dryingTime * 2.8 + 1.5,
  };
}
