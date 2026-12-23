import { SPRINGING_DIP } from "../simulation/bent-sheet.js";
import { createProgram, createTarget, createTexture, deleteTarget, setUniforms } from "../simulation/gl.js";
import { FLUORESCENCE } from "../simulation/ink-mixing.js";
import { LAID_LINES, NOISE } from "../simulation/paper-fibres.js";
import { FIBRE_UPTAKE, SURFACE_TILE_MM } from "../simulation/paper-surface.js";
import { NEAR_WET_TILE } from "../simulation/wet-tiles.js";
import { SHARPEST_ROUGHNESS, ReflectedRoom } from "./reflected-room.js";

/** Rows of tiles, in mm from the middle of the sheet. */
const TILES_VERTEX = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
layout(location = 0) in vec4 a_tiles;
uniform vec2 u_viewCentre;
uniform vec2 u_viewSize;
uniform vec2 u_page;
uniform bool u_changedOnly;
${NEAR_WET_TILE}

void main() {
  vec2 point = vec2((gl_VertexID & 1) == 0 ? a_tiles.x : a_tiles.y, (gl_VertexID & 2) == 0 ? a_tiles.z : a_tiles.w);

  if (u_changedOnly && !nearWetTile(a_tiles.xz + 0.5 * u_page, a_tiles.yw + 0.5 * u_page)) {
    point = a_tiles.xz;
  }

  gl_Position = vec4((point - u_viewCentre) / u_viewSize * 2.0, 0.0, 1.0);
}`;

/**
 * Paper without ink nearby gives the same picture with most of the work left out.
 * `normals` gives the way a surface faces in place of its colour: "paper" for what light falls on, "shine" for what reflects it.
 */
function writeSceneFragment(inked, normals = null) {
  return `#version 300 es
precision highp float;
const bool INKED = ${inked};
out vec4 o_color;

uniform vec2 u_viewCentre;
uniform vec2 u_viewSize;
uniform float u_pixelSize;
uniform vec2 u_canvasSize;

uniform sampler2D u_transmission;
uniform sampler2D u_surface;
uniform sampler2D u_extent;
uniform sampler2D u_paper;
uniform vec2 u_page;
uniform float u_fade;
uniform sampler2D u_paperSurface;
uniform float u_laidRelief;
uniform float u_bumpiness;
uniform float u_mottle;
// The usual height of a bump, as a share of u_bumpiness: 3.9 microns on office paper.
const float GRAIN_SPREAD = 0.28;
uniform float u_deepestDent;
uniform sampler2D u_bent;
uniform bool u_isBent;
${SPRINGING_DIP}
uniform sampler2D u_strands;
uniform bool u_hasStrands;
// Average pulp in the sheet, as its power to scatter light, and how much each half of it varies from fibre to fibre.
uniform float u_sheetScattering;
uniform float u_pileVariation;
uniform float u_laidThinning;
uniform float u_inkFromBehind;
uniform float u_edgeRoughness;
uniform float u_wicking;
uniform float u_whiskers;
uniform float u_rim;
uniform float u_feathering;

uniform vec3 u_paperColor;
uniform float u_scatterLength;
uniform float u_gloss;
uniform int u_scatterTaps;
uniform int u_ruling;
uniform vec3 u_sheenColor;
uniform float u_sheen;
uniform sampler2D u_cover;
uniform bool u_hasCover;
uniform float u_shimmer;
uniform bool u_hasKept;
uniform sampler2D u_inkSheenColor;
uniform sampler2D u_inkShine;

uniform vec3 u_lightDirection;
uniform vec3 u_lightColor;
uniform float u_lightSize;
uniform float u_fill;
uniform int u_room;
uniform samplerCube u_reflectedRoom;
uniform float u_backlight;

// 0: ink and paper together. Over a web page: 1 is what the ink lets through, 2 is the light it reflects.
uniform int u_layer;


// Under a water surface, 47% of the light coming back up from the paper is turned down again and crosses
// the dye on a long slanting path. Dried ink has no such surface, only the fibres' own.
const float WET_INTERNAL_REFLECTION = 0.47;
const float DRY_INTERNAL_REFLECTION = 0.25;
const float TRAPPED_PATH = 3.5;

// Ink colours are chosen for how they look dry. This much more dye gives that colour.
const float DRY_COLOR_DYE = 1.33;
const float WATER_REFRACTION = 1.33;
const float WATER_REFLECTANCE = 0.02;
const float LIGHT_DISTANCE_MM = 800.0;
const float BULGE_MM = 0.2;
const float FILM_THICKNESS_MM = 0.055;
const float CONTACT_SLOPE = 1.0;
const float RIPPLE_SLOPE = 0.17;

// The half of the light that travels least leaves the shading of grain sharp; the other half evens it out.
const float EVENED_SHARE = 0.5;
// Light crossing an office sheet comes out 0.08 mm to the side on average, in a simulation of its path.
const float SPREAD_THROUGH_MM = 0.17;
// How much pulp is in the clumps. A guess: well-made paper is only a little less even than fibres dropped at random.
const float CLUMPING = 0.2;
// Share of light that crosses a white office sheet. The lamp behind is as bright as leaves room above that sheet for thin spots.
const float OFFICE_LIGHT_THROUGH = 0.2;
const float BACKLIT_WHITE = 0.72;
// Loose strands: how far they stand out, how much paler they are, and how much less ink they hold than the paper around them. Guesses from photos.
const float STRAND_HEIGHT_MM = 0.012;
const float STRAND_PALENESS = 0.55;
const float STRAND_RESISTS_INK = 0.5;
// Fibres that ink can creep along: how far apart their middles are, how many there are for each square of that size, and their width.
const float WHISKER_SPACING_MM = 0.8;
const int WHISKERS_PER_SQUARE = 5;
const float WHISKER_WIDTH_MM = 0.045;
const float WHISKER_STEPS = 5.0;
const float WHISKER_STRENGTH = 0.9;
const float NEAREST_SHADOW_MM = 0.0465;
const vec3 VIEW = vec3(0.0, 0.0, 1.0);

${NOISE}
${FIBRE_UPTAKE}
${LAID_LINES}

// What a surface reflects of the room apart from the light itself.
vec3 roomLight(vec3 direction) {
  return mix(vec3(0.10, 0.075, 0.06), vec3(0.46, 0.47, 0.50), smoothstep(-0.5, 1.0, direction.z)) * u_fill;
}

