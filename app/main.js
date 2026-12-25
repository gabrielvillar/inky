import { DETAIL, Sheet } from "./sheet.js";
import { HIGHLIGHTS, INKS, PAPERS, PEN_LIST, RULINGS, describePaper, describePen } from "./pens.js";
import { connectInput } from "./input.js";
import { packBackup, unpackBackup } from "./backup.js";
import * as store from "./store.js";

const $ = (id) => document.getElementById(id);
const PAGE_LONG_MM = 150;
/** While ink only dries, half the frames look the same and cost half as much. */
const DRYING_MS = 32;
const DRAWING_MS = 15;
const PAUSE_BEFORE_STORING_MS = 2500;
/** After this many events a drawing would start to take long to open, so the ink is stored at the next pause even if it is wet. */
const MANY_EVENTS = 5000;

const prefs = (() => {
  const usual = { pen: "fountain", pens: {}, paper: "Cream office", ruling: "none", finger: true, detail: "standard", drying: 1, pencilSeen: false, last: null };

  try { return { ...usual, ...JSON.parse(localStorage.getItem("ink-sketchbook") ?? "{}") }; } catch { return usual; }
})();

function keepPrefs() {
  try { localStorage.setItem("ink-sketchbook", JSON.stringify(prefs)); } catch { /* Storage can be blocked; the app then starts as usual next time. */ }
}

let sheet = null;
let input = null;
let drawing = null;
let isStored = false;
/** Where each saved part of the list of events starts and ends, and whether it has changed since. */
let parts = [];
let busy = true;
let frameAsked = false;
let previous = null;
let wet = false;
let idleTimer = 0;
let barTimer = 0;
let queue = Promise.resolve();
let warned = false;

/* ---------- Messages ---------- */

let noteTimer = 0;

function say(text, { action, onAction, lasts = 4000 } = {}) {
  const note = $("note");

  clearTimeout(noteTimer);
  note.replaceChildren(text);

  if (action) {
    const button = document.createElement("button");

    button.textContent = action;
    button.onclick = onAction;
    note.append(button);
  }

  note.hidden = !text;
  if (lasts && !action) noteTimer = setTimeout(() => { note.hidden = true; }, lasts);
}

/* ---------- The frame loop: it stops when the pen is up and the ink is dry ---------- */

function wake() {
  clearTimeout(idleTimer);
  if (frameAsked || document.hidden) return;
  frameAsked = true;
  requestAnimationFrame(tick);
}

function tick(now) {
  frameAsked = false;
  if (busy || !sheet?.page) { previous = null; return; }

  const elapsed = previous === null ? Infinity : now - previous;
  const drawingNow = sheet.stroke || sheet.ending || sheet.sim.stampCount > 0;

  if (elapsed < (drawingNow || sheet.viewMoved ? DRAWING_MS : DRYING_MS) - 2) { frameAsked = true; requestAnimationFrame(tick); return; }

  previous = now;
  wet = sheet.step(Math.min(elapsed / 1000, 0.05) || 1 / 60);
  if (sheet.needsDrawing) sheet.draw();
  refreshUndo();

  if (wet || sheet.needsDrawing || sheet.stroke) {
    frameAsked = true;
    requestAnimationFrame(tick);
  } else {
    previous = null;
    idleTimer = setTimeout(() => storeInk(), PAUSE_BEFORE_STORING_MS);
  }
}

/* ---------- Saving ---------- */

/** One thing at a time, in order. A failure is reported and does not stop what comes after it. */
function enqueue(act) {
  const answer = queue.then(act);

  queue = answer.catch((error) => {
    console.error(error);
    if (!warned) say("This drawing is not being saved: the browser refused storage. Save it as a picture before you leave.", { action: "OK", onAction: () => { $("note").hidden = true; } });
    warned = true;
  });

  return queue;
}

function describeDrawing() {
  drawing.lastPen = sheet.lastPen;
  drawing.updated = Date.now();
  prefs.last = drawing.id;
  keepPrefs();
}

