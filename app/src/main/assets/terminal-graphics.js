'use strict';

// FIFO across panes, counting decoded RGBA pixels. Individual terminals also evict locally.
const terminalImagePool = new Map();
let terminalImagePixels = 0;

function releaseTerminalImage(spec) {
    const entry = terminalImagePool.get(spec);
    if (!entry) return;
    terminalImagePixels -= entry.pixels;
    terminalImagePool.delete(spec);
}

function retainTerminalImage(spec, evict) {
    const pixels = spec.orig.width * spec.orig.height;
    terminalImagePool.set(spec, {pixels, evict});
    terminalImagePixels += pixels;
    while (terminalImagePixels > 8 * 1024 * 1024 || terminalImagePool.size > 256) {
        terminalImagePool.values().next().value.evict();
    }
}

// The cell layout and parser hooks here are pinned to xterm 6.0.0.
function bindTerminalGraphics(term) {
    const core = term._core;
    let visible = true;
    let disposed = false;
    let renderHook;
    let context;
    const layer = {
        canvas: null,
        insertLayerToDom() {
            const canvas = document.createElement('canvas');
            canvas.className = 'xterm-image-layer';
            canvas.style.pointerEvents = 'none';
            context = canvas.getContext('2d');
            if (!context) return;
            this.canvas = canvas;
            core.screenElement.appendChild(canvas);
        },
        removeLayerFromDom() {
            if (!this.canvas) return;
            this.canvas.remove();
            this.canvas.width = this.canvas.height = 0;
            this.canvas = context = null;
        },
        rescaleCanvas() {
            if (!this.canvas) return;
            const size = core._renderService.dimensions.css.canvas;
            const width = Math.ceil(size.width);
            const height = Math.ceil(size.height);
            if (this.canvas.width !== width) this.canvas.width = width;
            if (this.canvas.height !== height) this.canvas.height = height;
        },
        clearAll() {
            if (context) context.clearRect(0, 0, this.canvas.width, this.canvas.height);
        },
        clearLines(start, end) {
            const {height} = core._renderService.dimensions.css.cell;
            const y = Math.round(start * height);
            context.clearRect(0, y, this.canvas.width, Math.round((end + 1) * height) - y);
        },
        draw(spec, tile, col, row, count) {
            const {width, height} = core._renderService.dimensions.css.cell;
            const image = spec.orig;
            const tileWidth = image.width / spec.cols;
            const tileHeight = image.height / spec.rows;
            const x = Math.round(col * width);
            const y = Math.round(row * height);
            context.drawImage(image, (tile % spec.cols) * tileWidth, Math.floor(tile / spec.cols) * tileHeight,
                count * tileWidth, tileHeight, x, y, Math.round((col + count) * width) - x,
                Math.round((row + 1) * height) - y);
        }
    };
    const storage = new PocketImageAddon.ImageStorage(term, layer, {
        storageLimit: 12.6,
        showPlaceholder: false,
        onRelease: releaseTerminalImage
    });

    function refresh() {
        if (visible && !disposed) term.refresh(0, term.rows - 1);
    }

    function render(range) {
        if (!visible || disposed) return;
        storage.render(range);
        if (!storage._images.size) {
            renderHook?.dispose();
            renderHook = null;
        }
    }

    function place(image, {cols, rows, moveCursor = true}) {
        if (disposed || !image.width || !image.height || image.width > 4096 || image.height > 4096 ||
            image.width * image.height > 3145728 || core.buffer.x >= term.cols ||
            !Number.isInteger(cols) || cols < 1 || cols > 4096 ||
            !Number.isInteger(rows) || rows < 1 || rows > 4096 || rows * cols > 65536) return 0;
        const id = storage.addImage(image, cols, rows, moveCursor);
        retainTerminalImage(storage._images.get(id), () => remove(id));
        if (!renderHook) renderHook = term.onRender(render);
        refresh();
        return id;
    }

    function remove(id) {
        storage.remove(id);
        refresh();
    }

    const protocols = bindImageProtocols(term, place);

    function clear() {
        protocols.reset();
        storage.reset();
        layer.removeLayerFromDom();
        renderHook?.dispose();
        renderHook = null;
    }

    let normal = core._bufferService.buffers.normal;
    const bufferHook = term.buffer.onBufferChange(() => {
        const next = core._bufferService.buffers.normal;
        if (normal !== next) clear();
        else storage.wipeAlternate();
        normal = next;
    });

    return {
        place,
        clear,
        remove,
        imageAt(col, viewportRow) {
            if (disposed || !Number.isInteger(col) || !Number.isInteger(viewportRow) ||
                col < 0 || col >= term.cols || viewportRow < 0 || viewportRow >= term.rows) return null;
            return storage.imageAt(col, viewportRow);
        },
        setVisible(value) {
            if (disposed || visible === value) return;
            visible = value;
            if (!visible) layer.removeLayerFromDom();
            else if (renderHook) refresh();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            bufferHook.dispose();
            protocols.dispose();
            clear();
        }
    };
}

