const SMOOTH = { absorbency: 0.12, feathering: 0.03, wicking: 0.04, pressing: 1, mottle: 0.75, fibres: 0.15 };

export const PAPER_PRESETS = [
  { name: "Cream office", values: {} },
  { name: "Smooth notebook", values: { ...SMOOTH, paperColor: "#faf9f5" } },
  {
    name: "Cheap notepad",
    values: { paperColor: "#eceadf", ruling: "lines", absorbency: 0.85, feathering: 0.4, wicking: 0.06, whiskers: 0.25, fibres: 0.95, pressing: 0, mottle: 1.1, scatter: 0.055 },
  },
  {
    name: "Washi",
    values: {
      paperColor: "#e6dfd1", paperWeight: 45, absorbency: 0.6, feathering: 0.3, wicking: 0.12, whiskers: 0.45, tooth: 0.65, toothSize: 0.14, pressing: 0, mottle: 2.2,
      fibreLength: 3, fibreWidth: 20, fibreAlignment: 0.2, fibres: 1, strands: 0.8, scatter: 0.17,
    },
  },
  { name: "Antique laid", values: { paperColor: "#eee3c9", tooth: 0.55, pressing: 0.2, fibres: 0.5, laid: 0.45 } },
  { name: "Navy", values: { ...SMOOTH, paperColor: "#1d2a44", pressing: 0.6 } },
];

export const PAPER_PRESET_KEYS = [
  "paperColor", "ruling", "absorbency", "feathering", "wicking", "whiskers", "tooth", "toothSize", "paperWeight", "seeThrough", "pressing", "mottle", "fibreLength", "fibreWidth", "fibreAlignment",
  "fibres", "strands", "laid", "gloss", "softness", "scatter",
];
