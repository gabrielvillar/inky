import { createTarget, createTexture, deleteTarget } from "./gl.js";

/** Values for every cell of the sheet that most drawings never need. They take up a single cell until there is something to put in them. */
export class SheetLayer {
  /** Takes up to four texture formats. */
  constructor(gl, formats, textureOptions = {}) {
    this.gl = gl;
    this.formats = formats;
    this.textureOptions = textureOptions;
    this.size = [1, 1];
    this.hasRoom = false;
    this.target = this.createTarget();
  }

  get textures() {
    return this.target.textures;
  }

  createTarget() {
    const { gl, formats, textureOptions } = this;
    const [width, height] = this.hasRoom ? this.size : [1, 1];

    return createTarget(gl, formats.map((format) => createTexture(gl, width, height, format, textureOptions)));
  }

  /** Follows a grid of another size. `copy` draws the old textures into a target; without it, the layer is blank afterwards. */
  resize(width, height, copy = null) {
    this.size = [width, height];

    if (!this.hasRoom) {
      return;
    }

    const { gl, target } = this;

    this.target = this.createTarget();
    copy?.(target.textures, this.target);
    deleteTarget(gl, target);
  }

  /** Call before drawing into the layer. New room is blank. */
  makeRoom() {
    if (!this.hasRoom) {
      deleteTarget(this.gl, this.target);
      this.hasRoom = true;
      this.target = this.createTarget();
    }
  }

  blank() {
    const { gl } = this;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Gives the memory back. */
  release() {
    if (this.hasRoom) {
      deleteTarget(this.gl, this.target);
      this.hasRoom = false;
      this.target = this.createTarget();
    }
  }
}
