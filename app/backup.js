/** One file with every drawing in it. Lists of numbers are kept as they are, behind a description of the rest. */
const MARK = "INKBOOK1";
const KINDS = { Float64Array, Float32Array, Uint32Array, Int32Array, Uint16Array, Int16Array, Uint8Array };

const through = async (data, stream) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());

export async function packBackup(records) {
  const pieces = [];
  let at = 0;

  function describe(value) {
    if (typeof value === "number" && !Number.isFinite(value)) return { $number: String(value) };
    if (value === null || typeof value !== "object") return value;

    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const place = { $bytes: at, size: bytes.length, kind: value instanceof ArrayBuffer ? "ArrayBuffer" : value.constructor.name };

      if (place.kind !== "ArrayBuffer" && !KINDS[place.kind]) throw new Error(`Cannot back up a ${place.kind}`);
      pieces.push(bytes);
      at += bytes.length;

      return place;
    }

    if (Array.isArray(value)) return value.map(describe);

    return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, describe(one)]));
  }

  const text = new TextEncoder().encode(JSON.stringify(describe(records)));
  const size = new Uint8Array(new Uint32Array([text.length]).buffer);

  return new Blob([MARK, await through(new Blob([size, text, ...pieces]), new CompressionStream("gzip"))], { type: "application/octet-stream" });
}

export async function unpackBackup(file) {
  if (await file.slice(0, MARK.length).text() !== MARK) throw new Error("That file is not a sketchbook backup.");

  const all = await through(file.slice(MARK.length), new DecompressionStream("gzip"));
  const length = new Uint32Array(all.slice(0, 4).buffer)[0];
  const start = 4 + length;

  function restore(value) {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(restore);
    if ("$number" in value) return Number(value.$number);

    if ("$bytes" in value) {
      const { buffer } = all.slice(start + value.$bytes, start + value.$bytes + value.size);

      return value.kind === "ArrayBuffer" ? buffer : new KINDS[value.kind](buffer);
    }

    return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, restore(one)]));
  }

  return restore(JSON.parse(new TextDecoder().decode(all.subarray(4, start))));
}
