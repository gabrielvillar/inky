import { describeShine } from "../simulation/ink-finish.js";
import { findThickness, toLinearColor } from "../simulation/ink-properties.js";
import { LAID_RELIEF_MM } from "../simulation/ink-simulation.js";
import { LAYERS_OF_FIBRES } from "../simulation/paper-surface.js";
import { ROOMS } from "./reflected-room.js";

const RULINGS = ["none", "lines", "dots", "grid"];
/** How much the density of the pulp varies between patches up to 2 mm wide, as a share of its variation from fibre to fibre. */
const PATCH_SPREAD = 0.08;
/** Ballpoint grooves measured 31 to 39 microns deep in office paper, about a third of its thickness. */
const DEEPEST_DENT_SHARE = 0.35;
/** Square metres per gram, a typical figure for white paper and not from a measurement we hold. */
const PAPER_SCATTERING = 0.05;
/** Tracing paper has hardly any air between its fibres to scatter light. The share that this takes away at most is a guess. */
const CLEAREST = 0.85;
/** Grams per square metre of one layer of fibres, 25 microns wide and 0.15 mg for each metre. */
const FIBRE_LAYER_WEIGHT = 6;
/** How much thinner laid lines are on the most strongly marked paper. A guess. */
const LAID_THINNING = 0.35;

/**
 * The power that turns how dark ink looks from the front into how dark it looks with light behind it. Light from behind
 * crosses ink on the surface once, not twice, but bounces about in ink that has soaked in. From Kubelka and Munk's
 * layers, with ink 8% to 30% of the way into the sheet. Those depths are a guess.
 */
function darknessFromBehind(absorbency) {
  const depth = 0.08 + 0.22 * absorbency;

  return 0.5 + 2.4 * depth;
}

/** Light, paper and view, as the renderer wants them. progress goes from 0 to 1 as a fresh sheet covers the old one. */
export function describeScene(settings, { view, scatterTaps, progress = 0 }) {
  const azimuth = (settings.lightAzimuth * Math.PI) / 180;
  const elevation = (settings.lightElevation * Math.PI) / 180;
  const warmth = settings.warmth;
  // Low light spreads thinly over the page; open up the exposure as a camera would.
  const brightness = settings.brightness * Math.pow(Math.max(Math.sin(elevation), 0.2) / 0.72, -0.65);
  // Pressing as on Rhodia leaves about a third of the small bumps.
  const roughness = settings.tooth * (1 - 0.65 * settings.pressing);

  // The more layers of fibres in each half of the sheet, the more their gaps even out.
  const pileVariation = Math.sqrt((LAYERS_OF_FIBRES * FIBRE_LAYER_WEIGHT) / (settings.paperWeight / 2));

  return {
    view,
    uniforms: {
      u_fade: progress * progress * (3 - 2 * progress),
      u_laidRelief: settings.laid * settings.tooth * LAID_RELIEF_MM,
      u_bumpiness: roughness * 0.028,
      u_mottle: settings.mottle / 100 / (PATCH_SPREAD * pileVariation),
      u_deepestDent: findThickness(settings.paperWeight) * DEEPEST_DENT_SHARE,
      u_sheetScattering: PAPER_SCATTERING * settings.paperWeight * (1 - CLEAREST * settings.seeThrough),
      u_pileVariation: pileVariation,
      u_hasStrands: Number(settings.strands > 0 && settings.surface !== "web"),
      u_laidThinning: settings.laid * LAID_THINNING,
      u_inkFromBehind: darknessFromBehind(settings.absorbency),
      u_edgeRoughness: 0.06 + roughness * 0.25 + settings.feathering * 0.5,
      u_wicking: settings.wicking * 4,
      u_whiskers: settings.whiskers,
      u_feathering: settings.feathering,
      ...describeShine(settings),
      u_paperColor: toLinearColor(settings.paperColor),
      u_scatterLength: settings.scatter,
      u_gloss: settings.gloss,
      u_scatterTaps: scatterTaps,
      u_ruling: RULINGS.indexOf(settings.ruling),
      u_lightDirection: [
        Math.cos(elevation) * Math.cos(azimuth),
        Math.cos(elevation) * Math.sin(azimuth),
        Math.sin(elevation),
      ],
      u_lightColor: [brightness, brightness * (1 - warmth * 0.1), brightness * (1 - warmth * 0.28)],
      u_lightSize: settings.lightSize,
      u_room: ROOMS.indexOf(settings.room),
      u_fill: settings.fill,
      u_backlight: settings.backlight,
    },
  };
}
