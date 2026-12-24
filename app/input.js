/**
 * Pencil, fingers and mouse. Once a Pencil has been used, only it draws: a resting palm does nothing to the ink, and fingers move the page.
 * Until then one finger draws, so that the app also works without a Pencil.
 */
const LONG_ENOUGH_TO_MEAN_IT = 600;
/** The two fingers of a pinch never land together. The first only draws once it is clear that no second is coming. */
const WAIT_FOR_SECOND_MS = 110;
const CLEARLY_DRAWING_PX = 16;
/** A second finger this soon after a line began still makes it a pinch, and the line is taken back. */
const STILL_A_PINCH_MS = 450;
/** Fingers often touch again as they leave. */
const AFTER_PINCH_MS = 300;

export function connectInput(canvas, sheet, { fingerDraws, onPencil, onStart, onEnd, onDiscard, wake, ready }) {
  const touches = new Map();
  let drawing = null;
  let from = null;
  /** A finger that has landed but does not draw yet, with where it has been. */
  let waiting = null;
  let startedAt = 0;
  let pinchedAt = -Infinity;

  const middle = () => {
    const all = [...touches.values()];
    const x = all.reduce((sum, one) => sum + one.x, 0) / all.length, y = all.reduce((sum, one) => sum + one.y, 0) / all.length;

    return { x, y, spread: all.length > 1 ? Math.hypot(all[0].x - all[1].x, all[0].y - all[1].y) : 0 };
  };

  const startMoving = () => { from = touches.size ? { ...middle(), view: { ...sheet.view }, at: performance.now(), first: from?.first ?? { ...sheet.view } } : null; };
  const pressureOf = (event) => (event.pointerType === "pen" ? Math.max(0.05, event.pressure) : null);

  function forget() {
    clearTimeout(waiting?.timer);
    waiting = null;
  }

  /** The waiting finger draws after all, from where it first touched. */
  function drawWaiting() {
    if (!waiting) return;

    const { places } = waiting;

    forget();
    if (!ready()) return;
    start(places[0]);
    for (const place of places.slice(1)) sheet.follow(sheet.findPoint(place.clientX, place.clientY), null);
  }

  function start(event) {
    startedAt = performance.now();
    drawing = event.pointerId;
    try { canvas.setPointerCapture(event.pointerId); } catch { /* A quick tap has already gone. */ }
    sheet.begin(sheet.findPoint(event.clientX, event.clientY), pressureOf(event));
    onStart();
    wake();
  }

  function stop() {
    if (drawing === null) return;
    drawing = null;
    sheet.end();
    onEnd();
    wake();
  }

  canvas.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    if (!ready()) return;

    if (event.pointerType === "pen") {
      onPencil();
      // A palm that landed first may have nudged the page.
      if (from && performance.now() - from.at < LONG_ENOUGH_TO_MEAN_IT) sheet.setView(from.first);
      forget();
      touches.clear();
      from = null;
      stop();
      start(event);
    } else if (event.pointerType === "touch") {
      const penIsDown = drawing !== null && !touches.has(drawing);

      if (penIsDown) return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });

      if (touches.size === 1) {
        // A tap that is still waiting to become a dot was the first of two.
        if (waiting) forget();
        if (!fingerDraws()) startMoving();
        else if (performance.now() - pinchedAt > AFTER_PINCH_MS) {
          waiting = { places: [{ pointerId: event.pointerId, pointerType: "touch", clientX: event.clientX, clientY: event.clientY }], timer: setTimeout(drawWaiting, WAIT_FOR_SECOND_MS) };
        }
      } else {
        forget();

        if (drawing !== null) {
          if (performance.now() - startedAt < STILL_A_PINCH_MS) {
            drawing = null;
            onDiscard(sheet.discard());
            onEnd();
          } else {
            stop();
          }
        }

        startMoving();
      }
    } else if (event.button === 0) {
      start(event);
    }
  });

  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerId === drawing) {
      const moves = event.getCoalescedEvents?.() ?? [];

      for (const move of moves.length ? moves : [event]) sheet.follow(sheet.findPoint(move.clientX, move.clientY), pressureOf(move));
      if (touches.has(event.pointerId)) touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      wake();
      return;
    }

    if (waiting?.places[0].pointerId === event.pointerId) {
      const [first] = waiting.places;

      waiting.places.push({ clientX: event.clientX, clientY: event.clientY });
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (Math.hypot(event.clientX - first.clientX, event.clientY - first.clientY) > CLEARLY_DRAWING_PX) drawWaiting();
      return;
    }

    if (!touches.has(event.pointerId) || drawing !== null || !from) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });

    const now = middle();
    const box = canvas.getBoundingClientRect();
    const zoom = Math.min(8, Math.max(1, from.spread && now.spread ? (from.view.zoom * now.spread) / from.spread : from.view.zoom));
    const { page } = sheet;
    // The place under the fingers stays under them.
    const place = (at, size, one) => ({ x: ((at.x - box.left) / box.width - 0.5) * (page.width / size) * one, y: (0.5 - (at.y - box.top) / box.height) * (page.height / size) * one });
    const before = place(from, from.view.zoom, 1), after = place(now, zoom, 1);

    sheet.setView({ zoom, x: from.view.x + before.x - after.x, y: from.view.y + before.y - after.y });
    wake();
  });

  const lift = (event) => {
    if (touches.size > 1) pinchedAt = performance.now();

    const moved = touches.delete(event.pointerId);

    if (event.pointerId === drawing) stop();
    else if (waiting?.places[0].pointerId === event.pointerId) {
      // A tap makes a dot, unless another finger lands in the meantime.
      clearTimeout(waiting.timer);
      if (event.type === "pointercancel") forget();
      else waiting.timer = setTimeout(() => { drawWaiting(); stop(); }, WAIT_FOR_SECOND_MS);
    } else if (moved && from) startMoving();
    if (moved && from) pinchedAt = performance.now();
    if (touches.size === 0) from = null;
  };

  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (!ready() || drawing !== null) return;

    const under = sheet.findPoint(event.clientX, event.clientY);
    const zoom = Math.min(8, Math.max(1, sheet.view.zoom * Math.exp(-event.deltaY / 400)));
    const share = sheet.view.zoom / zoom;

    sheet.setView({ zoom, x: under.x + (sheet.view.x - under.x) * share, y: under.y + (sheet.view.y - under.y) * share });
    wake();
  }, { passive: false });

  // Without these, Safari starts selecting, scrolling, zooming, or handwriting recognition.
  for (const name of ["touchstart", "touchmove", "touchend"]) canvas.addEventListener(name, (event) => event.preventDefault(), { passive: false });
  for (const name of ["gesturestart", "gesturechange", "contextmenu", "selectstart", "dragstart", "dblclick"]) {
    document.addEventListener(name, (event) => { if (!event.target.closest?.("#picture")) event.preventDefault(); }, { passive: false });
  }

  return { get busy() { return drawing !== null; }, stop };
}