/** Saves what the pen did since the last time. Quick enough for after every stroke. */
function saveStrokes() {
  if (!sheet || busy) return queue;

  const { events, epoch } = sheet;
  const end = parts.at(-1)?.to ?? 0;

  if (events.length > end) parts.push({ from: end, to: events.length, changed: true });

  const changed = parts.map((part, index) => ({ ...part, index })).filter((part) => part.changed);

  if (!changed.length || (!isStored && !sheet.lastPen)) return queue;
  for (const part of parts) part.changed = false;

  const ready = changed.map(({ from, to, index }) => ({ epoch, part: index, events: events.slice(from, to) }));
  const target = drawing;

  describeDrawing();
  isStored = true;

  return enqueue(() => store.saveStrokes(target, ready));
}

/** Stores the ink itself, with a fresh picture for the gallery. */
async function storeInk({ now = false } = {}) {
  if (!sheet || busy || (!now && input?.busy) || !sheet.lastPen || !isStored) return;
  if (sheet.events.every((event) => event.kind === "wait") && drawing.picture && !sheet.stale) return;

  sheet.settle();

  const ink = sheet.takeInk();

  // What the pen did is still saved, so nothing is lost.
  if (!ink) return;

  const { epoch } = sheet;
  const target = drawing;
  const picture = sheet.picture(900);

  sheet.stale = false;
  parts = [];
  target.picture = await new Promise((resolve) => picture.toBlob((blob) => (blob ? blob.arrayBuffer().then(resolve) : resolve(null)), "image/jpeg", 0.86));
  if (target === drawing) describeDrawing();

  return enqueue(() => store.saveInk(target, ink, epoch));
}

/* ---------- Drawings ---------- */

function measurePage() {
  const { clientWidth, clientHeight } = $("desk");
  const aspect = clientWidth / clientHeight;

  return aspect >= 1 ? { width: PAGE_LONG_MM, height: PAGE_LONG_MM / Math.min(aspect, 2.2) } : { width: PAGE_LONG_MM * Math.max(aspect, 1 / 2.2), height: PAGE_LONG_MM };
}

/** The sheet keeps its shape when the iPad is turned, and is then shown whole. */
function fitCanvas() {
  if (!sheet?.page) return;

  const { width, height } = sheet.page;
  const scale = Math.min($("desk").clientWidth / width, $("desk").clientHeight / height);

  $("sheet").style.width = `${width * scale}px`;
  $("sheet").style.height = `${height * scale}px`;
  sheet.fitPixels();
  wake();
}

function showPaper() {
  document.documentElement.style.setProperty("--paper", sheet.paper.paperColor);
}

async function newDrawing() {
  busy = true;
  drawing = { id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, created: Date.now(), updated: Date.now(), page: measurePage(), paperName: prefs.paper, ruling: prefs.ruling, lastPen: null, picture: null };
  isStored = false;
  parts = [];
  await sheet.lay({ page: drawing.page, paper: describePaper(prefs.paper, prefs.ruling) });
  shown();
}

async function openDrawing(id) {
  busy = true;

  const kept = await store.openDrawing(id);

  if (!kept) return newDrawing();

  const events = [];
  const newest = kept.parts.at(-1)?.epoch ?? 0;

  drawing = kept.drawing;
  isStored = true;
  parts = [];

  for (const part of kept.parts) {
    if (part.epoch === newest) parts.push({ from: events.length, to: events.length + part.events.length, changed: false });
    for (const event of part.events) events.push(event);
  }

  const mixed = kept.parts.some((part) => part.epoch !== newest);
  const slow = setTimeout(() => say("Opening your drawing…", { lasts: 0 }), 400);

  try {
    await sheet.lay({
      page: drawing.page, paper: describePaper(drawing.paperName, drawing.ruling), lastPen: drawing.lastPen, ink: kept.ink, events, epoch: Math.max(newest, kept.epoch ?? 0),
    }, (share) => { if (!$("note").hidden) say(`Opening your drawing… ${Math.round(share * 100)}%`, { lasts: 0 }); });
  } finally {
    clearTimeout(slow);
    $("note").hidden = true;
  }

  sheet.stale = mixed;
  shown();
  if (mixed) await storeInk({ now: true });
}

function shown() {
  document.body.classList.remove("loading");
  busy = false;
  previous = null;
  if (isStored) { prefs.last = drawing.id; keepPrefs(); }
  showPaper();
  fitCanvas();
  refreshPaper();
  refreshUndo();
  wake();
}