vec3 fresnel(vec3 reflectance, float cosine) {
  return reflectance + (1.0 - reflectance) * pow(clamp(1.0 - cosine, 0.0, 1.0), 5.0);
}

// GGX microfacet reflection of the light, in the same units as diffuse (albedo times light). A larger
// light widens the highlight and dims it, so the energy reflected stays the same.
vec3 reflectLight(vec3 normal, vec3 lightDirection, float roughness, vec3 reflectance) {
  vec3 halfway = normalize(VIEW + lightDirection);
  float facingLight = max(dot(normal, lightDirection), 0.0);
  float facingView = max(dot(normal, VIEW), 1e-3);
  float facingHalf = max(dot(normal, halfway), 0.0);
  float spread = roughness * roughness + pow(u_lightSize * 0.3, 2.0);
  float lobe = facingHalf * facingHalf * (spread - 1.0) + 1.0;
  float distribution = spread / (lobe * lobe);
  float visibility = 0.5 / max(mix(2.0 * facingLight * facingView, facingLight + facingView, sqrt(spread)), 1e-3);

  return fresnel(reflectance, dot(VIEW, halfway)) * distribution * visibility * facingLight;
}

// Smooth surfaces mirror the room, window included. On rough ones its shape is lost, and the single light is more
// accurate when it is low.
vec3 surfaceShine(vec3 normal, vec3 lightDirection, vec3 seen, float roughness, vec3 base, vec3 mirrored, vec3 soft, vec3 sun, float shadow) {
  vec3 shine = soft + sun * reflectLight(normal, lightDirection, roughness, base);
  float mirrors = u_room > 0 ? smoothstep(0.45, 0.25, roughness) : 0.0;

  if (mirrors > 0.0) {
    float level = log2(max(roughness / ${SHARPEST_ROUGHNESS}, 1.0));
    shine = mix(shine, textureLod(u_reflectedRoom, seen, level).rgb * mirrored * shadow, mirrors);
  }

  return shine;
}

float rulingLines(vec2 p, float pixelSize) {
  float halfWidth = 0.07;
  float blur = max(pixelSize, 0.04);
  float strength = min(1.0, halfWidth * 2.0 / blur);

  if (u_ruling == 1) {
    float line = abs(mod(p.y + 3.5, 7.0) - 3.5);
    return smoothstep(halfWidth + blur, halfWidth - blur * 0.2, line) * strength * 0.5;
  }

  if (u_ruling == 2) {
    vec2 cell = mod(p + 2.5, 5.0) - 2.5;
    return smoothstep(0.17 + blur, 0.17 - blur * 0.3, length(cell)) * 0.6;
  }

  if (u_ruling == 3) {
    vec2 line = abs(mod(p + 2.5, 5.0) - 2.5);
    float nearest = min(line.x, line.y);
    return smoothstep(halfWidth + blur, halfWidth - blur * 0.2, nearest) * strength * 0.4;
  }

  return 0.0;
}

// Cubic B-spline filtering in four reads. Hides the square ink cells when the camera is close.
vec4 smoothSample(sampler2D image, vec2 uv, int level) {
  vec2 size = vec2(textureSize(image, level));
  float lod = float(level);
  vec2 position = uv * size - 0.5;
  vec2 f = fract(position);
  vec2 cell = floor(position) + 0.5;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 low = w0 + w1;
  vec2 high = w2 + w3;
  vec2 from = (cell - 1.0 + w1 / low) / size;
  vec2 to = (cell + 1.0 + w3 / high) / size;

  return low.y * (low.x * textureLod(image, from, lod) + high.x * textureLod(image, vec2(to.x, from.y), lod)) +
    high.y * (low.x * textureLod(image, vec2(from.x, to.y), lod) + high.x * textureLod(image, to, lod));
}

// Liquid clings to the fibres that stand up through it, which leaves its surface gently dimpled.
float ripples(vec2 p) {
  vec2 bend = vec2(valueNoise(p * 1.9 + 7.0), valueNoise(p * 1.9 + 61.0)) * 2.0;
  float first = valueNoise(vec2(dot(p, vec2(0.88, 0.47)) * 3.5, dot(p, vec2(-0.47, 0.88)) * 7.0) + bend);
  float second = valueNoise(vec2(dot(p, vec2(-0.31, 0.95)) * 4.0, dot(p, vec2(0.95, 0.31)) * 8.0) + bend.yx + 31.0);
  return (first + second) * 0.14;
}

float dampShare(vec2 uv, int level) {
  return smoothSample(u_surface, uv, level).a;
}

// Height in mm, slope both ways and slope squared, averaged over a width in mm.
vec4 paperSurface(vec2 point, float width) {
  vec2 corner = point + 0.5 * u_page;
  float level = log2(max(width * float(textureSize(u_paperSurface, 0).x) / ${SURFACE_TILE_MM}, 1.0));
  vec4 bumps = textureLod(u_paperSurface, corner / ${SURFACE_TILE_MM}, level);

  if (u_laidRelief > 0.0) {
    float step = max(width, 0.04) * 0.5;
    bumps.x += (laidLines(corner) - 0.37) * u_laidRelief;
    bumps.yz += vec2(
      laidLines(corner + vec2(step, 0.0)) - laidLines(corner - vec2(step, 0.0)),
      laidLines(corner + vec2(0.0, step)) - laidLines(corner - vec2(0.0, step))
    ) / (2.0 * step) * u_laidRelief * exp(-width * width * 4.0);
  }

  return bumps;
}

// How much more or less pulp than usual lies here, averaged over a width in mm. Takes mm on the tile of fibres.
float pileExcess(vec2 place, float width) {
  float level = log2(max(width * float(textureSize(u_pile, 0).x) / ${SURFACE_TILE_MM}, 1.0));
  float average = textureLod(u_pile, vec2(0.5), 20.0).r;

  return (smoothSample(u_pile, place / ${SURFACE_TILE_MM}, int(round(level))).r / average - 1.0) * u_pileVariation;
}

// The half of the sheet that faces us, made of the same fibres as its bumps.
float nearPulp(vec2 point, float width) {
  return pileExcess(point + 0.5 * u_page, width);
}

// The half behind it has fibres of its own. Turning them also keeps the repeating tile from showing.
float farPulp(vec2 point, float width) {
  return pileExcess(mat2(0.943, 0.333, -0.333, 0.943) * point + vec2(5.3, 9.1), width);
}

