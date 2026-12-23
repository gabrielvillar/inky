/** Small seeded generator (mulberry32), so a seed always gives the same handwriting. */
export function createRandom(seed) {
  let state = seed >>> 0;

  function next() {
    state = (state + 0x6d2b79f5) >>> 0;

    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  }

  function between(low, high) {
    return low + (high - low) * next();
  }

  /** Bell-shaped, mean 0, standard deviation about 1, never beyond about 3.5. */
  function normal() {
    let total = 0;

    for (let draw = 0; draw < 12; draw += 1) {
      total += next();
    }

    return Math.max(-3.5, Math.min(3.5, total - 6));
  }

  return { next, between, normal };
}

export function hashText(text) {
  let hash = 2166136261;

  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }

  return hash >>> 0;
}

/** Smooth 1D noise in about [-1, 1], one random value per unit of x. */
export function createSmoothNoise(seed) {
  const random = createRandom(seed);
  const values = new Float32Array(256);

  for (let index = 0; index < values.length; index += 1) {
    values[index] = random.next() * 2 - 1;
  }

  return function sampleNoise(x) {
    const cell = Math.floor(x);
    const fraction = x - cell;
    const eased = fraction * fraction * (3 - 2 * fraction);
    const left = values[((cell % 256) + 256) % 256];
    const right = values[(((cell + 1) % 256) + 256) % 256];

    return left + (right - left) * eased;
  };
}