/* ---------- Tools ---------- */

const chosen = (id = prefs.pen) => {
  const pen = PEN_LIST.find((one) => one.id === id) ?? PEN_LIST[0];

  return { pen, width: prefs.pens[id]?.width ?? pen.width, colour: prefs.pens[id]?.colour ?? pen.colour };
};

function usePen() {
  const { pen, width, colour } = chosen();

  sheet.setPen(describePen(pen.id, { width, colour }));
  keepPrefs();
  refreshPens();
  wake();
}

function refreshPens() {
  const { pen, width, colour } = chosen();

  const draw = ({ id, name, brush }) => {
    const one = chosen(id);

    if (brush) {
      const half = 3 + 8 * Math.min(1, one.width / 14);
      const dashes = id === "drybrush" ? 'stroke="var(--paper)" stroke-width="1.6" stroke-dasharray="26 5 38 7"' : "";
      const lines = dashes ? [-0.5, 0, 0.5].map((at) => `<path d="M16 ${17 + at * half}C40 ${6 + at * half} 60 ${26 + at * half} 92 ${14 + at * half}" ${dashes}/>`).join("") : "";
      const end = id === "flat" || id === "drybrush" ? half : 0.6;

      return `<button data-pen="${id}" aria-pressed="${id === pen.id}"><svg viewBox="0 0 100 30"><path d="M10 ${17 - end}C36 ${7 - half} 60 ${25 - half} 90 ${14 - end}L90 ${14 + end}C62 ${25 + half} 36 ${7 + half} 10 ${17 + end}Z" fill="${one.colour}" opacity="${id === "watercolour" ? 0.6 : 1}"/>${lines}</svg>${name}</button>`;
    }

    const thick = Math.min(18, id === "smudge" ? 14 : one.width * 5);

    return `<button data-pen="${id}" aria-pressed="${id === pen.id}"><svg viewBox="0 0 100 30"><path d="M12 19C28 2 38 28 52 15S76 8 88 15" stroke="${id === "smudge" ? "#9a978f" : one.colour}" stroke-width="${thick}" opacity="${id === "smudge" ? 0.35 : 1}"/></svg>${name}</button>`;
  };

  $("pens").innerHTML = PEN_LIST.filter((one) => !one.brush).map(draw).join("");
  $("brushes").innerHTML = PEN_LIST.filter((one) => one.brush).map(draw).join("");
  refreshDrying();
  $("width").value = (width - pen.range[0]) / (pen.range[1] - pen.range[0]);
  $("width-now").textContent = `${width.toFixed(width < 2 ? 2 : 1)} mm`;
  $("inkrow").hidden = pen.id === "smudge";
  $("inks").innerHTML = (pen.id === "highlighter" ? HIGHLIGHTS : INKS).map((ink) => `<button data-ink="${ink}" aria-pressed="${ink === colour}" aria-label="Ink ${ink}"><i style="background:${ink}"></i></button>`).join("")
    + `<label aria-label="Any colour"><i></i><input id="anycolour" type="color" value="${colour}"></label>`;
  $("anycolour").onchange = (event) => choose({ colour: event.target.value });
  document.documentElement.style.setProperty("--pen", pen.id === "smudge" ? "#a5a29a" : colour);
}

/** The slider runs from a tenth of the usual time, through usual in the middle of its marks, to four times. */
const QUICKEST = 0.1, SLOWEST = 4;

function refreshDrying() {
  const seconds = chosen().pen.values.dryingTime * prefs.drying * 2.8 + 1.5;

  $("drying").value = Math.log(prefs.drying / QUICKEST) / Math.log(SLOWEST / QUICKEST);
  $("drying-now").textContent = seconds < 100 ? `${Math.round(seconds)} s` : `${(seconds / 60).toFixed(1)} min`;
}

function choose(change) {
  prefs.pens[prefs.pen] = { ...prefs.pens[prefs.pen], ...change };
  usePen();
}

function refreshPaper() {
  $("papers").innerHTML = PAPERS.map(({ name, color }) => `<button data-paper="${name}" aria-pressed="${name === drawing.paperName}"><i style="background:${color}"></i>${name}</button>`).join("");
  $("rulings").innerHTML = RULINGS.map(([id, name]) => `<button data-ruling="${id}" aria-pressed="${id === drawing.ruling}">${name}</button>`).join("");
}