// Share of light that crosses a sheet. How much gets through depends on the pulp, and the colour only tints it, as if each face held
// half the dye: light then crosses as much of it on the way through as light that comes back from the front.
// Kubelka and Munk's layers with dye all through would leave dark paper black, but their theory is known to fail for strongly dyed paper.
vec3 lightThrough(float scattering) {
  return u_paperColor / (1.0 + scattering);
}

// How much loose strands cover this place, and the slope of the ridge they make.
vec3 looseStrands(vec2 point) {
  if (!u_hasStrands) {
    return vec3(0.0);
  }

  vec2 uv = point / u_page + 0.5;
  float texel = u_page.x / float(textureSize(u_strands, 0).x);
  float level = log2(max(u_pixelSize / texel, 1.0));
  float reach = max(u_pixelSize, texel);
  vec2 right = vec2(reach, 0.0) / u_page;
  vec2 up = vec2(0.0, reach) / u_page;
  vec2 slope = vec2(
    textureLod(u_strands, uv + right, level).r - textureLod(u_strands, uv - right, level).r,
    textureLod(u_strands, uv + up, level).r - textureLod(u_strands, uv - up, level).r
  ) / (2.0 * reach);

  return vec3(level > 0.0 ? textureLod(u_strands, uv, level).r : smoothSample(u_strands, uv, 0).r, slope * STRAND_HEIGHT_MM);
}

// Share of the grain's slope left where a nib pressed. Only the high points touch the nib and are flattened, so hollows
// and the edges of fibres still show inside a groove.
float grainLeft(float height, float dent) {
  float spread = u_bumpiness * GRAIN_SPREAD + 1e-4;
  return 1.0 - 0.8 * dent * smoothstep(-0.5, 1.5, height / spread);
}

// How far down the whole sheet is bent, in mm.
float bentDepth(vec2 point) {
  if (!INKED || !u_isBent) {
    return 0.0;
  }

  return (smoothSample(u_bent, point / u_page + 0.5, 0).r + springingDip(point)) * (1.0 - u_fade);
}

vec2 bentSlope(vec2 point) {
  if (!INKED || !u_isBent) {
    return vec2(0.0);
  }

  const float STEP_MM = 0.05;

  return vec2(
    bentDepth(point - vec2(STEP_MM, 0.0)) - bentDepth(point + vec2(STEP_MM, 0.0)),
    bentDepth(point - vec2(0.0, STEP_MM)) - bentDepth(point + vec2(0.0, STEP_MM))
  ) / (2.0 * STEP_MM);
}

float paperHeight(vec2 point) {
  if (!INKED) {
    return paperSurface(point, max(u_pixelSize, 0.02)).x;
  }

  float dent = textureLod(u_extent, point / u_page + 0.5, 0.0).a * (1.0 - u_fade);
  float height = paperSurface(point, max(u_pixelSize, 0.02)).x;
  return height - 0.8 * dent * max(height, 0.0) - dent * u_deepestDent - bentDepth(point);
}

vec2 dentSlope(vec2 uv, float reach, float level) {
  if (!INKED) {
    return vec2(0.0);
  }

  vec2 offset = vec2(reach) / u_page;
  return vec2(
    textureLod(u_extent, uv - vec2(offset.x, 0.0), level).a - textureLod(u_extent, uv + vec2(offset.x, 0.0), level).a,
    textureLod(u_extent, uv - vec2(0.0, offset.y), level).a - textureLod(u_extent, uv + vec2(0.0, offset.y), level).a
  ) / (2.0 * reach);
}

// Bumps and grooves in the paper block low light. Walks a short way towards the light looking for a higher one.
// Returns how much light arrives: x where it lands, y once it has spread inside the sheet.
vec2 reliefShadow(vec2 point, vec3 lightDirection) {
  float across = length(lightDirection.xy);
  float rise = lightDirection.z / max(across, 1e-3);

  if (rise > 1.0) {
    return vec2(1.0);
  }

  vec2 along = lightDirection.xy / across;
  float here = paperHeight(point);
  float blocked = -1.0;

  for (int step = 1; step <= 7; step++) {
    float distance = NEAREST_SHADOW_MM * pow(1.55, float(step - 1));
    float there = paperHeight(point + along * distance);
    blocked = max(blocked, there - here - distance * rise);
  }

  float soften = u_scatterLength * max(rise, 0.1);
  // Flat paper is never in its own shadow, however far light spreads inside it.
  float clear = -NEAREST_SHADOW_MM * rise;
  float lowEnough = smoothstep(1.0, 0.8, rise);

  return 1.0 - 0.65 * lowEnough * vec2(
    smoothstep(max(-0.005, clear), 0.012 + 0.05 * u_lightSize, blocked),
    smoothstep(max(-0.005 - soften, clear), 0.012 + 0.05 * u_lightSize + soften, blocked)
  );
}

// How far a fibre strays from a straight line. Fibres are crooked, not smoothly curved.
float fibreBend(float place, vec2 chance) {
  return (chance.y - 0.5) * 1.6 * place * place + 0.011 * sin(place * (14.0 + 12.0 * chance.x) + chance.y * 40.0) + 0.003 * sin(place * 47.0 + chance.x * 60.0);
}