// Consume xterm's streaming handlers directly, before UTF-32 input becomes an unbounded string.
// Only inline raster bytes are accepted. No file lookup, reports or terminal option changes.
function bindImageProtocols(term, place) {
    const parser = term._core._inputHandler._parser;
    const limit = 2 * 1024 * 1024;
    const headerLimit = 4096;
    const encodedLimit = Math.ceil(limit / 3) * 4 + headerLimit;
    let generation = 0;
    let payload;
    let length;
    let sixel;
    let remaining;

    function dimensionsAllowed(width, height) {
        return width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 3145728;
    }

    function dimension(value, cells, pixels) {
        if (!value || value === 'auto') return 0;
        if (!/^\d{1,5}(px|%)?$/.test(value)) return NaN;
        const n = parseInt(value, 10);
        if (value.endsWith('%')) return cells * pixels * n / 100;
        return value.endsWith('px') ? n : n * pixels;
    }

    function inlineSize(fields, source) {
        const cell = term._core._renderService.dimensions.css.cell;
        const w = dimension(fields.width, term.cols, cell.width);
        const h = dimension(fields.height, term.rows, cell.height);
        if (!Number.isFinite(w + h)) return null;
        const ratio = source.width / source.height;
        const width = w || (h ? h * ratio : source.width);
        const height = h && (!w || fields.preserveAspectRatio === '0') ? h : width / ratio;
        const fit = Math.min(1, term.cols * cell.width / width, Math.max(1, term.rows - 1) * cell.height / height);
        return {cols: Math.ceil(width * fit / cell.width), rows: Math.ceil(height * fit / cell.height)};
    }

    async function inline(bytes) {
        const ticket = generation;
        const separator = bytes.subarray(0, headerLimit).indexOf(58);
        if (separator < 0) return;
        const ascii = new TextDecoder('ascii');
        const header = ascii.decode(bytes.subarray(0, separator));
        if (!header.startsWith('File=')) return;
        const fields = Object.create(null);
        for (const field of header.slice(5).split(';')) {
            const index = field.indexOf('=');
            if (index > 0) fields[field.slice(0, index)] = field.slice(index + 1);
        }
        if (fields.inline !== '1' || bytes.length - separator - 1 > encodedLimit - headerLimit) return;
        const binary = atob(ascii.decode(bytes.subarray(separator + 1)));
        if (!binary.length || binary.length > limit ||
            (fields.size !== undefined && fields.size !== String(binary.length))) return;
        const data = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
        const source = PocketImageAddon.imageType(data);
        if (!dimensionsAllowed(source.width, source.height)) return;
        const size = inlineSize(fields, source);
        if (!size) return;
        const blob = new Blob([data], {type: source.mime});
        const image = await createImageBitmap(blob);
        if (ticket !== generation || !place(image, size)) image.close();
    }

    const osc = parser.registerOscHandler(1337, {
        start() {
            payload = new Uint8Array(4096);
            length = 0;
        },
        put(data, start, end) {
            if (!payload) return;
            const needed = length + end - start;
            if (needed > encodedLimit) {
                payload = null;
                return;
            }
            if (needed > payload.length) {
                const next = new Uint8Array(Math.min(encodedLimit, Math.max(needed, payload.length * 2)));
                next.set(payload);
                payload = next;
            }
            for (let i = start; i < end; i++) {
                if (data[i] > 127) {
                    payload = null;
                    return;
                }
                payload[length++] = data[i];
            }
        },
        end(success) {
            const bytes = payload;
            payload = null;
            if (!success || !bytes || !length) return true;
            // xterm awaits the result before processing following text and returning credit.
            return inline(bytes.subarray(0, length)).then(() => true, () => true);
        }
    });

    const dcs = parser.registerDcsHandler({final: 'q'}, {
        hook(params) {
            remaining = limit;
            sixel = new PocketImageAddon.SixelDecoder(params.params[1] === 1 ? 0 : undefined, undefined, 256);
        },
        put(data, start, end) {
            if (!sixel) return;
            remaining -= end - start;
            if (remaining < 0) {
                sixel = null;
                return;
            }
            try {
                sixel.decode(data, start, end);
            } catch {
                sixel = null;
            }
        },
        unhook(success) {
            const decoder = sixel;
            sixel = null;
            if (!success || !decoder) return true;
            const {width, height} = decoder;
            if (!dimensionsAllowed(width, height)) return true;
            const cell = term._core._renderService.dimensions.css.cell;
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext('2d');
            if (!context) return true;
            try {
                const pixels = context.createImageData(width, height);
                decoder.toPixelData(pixels.data, width, height);
                context.putImageData(pixels, 0, 0);
            } catch {
                return true;
            }
            place(canvas, {cols: Math.ceil(width / cell.width), rows: Math.ceil(height / cell.height)});
            return true;
        }
    });

    function reset() {
        generation++;
        payload = sixel = null;
    }
    return {
        reset,
        dispose() {
            reset();
            osc.dispose();
            dcs.dispose();
        }
    };
}