function usePaper(change) {
  Object.assign(drawing, change);
  prefs.paper = drawing.paperName;
  prefs.ruling = drawing.ruling;
  keepPrefs();
  sheet.settle();
  sheet.changePaper(describePaper(drawing.paperName, drawing.ruling));
  showPaper();
  refreshPaper();
  saveStrokes();
  wake();
}

function refreshUndo() {
  $("b-undo").disabled = !sheet.undoing.canUndo;
  $("b-redo").disabled = !sheet.undoing.canRedo;
}

function step(back) {
  if (busy || input.busy) return;

  noteChange(back ? sheet.undo() : sheet.redo());
}

/** Saves the drawing again after a stroke was taken out of it or put back. */
function noteChange(range) {
  if (!range) return;

  if (range.stale) sheet.stale = true;
  else for (const part of parts) if (part.from < range.to && part.to > range.from) part.changed = true;

  refreshUndo();
  wake();
  if (range.stale) { clearTimeout(noteChange.timer); noteChange.timer = setTimeout(() => storeInk(), 700); } else saveStrokes();
}

function refreshMore() {
  $("finger").checked = prefs.finger;
  for (const button of $("details").children) button.setAttribute("aria-pressed", String(button.dataset.detail === prefs.detail));
}

/* ---------- Panels ---------- */

const PANELS = { "b-pen": "p-pen", "b-paper": "p-paper", "b-more": "p-more" };

function showPanel(id) {
  for (const [button, panel] of Object.entries(PANELS)) {
    const open = button === id && $(panel).hidden;

    $(panel).hidden = !open;
    $(button).setAttribute("aria-expanded", String(open));
  }
}

/** "Today, 21:36", then "Yesterday, 21:36", then the date. */
function describeTime(when) {
  const date = new Date(when), midnight = new Date().setHours(0, 0, 0, 0);
  const days = Math.round((midnight - new Date(when).setHours(0, 0, 0, 0)) / 864e5);
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;

  return date.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
}

const BIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.3 10.5v5.5M13.7 10.5v5.5"/></svg>';

async function showGallery() {
  showPanel(null);
  saveStrokes();
  await storeInk({ now: true });
  await queue;

  let drawings = [];

  try { drawings = await store.listDrawings(); } catch (error) { console.error(error); }

  $("cards").replaceChildren(...drawings.map((one) => {
    const card = document.createElement("li"), open = document.createElement("button"), foot = document.createElement("div"), when = document.createElement("span"), del = document.createElement("button");

    open.className = `open${one.id === drawing.id ? " now" : ""}`;
    card.style.setProperty("--shape", one.page.width / one.page.height);
    open.style.aspectRatio = `${one.page.width} / ${one.page.height}`;
    when.textContent = describeTime(one.updated);
    open.setAttribute("aria-label", `Open drawing from ${when.textContent}`);

    if (one.picture) {
      const picture = document.createElement("img");

      picture.src = URL.createObjectURL(new Blob([one.picture], { type: "image/jpeg" }));
      picture.onload = () => URL.revokeObjectURL(picture.src);
      picture.alt = "";
      open.append(picture);
    }

    open.onclick = async () => {
      $("gallery").hidden = true;
      if (one.id !== drawing.id) await openDrawing(one.id).catch(failed);
      wake();
    };
    del.className = "del";
    del.innerHTML = BIN;
    del.setAttribute("aria-label", `Delete drawing from ${when.textContent}`);
    del.onclick = async () => {
      if (!del.dataset.sure) {
        del.dataset.sure = "yes";
        del.textContent = "Delete for good";
        del.setAttribute("aria-label", "Delete for good");
        setTimeout(() => { delete del.dataset.sure; del.innerHTML = BIN; del.setAttribute("aria-label", `Delete drawing from ${when.textContent}`); }, 3500);
        return;
      }

      await enqueue(() => store.deleteDrawing(one.id));
      card.remove();
      $("empty").hidden = $("cards").childElementCount > 0;
      if (one.id === drawing.id) await newDrawing();
    };
    foot.append(when, del);
    card.append(open, foot);

    return card;
  }));

  $("empty").hidden = drawings.length > 0;
  $("gallery").hidden = false;
}

