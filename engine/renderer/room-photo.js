const HEADER_SIZE = /-Y (\d+) \+X (\d+)\n/;
const CHANNELS = 4;

function readHeader(bytes) {
  const header = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  const size = HEADER_SIZE.exec(header);

  if (!header.startsWith("#?") || !size) {
    throw new Error("The room photo is not a Radiance .hdr file");
  }

  return { height: Number(size[1]), width: Number(size[2]), start: size.index + size[0].length };
}

/**
 * Reads a Radiance .hdr panorama into linear RGBA floats, top row first.
 * Each row stores its red, green, blue and shared exponent one after another, run-length packed.
 */
export function decodeRoomPhoto(bytes) {
  const { width, height, start } = readHeader(bytes);
  const pixels = new Float32Array(width * height * 4);
  const row = new Uint8Array(width * CHANNELS);
  let position = start;

  for (let y = 0; y < height; y += 1) {
    const packed = bytes[position] === 2 && bytes[position + 1] === 2;

    if (!packed || bytes[position + 2] * 256 + bytes[position + 3] !== width) {
      throw new Error("The room photo is cut short or packed in an unsupported way");
    }

    position += 4;

    let filled = 0;

    while (filled < row.length) {
      const count = bytes[position];
      const repeats = count > 128;
      const length = repeats ? count - 128 : count;

      if (!length || filled + length > row.length || position + 1 >= bytes.length) {
        throw new Error("The room photo is damaged");
      }

      if (repeats) {
        row.fill(bytes[position + 1], filled, filled + length);
        position += 2;
      } else {
        row.set(bytes.subarray(position + 1, position + 1 + length), filled);
        position += 1 + length;
      }

      filled += length;
    }

    for (let x = 0; x < width; x += 1) {
      const scale = 2 ** (row[x + width * 3] - 136);
      const target = (y * width + x) * 4;

      pixels[target] = row[x] * scale;
      pixels[target + 1] = row[x + width] * scale;
      pixels[target + 2] = row[x + width * 2] * scale;
      pixels[target + 3] = 1;
    }
  }

  return { width, height, pixels };
}

/**
 * Finds the window in a panorama, so its light can follow the light controls while the rest of the room
 * follows the room light. Alpha becomes each pixel's share of window.
 */
export function separateWindow({ width, height, pixels }, { left, right, top, bottom, dimmest }) {
  const windowLight = [0, 0, 0];
  const roomLight = [0, 0, 0];
  const towardsWindow = [0, 0, 0];

  for (let y = 0; y < height; y += 1) {
    const elevation = (0.5 - (y + 0.5) / height) * Math.PI;
    const solidAngle = ((2 * Math.PI * Math.PI) / (width * height)) * Math.cos(elevation);
    const beside = y >= top * height && y < bottom * height;

    for (let x = 0; x < width; x += 1) {
      const start = (y * width + x) * 4;
      const brightness = 0.2126 * pixels[start] + 0.7152 * pixels[start + 1] + 0.0722 * pixels[start + 2];
      const within = beside && x >= left * width && x < right * width;
      const share = within ? Math.min(1, Math.max(0, brightness / dimmest - 1)) : 0;

      pixels[start + 3] = share;

      for (let channel = 0; channel < 3; channel += 1) {
        const light = pixels[start + channel] * solidAngle;

        windowLight[channel] += light * share;
        roomLight[channel] += (light * (1 - share) * Math.max(0, Math.sin(elevation))) / Math.PI;
      }

      if (share > 0) {
        // Seen from inside the room, a panorama runs clockwise.
        const azimuth = (-2 * Math.PI * (x + 0.5)) / width;
        const weight = brightness * solidAngle * share;

        towardsWindow[0] += Math.cos(elevation) * Math.cos(azimuth) * weight;
        towardsWindow[1] += Math.cos(elevation) * Math.sin(azimuth) * weight;
        towardsWindow[2] += Math.sin(elevation) * weight;
      }
    }
  }

  const length = Math.hypot(...towardsWindow);

  return { windowLight, roomLight, windowDirection: towardsWindow.map((value) => value / length) };
}

const photos = new Map();

/** Decoded once, however many canvases reflect it. */
export function loadRoomPhoto({ url, window }) {
  const address = String(url);

  if (!photos.has(address)) {
    photos.set(address, readRoomPhoto({ url, window }));
  }

  return photos.get(address);
}

async function readRoomPhoto({ url, window }) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`The room photo could not be loaded (${response.status})`);
  }

  const photo = decodeRoomPhoto(new Uint8Array(await response.arrayBuffer()));

  return { ...photo, ...separateWindow(photo, window) };
}
