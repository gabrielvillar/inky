export const FULLSCREEN_VERTEX = `#version 300 es
out vec2 v_uv;

void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    throw new Error(`Shader failed to compile: ${gl.getShaderInfoLog(shader)}`);
  }

  return shader;
}

const programs = new WeakMap();

/** Simulations on the same canvas share their programs, as compiling takes far longer than anything else. */
export function createProgram(gl, vertexSource, fragmentSource) {
  const known = programs.get(gl) ?? new Map();
  const source = vertexSource + fragmentSource;

  if (!known.has(source)) {
    known.set(source, compileProgram(gl, vertexSource, fragmentSource));
    programs.set(gl, known);
  }

  return known.get(source);
}

function compileProgram(gl, vertexSource, fragmentSource) {
  const program = gl.createProgram();
  gl.attachShader(program, compileShader(gl, gl.VERTEX_SHADER, vertexSource));
  gl.attachShader(program, compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource));
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`Program failed to link: ${gl.getProgramInfoLog(program)}`);
  }

  const uniforms = new Map();
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);

  for (let index = 0; index < count; index += 1) {
    const { name, type } = gl.getActiveUniform(program, index);
    // Arrays are listed by their first item.
    uniforms.set(name.replace("[0]", ""), { location: gl.getUniformLocation(program, name), type });
  }

  return { program, uniforms };
}

/** Sets uniforms by name. Textures are passed as WebGLTexture and get units in order. */
export function setUniforms(gl, { uniforms }, values) {
  let unit = 0;

  for (const [name, value] of Object.entries(values)) {
    const uniform = uniforms.get(name);

    if (!uniform) {
      continue;
    }

    if (uniform.type === gl.SAMPLER_2D || uniform.type === gl.SAMPLER_CUBE) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(uniform.type === gl.SAMPLER_2D ? gl.TEXTURE_2D : gl.TEXTURE_CUBE_MAP, value);
      gl.uniform1i(uniform.location, unit);
      unit += 1;
    } else if (uniform.type === gl.INT || uniform.type === gl.BOOL) {
      gl.uniform1i(uniform.location, value);
    } else if (uniform.type === gl.FLOAT && Array.isArray(value)) {
      gl.uniform1fv(uniform.location, value);
    } else if (uniform.type === gl.FLOAT) {
      gl.uniform1f(uniform.location, value);
    } else if (uniform.type === gl.FLOAT_VEC2) {
      gl.uniform2fv(uniform.location, value);
    } else if (uniform.type === gl.FLOAT_VEC3) {
      gl.uniform3fv(uniform.location, value);
    } else if (uniform.type === gl.FLOAT_VEC4) {
      gl.uniform4fv(uniform.location, value);
    } else {
      throw new Error(`Unsupported uniform type for ${name}`);
    }
  }
}

export function createTexture(gl, width, height, internalFormat, { filter = gl.NEAREST, mipmaps = false } = {}) {
  const texture = gl.createTexture();
  const levels = mipmaps ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, levels, internalFormat, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  return texture;
}

export function createTarget(gl, textures, { check = false } = {}) {
  const framebuffer = gl.createFramebuffer();
  const attachments = [];

  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);

  for (let index = 0; index < textures.length; index += 1) {
    const attachment = gl.COLOR_ATTACHMENT0 + index;
    gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, textures[index], 0);
    attachments.push(attachment);
  }

  gl.drawBuffers(attachments);

  if (check) {
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

    if (status !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      throw new Error(`This GPU cannot draw to the ink textures (status ${status})`);
    }
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  return { framebuffer, textures };
}

/**
 * Tests a format combination with 1x1 textures, once, instead of calling checkFramebufferStatus on every large
 * target. On some drivers checking a full target forces it to be allocated and cleared synchronously, which
 * turned every grid resize into a second-long stall.
 */
export function checkTargetSupport(gl, formats) {
  const textures = formats.map((format) => createTexture(gl, 1, 1, format));
  const framebuffer = gl.createFramebuffer();
  let status = gl.FRAMEBUFFER_COMPLETE;

  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);

    for (let index = 0; index < textures.length; index += 1) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, textures[index], 0);
    }

    gl.drawBuffers(textures.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
    status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    for (const texture of textures) {
      gl.deleteTexture(texture);
    }
  }

  if (status !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
    throw new Error(`This GPU cannot draw to the ink textures (status ${status})`);
  }
}

export function deleteTarget(gl, target) {
  gl.deleteFramebuffer(target.framebuffer);

  for (const texture of target.textures) {
    gl.deleteTexture(texture);
  }
}