/* ---------- Backup ---------- */

async function backUp() {
  say("Preparing your backup…", { lasts: 0 });
  await storeInk({ now: true });
  await queue;

  const records = await store.readAll();

  if (!records.drawings.length) { say("There are no drawings to back up yet."); return; }

  const file = new File([await packBackup(records)], `Ink sketchbook backup ${new Date().toLocaleDateString("en-CA")}.inkbook`, { type: "application/octet-stream" });
  const count = records.drawings.length;

  // Safari only opens its share sheet straight after a tap, so this waits for one.
  say(`${count} drawing${count === 1 ? "" : "s"} ready.`, { action: "Save backup", onAction: async () => {
    try { await saveFile(file); say("Check that the backup is in Files before you delete anything.", { lasts: 7000 }); } catch (error) { if (error?.name !== "AbortError") say(`The backup could not be saved: ${error.message}`); }
  } });
}

async function bringBack(file) {
  say("Restoring…", { lasts: 0 });
  await storeInk({ now: true });
  await queue;

  const added = await store.addAll(await unpackBackup(file));

  if (added.has(drawing.id)) await openDrawing(drawing.id);
  await showGallery();
  say(added.size ? `${added.size} drawing${added.size === 1 ? "" : "s"} restored.` : "Everything in that backup is already here.");
}

/* ---------- Pictures ---------- */

let picture = null;

async function showExport() {
  if (busy) return;
  showPanel(null);
  sheet.settle();

  const blob = await new Promise((resolve) => sheet.picture(3000).toBlob(resolve, "image/png"));

  if (!blob) { say("The picture could not be made. Try again in a moment."); return; }

  picture = new File([blob], `Ink ${new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", ".")}.png`, { type: "image/png" });
  URL.revokeObjectURL($("picture").src);
  $("picture").src = URL.createObjectURL(blob);
  $("export-note").textContent = matchMedia("(pointer: coarse)").matches ? "You can also touch and hold the picture to add it to Photos." : "";
  $("export").hidden = false;
}

