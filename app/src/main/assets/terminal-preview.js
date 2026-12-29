'use strict';

// Only the foreground terminal owns a path preview. No output or cursor
// movement is injected into the PTY to make space for it.
function terminalPreview(send, available) {
    let serial = 0;
    let pending;
    let viewer;

    function clear() {
        if (!pending) return;
        const {marker, image, hooks, shifted} = pending;
        pending = null;
        for (const hook of hooks) hook.dispose();
        for (const row of shifted) row.style.transform = '';
        marker?.dispose();
        image?.remove();
    }

    function close() {
        if (viewer) {
            viewer.close();
            viewer.remove();
            viewer = null;
            return true;
        }
        if (!pending) return false;
        clear();
        return true;
    }

    function reset() {
        clear();
        close();
    }

    function valid(item) {
        const {tab, payload, buffer, marker, start, lines} = item;
        if (tab.state !== 'live' || tab.checking || tab.generation !== payload.generation ||
            tab.info.address !== payload.address || paneCreatedMs(tab.info) !== payload.createdMs ||
            tab.term.buffer.active !== buffer || marker?.isDisposed) return false;
        const first = marker?.line ?? start;
        return lines.every((text, i) => buffer.getLine(first + i)?.translateToString(true) === text);
    }

    function request(media) {
        clear();
        const {tab, payload, buffer, top, bottom} = media;
        const term = tab.term;
        const lines = [];
        for (let y = top; y <= bottom; y++) lines.push(buffer.getLine(y).translateToString(true));
        const marker = buffer.type === 'normal' ? term.registerMarker(top - buffer.baseY - buffer.cursorY) : null;
        const hooks = [term.buffer.onBufferChange(clear), term.onWriteParsed(() => {
            if (pending && !valid(pending)) clear();
        })];
        pending = {tab, payload, buffer, marker, start: top, lines, hooks, shifted: [], request: ++serial};
        send(tab, 'openTerminalMedia', {...payload, request: serial});
    }

    function layout() {
        const item = pending;
        if (!item?.grid) return;
        if (!valid(item)) return clear();
        const {image, grid, shifted, buffer, marker, lines, start, tab} = item;
        const row = (marker?.line ?? start) - buffer.viewportY;
        const height = grid.clientHeight / tab.term.rows;
        const width = grid.clientWidth;
        if (height === item.height && width === item.width && row === item.row && tab.term.rows === item.rows) return;
        Object.assign(item, {height, width, row, rows: tab.term.rows});
        const after = row + lines.length;
        if (item.above === undefined) item.above = after > tab.term.rows * 0.65;
        const above = item.above;
        const split = above ? row : after;
        const size = Math.min(grid.clientHeight * 0.34, width * image.naturalHeight / image.naturalWidth);
        const top = split * height - (above ? size : 0);
        const visible = top < grid.clientHeight && top + size > 0;
        image.hidden = !visible;
        for (const node of shifted) node.style.transform = '';
        shifted.length = 0;
        if (!visible) return;
        image.style.top = top + 'px';
        image.style.height = size + 'px';
        image.style.width = Math.min(width, size * image.naturalWidth / image.naturalHeight) + 'px';
        // Keep the path and the adjoining output on opposite sides of the image.
        const rows = grid.querySelector('.xterm-rows').children;
        for (let i = 0; i < rows.length; i++) {
            if ((i < split) !== above) continue;
            rows[i].style.transform = 'translateY(' + (above ? -size : size) + 'px)';
            shifted.push(rows[i]);
        }
    }

    function receive(tab, event) {
        const item = pending;
        if (!item || item.tab !== tab || event.request !== item.request || item.image) return;
        const {payload} = item;
        if (event.generation !== payload.generation || event.address !== payload.address ||
            event.createdMs !== payload.createdMs) return;
        if (!available(tab) || !valid(item) || !event.base64 || event.base64.length > 349528) return clear();
        const image = new Image();
        image.className = 'terminal-thumbnail';
        image.alt = payload.target;
        image.onload = () => {
            if (pending !== item) return;
            if (!available(tab) || !valid(item)) return clear();
            tab.term.clearSelection();
            item.grid = tab.term.element.querySelector('.xterm-screen');
            item.grid.appendChild(image);
            item.hooks.push(tab.term.onRender(layout), tab.term.onScroll(layout), tab.term.onResize(() => {
                item.above = undefined;
                layout();
            }));
            layout();
        };
        image.onerror = () => { if (pending === item) clear(); };
        item.image = image;
        image.src = 'data:image/png;base64,' + event.base64;
    }

    function enlarge(source) {
        const dialog = document.createElement('dialog');
        dialog.className = 'terminal-magnifier';
        dialog.setAttribute('aria-label', ui.viewTerminalImage);
        const canvas = document.createElement('canvas');
        canvas.width = source.width;
        canvas.height = source.height;
        canvas.getContext('2d').drawImage(source, 0, 0);
        const back = document.createElement('button');
        back.textContent = ui.back;
        back.onclick = close;
        dialog.oncancel = close;
        const pan = document.createElement('div');
        pan.appendChild(canvas);
        dialog.append(back, pan);
        document.body.appendChild(dialog);
        viewer = dialog;
        dialog.showModal();
        canvas.onclick = () => canvas.classList.toggle('zoomed');
    }

    function tap(tab, drag) {
        if (!available(tab)) return false;
        if (pending?.image?.isConnected) {
            const rect = pending.image.getBoundingClientRect();
            if (drag.x >= rect.left && drag.x < rect.right && drag.y >= rect.top && drag.y < rect.bottom &&
                valid(pending)) {
                send(tab, 'openTerminalMedia', pending.payload);
                return true;
            }
            clear();
            return true;
        }
        const col = Math.floor((drag.x - drag.rect.left) * tab.term.cols / drag.rect.width);
        const row = Math.floor((drag.y - drag.rect.top) / drag.height);
        const source = tab.graphics.imageAt(col, row);
        if (!source) return false;
        enlarge(source);
        return true;
    }

    return {request, receive, tap, reset, close, clear};
}
