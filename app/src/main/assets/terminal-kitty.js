'use strict';

// xterm 6 ignores APC. Route it through a private DCS handler, so the parser
// itself orders graphics with cursor movement, scrolling and following text.
function bindKitty(term, graphics) {
    const images = new Map();
    let cached = 0;
    let transfer;
    let escaped = false;
    let epoch = 0;
    let disposed = false;

    function translate(bytes) {
        let output;
        let start = 0;
        let offset = 0;
        for (let i = 0; i < bytes.length; i++) {
            if (escaped && bytes[i] === 95) {
                // ESC _ -> ESC P + G. The original APC identifier follows.
                output ||= new Uint8Array(bytes.length * 2 + 2);
                output.set(bytes.subarray(start, i), offset);
                offset += i - start;
                output.set([80, 43, 71], offset);
                offset += 3;
                start = i + 1;
            }
            escaped = bytes[i] === 27;
        }
        if (!output) return bytes;
        output.set(bytes.subarray(start), offset);
        return output.subarray(0, offset + bytes.length - start);
    }

    function remove(id, forget) {
        const entry = images.get(id);
        if (!entry) return;
        if (entry.placement) graphics.remove(entry.placement);
        entry.placement = 0;
        if (forget) {
            cached -= entry.png.size;
            images.delete(id);
        }
    }

    function purge() {
        epoch++;
        transfer = null;
        images.clear();
        cached = 0;
    }

    function pngFile(data) {
        if (data.length > 2796204 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
        const raw = atob(data);
        if (raw.length > 2097152 || !raw.startsWith('\x89PNG\r\n\x1a\n\0\0\0\rIHDR')) return;
        const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
        const view = new DataView(bytes.buffer);
        const width = view.getUint32(16);
        const height = view.getUint32(20);
        if (!width || !height || width > 4096 || height > 4096 || width * height > 3145728) return;
        return new Blob([bytes], {type: 'image/png'});
    }

    async function apply(options, data) {
        const {a = 'T', i, d = 'a'} = options;
        const id = Number(i || 0);
        if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) return;
        if (a === 'd') {
            if (d === 'I' || d === 'i') remove(id, d === 'I');
            if (d === 'A' || d === 'a') {
                for (const key of images.keys()) remove(key, d === 'A');
            }
            return;
        }
        if (!['T', 't', 'p'].includes(a) || options.o || options.U) return;
        const png = a === 'p' ? images.get(id)?.png : pngFile(data);
        if (!png) return;
        const version = epoch;
        const image = await createImageBitmap(png);
        if (version !== epoch || disposed) {
            image.close();
            return;
        }
        const cell = term._core._renderService.dimensions.css.cell;
        const cols = Number(options.c || Math.ceil(image.width / cell.width));
        const rows = Number(options.r || Math.ceil(image.height / cell.height));
        if (id) remove(id, true);
        const placement = a === 't' ? 0 : graphics.place(image, {cols, rows, moveCursor: options.C !== '1'});
        if (!placement) image.close();
        if (id && (placement || a === 't')) {
            while (images.size >= 64 || cached + png.size > 4194304) remove(images.keys().next().value, true);
            images.set(id, {placement, png});
            cached += png.size;
        }
    }

    function handle(text) {
        const pending = transfer;
        transfer = null;
        if (disposed || text[0] !== 'G' || text.length > 4400) return true;
        const separator = text.indexOf(';');
        const header = text.slice(1, separator < 0 ? undefined : separator);
        const chunk = separator < 0 ? '' : text.slice(separator + 1);
        if (header.length > 256 || chunk.length > 4096) return true;
        const options = Object.create(null);
        for (const pair of header.split(',')) {
            if (!/^[a-zA-Z]=[a-zA-Z0-9]+$/.test(pair)) return true;
            options[pair[0]] = pair.slice(2);
        }
        const continuation = pending && Object.keys(options).every(key => key === 'm' || key === 'q');
        const packet = continuation ? pending : {options, chunks: [], size: 0};
        // Accept PNG bytes only. File names, shared memory and queries have no side effects.
        if ((packet.options.t || 'd') !== 'd' || (packet.options.f || '100') !== '100') return true;
        packet.size += chunk.length;
        if (packet.size > 2796204 || packet.chunks.length >= 1024) return true;
        packet.chunks.push(chunk);
        if (options.m === '1') {
            transfer = packet;
            return true;
        }
        return apply(packet.options, packet.chunks.join('')).then(() => true, () => true);
    }

    const handler = term.parser.registerDcsHandler({intermediates: '+', final: 'G'}, handle);
    const reset = term.parser.registerEscHandler({final: 'c'}, () => {
        purge();
        return false;
    });
    return {
        translate,
        reset() {
            escaped = false;
            purge();
        },
        dispose() {
            disposed = true;
            purge();
            handler.dispose();
            reset.dispose();
        }
    };
}