// Ink drawn out of a line along one fibre. The fibre is thinner than an ink cell, so it is drawn here: if this place is on a
// fibre, look along it both ways for the line it would have drunk from. Returns the ink's colour, and how much of it is here.
vec4 whiskers(vec2 point, float level) {
  vec4 found = vec4(1.0, 1.0, 1.0, 0.0);
  vec2 home = floor(point / WHISKER_SPACING_MM);

  for (int index = 0; index < 9 * WHISKERS_PER_SQUARE; index++) {
    vec2 key = home + vec2(index % 3 - 1, (index / 3) % 3 - 1);
    float number = float(index / 9) * 17.3;
    vec2 middle = (key + hash22(key + number + 5.1)) * WHISKER_SPACING_MM;
    vec2 chance = hash22(key + number + 63.7);
    float angle = chance.x * 3.14159;
    vec2 along = vec2(cos(angle), sin(angle));
    vec2 side = vec2(-along.y, along.x);
    float place = dot(point - middle, along);
    float across = abs(dot(point - middle, side) - fibreBend(place, chance));
    float halfWidth = 0.5 * WHISKER_WIDTH_MM;

    if (abs(place) > WHISKER_SPACING_MM || across > 3.0 * max(halfWidth, 0.5 * u_pixelSize)) {
      continue;
    }

    // Most fibres take up little, and in places the paper's sizing keeps ink out altogether.
    float luck = hash12(key * 1.3 + number + 211.0);
    float reach = u_whiskers * luck * luck * smoothstep(0.3, 0.65, valueNoise(middle * 0.7 + 90.0));

    if (reach < 0.02) {
      continue;
    }

    for (float way = -1.0; way < 2.0; way += 2.0) {
      float before = 0.0;

      for (float step = 0.0; step <= WHISKER_STEPS; step++) {
        float there = place + way * reach * step / WHISKER_STEPS;
        vec2 uv = (middle + along * there + side * fibreBend(there, chance)) / u_page + 0.5;
        float inked = abs(there) > WHISKER_SPACING_MM ? 0.0 : textureLod(u_extent, uv, level).r;

        if (inked < 0.5) {
          before = inked;
          continue;
        }

        // The edge of the line lies between this step and the last.
        float distance = reach * max(0.0, step - (inked - 0.5) / max(inked - before, 0.01)) / WHISKER_STEPS;
        vec4 source = textureLod(u_transmission, uv, level);
        // A fibre only draws ink in as the film beside it soaks away.
        float drawn = max(exp(-3.0 * source.a), smoothstep(0.02, 0.3, textureLod(u_surface, uv, level).z));
        float left = clamp(1.0 - distance / (reach * drawn + 0.001), 0.0, 1.0);
        // Ink fills the gap beside the fibre unevenly, and ends bluntly where it ran out.
        float filled = halfWidth * (0.55 + 0.45 * left) * (0.7 + 0.6 * valueNoise(vec2(place * 22.0, number + chance.x * 50.0)));
        float spread = max(filled, 0.5 * u_pixelSize);
        // Seen from far off, the whisker fills only part of a pixel.
        float amount = exp(-across * across / (spread * spread)) * min(1.0, filled / spread) * WHISKER_STRENGTH * smoothstep(0.0, 0.35, left);

        if (amount > found.a) {
          vec3 ink = max((source.rgb - 1.0) / inked + 1.0, 1e-3);

          // Thinner ink towards the tip is paler and stronger in colour.
          found = vec4(pow(ink, vec3(0.25 + 0.6 * left)), amount);
        }

        break;
      }
    }
  }

  return found;
}

${FLUORESCENCE}

