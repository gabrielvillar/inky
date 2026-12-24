/**
 * Drawings in this browser's database. Every stroke is saved as soon as it is finished, as a short list of what the pen did.
 * Now and then the ink itself is stored and that list starts afresh, so a drawing never takes long to open.
 */
const NAME = "ink-sketchbook";
let opening = null;

const done = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

function database() {
  return opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);

    request.onupgradeneeded = () => {
      const db = request.result;

      db.createObjectStore("drawings", { keyPath: "id" });
      db.createObjectStore("ink", { keyPath: "id" });
      db.createObjectStore("events", { keyPath: ["id", "epoch", "part"] });
    };
    request.onsuccess = () => {
      request.result.onclose = () => { opening = null; };
      resolve(request.result);
    };
    request.onerror = () => { opening = null; reject(request.error); };
  });
}

/** Runs `act` in one transaction, which either happens as a whole or not at all. */
async function transact(mode, act) {
  const db = await database();
  const transaction = db.transaction(["drawings", "ink", "events"], mode);
  const finished = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error ?? new Error("The drawing could not be saved"));
  });
  const answer = act((name) => transaction.objectStore(name));

  answer?.catch?.(() => {});
  await finished;

  return answer;
}

const partsOf = (id, from = 0, to = Infinity) => IDBKeyRange.bound([id, from, 0], [id, to, Infinity]);

async function stream(data, through) {
  return new Response(new Blob([data]).stream().pipeThrough(through)).arrayBuffer();
}

async function eachValues(ink, change) {
  const layers = {};

  for (const [name, textures] of Object.entries(ink.layers)) {
    layers[name] = [];
    for (const { blocks, values } of textures) layers[name].push({ blocks, values: await change(values) });
  }

  return { ...ink, layers };
}

export const listDrawings = async () => (await transact("readonly", (store) => done(store("drawings").getAll()))).sort((a, b) => b.updated - a.updated);

export async function openDrawing(id) {
  const [drawing, stored, parts] = await transact("readonly", (store) => Promise.all([
    done(store("drawings").get(id)), done(store("ink").get(id)), done(store("events").getAll(partsOf(id))),
  ]));

  if (!drawing) return null;

  const ink = stored ? await eachValues(stored.ink, async (values) => new Float32Array(await stream(values, new DecompressionStream("gzip")))) : null;
  const first = stored?.epoch ?? 0;

  return { drawing, ink, epoch: first, parts: parts.filter((part) => part.epoch >= first) };
}

export const saveStrokes = (drawing, parts) => transact("readwrite", (store) => {
  store("drawings").put(drawing);
  for (const part of parts) store("events").put({ id: drawing.id, ...part });
});

export async function saveInk(drawing, ink, epoch) {
  const packed = await eachValues(ink, (values) => stream(values, new CompressionStream("gzip")));

  await transact("readwrite", (store) => {
    store("drawings").put(drawing);
    store("ink").put({ id: drawing.id, epoch, ink: packed });
    if (epoch > 0) store("events").delete(partsOf(drawing.id, 0, epoch - 1));
  });
}

export const deleteDrawing = (id) => transact("readwrite", (store) => {
  store("drawings").delete(id);
  store("ink").delete(id);
  store("events").delete(partsOf(id));
});

/** Everything as it is stored, for a backup. */
export async function readAll() {
  const [drawings, ink, events] = await transact("readonly", (store) => Promise.all(["drawings", "ink", "events"].map((name) => done(store(name).getAll()))));

  return { drawings, ink, events };
}

/** Adds the drawings of a backup. One that is already here stays, unless the backup's is newer. Returns the ids that were added. */
export async function addAll({ drawings, ink, events }) {
  const here = new Map((await listDrawings()).map((one) => [one.id, one.updated]));
  const wanted = new Set(drawings.filter((one) => !(here.get(one.id) >= one.updated)).map((one) => one.id));

  await transact("readwrite", (store) => {
    for (const id of wanted) { store("ink").delete(id); store("events").delete(partsOf(id)); }
    for (const [name, records] of Object.entries({ drawings, ink, events })) for (const record of records) if (wanted.has(record.id)) store(name).put(record);
  });

  return wanted;
}
