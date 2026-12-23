import { FULLSCREEN_VERTEX, createProgram, createTexture, setUniforms } from "../simulation/gl.js";
import { loadRoomPhoto } from "./room-photo.js";

export const ROOMS = ["plain", "window", "lamp", "studio"];

// "Brown Photostudio 02" from Poly Haven, free for any use (CC0), made smaller by
// visual-tests/shrink-room-photo.js. The window's edges are fractions of the picture's width and height.
export const STUDIO_PHOTO = {
  url: new URL("../../rooms/brown_photostudio_02.hdr", import.meta.url),
  window: { left: 0.515, right: 0.79, top: 0.23, bottom: 0.52, dimmest: 0.8 },
};

const FACE_SIZE = 256;
const BLUR_LEVELS = 7;

/** Roughness held by the sharpest blurred copy. Each further copy doubles it. */
export const SHARPEST_ROUGHNESS = 0.015;

const FACE_DIRECTION = `
uniform int u_face;

vec3 faceDirection(vec2 uv) {
  vec2 p = uv * 2.0 - 1.0;

  if (u_face == 0) { return normalize(vec3(1.0, -p.y, -p.x)); }
  if (u_face == 1) { return normalize(vec3(-1.0, -p.y, p.x)); }
  if (u_face == 2) { return normalize(vec3(p.x, 1.0, p.y)); }
  if (u_face == 3) { return normalize(vec3(p.x, -1.0, -p.y)); }
  if (u_face == 4) { return normalize(vec3(p.x, -p.y, 1.0)); }
  return normalize(vec3(-p.x, -p.y, -1.0));
}`;

const CAMERA = `
// Seen from straight above, a level film reflects the dark camera that is looking at it,
// which also hides part of a light close behind it.
float besideCamera(vec3 direction) {
  float offAxis = length(direction.xy) / max(direction.z, 1e-3);
  return direction.z > 0.0 ? mix(0.12, 1.0, smoothstep(0.10, 0.2, offAxis)) : 1.0;
}`;

const ROOM_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_color;
uniform int u_room;
uniform vec3 u_lightDirection;
uniform vec3 u_lightColor;
uniform float u_lightSize;
uniform float u_fill;
${FACE_DIRECTION}
${CAMERA}

const float PI = 3.14159265;