vec3 encode(vec3 color) {
  return mix(color * 12.92, 1.055 * pow(max(color, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
}

vec3 toDisplay(vec3 color, vec3 glowing);

// Returns the colour to show, already encoded for the display. A cutout's colour is multiplied by its opacity.
vec3 shadePaper(vec2 point, out float opacity) {
  opacity = 1.0;
  float detail = smoothstep(0.05, 0.015, u_pixelSize);
  float fineHeight = 0.5;

  if (INKED && detail > 0.0) {
    fineHeight = fibreUptake(point + 0.5 * u_page, u_pixelSize);
  }

  vec2 uv = point / u_page + 0.5;
  float cellSize = u_page.x / float(textureSize(u_transmission, 0).x);
  float baseLevel = max(0.0, log2(u_pixelSize / cellSize));
  float closeUp = smoothstep(1.0, 0.6, u_pixelSize / cellSize);

  vec4 transmission = vec4(1.0, 1.0, 1.0, 0.0);
  vec4 surface = vec4(0.0);
  vec4 extent = vec4(0.0);

  if (INKED) {
    transmission = textureLod(u_transmission, uv, baseLevel);
    surface = textureLod(u_surface, uv, baseLevel);
    extent = textureLod(u_extent, uv, baseLevel);
  }

  float sharp = extent.r;
  vec3 sheenColor = u_sheenColor;
  // Sheen, shimmer and rim.
  vec3 finish = vec3(u_sheen, u_shimmer, u_rim);

  if (INKED && u_hasKept) {
    vec4 inkSheenColor = mix(textureLod(u_inkSheenColor, uv, baseLevel), smoothSample(u_inkSheenColor, uv, 0), closeUp);
    vec4 inkShine = mix(textureLod(u_inkShine, uv, baseLevel), smoothSample(u_inkShine, uv, 0), closeUp);

    sheenColor = inkSheenColor.rgb / max(inkSheenColor.a, 0.004);
    finish = inkShine.rgb / max(inkShine.a, 0.004);
  }

  if (INKED && closeUp > 0.0) {
    transmission = mix(transmission, smoothSample(u_transmission, uv, 0), closeUp);
    surface = mix(surface, smoothSample(u_surface, uv, 0), closeUp);
    extent = mix(extent, smoothSample(u_extent, uv, 0), closeUp);

    // Close up, the blurred share of ink in each cell is cut at one half to give a sharp edge between
    // cells. Fibres push the cut in or out a little, as they do to real ink.
    float inked = extent.r;
    float halfWidth = clamp(u_pixelSize / cellSize * 0.4 + u_feathering * 0.4, 0.03, 0.5);
    float nearEdge = 4.0 * inked * (1.0 - inked);
    float cut = inked + (fineHeight - 0.5) * (u_edgeRoughness + u_wicking * nearEdge) * detail;
    sharp = mix(inked, smoothstep(0.5 - halfWidth, 0.5 + halfWidth, cut), closeUp);
    vec3 fullInk = clamp(1.0 - (1.0 - transmission.rgb) / max(inked, 0.03), 0.0, 1.0);

    // The coffee ring is a hairline, thinner than a cell. Fibres also take up dye unevenly.
    float rim = exp(-pow((cut - 0.68) / 0.16, 2.0)) * finish.z;
    float uptake = (fineHeight - 0.5) * 0.35 * detail;
    fullInk = pow(max(fullInk, 1e-3), vec3(1.0 + (rim + uptake) * closeUp));

    transmission.rgb = mix(vec3(1.0), fullInk, sharp);
    transmission.a *= sharp / max(inked, 0.2);
  }

  // Only beside a line. The blurred copy tells whether there is one near enough.
  if (INKED && u_whiskers > 0.0 && sharp < 0.95 && textureLod(u_extent, uv, log2(max(u_whiskers / cellSize, 1.0)) + 0.5).r > 0.002) {
    vec4 whisker = whiskers(point, baseLevel);
    transmission.rgb = mix(transmission.rgb, min(transmission.rgb, whisker.rgb), whisker.a * (1.0 - sharp));
  }

  transmission = mix(transmission, vec4(1.0, 1.0, 1.0, 0.0), u_fade);
  surface.z *= 1.0 - u_fade;

  // Ink runs off the high points of the paper and collects in the hollows.
  vec4 bumps = paperSurface(point, u_pixelSize * 0.7);
  float hollow = -bumps.x * 22.0;
  vec3 strand = looseStrands(point);
  bumps.yz += strand.yz;

  if (INKED) {
    transmission.rgb = pow(max(transmission.rgb, 1e-3), vec3(clamp(1.0 + hollow, 0.35, 1.8) * (1.0 - STRAND_RESISTS_INK * strand.x)));
  }

  float film = transmission.a;
  // The last of the liquid sits in the hollows, so the drying front follows the grain.
  float wet = smoothstep(0.01, 0.14, film - bumps.x * 5.0 * step(0.002, film));
  float damp = extent.g * (1.0 - u_fade);
  float dent = extent.a * (1.0 - u_fade);
  vec3 ink = transmission.rgb;

  // Light enters the paper in one place and leaves in another. Measured paper spreads it as
  // exp(-r/d)/r, which is sampled exactly by r = -d ln(1 - u). Farther samples read blurrier
  // copies, so a few of them cover the whole ring without leaving ghost outlines.
  vec3 entering = ink;

  if (INKED && u_scatterTaps > 0 && u_scatterLength > u_pixelSize * 0.35) {
    vec3 total = vec3(0.0);
    float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2832;

    for (int tap = 0; tap < u_scatterTaps; tap++) {
      float u = (float(tap) + 0.5) / float(u_scatterTaps);
      float radius = -u_scatterLength * log(1.0 - u);
      float angle = float(tap) * 2.399963 + turn;
      float level = max(baseLevel, log2(max(radius * 0.9 / cellSize, 1.0)));
      vec2 offset = vec2(cos(angle), sin(angle)) * radius / u_page;
      vec3 there = mix(textureLod(u_transmission, uv + offset, level).rgb, vec3(1.0), u_fade);
      // Closer than a cell, the ink here is a better guide than the blurred cells around it.
      total += mix(ink, there, smoothstep(0.25, 0.75, radius / cellSize));
    }

    entering = total / float(u_scatterTaps);

    // Without paper beside the line, there is nothing for its light to spread in.
    if (u_layer == 3) {
      entering = mix(ink, entering, sharp);
    }
  }

  vec3 paper = u_paperColor * mix(vec3(1.0), vec3(0.62, 0.72, 0.86), rulingLines(point, u_pixelSize));
  // Pulp lies unevenly in a sheet, and less light comes back where it is thin.
  // Only patches up to about 2 mm were measured, so wider ones are left out.
  paper *= 1.0 + (nearPulp(point, max(u_pixelSize, 0.13)) - nearPulp(point, 1.2)) * u_mottle;
  paper = mix(paper, vec3(1.0), STRAND_PALENESS * strand.x);
  paper = pow(paper, vec3(1.0 + damp * 0.5 + dent * 0.1));

  // A web page brings its own colour, so treat it as plain white and let the browser multiply.
  if (u_layer > 0) {
    paper = vec3(1.0);
  }

  // The window is close enough that the near side of the sheet is a little brighter.
  vec3 toLight = u_lightDirection * LIGHT_DISTANCE_MM - vec3(point, 0.0);
  float falloff = LIGHT_DISTANCE_MM * LIGHT_DISTANCE_MM / dot(toLight, toLight);
  vec3 lightDirection = normalize(toLight);

  // Damp paper still has liquid between its fibres, so the surface goes gradually.
  float submerged = max(wet, smoothstep(0.1, 0.8, damp));

  // Low light crosses the liquid at a slant, though never more than 49 degrees from straight down.
  float direct = u_lightColor.g * lightDirection.z;
  float directShare = direct / max(direct + 0.405 * u_fill, 1e-4);
  float bentCosine = sqrt(1.0 - (1.0 - lightDirection.z * lightDirection.z) / (WATER_REFRACTION * WATER_REFRACTION));
  float pathIn = mix(1.0, mix(1.2, 1.0 / bentCosine, directShare), submerged);

  float turnedBack = mix(DRY_INTERNAL_REFLECTION, WET_INTERNAL_REFLECTION, submerged);
  vec3 trapped = pow(max(ink * entering, 1e-5), vec3(0.5 * DRY_COLOR_DYE * mix(2.0, TRAPPED_PATH, submerged)));
  vec3 bothWays = pow(max(ink, 1e-5), vec3(DRY_COLOR_DYE)) * pow(max(entering, 1e-5), vec3(DRY_COLOR_DYE * pathIn));
  vec3 reflectance = paper * bothWays * (1.0 - turnedBack * paper) / (1.0 - turnedBack * paper * trapped);

  // Pigment sends light back itself, so it hides what is under it.
  vec4 cover = vec4(0.0);

  if (INKED && u_hasCover) {
    cover = mix(textureLod(u_cover, uv, baseLevel), smoothSample(u_cover, uv, 0), closeUp);
    cover *= sharp * (1.0 - u_fade);
  }

  float hiding = cover.a;
  vec3 pigment = cover.rgb;
  reflectance *= 1.0 - hiding;

  // The dye is lit as part of the paper under the liquid, so diffuse light follows the paper's slope.
  // Water fills in around the fibres and softens that relief.
  vec2 bent = bentSlope(point);
  vec2 groove = dentSlope(uv, max(cellSize, u_pixelSize), baseLevel);
  vec2 paperSlope = bumps.yz * grainLeft(bumps.x, dent) + groove * u_deepestDent * (1.0 - u_fade) + bent;
  float showing = exp(-film * FILM_THICKNESS_MM / (u_bumpiness + 0.004));
  float filled = wet * (1.0 - showing);
  vec3 paperNormal = normalize(vec3(-paperSlope * (1.0 - 0.5 * filled), 1.0));
${normals === "paper" ? "  return paperNormal;" : ""}
  vec2 shadows = mix(reliefShadow(point, lightDirection), vec2(1.0), 0.5 * filled);
  float shadow = shadows.x;
  vec3 light = vec3(max(dot(paperNormal, lightDirection), 0.0) * shadow);

  // Light spreading inside the sheet also evens out the shading of grain and grooves. Red travels
  // farthest because paper absorbs blue most.
  if (u_scatterLength > 0.0) {
    vec3 reach = u_scatterLength * vec3(1.35, 1.0, 0.75);
    vec3 spreadLight;

    for (int channel = 0; channel < 3; channel++) {
      float level = max(baseLevel, log2(max(reach[channel] * 2.5 / cellSize, 1.0)));
      vec4 broadBumps = paperSurface(point, max(u_pixelSize, reach[channel] * 2.5));
      vec2 grain = broadBumps.yz * grainLeft(broadBumps.x, dent);
      vec2 sunk = dentSlope(uv, max(cellSize, reach[channel] * 1.5), level) * u_deepestDent * (1.0 - u_fade) + bent;
      vec3 evened = normalize(vec3(-(grain + sunk) * (1.0 - 0.5 * filled), 1.0));
      spreadLight[channel] = max(dot(evened, lightDirection), 0.0) * shadows.y;
    }

    light = mix(light, spreadLight, EVENED_SHARE);
  }

  // Low light partly bounces off the liquid and never reaches the dye.
  light *= falloff * (1.0 - fresnel(vec3(WATER_REFLECTANCE), lightDirection.z) * wet);

  // Only reflections follow the surface of the liquid. A deep film is smooth, bending down at its
  // edge; a thin one still shows the paper's bumps.
  // A coating fills the grain, so glossy paper reflects from a flatter surface than it is lit on.
  vec2 slope = paperSlope * (1.0 - 0.6 * u_gloss) * showing * mix(1.0, 0.5, wet);

  if (INKED && film > 0.002) {
    // Surface tension rounds wet ink down to its outline on dry paper, more so the more of it there is. Where it meets
    // damp ink, the two join and level out, so the rounding follows the outline of all the damp ink together.
    int level = int(round(max(baseLevel, log2(0.13 / cellSize))));
    vec2 reach = vec2(0.1) / u_page;
    vec2 bulge = vec2(
      dampShare(uv + vec2(reach.x, 0.0), level) - dampShare(uv - vec2(reach.x, 0.0), level),
      dampShare(uv + vec2(0.0, reach.y), level) - dampShare(uv - vec2(0.0, reach.y), level)
    ) / 0.2 * BULGE_MM * (1.0 - u_fade);
    float held = smoothSample(u_transmission, uv, level).a / max(dampShare(uv, level), 0.2) * (1.0 - u_fade);
    bulge *= held * smoothstep(0.05, 0.4, held);
    float steepness = length(bulge);
    // Right at its edge the liquid meets the paper steeply enough to catch a low light.
    float edgeSlope = steepness + 6.0 * pow(max(steepness - 0.38, 0.0), 2.0);
    bulge *= min(edgeSlope, CONTACT_SLOPE) / max(steepness, 1e-4);

    float step = max(u_pixelSize, 0.01);
    float height = ripples(point);
    vec2 ripple = vec2(ripples(point + vec2(step, 0.0)) - height, ripples(point + vec2(0.0, step)) - height) / step;
    slope += (bulge + ripple * RIPPLE_SLOPE * smoothstep(0.05, 0.35, steepness) * smoothstep(0.09, 0.04, u_pixelSize)) * wet;
  }

  // Less of the room reaches the bottom of a hollow.
  float openness = 1.0 + bumps.x * 7.0;
  vec3 ambient = vec3(0.40, 0.405, 0.42) * u_fill * openness;
  vec3 arriving = u_lightColor * light * 1.05 + ambient;
  vec3 color = (reflectance + pigment) * arriving;

  // Read from a blurrier copy, so the light that spreads into the paper tints it just outside the line.
  vec4 around = INKED ? textureLod(u_extent, uv, max(baseLevel, 1.0)) : vec4(0.0);
  float glow = around.b / max(around.r, 0.02) * (1.0 - u_fade);
  float exciting = dot(arriving, vec3(0.1, 0.3, 0.6)) + u_backlight * 0.35;
  vec3 emitted = paper * mix(fluoresce(ink), fluoresce(entering) * ink, 0.35) * glow * FLUORESCENT_YIELD * (1.0 - hiding);
  vec3 glowing = emitted * exciting;
  color += glowing;

  if (u_backlight > 0.0) {
    // The near half of the sheet shades the light sharply. What the far half did has blurred by the time it comes out.
    float pulp = 1.0 + 0.5 * (nearPulp(point, max(u_pixelSize, 0.03)) + farPulp(point, max(u_pixelSize, SPREAD_THROUGH_MM)));
    pulp += textureLod(u_paper, uv, baseLevel).a * CLUMPING;
    pulp += strand.x * 0.6;
    // The mould's wires leave the sheet thinner.
    pulp -= (pow(laidLines(point + 0.5 * u_page), 4.0) - 0.2) * u_laidThinning;

    vec3 through = lightThrough(u_sheetScattering * max(pulp, 0.1)) / OFFICE_LIGHT_THROUGH * BACKLIT_WHITE;
    through *= mix(vec3(1.0), vec3(0.62, 0.72, 0.86), rulingLines(point, u_pixelSize));
    // Crushed fibres leave less air to scatter light, so a groove lets more through and shines slightly.
    through *= 1.0 + 0.35 * dent;
    color += u_backlight * through * pow(clamp(reflectance / max(paper, 1e-3), 1e-4, 1.0), vec3(u_inkFromBehind));
  }

  float dried = smoothstep(0.02, 0.5, surface.z) * (1.0 - wet);

  // Reflectance head-on: 2% for a water film, 4% for paper fibres and dried dye.
  // Dye crusted on the surface reflects its own colour, like a thin metal, once the film has gone.
  float crust = clamp(surface.x / max(extent.r, 0.05), 0.0, 1.0) * finish.x * (1.0 - wet) * sharp;
  // A crust thick enough to shine fills some of the grain. How much is a guess.
  slope *= 1.0 - 0.5 * crust;

  vec3 normal = normalize(vec3(-slope, 1.0));
${normals === "shine" ? "  return normal;" : ""}
  float facing = max(dot(normal, VIEW), 0.0);
  vec3 bounce = reflect(-VIEW, normal);
  vec3 base = mix(vec3(mix(0.04, 0.02, wet)), sheenColor * 0.36, crust);
  float sheet = mix(mix(0.6, 0.4, dent), 0.15, u_gloss);
  // Liquid is nearly a mirror. With no room to reflect, a slightly rough one avoids harsh glints.
  float liquid = u_room > 0 ? mix(0.015, 0.06, showing) : mix(0.05, 0.09, showing);
  float matt = mix(mix(sheet, mix(0.35, 0.18, u_gloss), dried), 0.28, crust);
  // Bumps too small to see at this size still spread the reflection.
  float hidden = max(bumps.w - dot(bumps.yz, bumps.yz), 0.0) * pow((1.0 - 0.6 * u_gloss) * showing, 2.0);
  matt = sqrt(min(matt * matt + hidden, 1.0));
  vec3 mirrored = fresnel(base, facing);

  color *= 1.0 - mirrored;
  vec3 sun = u_lightColor * falloff * shadow;
  vec3 soft = roomLight(bounce) * mirrored * mix(0.4, 1.0, max(wet, u_gloss));
  vec3 seen = normalize(bounce * LIGHT_DISTANCE_MM + vec3(point, 0.0));
  vec3 shine = vec3(0.0);

  // A half-dry spot is part mirror and part matt. One surface of middling roughness would draw a pale line around every wet patch.
  if (wet < 1.0) {
    shine += (1.0 - wet) * surfaceShine(normal, lightDirection, seen, matt, base, mirrored, soft, sun, shadow);
  }

  if (wet > 0.0) {
    shine += wet * surfaceShine(normal, lightDirection, seen, liquid, base, mirrored, soft, sun, shadow);
  }

  if (INKED && finish.y > 0.0) {
    vec2 flake = floor(point / 0.06);
    float chance = hash12(flake);
    vec2 middle = (flake + 0.3 + 0.4 * vec2(hash12(flake + 5.3), hash12(flake + 27.9))) * 0.06;
    float size = mix(0.006, 0.018, hash12(flake + 51.1));
    float soft = max(u_pixelSize, 0.003);
    float disc = smoothstep(size + soft, size - soft * 0.5, length(point - middle));
    float inked = 1.0 - dot(ink, vec3(0.3333));
    vec3 flakeNormal = normalize(vec3(hash12(flake + 13.1) - 0.5, hash12(flake + 71.7) - 0.5, 1.3));
    // A slight camera-dependent viewing angle keeps glints spread across the view while making them respond to panning.
    vec2 cameraTilt = (u_viewCentre - point) / max(u_viewSize.y, 0.001);
    vec3 flakeView = normalize(vec3(cameraTilt * 0.25, 1.0));
    float glint = pow(max(dot(normalize(flakeView + lightDirection), flakeNormal), 0.0), 90.0);
    float settle = smoothstep(0.055, 0.03, u_pixelSize) * 0.8 + 0.2;
    shine += step(1.0 - finish.y * 0.3 * inked * inked, chance) * disc * glint * inked * inked * u_lightColor * vec3(1.0, 0.84, 0.5) * 4.5 * settle;
  }

  if (u_layer == 0) {
    // A lens darkens the corners slightly and a sensor adds grain.
    vec2 offCentre = gl_FragCoord.xy / u_canvasSize - 0.5;
    vec3 exposed = (color + shine) * (1.0 - 0.14 * dot(offCentre, offCentre));
    exposed += (hash12(gl_FragCoord.xy + 17.0) - 0.5) * 0.025 * sqrt(max(exposed, 0.0));
    return toDisplay(max(exposed, 0.0), glowing);
  }

  // Everything is relative to the bare page, which must come out unchanged.
  vec3 bare = u_lightColor * lightDirection.z * falloff * 1.05 + ambient;
  vec3 shade = mix(vec3(1.0), arriving / bare, max(sharp * (1.0 - u_fade), max(smoothstep(0.01, 0.15, dent), smoothstep(0.0, 0.004, bentDepth(point)))));
  vec3 passed = clamp(reflectance * shade + emitted, 0.0, 1.0);

  if (u_layer == 1) {
    return encode(passed);
  }

  vec3 reflected = shine / max(bare.r, max(bare.g, bare.b)) * sharp * (1.0 - u_fade) + pigment * shade;
  vec3 overWhite = encode(min(passed + reflected, 1.0));

  if (u_layer == 3) {
    // A picture has one opacity for all three colours. This is the lowest that still looks right over white.
    // Pigment hides more than that, and needs it on a dark background.
    vec3 clear = encode(passed);
    opacity = max(1.0 - min(clear.r, min(clear.g, clear.b)), hiding);
    return max(overWhite - (1.0 - opacity), 0.0);
  }

  if (u_layer == 4) {
    return overWhite;
  }

  return overWhite - encode(passed);
}

vec3 toDisplay(vec3 color, vec3 glowing) {
  // Roll off only the highlights, by brightness rather than per channel, so the paper keeps its hue.
  float brightest = max(max(color.r, color.g), max(color.b, 1e-4));
  float over = max(brightest - 0.8, 0.0);
  vec3 rolled = color * (min(brightest, 0.8) + 0.2 * (1.0 - exp(-over / 0.2))) / brightest;
  // Strong light bleaches to white, as in a photo. Glowing ink keeps its colour, or two layers of highlighter would look paler than one.
  vec3 lit = color - glowing;
  rolled = mix(rolled, vec3(1.0), 0.8 * smoothstep(1.0, 3.0, max(lit.r, max(lit.g, lit.b))));
  return encode(rolled);
}

void main() {
  float opacity;
  vec3 color = shadePaper(u_viewCentre + (gl_FragCoord.xy / u_canvasSize - 0.5) * u_viewSize, opacity);
  float dither = u_layer == 0 && ${normals === null} ? (hash12(gl_FragCoord.xy) - 0.5) / 255.0 : 0.0;
  o_color = vec4(color + dither, opacity);
}`;
}

/** "ink" and "light" go over a web page. "cutout" is the ink by itself, with nothing where the paper was. "on-white" is a web page's ink on plain white. */
const LAYERS = ["everything", "ink", "light", "cutout", "on-white"];
/** Red, green, blue and opacity where there is no ink, for layers that leave the paper out. */
const BLANK_LAYERS = { ink: [1, 1, 1, 1], light: [0, 0, 0, 1], cutout: [0, 0, 0, 0], "on-white": [1, 1, 1, 1] };
/** Light spreads a little past the ink that changed, and further in paper that lets it. */
const CHANGE_REACH_MM = 1;
const CHANGE_REACH_SCATTERS = 4;
/** A sheet dips this much further around a ball that presses on it. */
const BENT_REACH_MM = 2;

/** Draws the sheet from directly above. Zoom 1 shows all of it. */
export class SceneRenderer {
  constructor(gl, onRoomLoaded) {
    this.gl = gl;
    this.inkedProgram = createProgram(gl, TILES_VERTEX, writeSceneFragment(true));
    this.blankProgram = createProgram(gl, TILES_VERTEX, writeSceneFragment(false));
    this.tilesArray = gl.createVertexArray();
    this.tilesBuffer = gl.createBuffer();
    this.reflectedRoom = new ReflectedRoom(gl, onRoomLoaded);
    // The last picture of each layer, so that only the part with wet ink has to be drawn again.
    this.pictures = new Map();

    gl.bindVertexArray(this.tilesArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tilesBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(null);
  }

  findPicture(layer, width, height) {
    const { gl } = this;
    const kept = this.pictures.get(layer);

    if (kept?.width === width && kept.height === height) {
      return kept;
    }

    if (kept) {
      deleteTarget(gl, kept.target);
    }

    const picture = { width, height, target: createTarget(gl, [createTexture(gl, width, height, gl.RGBA8)]), drawnFor: "" };

    this.pictures.set(layer, picture);

    return picture;
  }

  drawTiles(program, runs, uniforms) {
    const { gl } = this;

    if (runs.length === 0) {
      return;
    }

    gl.useProgram(program.program);
    setUniforms(gl, program, uniforms);
    gl.bindVertexArray(this.tilesArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tilesBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(runs), gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, runs.length / 4);
  }

  listValues(simulation, { view, uniforms }, layer) {
    const { page } = simulation;
    const width = this.gl.drawingBufferWidth;

    return {
      u_layer: LAYERS.indexOf(layer),
      u_viewCentre: [view.x, view.y],
      u_viewSize: [page.width / view.zoom, page.height / view.zoom],
      u_canvasSize: [width, this.gl.drawingBufferHeight],
      u_pixelSize: page.width / view.zoom / width,
      u_transmission: simulation.opticsTarget.textures[0],
      u_surface: simulation.opticsTarget.textures[1],
      u_extent: simulation.opticsTarget.textures[2],
      // Without cover it is never read, but a sampler still needs a texture.
      u_cover: simulation.opticsTarget.textures[3] ?? simulation.opticsTarget.textures[0],
      u_hasCover: simulation.hasCover,
      u_hasKept: simulation.finish.hasKept,
      u_inkSheenColor: simulation.finish.shown.textures[0],
      u_inkShine: simulation.finish.shown.textures[1],
      u_paper: simulation.paperTarget.textures[0],
      u_paperSurface: simulation.paperSurface.texture,
      u_pile: simulation.paperSurface.pile,
      u_strands: simulation.paperStrands.texture,
      ...simulation.bentSheet.describe(),
      u_page: [page.width, page.height],
      u_reflectedRoom: this.reflectedRoom.texture,
      u_changedOnly: false,
      u_changeReach: CHANGE_REACH_MM + CHANGE_REACH_SCATTERS * uniforms.u_scatterLength + (simulation.bentSheet.isBent ? BENT_REACH_MM : 0),
      ...simulation.wetTiles.describe(),
      ...uniforms,
    };
  }

  /** Draws which way each pixel faces, the size of the canvas, into a target that can hold numbers below 0. `surface` is "paper" or "shine". */
  drawNormals(simulation, scene, surface, target) {
    const { gl } = this;
    const { page, inkedTiles } = simulation;
    const { view } = scene;
    const reachX = page.width / view.zoom / 2;
    const reachY = page.height / view.zoom / 2;
    const shown = { left: view.x - reachX, right: view.x + reachX, bottom: view.y - reachY, top: view.y + reachY };
    const values = this.listValues(simulation, scene, "everything");

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);

    for (const inked of [true, false]) {
      this.drawTiles(createProgram(gl, TILES_VERTEX, writeSceneFragment(inked, surface)), inkedTiles.listRuns(shown, inked), values);
    }
  }

  /** changed is the part of the sheet with new ink since the last picture, in mm from its middle, or null to draw everything. */
  draw(simulation, { view, uniforms }, layer, changed) {
    const { gl } = this;
    const { page, inkedTiles } = simulation;
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const viewSize = [page.width / view.zoom, page.height / view.zoom];
    const picture = this.findPicture(layer, width, height);
    const drawnFor = JSON.stringify([view, page, uniforms]);
    const shown = {
      left: view.x - viewSize[0] / 2,
      right: view.x + viewSize[0] / 2,
      bottom: view.y - viewSize[1] / 2,
      top: view.y + viewSize[1] / 2,
    };

    this.reflectedRoom.update(uniforms);

    gl.bindFramebuffer(gl.FRAMEBUFFER, picture.target.framebuffer);
    gl.viewport(0, 0, width, height);

    const changedOnly = changed !== null && picture.drawnFor === drawnFor;

    if (changedOnly) {
      shown.left = Math.max(shown.left, changed.left - CHANGE_REACH_MM);
      shown.right = Math.min(shown.right, changed.right + CHANGE_REACH_MM);
      shown.bottom = Math.max(shown.bottom, changed.bottom - CHANGE_REACH_MM);
      shown.top = Math.min(shown.top, changed.top + CHANGE_REACH_MM);
    } else if (layer in BLANK_LAYERS) {
      gl.clearColor(...BLANK_LAYERS[layer]);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    picture.drawnFor = drawnFor;

    if (shown.left < shown.right && shown.bottom < shown.top) {
      const left = Math.max(0, Math.floor(((shown.left - view.x) / viewSize[0] + 0.5) * width));
      const bottom = Math.max(0, Math.floor(((shown.bottom - view.y) / viewSize[1] + 0.5) * height));
      const right = Math.min(width, Math.ceil(((shown.right - view.x) / viewSize[0] + 0.5) * width));
      const top = Math.min(height, Math.ceil(((shown.top - view.y) / viewSize[1] + 0.5) * height));
      const values = { ...this.listValues(simulation, { view, uniforms }, layer), u_changedOnly: changedOnly };
      // Single tiles can be skipped where nothing is wet.
      const longest = changedOnly ? 1 : Infinity;

      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(left, bottom, right - left, top - bottom);
      this.drawTiles(this.inkedProgram, inkedTiles.listRuns(shown, true, longest), values);

      if (!(layer in BLANK_LAYERS)) {
        this.drawTiles(this.blankProgram, inkedTiles.listRuns(shown, false, longest), values);
      }

      gl.disable(gl.SCISSOR_TEST);
    }

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, picture.target.framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}
