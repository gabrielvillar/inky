/**
 * Pencil, fingers and mouse. Once a Pencil has been used, only it draws: a resting palm does nothing to the ink, and fingers move the page.
 * Until then one finger draws, so that the app also works without a Pencil.
 */
const LONG_ENOUGH_TO_MEAN_IT = 600;

export function connectInput(canvas, sheet, { fingerDraws, onPencil, onStart, onEnd, wake, ready }) {
  const touches = new Map();
  let drawing = null;
  let from = null;

  const middle = () => {
    const all = [...touches.values()];
    const x = all.reduce((sum, one) => sum + one.x, 0) / all.length, y = all.reduce((sum, one) => sum + one.y, 0) / all.length;

    return { x, y, spread: all.length > 1 ? Math.hypot(all[0].x - all[1].x, all[0].y - all[1].y) : 0 };
  };

  const startMoving = () => { from = touches.size ? { ...middle(), view: { ...sheet.view }, at: performance.now(), first: from?.first ?? { ...sheet.view } } : null; };
  const pressureOf = (event) => (event.pointerType === "pen" ? Math.max(0.05, event.pressure) : null);

  function start(event) {
    drawing = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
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
      touches.clear();
      from = null;
      stop();
      start(event);
    } else if (event.pointerType === "touch") {
      const penIsDown = drawing !== null && !touches.has(drawing);

      if (penIsDown) return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });

      if (fingerDraws() && touches.size === 1) {
        start(event);
      } else {
        if (drawing !== null) stop();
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
    const moved = touches.delete(event.pointerId);

    if (event.pointerId === drawing) stop();
    else if (moved) startMoving();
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