async function saveFile(file) {
  const downloads = window.claude ? await window.claude.use("downloads") : null;

  if (downloads) await downloads.save({ filename: file.name, data: file });
  else if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
  else {
    const link = document.createElement("a");

    link.href = URL.createObjectURL(file);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
}

async function savePicture() {
  try {
    await saveFile(picture);
  } catch (error) {
    if (error?.name !== "AbortError") $("export-note").textContent = "That did not work here. Touch and hold the picture to save it instead.";
  }
}

/* ---------- Start ---------- */

function failed(error) {
  console.error(error);
  busy = false;
  say(`Something went wrong: ${error.message}`, { action: "Reload", onAction: () => location.reload() });
}

function connect() {
  input = connectInput($("sheet"), sheet, {
    ready: () => !busy,
    fingerDraws: () => prefs.finger,
    onPencil() {
      if (prefs.pencilSeen) return;
      prefs.pencilSeen = true;
      prefs.finger = false;
      keepPrefs();
      refreshMore();
      say("Pencil found. Fingers now move the page instead of drawing.");
    },
    onDiscard: noteChange,
    onStart() {
      clearTimeout(barTimer);
      showPanel(null);
      document.body.classList.add("drawing");
    },
    onEnd() {
      clearTimeout(barTimer);
      barTimer = setTimeout(() => document.body.classList.remove("drawing"), 900);
      // The stroke's last touches reach the ink in the next frame.
      setTimeout(() => {
        if (input.busy) return;
        saveStrokes();
        if (sheet.events.length > MANY_EVENTS) setTimeout(() => { if (!input.busy) storeInk(); }, 1500);
      }, 60);
    },
    wake,
  });

  for (const id of Object.keys(PANELS)) $(id).onclick = () => showPanel(id);
  $("pens").onclick = $("brushes").onclick = (event) => { const id = event.target.closest("[data-pen]")?.dataset.pen; if (id) { prefs.pen = id; usePen(); } };
  $("inks").onclick = (event) => { const ink = event.target.closest("[data-ink]")?.dataset.ink; if (ink) choose({ colour: ink }); };
  $("width").oninput = (event) => { const { range } = chosen().pen; choose({ width: range[0] + (range[1] - range[0]) * Number(event.target.value) }); };
  $("drying").oninput = (event) => {
    prefs.drying = QUICKEST * (SLOWEST / QUICKEST) ** Number(event.target.value);
    if (Math.abs(prefs.drying - 1) < 0.08) prefs.drying = 1;
    sheet.settle();
    sheet.drying = prefs.drying;
    keepPrefs();
    refreshDrying();
    wake();
  };
  $("b-backup").onclick = () => { showPanel(null); backUp().catch(failed); };
  $("restore").onchange = (event) => {
    const [file] = event.target.files;

    event.target.value = "";
    showPanel(null);
    if (file) bringBack(file).catch((error) => { console.error(error); say(`That backup could not be restored: ${error.message}`, { lasts: 8000 }); });
  };
  $("papers").onclick = (event) => { const name = event.target.closest("[data-paper]")?.dataset.paper; if (name) usePaper({ paperName: name }); };
  $("rulings").onclick = (event) => { const id = event.target.closest("[data-ruling]")?.dataset.ruling; if (id) usePaper({ ruling: id }); };
  $("finger").onchange = (event) => { prefs.finger = event.target.checked; keepPrefs(); };
  $("details").onclick = (event) => {
    const { detail } = event.target.dataset;

    if (!detail || detail === prefs.detail) return;
    prefs.detail = detail;
    keepPrefs();
    sheet.changeDetail(detail);
    refreshMore();
    refreshUndo();
    wake();
  };
  $("b-fit").onclick = () => { sheet.setView({ x: 0, y: 0, zoom: 1 }); showPanel(null); wake(); };
  $("b-undo").onclick = () => step(true);
  $("b-redo").onclick = () => step(false);
  $("b-gallery").onclick = () => showGallery().catch(failed);
  $("b-close").onclick = () => { $("gallery").hidden = true; wake(); };
  $("b-new").onclick = async () => { $("gallery").hidden = true; await newDrawing().catch(failed); };
  $("b-export").onclick = () => showExport().catch(failed);
  $("b-save").onclick = savePicture;
  $("b-export-close").onclick = () => { $("export").hidden = true; wake(); };

  addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
    event.preventDefault();
    step(!event.shiftKey);
  });

  let turning = 0;

  addEventListener("resize", () => { clearTimeout(turning); turning = setTimeout(() => {
    // A sheet nobody has drawn on yet is simply cut again to the new shape.
    if (!busy && !isStored && !sheet.lastPen && !sheet.stroke) newDrawing().catch(failed);
    else fitCanvas();
  }, 120); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { input.stop(); sheet.settle(); saveStrokes(); } else { previous = null; wake(); }
  });
  addEventListener("pagehide", () => { input.stop(); sheet.settle(); saveStrokes(); });

  $("sheet").addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    busy = true;

    const last = Number(sessionStorage.getItem("ink-lost") ?? 0);

    sessionStorage.setItem("ink-lost", String(Date.now()));
    // Every finished stroke is already saved, so starting again loses nothing. Twice in a row needs a person.
    if (Date.now() - last > 60000) queue.then(() => location.reload());
    else say("The iPad ran short of graphics memory. Your drawing is saved.", { action: "Reopen", onAction: () => location.reload() });
  });
}

async function start() {
  sheet = new Sheet($("sheet"));
  if (!DETAIL[prefs.detail]) prefs.detail = "standard";
  sheet.setDetail(prefs.detail);
  sheet.drying = prefs.drying;
  connect();
  usePen();
  refreshMore();
  navigator.storage?.persist?.().catch(() => {});

  if (prefs.last) await openDrawing(prefs.last).catch((error) => { console.error(error); return newDrawing(); });
  else await newDrawing();
}

start().catch(failed);

// For checking the app by hand or by script.
window.sketchbook = { get sheet() { return sheet; }, get parts() { return parts; }, get awake() { return frameAsked; }, storeInk, saved: () => queue };

// Hosted by itself, the app also works with no connection.
if (window.top === window && !window.claude && navigator.serviceWorker && document.querySelector('link[rel="manifest"]')) navigator.serviceWorker.register("sw.js").catch(() => {});
