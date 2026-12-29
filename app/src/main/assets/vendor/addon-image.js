/*! @xterm/addon-image 0.9.0 / xterm 6.0.0 (f447274). MIT, see image-LICENSE.txt. Pocket subset: bounded cell storage and cursor-preserving placement. sixel 0.1.0 JS with bounded bands, repeats, params and palette fixes. */
var PocketImageAddon = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // PocketImageAddon
  var entry_exports = {};
  __export(entry_exports, {
    ImageStorage: () => ImageStorage,
    SixelDecoder: () => SixelDecoder,
    imageType: () => imageType
  });

  // @xterm/xterm/src/common/buffer/Constants.ts
  var DEFAULT_COLOR = 0;
  var DEFAULT_ATTR = 0 << 18 | DEFAULT_COLOR << 9 | 256 << 0;

  // @xterm/addon-image/src/ImageStorage.ts (adapted)
  var ExtendedAttrsImage = class _ExtendedAttrsImage {
    constructor(ext = 0, urlId = 0, imageId = -1, tileId = -1) {
      this.imageId = imageId;
      this.tileId = tileId;
      this._ext = ext;
      this._urlId = urlId;
    }
    _ext = 0;
    get ext() {
      if (this._urlId) {
        return this._ext & ~469762048 /* UNDERLINE_STYLE */ | this.underlineStyle << 26;
      }
      return this._ext;
    }
    set ext(value) {
      this._ext = value;
    }
    get underlineStyle() {
      if (this._urlId) {
        return 5 /* DASHED */;
      }
      return (this._ext & 469762048 /* UNDERLINE_STYLE */) >> 26;
    }
    set underlineStyle(value) {
      this._ext &= ~469762048 /* UNDERLINE_STYLE */;
      this._ext |= value << 26 & 469762048 /* UNDERLINE_STYLE */;
    }
    get underlineColor() {
      return this._ext & (50331648 /* CM_MASK */ | 16777215 /* RGB_MASK */);
    }
    set underlineColor(value) {
      this._ext &= ~(50331648 /* CM_MASK */ | 16777215 /* RGB_MASK */);
      this._ext |= value & (50331648 /* CM_MASK */ | 16777215 /* RGB_MASK */);
    }
    get underlineVariantOffset() {
      const val = (this._ext & 3758096384 /* VARIANT_OFFSET */) >> 29;
      if (val < 0) {
        return val ^ 4294967288;
      }
      return val;
    }
    set underlineVariantOffset(value) {
      this._ext &= ~3758096384 /* VARIANT_OFFSET */;
      this._ext |= value << 29 & 3758096384 /* VARIANT_OFFSET */;
    }
    _urlId = 0;
    get urlId() {
      return this._urlId;
    }
    set urlId(value) {
      this._urlId = value;
    }
    clone() {
      return new _ExtendedAttrsImage(this._ext, this._urlId, this.imageId, this.tileId);
    }
    isEmpty() {
      return this.underlineStyle === 0 /* NONE */ && this._urlId === 0 && this.imageId === -1;
    }
  };
  var EMPTY_ATTRS = new ExtendedAttrsImage();
  var ImageStorage = class {
    constructor(_terminal, _renderer, _opts) {
      this._terminal = _terminal;
      this._renderer = _renderer;
      this._opts = _opts;
      try {
        this.setLimit(this._opts.storageLimit);
      } catch (e) {
        console.error(e.message);
        console.warn(`storageLimit is set to ${this.getLimit()} MB`);
      }
      this._viewportMetrics = {
        cols: this._terminal.cols,
        rows: this._terminal.rows
      };
    }
    // storage
    _images = /* @__PURE__ */ new Map();
    // last used id
    _lastId = 0;
    // last evicted id
    _lowestId = 0;
    // whether a full clear happened before
    _fullyCleared = false;
    // whether render should do a full clear
    _needsFullClear = false;
    // hard limit of stored pixels (fallback limit of 10 MB)
    _pixelLimit = 25e5;
    _viewportMetrics;
    dispose() {
      this.reset();
    }
    reset() {
      var _a;
      for (const spec of this._images.values()) {
        (_a = spec.marker) == null ? void 0 : _a.dispose();
      }
      for (const id of this._images.keys()) this._delImg(id);
      this._renderer.clearAll();
    }
    getLimit() {
      return this._pixelLimit * 4 / 1e6;
    }
    setLimit(value) {
      if (value < 0.5 || value > 1e3) {
        throw RangeError("invalid storageLimit, should be at least 0.5 MB and not exceed 1G");
      }
      this._pixelLimit = value / 4 * 1e6 >>> 0;
      this._evictOldest(0);
    }
    getUsage() {
      return this._getStoredPixels() * 4 / 1e6;
    }
    _getStoredPixels() {
      let storedPixels = 0;
      for (const spec of this._images.values()) {
        if (spec.orig) {
          storedPixels += spec.orig.width * spec.orig.height;
          if (spec.actual && spec.actual !== spec.orig) {
            storedPixels += spec.actual.width * spec.actual.height;
          }
        }
      }
      return storedPixels;
    }
    _delImg(id) {
      const spec = this._images.get(id);
      this._images.delete(id);
      if (spec) this._opts.onRelease(spec);
      if (spec && window.ImageBitmap && spec.orig instanceof ImageBitmap) {
        spec.orig.close();
      }
    }
    /**
     * Wipe canvas and images on alternate buffer.
     */
    wipeAlternate() {
      var _a;
      const zero = [];
      for (const [id, spec] of this._images.entries()) {
        if (spec.bufferType === "alternate") {
          (_a = spec.marker) == null ? void 0 : _a.dispose();
          zero.push(id);
        }
      }
      for (const id of zero) {
        this._delImg(id);
      }
      this._needsFullClear = true;
      this._fullyCleared = false;
    }
    /**
     * Method to add an image to the storage.
     */
    addImage(img, cols, rows, moveCursor) {
      var _a;
      this._evictOldest(img.width * img.height);
      const imageId = ++this._lastId;
      const buffer = this._terminal._core.buffer;
      const termCols = this._terminal.cols;
      const termRows = this._terminal.rows;
      const originX = buffer.x;
      const originY = buffer.y;
      let offset = originX;
      let tileCount = 0;
      this._terminal._core._inputHandler._dirtyRowTracker.markDirty(buffer.y);
      for (let row = 0; row < rows; ++row) {
        const line = buffer.lines.get(buffer.y + buffer.ybase);
        for (let col = 0; col < cols; ++col) {
          if (offset + col >= termCols) break;
          this._writeToCell(line, offset + col, imageId, row * cols + col);
          tileCount++;
        }
        if (moveCursor) {
          if (row < rows - 1) this._terminal._core._inputHandler.lineFeed();
        } else {
          if (buffer.y >= termRows - 1) break;
          buffer.y++;
        }
        buffer.x = offset;
      }
      this._terminal._core._inputHandler._dirtyRowTracker.markDirty(buffer.y);
      if (moveCursor) {
        buffer.x = offset;
      } else {
        buffer.x = originX;
        buffer.y = originY;
      }
      const zero = [];
      for (const [id, spec] of this._images.entries()) {
        if (spec.tileCount < 1) {
          (_a = spec.marker) == null ? void 0 : _a.dispose();
          zero.push(id);
        }
      }
      for (const id of zero) {
        this._delImg(id);
      }
      const endMarker = this._terminal.registerMarker(moveCursor ? 0 : Math.min(rows - 1, termRows - originY - 1));
      endMarker == null ? void 0 : endMarker.onDispose(() => {
        const spec = this._images.get(imageId);
        if (spec) {
          this._delImg(imageId);
        }
      });
      if (this._terminal.buffer.active.type === "alternate") {
        this._evictOnAlternate();
      }
      const imgSpec = {
        orig: img,
        cols,
        rows,
        actual: img,
        marker: endMarker || void 0,
        tileCount,
        bufferType: this._terminal.buffer.active.type
      };
      this._images.set(imageId, imgSpec);
      return imageId;
    }
    /**
     * Render method. Collects buffer information and triggers
     * canvas updates.
     */
    // TODO: Should we move this to the ImageRenderer?
    render(range) {
      if (!this._renderer.canvas && this._images.size) {
        this._renderer.insertLayerToDom();
        if (!this._renderer.canvas) {
          return;
        }
      }
      this._renderer.rescaleCanvas();
      if (!this._images.size) {
        if (!this._fullyCleared) {
          this._renderer.clearAll();
          this._fullyCleared = true;
          this._needsFullClear = false;
        }
        if (this._renderer.canvas) {
          this._renderer.removeLayerFromDom();
        }
        return;
      }
      if (this._needsFullClear) {
        this._renderer.clearAll();
        this._fullyCleared = true;
        this._needsFullClear = false;
      }
      const { start, end } = range;
      const buffer = this._terminal._core.buffer;
      const cols = this._terminal._core.cols;
      this._renderer.clearLines(start, end);
      for (let row = start; row <= end; ++row) {
        const line = buffer.lines.get(row + buffer.ydisp);
        if (!line) return;
        for (let col = 0; col < cols; ++col) {
          if (line.getBg(col) & 268435456 /* HAS_EXTENDED */) {
            let e = line._extendedAttrs[col] || EMPTY_ATTRS;
            const imageId = e.imageId;
            if (imageId === void 0 || imageId === -1) {
              continue;
            }
            const imgSpec = this._images.get(imageId);
            if (e.tileId !== -1) {
              const startTile = e.tileId;
              const startCol = col;
              let count = 1;
              while (++col < cols && line.getBg(col) & 268435456 /* HAS_EXTENDED */ && (e = line._extendedAttrs[col] || EMPTY_ATTRS) && e.imageId === imageId && e.tileId === startTile + count) {
                count++;
              }
              col--;
              if (imgSpec) {
                if (imgSpec.actual) {
                  this._renderer.draw(imgSpec, startTile, startCol, row, count);
                }
              } else if (this._opts.showPlaceholder) {
                this._renderer.drawPlaceholder(startCol, row, count);
              }
              this._fullyCleared = false;
            }
          }
        }
      }
    }
    imageAt(col, row) {
      var _a, _b;
      const buffer = this._terminal._core.buffer;
      const line = buffer.lines.get(row + buffer.ydisp);
      if (!line || !(line.getBg(col) & 268435456 /* HAS_EXTENDED */)) return null;
      return ((_b = this._images.get((_a = line._extendedAttrs[col]) == null ? void 0 : _a.imageId)) == null ? void 0 : _b.orig) || null;
    }
    remove(id) {
      var _a, _b;
      (_b = (_a = this._images.get(id)) == null ? void 0 : _a.marker) == null ? void 0 : _b.dispose();
      this._delImg(id);
    }
    _evictOldest(room) {
      var _a;
      const used = this._getStoredPixels();
      let current = used;
      while ((this._pixelLimit < current + room || this._images.size >= 128) && this._images.size) {
        const oldest = this._images.keys().next().value;
        const spec = this._images.get(oldest);
        if (spec && spec.orig) {
          current -= spec.orig.width * spec.orig.height;
          if (spec.actual && spec.orig !== spec.actual) {
            current -= spec.actual.width * spec.actual.height;
          }
          (_a = spec.marker) == null ? void 0 : _a.dispose();
          this._delImg(oldest);
        }
      }
      return used - current;
    }
    _writeToCell(line, x, imageId, tileId) {
      if (line._data[x * 3 /* SIZE */ + 2 /* BG */] & 268435456 /* HAS_EXTENDED */) {
        const old = line._extendedAttrs[x];
        if (old) {
          if (old.imageId !== void 0) {
            const oldSpec = this._images.get(old.imageId);
            if (oldSpec) {
              oldSpec.tileCount--;
            }
            old.imageId = imageId;
            old.tileId = tileId;
            return;
          }
          line._extendedAttrs[x] = new ExtendedAttrsImage(old.ext, old.urlId, imageId, tileId);
          return;
        }
      }
      line._data[x * 3 /* SIZE */ + 2 /* BG */] |= 268435456 /* HAS_EXTENDED */;
      line._extendedAttrs[x] = new ExtendedAttrsImage(0, 0, imageId, tileId);
    }
    _evictOnAlternate() {
      var _a, _b;
      for (const spec of this._images.values()) {
        if (spec.bufferType === "alternate") {
          spec.tileCount = 0;
        }
      }
      const buffer = this._terminal._core.buffer;
      for (let y = 0; y < this._terminal.rows; ++y) {
        const line = buffer.lines.get(y);
        if (!line) {
          continue;
        }
        for (let x = 0; x < this._terminal.cols; ++x) {
          if (line._data[x * 3 /* SIZE */ + 2 /* BG */] & 268435456 /* HAS_EXTENDED */) {
            const imgId = (_a = line._extendedAttrs[x]) == null ? void 0 : _a.imageId;
            if (imgId) {
              const spec = this._images.get(imgId);
              if (spec) {
                spec.tileCount++;
              }
            }
          }
        }
      }
      const zero = [];
      for (const [id, spec] of this._images.entries()) {
        if (spec.bufferType === "alternate" && !spec.tileCount) {
          (_b = spec.marker) == null ? void 0 : _b.dispose();
          zero.push(id);
        }
      }
      for (const id of zero) {
        this._delImg(id);
      }
    }
  };

  // @xterm/addon-image/src/IIPMetrics.ts
  var UNSUPPORTED_TYPE = {
    mime: "unsupported",
    width: 0,
    height: 0
  };
  function imageType(d) {
    if (d.length < 24) {
      return UNSUPPORTED_TYPE;
    }
    const d32 = new Uint32Array(d.buffer, d.byteOffset, 6);
    if (d32[0] === 1196314761 && d32[1] === 169478669 && d32[3] === 1380206665) {
      return {
        mime: "image/png",
        width: d[16] << 24 | d[17] << 16 | d[18] << 8 | d[19],
        height: d[20] << 24 | d[21] << 16 | d[22] << 8 | d[23]
      };
    }
    if (d[0] === 255 && d[1] === 216 && d[2] === 255) {
      const [width, height] = jpgSize(d);
      return { mime: "image/jpeg", width, height };
    }
    if (d32[0] === 944130375 && (d[4] === 55 || d[4] === 57) && d[5] === 97) {
      return {
        mime: "image/gif",
        width: d[7] << 8 | d[6],
        height: d[9] << 8 | d[8]
      };
    }
    return UNSUPPORTED_TYPE;
  }
  function jpgSize(d) {
    const len = d.length;
    let i = 4;
    let blockLength = d[i] << 8 | d[i + 1];
    while (true) {
      i += blockLength;
      if (i >= len) {
        return [0, 0];
      }
      if (d[i] !== 255) {
        return [0, 0];
      }
      if (d[i + 1] === 192 || d[i + 1] === 194) {
        if (i + 8 < len) {
          return [
            d[i + 7] << 8 | d[i + 8],
            d[i + 5] << 8 | d[i + 6]
          ];
        }
        return [0, 0];
      }
      i += 2;
      blockLength = d[i] << 8 | d[i + 1];
    }
  }

  // sixel/src/Colors.ts
  var BIG_ENDIAN = new Uint8Array(new Uint32Array([4278190080]).buffer)[0] === 255;
  function toRGBA8888(r2, g, b, a = 255) {
    return BIG_ENDIAN ? ((r2 & 255) << 24 | (g & 255) << 16 | b % 255 << 8 | a & 255) >>> 0 : ((a & 255) << 24 | (b & 255) << 16 | (g & 255) << 8 | r2 & 255) >>> 0;
  }
  function hue2rgb(p, q, t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  }
  function hlsToRgb(h, l, s) {
    let r2;
    let g;
    let b;
    if (s === 0) {
      r2 = g = b = l;
    } else {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r2 = hue2rgb(p, q, h + 1 / 3);
      g = hue2rgb(p, q, h);
      b = hue2rgb(p, q, h - 1 / 3);
    }
    return BIG_ENDIAN ? (Math.round(r2 * 255) << 24 | Math.round(g * 255) << 16 | Math.round(b * 255) << 8 | 255) >>> 0 : (4278190080 | Math.round(b * 255) << 16 | Math.round(g * 255) << 8 | Math.round(r2 * 255)) >>> 0;
  }
  function normalizeRGB(r2, g, b) {
    return BIG_ENDIAN ? (Math.round(r2 / 100 * 255) << 24 | Math.round(g / 100 * 255) << 16 | Math.round(b / 100 * 255) << 8 | 255) >>> 0 : (4278190080 | Math.round(b / 100 * 255) << 16 | Math.round(g / 100 * 255) << 8 | Math.round(r2 / 100 * 255)) >>> 0;
  }
  function normalizeHLS(h, l, s) {
    return hlsToRgb((h + 240) / 360 - 1, l / 100, s / 100);
  }
  var PALETTE_VT340_COLOR = [
    normalizeRGB(0, 0, 0),
    normalizeRGB(20, 20, 80),
    normalizeRGB(80, 13, 13),
    normalizeRGB(20, 80, 20),
    normalizeRGB(80, 20, 80),
    normalizeRGB(20, 80, 80),
    normalizeRGB(80, 80, 20),
    normalizeRGB(53, 53, 53),
    normalizeRGB(26, 26, 26),
    normalizeRGB(33, 33, 60),
    normalizeRGB(60, 26, 26),
    normalizeRGB(33, 60, 33),
    normalizeRGB(60, 33, 60),
    normalizeRGB(33, 60, 60),
    normalizeRGB(60, 60, 33),
    normalizeRGB(80, 80, 80)
  ];
  var PALETTE_VT340_GREY = [
    normalizeRGB(0, 0, 0),
    normalizeRGB(13, 13, 13),
    normalizeRGB(26, 26, 26),
    normalizeRGB(40, 40, 40),
    normalizeRGB(6, 6, 6),
    normalizeRGB(20, 20, 20),
    normalizeRGB(33, 33, 33),
    normalizeRGB(46, 46, 46),
    normalizeRGB(0, 0, 0),
    normalizeRGB(13, 13, 13),
    normalizeRGB(26, 26, 26),
    normalizeRGB(40, 40, 40),
    normalizeRGB(6, 6, 6),
    normalizeRGB(20, 20, 20),
    normalizeRGB(33, 33, 33),
    normalizeRGB(46, 46, 46)
  ];
  var PALETTE_ANSI_256 = (() => {
    const p = [
      toRGBA8888(0, 0, 0),
      toRGBA8888(205, 0, 0),
      toRGBA8888(0, 205, 0),
      toRGBA8888(205, 205, 0),
      toRGBA8888(0, 0, 238),
      toRGBA8888(205, 0, 205),
      toRGBA8888(0, 250, 205),
      toRGBA8888(229, 229, 229),
      toRGBA8888(127, 127, 127),
      toRGBA8888(255, 0, 0),
      toRGBA8888(0, 255, 0),
      toRGBA8888(255, 255, 0),
      toRGBA8888(92, 92, 255),
      toRGBA8888(255, 0, 255),
      toRGBA8888(0, 255, 255),
      toRGBA8888(255, 255, 255)
    ];
    const d = [0, 95, 135, 175, 215, 255];
    for (let r2 = 0; r2 < 6; ++r2) {
      for (let g = 0; g < 6; ++g) {
        for (let b = 0; b < 6; ++b) {
          p.push(toRGBA8888(d[r2], d[g], d[b]));
        }
      }
    }
    for (let v = 8; v <= 238; v += 10) {
      p.push(toRGBA8888(v, v, v));
    }
    return p;
  })();
  var DEFAULT_BACKGROUND = toRGBA8888(0, 0, 0, 255);

  // sixel/src/BoundedSixel.ts
  var OFFSETS = [];
  for (let i = 0; i < 64; ++i) {
    const indices = [];
    if (i & 1) indices.push(0);
    if (i & 2) indices.push(1);
    if (i & 4) indices.push(2);
    if (i & 8) indices.push(3);
    if (i & 16) indices.push(4);
    if (i & 32) indices.push(5);
    OFFSETS.push(indices);
  }
  var SixelBand = class {
    constructor(length = 4) {
      this.cursor = 0;
      this.width = 0;
      this.data = new Uint32Array(length * 6);
    }
    /**
     * Get current memory usage of the band.
     */
    get memUsage() {
      return this.data.length * 4;
    }
    /**
     * Calculate real band height from pixels set.
     */
    getHeight() {
      for (let row = 5; row >= 0; --row) {
        const end = this.width * 6 + row;
        for (let pos = row; pos < end; pos += 6) {
          if (this.data[pos]) {
            return row + 1;
          }
        }
      }
      return 0;
    }
    /**
     * Put a sixel to the band.
     * Called by the parser for any data byte of the sixel stream.
     */
    put(code, color, repeat) {
      if (repeat > 4096 - this.cursor) throw RangeError("SIXEL width");
      let pos = this.cursor * 6;
      const lastPos = pos + repeat * 6 - 6;
      if (lastPos >= this.data.length) {
        let length = this.data.length;
        while (lastPos >= (length *= 2)) ;
        const data = new Uint32Array(length);
        data.set(this.data);
        this.data = data;
      }
      this.cursor += repeat;
      this.width = Math.max(this.width, this.cursor);
      if (code) {
        const t = OFFSETS[code];
        const l = t.length;
        while (repeat--) {
          for (let i = 0; i < l; ++i) {
            this.data[pos + t[i]] = color;
          }
          pos += 6;
        }
      }
    }
    /**
     * Copy a single row of pixels to `target`.
     * Low level method to access the band's image data.
     * Not for direct usage (no bound checks), use `SixelImage.toImageData` instead.
     */
    copyPixelRow(target, offset, row, start, length) {
      const end = Math.min(this.width, start + length);
      let sOffset = start * 6 + row;
      let pixel = 0;
      for (let i = start; i < end; ++i) {
        if (pixel = this.data[sOffset]) {
          target[offset + i] = pixel;
        }
        sOffset += 6;
      }
    }
  };
  function r(low, high) {
    let c = high - low;
    const arr = new Array(c);
    while (c--) {
      arr[c] = --high;
    }
    return arr;
  }
  var TransitionTable = class {
    constructor(length) {
      this.table = new Uint8Array(length);
    }
    add(code, state, action, next) {
      this.table[state << 7 | code] = action << 4 | next;
    }
    addMany(codes, state, action, next) {
      for (let i = 0; i < codes.length; i++) {
        this.table[state << 7 | codes[i]] = action << 4 | next;
      }
    }
  };
  var SIXEL_TABLE = (() => {
    const table = new TransitionTable(512);
    const states = r(0 /* DATA */, 3 /* COLOR */ + 1);
    let state;
    for (state in states) {
      table.addMany(r(0, 128), state, 0 /* IGNORE */, state);
    }
    table.addMany(r(63, 127), 0 /* DATA */, 1 /* DRAW */, 0 /* DATA */);
    table.add(33, 0 /* DATA */, 0 /* IGNORE */, 1 /* COMPRESSION */);
    table.add(34, 0 /* DATA */, 0 /* IGNORE */, 2 /* ATTR */);
    table.add(35, 0 /* DATA */, 0 /* IGNORE */, 3 /* COLOR */);
    table.add(36, 0 /* DATA */, 2 /* CR */, 0 /* DATA */);
    table.add(45, 0 /* DATA */, 3 /* LF */, 0 /* DATA */);
    table.addMany(r(48, 58), 1 /* COMPRESSION */, 5 /* STORE_PARAM */, 1 /* COMPRESSION */);
    table.addMany(r(63, 127), 1 /* COMPRESSION */, 4 /* REPEATED_DRAW */, 0 /* DATA */);
    table.add(33, 1 /* COMPRESSION */, 6 /* SHIFT_PARAM */, 1 /* COMPRESSION */);
    table.addMany(r(48, 58), 2 /* ATTR */, 5 /* STORE_PARAM */, 2 /* ATTR */);
    table.add(59, 2 /* ATTR */, 6 /* SHIFT_PARAM */, 2 /* ATTR */);
    table.addMany(r(63, 127), 2 /* ATTR */, 7 /* APPLY_PARAM */, 0 /* DATA */);
    table.add(33, 2 /* ATTR */, 7 /* APPLY_PARAM */, 1 /* COMPRESSION */);
    table.add(34, 2 /* ATTR */, 7 /* APPLY_PARAM */, 2 /* ATTR */);
    table.add(35, 2 /* ATTR */, 7 /* APPLY_PARAM */, 3 /* COLOR */);
    table.add(36, 2 /* ATTR */, 7 /* APPLY_PARAM */, 0 /* DATA */);
    table.add(45, 2 /* ATTR */, 7 /* APPLY_PARAM */, 0 /* DATA */);
    table.addMany(r(48, 58), 3 /* COLOR */, 5 /* STORE_PARAM */, 3 /* COLOR */);
    table.add(59, 3 /* COLOR */, 6 /* SHIFT_PARAM */, 3 /* COLOR */);
    table.addMany(r(63, 127), 3 /* COLOR */, 7 /* APPLY_PARAM */, 0 /* DATA */);
    table.add(33, 3 /* COLOR */, 7 /* APPLY_PARAM */, 1 /* COMPRESSION */);
    table.add(34, 3 /* COLOR */, 7 /* APPLY_PARAM */, 2 /* ATTR */);
    table.add(35, 3 /* COLOR */, 7 /* APPLY_PARAM */, 3 /* COLOR */);
    table.add(36, 3 /* COLOR */, 7 /* APPLY_PARAM */, 0 /* DATA */);
    table.add(45, 3 /* COLOR */, 7 /* APPLY_PARAM */, 0 /* DATA */);
    return table;
  })();
  var Params = class {
    constructor() {
      this.length = 1;
      this.params = new Uint32Array(32);
    }
    reset() {
      this.params[0] = 0;
      this.length = 1;
    }
    addParam() {
      if (this.length >= this.params.length) throw RangeError("SIXEL params");
      this.params[this.length++] = 0;
    }
    addDigit(v) {
      if (this.params[this.length - 1] > 65535) throw RangeError("SIXEL value");
      this.params[this.length - 1] = this.params[this.length - 1] * 10 + v;
    }
  };
  var SixelDecoder = class {
    /**
     * Create a new decoder instance.
     *
     * `fillColor` sets the color of pixels that are not encoded by SIXEL data (background).
     * Depending on the second parameter of the DCS SIXEL sequence (background select - P2)
     * this should either be set to the terminal default background color (P2 = 0 or 2),
     * or to 0 to leave these pixels untouched (P2 = 1). Default is black.
     *
     * `palette` should contain the default palette of the terminal as `RGBA8888[]`.
     * The library provides 3 default palettes - 16 color VT340, 16 greyscale VT340 and
     * 256 ANSI colors (default is 16 color VT340). SIXEL data is likely to alter color entries of the palette,
     * thus make sure to clone your palette if the changes should not be terminal wide (default).
     *
     * `paletteLimit` sets a hard limit of allowed color entries. Any color definitions beyond
     * this limit will be mapped back into the allowed palette size (modulo). Historically
     * terminals had certain hardware limits to represent colors at once (VT340 up to 16 colors registers).
     * Nowadays with most outputs being RGB capable this is a lesser concern,
     * alter this value only if you need strict old device compatibility. By default
     * `paletteLimit` is set to a rather high value (65536) to allow more fine grained colors.
     * The SIXEL spec (DEC STD 070) demands at least 256 registers.
     *
     * @param fillColor background fill color
     * @param palette default palette to start with
     * @param paletteLimit Hard limit for palette slots (default 65536). Values higher than the limit get mapped back.
     */
    constructor(fillColor = DEFAULT_BACKGROUND, palette = Object.assign([], PALETTE_VT340_COLOR), paletteLimit = 65536) {
      this.fillColor = fillColor;
      this.palette = palette;
      this.paletteLimit = paletteLimit;
      this._budget = 2097152;
      this._pixels = 0;
      this.bands = [];
      this.rasterRatioNumerator = 0;
      this.rasterRatioDenominator = 0;
      this.rasterWidth = 0;
      this.rasterHeight = 0;
      this._initialState = 0 /* DATA */;
      this._currentState = this._initialState;
      this._params = new Params();
      this._currentColor = this.palette[0];
      this._currentBand = new SixelBand(4);
      this.bands.push(this._currentBand);
    }
    _put(band, code, color, repeat) {
      this._budget -= repeat;
      this._pixels += Math.max(0, band.cursor + repeat - band.width) * 6;
      if (this._budget < 0 || this._pixels > 1572864) throw RangeError("SIXEL limit");
      band.put(code, color, repeat);
    }
    /**
     * Pixel width of the image. May update during `write`, either from raster attributes or the longest
     * SIXEL band found. Other than stated in the SIXEL specification (DEC STD 070) a width from raster
     * attributes takes precedence, for spec conform behavior use `realWidth` instead.
     */
    get width() {
      return this.rasterWidth || this.realWidth;
    }
    /**
     * Pixel height of the image. May update during `write`, either from raster attributes or the longest
     * SIXEL band found. Other than stated in the SIXEL specification (DEC STD 070) a height from raster
     * attributes takes precedence, for spec conform behavior use `realHeight` instead.
     */
    get height() {
      return this.rasterHeight || this.realHeight;
    }
    /**
     * Real height of the image. Other than `width` this returns the real height taken
     * by image data, which can differ from the value given by raster attributes.
     * `realWidth` is more in line with DEC STD 070, by which image handling should
     * not rely on raster attributes. We still default to `width` in `toPixelData` since
     * the raster attributes most likely reflect the image creator's intention better.
     */
    get realWidth() {
      return Math.max.apply(null, this.bands.map((el) => el.width));
    }
    /**
     * Real height of the image. Other than `height` this returns the real height taken
     * by image data, which can differ from the value given by raster attributes.
     * `realHeight` is more in line with DEC STD 070, by which image handling should
     * not rely on raster attributes. We still default to `height` in `toPixelData` since
     * the raster attributes most likely reflect the image creator's intention better.
     *
     * Note: The height of the last band is handled special - if it contains no image data
     * (empty line of 6 pixel rows) we interpret it as an intentional empty line feed,
     * thus count the full height as 6 pixels. For partial data we calculate the real height.
     */
    get realHeight() {
      if (this.bands.length === 1 && !this.bands[0].getHeight()) return 0;
      return (this.bands.length - 1) * 6 + this.bands[this.bands.length - 1].getHeight() || 6;
    }
    /**
     * Get current memory usage of the image data in bytes.
     * Can be used to restrict image handling if memory is limited.
     *
     * Note: This only accounts the image pixel data storage, the real value
     * will be slightly higher due to some additional JS object overhead.
     */
    get memUsage() {
      return this.bands.reduce((accu, cur) => accu + cur.memUsage, 0);
    }
    /**
     * Decodes SIXEL string and updates the image data.
     * Same as `decode` but with string data instead.
     */
    decodeString(data, start = 0, end = data.length) {
      if (!this._buffer || this._buffer.length < end - start) {
        this._buffer = new Uint8Array(end - start);
      }
      let j = 0;
      for (let i = start; i < end; ++i) {
        this._buffer[j++] = data.charCodeAt(i);
      }
      this.decode(this._buffer, 0, j);
    }
    /**
     * Decodes SIXEL bytes and updates the image data. This is done as a stream,
     * therefore it is possible to grab partially transmitted images.
     * `data` can be any array like type with single byte values per index position.
     *
     * Note: This method is only meant for the data part of a SIXEL DCS sequence,
     * to properly handle full sequences consider running `SixelDecoder` behind
     * an escape sequence parser.
     */
    decode(data, start = 0, end = data.length) {
      let currentState = this._currentState;
      let band = this._currentBand;
      let color = this._currentColor;
      let params = this._params;
      for (let i = start; i < end; ++i) {
        let code = data[i] & 127;
        const transition = SIXEL_TABLE.table[currentState << 7 | code];
        switch (transition >> 4) {
          case 1 /* DRAW */:
            this._put(band, code - 63, color, 1);
            break;
          case 0 /* IGNORE */:
            break;
          case 5 /* STORE_PARAM */:
            params.addDigit(code - 48);
            break;
          case 7 /* APPLY_PARAM */:
            if (currentState === 3 /* COLOR */) {
              if (params.length === 1) {
                color = this.palette[params.params[0] % this.palette.length] | 0;
              } else if (params.length === 5) {
                const PcPassed = params.params[1] < 3;
                const PxPassed = params.params[1] === 1 ? params.params[2] <= 360 : params.params[2] <= 100;
                const PyPassed = params.params[3] <= 100;
                const PzPassed = params.params[4] <= 100;
                if (PcPassed && PxPassed && PyPassed && PzPassed) {
                  if (params.params[1] === 1) {
                    this.palette[params.params[0] % this.paletteLimit] = color = normalizeHLS(params.params[2], params.params[3], params.params[4]);
                  } else if (params.params[1] === 2) {
                    this.palette[params.params[0] % this.paletteLimit] = color = normalizeRGB(params.params[2], params.params[3], params.params[4]);
                  }
                  color = this.palette[params.params[0] % this.palette.length] | 0;
                }
              }
            } else if (currentState === 2 /* ATTR */) {
              if (this.bands.length === 1 && !band.cursor) {
                if (params.length === 4) {
                  this.rasterRatioNumerator = params.params[0];
                  this.rasterRatioDenominator = params.params[1];
                  this.rasterWidth = params.params[2];
                  this.rasterHeight = params.params[3];
                }
              }
            }
            params.reset();
            if ((transition & 15) === 0 /* DATA */ && code > 62 && code < 127) {
              this._put(band, code - 63, color, 1);
            }
            break;
          case 4 /* REPEATED_DRAW */:
            let repeat = 0;
            for (let i2 = 0; i2 < params.length; ++i2) {
              repeat += params.params[i2] || 1;
            }
            this._put(band, code - 63, color, repeat);
            params.reset();
            break;
          case 2 /* CR */:
            band.cursor = 0;
            break;
          case 6 /* SHIFT_PARAM */:
            params.addParam();
            break;
          case 3 /* LF */:
            if (this.bands.length >= 683) throw RangeError("SIXEL height");
            band = new SixelBand(4);
            this.bands.push(band);
            break;
        }
        currentState = transition & 15;
      }
      this._currentState = currentState;
      this._currentColor = color;
      this._params = params;
      this._currentBand = band;
    }
    /**
     * Write pixel data to `target`.
     * `target` should be specified with correct `width` and `height`.
     * `dx` and `dy` mark the destination offset.
     * `sx` and `sy` mark the source offset, `swidth` and `sheight` the size to be copied.
     * With `fillColor` the default fill color set in the ctor can be overwritten.
     * Returns the modified `target`.
     *
     * Note: This method does not respect custom aspect ratios, it always assumes 1:1.
     * Use `rasterRatioNumerator` and `rasterRatioDenominator` on the returned data
     * to apply different pixel shapes / ratios afterwards.
     */
    toPixelData(target, width, height, dx = 0, dy = 0, sx = 0, sy = 0, swidth = this.width, sheight = this.height, fillColor = this.fillColor) {
      if (dx < 0 || dy < 0 || sx < 0 || sy < 0 || swidth < 0 || sheight < 0) {
        throw new Error("negative values are invalid");
      }
      if (width * height * 4 !== target.length) {
        throw new Error("wrong geometry of target");
      }
      if (dx >= width || dy >= height) {
        return target;
      }
      if (sx >= this.width || sy >= this.height) {
        return target;
      }
      swidth = Math.min(swidth, width - dx, this.width);
      sheight = Math.min(sheight, height - dy, this.height);
      if (swidth <= 0 || sheight <= 0) {
        return target;
      }
      const target32 = new Uint32Array(target.buffer);
      let p = sy % 6;
      let bandIdx = sy / 6 | 0;
      let i = 0;
      while (bandIdx < this.bands.length && i < sheight) {
        const offset = (dy + i) * width + dx;
        if (fillColor) {
          target32.fill(fillColor, offset, offset + swidth);
        }
        this.bands[bandIdx].copyPixelRow(target32, offset - sx, p, sx, swidth);
        p++;
        i++;
        if (p === 6) {
          bandIdx++;
          p = 0;
        }
      }
      if (fillColor) {
        while (i < sheight) {
          const offset = (dy + i) * width + dx;
          target32.fill(fillColor, offset, offset + swidth);
          i++;
        }
      }
      return target;
    }
  };
  return __toCommonJS(entry_exports);
})();
/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 */
/**
 * Copyright (c) 2020 The xterm.js authors. All rights reserved.
 * @license MIT
 */
/**
 * Copyright (c) 2023 The xterm.js authors. All rights reserved.
 * @license MIT
 */
/**
 * Copyright (c) 2019 Joerg Breitbart.
 * @license MIT
 */
