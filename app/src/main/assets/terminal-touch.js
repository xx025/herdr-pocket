'use strict';

function bindTerminalTouch(term, screen, icon, copy, font) {
    const root = term.element;
    const grid = root.querySelector('.xterm-screen');
    const latestButton = document.createElement('button');
    latestButton.type = 'button';
    latestButton.className = 'term-latest';
    latestButton.innerHTML = icon('keyboard_arrow_down', 23);
    const selection = document.createElement('div');
    selection.className = 'term-selection';
    selection.innerHTML = '<button type="button" class="term-copy"></button><button type="button" class="term-cancel"></button>';
    screen.append(latestButton, selection);
    let gesture = null;
    let pinch = null;
    let hold = 0;
    let frame = 0;
    let pageEnabled = false;
    let prompted = false;
    let lastAvailable = false;
    let nextPage = 0;

    function updateLanguage() {
        latestButton.setAttribute('aria-label', ui.scrollToBottom);
        selection.firstChild.textContent = ui.copySelection;
        selection.lastChild.textContent = ui.cancel;
    }

    function awayFromBottom() {
        const buffer = term.buffer.active;
        return buffer.type === 'normal' && buffer.viewportY < buffer.baseY;
    }

    function update() {
        const away = awayFromBottom();
        const selected = term.hasSelection();
        screen.classList.toggle('scrolled', away);
        screen.classList.toggle('selecting', selected);
        latestButton.hidden = !away || selected;
        selection.hidden = !selected;
    }

    function stopMomentum() {
        cancelAnimationFrame(frame);
        frame = 0;
    }

    function cancelGesture() {
        stopMomentum();
        clearTimeout(hold);
        gesture = null;
        document.removeEventListener('touchstart', outsideTouch, true);
        if (pinch) finishPinch(false);
    }

    function cancel() {
        cancelGesture();
        pageEnabled = false;
        prompted = false;
        nextPage = 0;
        // Tab switches and disconnects cancel before the host changes its state.
        if (lastAvailable) notifyPaging(false, {available: false, enabled: false});
    }

    function latest() {
        cancelGesture();
        if (awayFromBottom()) term.scrollToBottom();
    }

    // Let xterm encode the negotiated mouse protocol, including SGR and binary
    // reports. In an alternate screen without wheel support xterm sends arrows.
    function tracksWheel() {
        const mode = term.modes.mouseTrackingMode;
        return mode === 'vt200' || mode === 'drag' || mode === 'any';
    }
    term.attachCustomWheelEventHandler(() => tracksWheel() || term.buffer.active.type === 'normal');

    function paging() {
        const available = term.buffer.active.type === 'alternate' && term.modes.mouseTrackingMode === 'none' &&
            !term.options.disableStdin && screen.classList.contains('active') && !document.hidden;
        return {available, enabled: available && pageEnabled};
    }

    function notifyPaging(prompt = false, state = paging()) {
        lastAvailable = state.available;
        screen.dispatchEvent(new CustomEvent('terminal-paging', {
            bubbles: true, detail: {...state, prompt}
        }));
    }

    function setPaging(enabled) {
        if (!paging().available) return;
        cancelGesture();
        prompted = true;
        pageEnabled = enabled === true;
        notifyPaging();
    }

    // Page keys are explicit opt-in for this alternate screen only. Decide on
    // release so a direction change or touchcancel cannot send a partial swipe.
    function page(drag) {
        const distance = drag.lastY - drag.y;
        const state = paging();
        if (!state.available || Math.abs(distance) < 20) return;
        if (!prompted) {
            prompted = true;
            notifyPaging(true);
            return;
        }
        const threshold = Math.min(48, Math.max(24, drag.rect.height * 0.2));
        const now = performance.now();
        if (!state.enabled || Math.abs(distance) < threshold || now < nextPage) return;
        nextPage = now + 220;
        term.input(distance > 0 ? '\x1b[5~' : '\x1b[6~');
    }

    function scroll(drag, distance) {
        drag.remainder += distance;
        const lines = Math.sign(drag.remainder) * Math.round(Math.abs(drag.remainder) / drag.height);
        if (!lines) return true;
        drag.remainder -= lines * drag.height;
        if (drag.remote) {
            if (!tracksWheel() || term.options.disableStdin || awayFromBottom()) return false;
            for (let count = 0; count < Math.min(6, Math.abs(lines)); count++) {
                root.dispatchEvent(new WheelEvent('wheel', {
                    clientX: drag.x, clientY: drag.y, deltaMode: WheelEvent.DOM_DELTA_LINE,
                    deltaY: Math.sign(lines), cancelable: true
                }));
            }
            return true;
        }
        const buffer = term.buffer.active;
        if (buffer.type !== 'normal') return false;
        drag.scrolled = true;
        term.scrollLines(lines);
        const atEdge = lines < 0 ? buffer.viewportY === 0 : buffer.viewportY === buffer.baseY;
        if (atEdge) drag.remainder = 0;
        return !atEdge;
    }

    function coast(drag) {
        let previous = performance.now();
        function step(now) {
            frame = 0;
            const elapsed = Math.min(40, Math.max(0, now - previous));
            previous = now;
            drag.speed *= Math.exp(-elapsed / 210);
            if (Math.abs(drag.speed) < 0.05 || !scroll(drag, drag.speed * elapsed)) return;
            frame = requestAnimationFrame(step);
        }
        frame = requestAnimationFrame(step);
    }

    // xterm indices are terminal cells, not UTF-16 offsets. Include both halves
    // of a wide glyph even if the finger landed on its trailing cell.
    function cellAt(drag, x, y) {
        const buffer = term.buffer.active;
        const column = Math.floor((x - drag.rect.left) * term.cols / drag.rect.width);
        const row = Math.floor((y - drag.rect.top) / drag.height);
        const line = buffer.viewportY + Math.max(0, Math.min(term.rows - 1, row));
        const text = buffer.getLine(line);
        let start = Math.max(0, Math.min(term.cols - 1, column));
        if (start && text.getCell(start).getWidth() === 0) start--;
        const index = line * term.cols + start;
        return {start: index, end: index + text.getCell(start).getWidth()};
    }

    function select(drag, x, y) {
        const cell = cellAt(drag, x, y);
        const start = Math.min(drag.anchor.start, cell.start);
        const end = Math.max(drag.anchor.end, cell.end);
        term.select(start % term.cols, Math.floor(start / term.cols), end - start);
    }

    function notifyFont(phase, size) {
        screen.dispatchEvent(new CustomEvent('terminal-font', {bubbles: true, detail: {phase, size}}));
    }

    function span(a, b) {
        return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    }

    function beginPinch(a, b) {
        clearTimeout(hold);
        gesture = null;
        const rect = root.getBoundingClientRect();
        const initial = term.options.fontSize;
        pinch = {initial, size: initial, distance: span(a, b), moved: false};
        const x = (a.clientX + b.clientX) / 2 - rect.left;
        const y = (a.clientY + b.clientY) / 2 - rect.top;
        root.style.transformOrigin = x + 'px ' + y + 'px';
    }

    function previewPinch(a, b) {
        const distance = span(a, b);
        if (pinch.distance < 16) {
            pinch.distance = distance;
            return;
        }
        if (!pinch.moved && Math.abs(distance - pinch.distance) < 4) return;
        pinch.moved = true;
        // Keep xterm and the remote PTY at their original dimensions until release.
        const size = Math.max(font.min, Math.min(font.max, pinch.initial * distance / pinch.distance));
        root.style.transform = 'scale(' + size / pinch.initial + ')';
        if (pinch.size === Math.round(size)) return;
        pinch.size = Math.round(size);
        notifyFont('preview', pinch.size);
    }

    function finishPinch(commit) {
        const {initial, size, moved} = pinch;
        pinch = null;
        root.style.transform = '';
        root.style.transformOrigin = '';
        if (commit && size !== initial) {
            font.setFontSize(size);
            notifyFont('commit', size);
        } else if (moved) {
            notifyFont('cancel', initial);
        }
    }

    // Another finger on the toolbar must not turn the first one into a terminal tap.
    function outsideTouch(event) {
        if (event.touches.length > 1 && !root.contains(event.target)) {
            if (event.cancelable) event.preventDefault();
            cancelGesture();
        }
    }

    function start(event) {
        if (event.touches.length > 1) {
            if (event.cancelable) event.preventDefault();
            if (event.touches.length !== 2 || !gesture) return cancelGesture();
            return beginPinch(event.touches[0], event.touches[1]);
        }
        const moving = !!frame;
        cancelGesture();
        if (event.target.closest('.scrollbar')) return;
        // WebView can focus xterm's hidden editor before the first touchmove.
        // Decide whether to focus only once a real tap is known on touchend.
        if (event.cancelable) event.preventDefault();
        const touch = event.touches[0];
        const rect = grid.getBoundingClientRect();
        if (!rect.height || !rect.width) return;
        document.addEventListener('touchstart', outsideTouch, {capture: true, passive: false});
        gesture = {
            x: touch.clientX, y: touch.clientY, lastY: touch.clientY, time: event.timeStamp,
            rect, height: rect.height / term.rows, speed: 0, remainder: 0,
            remote: tracksWheel() && !awayFromBottom(), pages: paging().available, moving, axis: ''
        };
        hold = setTimeout(() => {
            const drag = gesture;
            drag.anchor = cellAt(drag, drag.x, drag.y);
            select(drag, drag.x, drag.y);
        }, 450);
    }

    function move(event) {
        if (pinch) {
            if (event.cancelable) event.preventDefault();
            if (event.touches.length !== 2) return cancelGesture();
            return previewPinch(event.touches[0], event.touches[1]);
        }
        const drag = gesture;
        if (!drag) return;
        if (event.touches.length > 1) return cancelGesture();
        const touch = event.changedTouches[0];
        const x = touch.clientX;
        const y = touch.clientY;
        if (drag.anchor) {
            if (event.cancelable) event.preventDefault();
            select(drag, x, y);
            return;
        }
        if (!drag.axis) {
            const dx = Math.abs(x - drag.x);
            const dy = Math.abs(y - drag.y);
            if (Math.max(dx, dy) < 5) return;
            clearTimeout(hold);
            drag.axis = dy > dx ? 'y' : 'x';
        }
        if (event.cancelable) event.preventDefault();
        if (drag.axis !== 'y' || drag.lastY === y) return;
        const elapsed = Math.max(8, event.timeStamp - drag.time);
        const distance = drag.lastY - y;
        drag.time = event.timeStamp;
        drag.lastY = y;
        if (drag.pages) return;
        drag.speed = 0.35 * drag.speed + 0.65 * distance / elapsed;
        if (!scroll(drag, distance)) drag.speed = 0;
    }

    function tap(drag) {
        if (term.hasSelection()) return term.clearSelection();
        if (term.options.disableStdin || !screen.classList.contains('active')) return;
        if (term.modes.mouseTrackingMode === 'none') return term.focus();
        // Preserve application mouse clicks, including the negotiated encoding.
        for (const type of ['mousedown', 'mouseup']) {
            root.dispatchEvent(new MouseEvent(type, {
                clientX: drag.x, clientY: drag.y, buttons: type === 'mousedown' ? 1 : 0,
                bubbles: true, cancelable: true
            }));
        }
    }

    function end(event) {
        if (pinch) {
            if (event.cancelable) event.preventDefault();
            finishPinch(true);
            // Ignore remaining contacts until a fresh one-finger touchstart.
            return cancelGesture();
        }
        const drag = gesture;
        if (!drag) return;
        if (event.touches.length) return cancelGesture();
        // Chrome can coalesce a short swipe into touchend without a touchmove.
        move(event);
        cancelGesture();
        if (event.cancelable) event.preventDefault();
        if (!drag.axis && !drag.anchor && !drag.moving) return tap(drag);
        if (drag.remote || drag.axis !== 'y') return;
        if (drag.pages) return page(drag);
        const distance = drag.y - drag.lastY;
        // At large font sizes a deliberate short swipe can be less than half a row.
        if (!drag.scrolled && Math.abs(distance) >= 9 && term.buffer.active.type === 'normal') {
            term.scrollLines(Math.sign(distance));
        }
        if (Math.abs(distance) < 32 ||
            event.timeStamp - drag.time > 80 || Math.abs(drag.speed) < 0.3) return;
        drag.speed = Math.max(-3, Math.min(3, drag.speed));
        coast(drag);
    }

    root.addEventListener('touchstart', start, {capture: true, passive: false});
    root.addEventListener('touchmove', move, {passive: false});
    root.addEventListener('touchend', end, {passive: false});
    root.addEventListener('touchcancel', cancelGesture);
    function blockTouchMouse(event) {
        if (gesture || pinch || (event.sourceCapabilities && event.sourceCapabilities.firesTouchEvents)) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }
    root.addEventListener('mousedown', blockTouchMouse, true);
    root.addEventListener('contextmenu', blockTouchMouse, true);
    for (const control of [latestButton, selection]) {
        control.addEventListener('mousedown', event => event.preventDefault());
    }
    latestButton.addEventListener('click', latest);
    selection.firstChild.addEventListener('click', () => {
        const text = term.getSelection();
        if (text) copy(text);
        term.clearSelection();
    });
    selection.lastChild.addEventListener('click', () => term.clearSelection());
    term.onData(stopMomentum);
    term.onScroll(update);
    term.onSelectionChange(update);
    term.onResize(() => {
        cancelGesture();
        update();
    });
    term.buffer.onBufferChange(() => {
        cancel();
        update();
    });
    term.onWriteParsed(() => {
        const state = paging();
        if (state.available === lastAvailable) return;
        if (state.available) notifyPaging();
        else cancel();
    });
    updateLanguage();
    update();
    return {cancel, cancelGesture, latest, updateLanguage, paging, setPaging};
}