void main() {
  vec3 direction = faceDirection(v_uv);

  // A pale ceiling over slightly darker walls, dimmer towards the corners.
  vec3 toWalls = abs(direction) / vec3(1.35, 1.0, 0.95);
  float nearest = max(toWalls.x, max(toWalls.y, toWalls.z));
  float second = toWalls.x + toWalls.y + toWalls.z - nearest - min(toWalls.x, min(toWalls.y, toWalls.z));
  float corner = smoothstep(0.55, 1.0, second / nearest);
  bool ceiling = toWalls.z == nearest && direction.z > 0.0;
  vec3 color = (ceiling ? vec3(0.50, 0.50, 0.51) : vec3(0.31, 0.30, 0.29)) * (1.0 - 0.35 * corner);
  color = mix(vec3(0.10, 0.075, 0.06), color, smoothstep(-0.25, 0.1, direction.z)) * u_fill;

  // The light keeps the same total strength whatever its shape and size.
  vec3 side = normalize(vec3(-u_lightDirection.y, u_lightDirection.x, 1e-4));
  vec3 up = cross(u_lightDirection, side);
  float ahead = dot(direction, u_lightDirection);
  vec2 across = vec2(dot(direction, side), dot(direction, up)) / max(ahead, 1e-3);
  float halfWidth = 0.03 + u_lightSize * 0.55;
  float lit = 0.0;
  float area = 1.0;

  if (u_room == 1) {
    vec2 size = vec2(halfWidth, halfWidth * 1.35);
    vec2 inside = smoothstep(vec2(0.0), vec2(0.012), size - abs(across));
    vec2 bars = smoothstep(vec2(0.035), vec2(0.06), abs(across) / halfWidth);
    lit = inside.x * inside.y * bars.x * bars.y;
    area = 4.0 * size.x * size.y * 0.91;

    // More sky shows at the top of the window than at the bottom.
    lit *= 1.0 + 0.3 * across.y / size.y;
  } else {
    float radius = halfWidth * 0.8;
    lit = smoothstep(radius, radius - 0.012, length(across));
    area = PI * radius * radius;
  }

  color += ahead > 0.0 ? u_lightColor * lit * PI / area : vec3(0.0);

  o_color = vec4(color * besideCamera(direction), 1.0);
}`;

const PHOTO_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_color;
uniform sampler2D u_photo;
uniform vec3 u_windowDirection;
uniform vec3 u_windowLight;
uniform vec3 u_roomLight;
uniform vec3 u_lightDirection;
uniform vec3 u_lightColor;
uniform float u_lightSize;
uniform float u_fill;
${FACE_DIRECTION}
${CAMERA}

const float PI = 3.14159265;

// The photo's window is so wide that a water film reflects it as dull grey. White glints need a small, bright source.
const float LAMP_SHARE = 0.75;

mat3 facing(vec3 forward) {
  vec3 side = normalize(vec3(-forward.y, forward.x, 0.0));
  return mat3(forward, side, cross(forward, side));
}

void main() {
  vec3 direction = faceDirection(v_uv);

  // Turns and tilts the whole room until its window is where the light is, as if the sheet were held
  // at an angle to a real window.
  vec3 inRoom = facing(u_windowDirection) * (transpose(facing(u_lightDirection)) * direction);
  vec2 across = vec2(-atan(inRoom.y, inRoom.x) / (2.0 * PI), 0.5 - asin(clamp(inRoom.z, -1.0, 1.0)) / PI);
  vec4 seen = textureLod(u_photo, across, 0.0);

  // The window gives as much light as the drawn one, and the rest of the room as much as the plain room.
  vec3 window = u_lightColor * (1.0 - LAMP_SHARE) * PI / u_windowLight;
  vec3 room = vec3(0.40, 0.405, 0.42) * u_fill / u_roomLight;
  // Curved ink squeezes dark parts of the walls into squiggles and bright ones into outlines, so only their broad tone is kept.
  vec3 walls = min(textureLod(u_photo, across, 7.0).rgb * room, vec3(0.25) * u_fill);
  vec3 color = walls + seen.rgb * window * seen.a;

  float radius = (0.03 + u_lightSize * 0.55) * 0.8;
  float ahead = dot(direction, u_lightDirection);
  float offCentre = length(cross(direction, u_lightDirection)) / max(ahead, 1e-3);
  float lamp = ahead > 0.0 ? smoothstep(radius, radius - 0.012, offCentre) : 0.0;
  color += u_lightColor * LAMP_SHARE * lamp / (radius * radius);

  o_color = vec4(color * besideCamera(direction), 1.0);
}`;

const BLUR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_color;
uniform samplerCube u_source;
uniform float u_roughness;
uniform float u_faceSize;
${FACE_DIRECTION}

const int SAMPLES = 64;
const float PI = 3.14159265;

