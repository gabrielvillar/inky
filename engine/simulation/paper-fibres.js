/** Random patterns shared by the paper, the ink and the close-up view, so that all three see the same fibres. */
export const NOISE = `float hash12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

vec2 hash22(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy);
}

float valueNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(cell), hash12(cell + vec2(1.0, 0.0)), f.x),
    mix(hash12(cell + vec2(0.0, 1.0)), hash12(cell + vec2(1.0, 1.0)), f.x),
    f.y
  );
}`;

/** The wire mould leaves close laid lines and, every 25 mm, a chain line across them. Takes mm, from the sheet's lower left corner. */
export const LAID_LINES = `float laidLines(vec2 p) {
  float laid = pow(0.5 + 0.5 * sin(p.y * 6.2832 / 1.1), 2.0);
  float chain = abs(mod(p.x + 8.0, 25.0) - 12.5);
  return max(laid, exp(-chain * chain / 0.12));
}`;
