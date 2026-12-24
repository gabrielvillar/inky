/** Keeps a copy of the app, so that it opens with no connection. With one, the newest files are used. */
const CACHE = "ink-sketchbook-2";
const FILES = [
  "./",
  "app/backup.js",
  "app/brushes.js",
  "app/input.js",
  "app/main.js",
  "app/pens.js",
  "app/sheet.js",
  "app/store.js",
  "app/style.css",
  "app/undo.js",
  "engine/LICENSE.txt",
  "engine/hand/pointer-conditioning.js",
  "engine/hand/pointer-resampling.js",
  "engine/hand/pressing.js",
  "engine/hand/springy-pen.js",
  "engine/presets/default-parameters.js",
  "engine/presets/paper-presets.js",
  "engine/presets/pen-presets.js",
  "engine/random.js",
  "engine/renderer/reflected-room.js",
  "engine/renderer/room-photo.js",
  "engine/renderer/scene-description.js",
  "engine/renderer/scene-renderer.js",
  "engine/simulation/ball-pens.js",
  "engine/simulation/bent-sheet.js",
  "engine/simulation/embossing-tool.js",
  "engine/simulation/felt-tip.js",
  "engine/simulation/fountain-pen.js",
  "engine/simulation/gl.js",
  "engine/simulation/highlighter.js",
  "engine/simulation/ink-drying.js",
  "engine/simulation/ink-finish.js",
  "engine/simulation/ink-mixing.js",
  "engine/simulation/ink-properties.js",
  "engine/simulation/ink-simulation.js",
  "engine/simulation/ink-snapshot.js",
  "engine/simulation/inked-tiles.js",
  "engine/simulation/kept-layer.js",
  "engine/simulation/paper-fibres.js",
  "engine/simulation/paper-strands.js",
  "engine/simulation/paper-surface.js",
  "engine/simulation/pen-contact.js",
  "engine/simulation/pens.js",
  "engine/simulation/sheet-layer.js",
  "engine/simulation/sheet-recording.js",
  "engine/simulation/smudge.js",
  "engine/simulation/wet-tiles.js",
  "icon-180.png",
  "icon-512.png",
  "index.html",
  "manifest.webmanifest"
];

self.addEventListener("install", (event) => { event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" }))))); self.skipWaiting(); });
self.addEventListener("activate", (event) => event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(fetch(event.request, { cache: "no-cache" }).then((answer) => {
    if (answer.ok) { const copy = answer.clone(); caches.open(CACHE).then((cache) => cache.put(event.request, copy)); }
    return answer;
  }).catch(() => caches.match(event.request, { ignoreSearch: true })));
});