void main() {
  vec3 normal = faceDirection(v_uv);
  vec3 side = normalize(cross(abs(normal.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0), normal));
  vec3 up = cross(normal, side);
  float spread = u_roughness * u_roughness;
  vec3 total = vec3(0.0);
  float weight = 0.0;

  // Samples the same GGX lobe the surfaces use, reading blurrier copies where samples are sparse.
  for (int index = 0; index < SAMPLES; index++) {
    float u = (float(index) + 0.5) / float(SAMPLES);
    float angle = float(index) * 2.399963;
    float cosine = sqrt((1.0 - u) / (1.0 + (spread - 1.0) * u));
    float sine = sqrt(1.0 - cosine * cosine);
    vec3 halfway = side * cos(angle) * sine + up * sin(angle) * sine + normal * cosine;
    vec3 direction = reflect(-normal, halfway);
    float facing = dot(normal, direction);

    if (facing > 0.0) {
      float lobe = cosine * cosine * (spread - 1.0) + 1.0;
      float chance = spread / (PI * lobe * lobe) / 4.0;
      float sampleAngle = 1.0 / (float(SAMPLES) * chance);
      float texelAngle = 4.0 * PI / (6.0 * u_faceSize * u_faceSize);
      float level = max(0.0, 0.5 * log2(sampleAngle / texelAngle) + 0.5);
      total += textureLod(u_source, direction, level).rgb * facing;
      weight += facing;
    }
  }

  o_color = vec4(total / max(weight, 1e-4), 1.0);
}`;

function createCubemap(gl, levels) {
  const texture = gl.createTexture();

  gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
  gl.texStorage2D(gl.TEXTURE_CUBE_MAP, levels, gl.RGBA16F, FACE_SIZE, FACE_SIZE);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  return texture;
}

function createPhotoTexture(gl, { width, height, pixels }) {
  const texture = createTexture(gl, width, height, gl.RGBA16F, { filter: gl.LINEAR, mipmaps: true });

  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);
  gl.generateMipmap(gl.TEXTURE_2D);

  return texture;
}

/**
 * The room that shiny surfaces reflect, as a cubemap with a blurred copy for each roughness.
 * The window or lamp in it sits where the light is, so it is redrawn only when the light changes.
 */
export class ReflectedRoom {
  constructor(gl, onPhotoLoaded) {
    this.gl = gl;
    this.onPhotoLoaded = onPhotoLoaded;
    this.photo = null;
    /** Settles once the photo is ready or has failed, or null if none is needed. */
    this.loading = null;
    this.photoProgram = createProgram(gl, FULLSCREEN_VERTEX, PHOTO_FRAGMENT);
    this.roomProgram = createProgram(gl, FULLSCREEN_VERTEX, ROOM_FRAGMENT);
    this.blurProgram = createProgram(gl, FULLSCREEN_VERTEX, BLUR_FRAGMENT);
    this.source = createCubemap(gl, Math.log2(FACE_SIZE) + 1);
    this.texture = createCubemap(gl, BLUR_LEVELS);
    this.framebuffer = gl.createFramebuffer();
    this.emptyArray = gl.createVertexArray();
    this.drawnFor = "";
  }

  update({ u_room, u_lightDirection, u_lightColor, u_lightSize, u_fill }) {
    const studio = ROOMS[u_room] === "studio";

    if (studio && !this.loading) {
      this.loading = this.requestPhoto();
    }

    // The drawn window stands in until the photo has loaded.
    const photo = studio ? this.photo : null;
    const light = {
      u_room: studio ? ROOMS.indexOf("window") : u_room,
      u_lightDirection,
      u_lightColor,
      u_lightSize,
      u_fill,
    };
    const description = JSON.stringify([light, Boolean(photo)]);

    if (ROOMS[u_room] === "plain" || description === this.drawnFor) {
      return;
    }

    const { gl } = this;

    gl.bindVertexArray(this.emptyArray);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);

    if (photo) {
      this.drawFaces(this.photoProgram, this.source, 0, { ...light, ...photo });
    } else {
      this.drawFaces(this.roomProgram, this.source, 0, light);
    }

    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.source);
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);

    for (let level = 0; level < BLUR_LEVELS; level += 1) {
      this.drawFaces(this.blurProgram, this.texture, level, {
        u_source: this.source,
        u_roughness: SHARPEST_ROUGHNESS * 2 ** level,
        u_faceSize: FACE_SIZE,
      });
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.drawnFor = description;
  }

  async requestPhoto() {
    try {
      const photo = await loadRoomPhoto(STUDIO_PHOTO);

      this.photo = {
        u_photo: createPhotoTexture(this.gl, photo),
        u_windowDirection: photo.windowDirection,
        u_windowLight: photo.windowLight,
        u_roomLight: photo.roomLight,
      };
      this.onPhotoLoaded();
    } catch (error) {
      console.error("Reflecting the drawn window instead of the studio photo.", error);
    }
  }

  drawFaces(program, texture, level, uniforms) {
    const { gl } = this;
    const size = FACE_SIZE >> level;

    gl.viewport(0, 0, size, size);
    gl.useProgram(program.program);

    for (let face = 0; face < 6; face += 1) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, texture, level);
      setUniforms(gl, program, { ...uniforms, u_face: face });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }
}
