'use strict';

// Leave both screen edges to Android's Back gesture.
function insideSwipeArea(x) {
    return x >= 28 && x <= window.innerWidth - 28;
}

function trackSwipeAxis(drag, x, y) {
    const dx = Math.abs(x - drag.x);
    const dy = Math.abs(y - drag.y);
    drag.crossTravel = Math.max(drag.crossTravel, dy);
    const distance = drag.x - x;
    if (Math.sign(distance) !== Math.sign(drag.farthest) || dx > Math.abs(drag.farthest)) {
        drag.farthest = distance;
    }
    if (!drag.axis && Math.max(dx, dy) >= 5) drag.axis = dy > dx ? 'y' : 'x';
}

function swipeDirection(drag, event, width) {
    if (drag.axis !== 'x' || event.timeStamp - drag.startedAt > 700) return 0;
    const distance = drag.x - event.changedTouches[0].clientX;
    const threshold = Math.max(64, Math.min(100, width * 0.24));
    if (Math.abs(distance) < Math.max(threshold, drag.crossTravel * 1.8)) return 0;
    if (Math.abs(drag.farthest) - Math.abs(distance) >= threshold / 2) return 0;
    return Math.sign(distance);
}

function bindTerminalTouch(term, screen, font, beginPaneSwipe, tapImage, clearImage) {
    const root = term.element;
    const grid = root.querySelector('.xterm-screen');
    const rows = grid.querySelector('.xterm-rows');
    const viewport = grid.parentElement;
    const imePreview = root.querySelector('.ime-preview');
    let gesture = null;
    let pinch = null;
    let hold = 0;
    let frame = 0;
    let motion = null;
    let brakeUntil = 0;
    let lastHistory;
    let pageEnabled = false;
    let prompted = false;
    let lastAvailable = false;
    let nextPage = 0;

    function awayFromBottom() {
        const buffer = term.buffer.active;
        return buffer.type === 'normal' && buffer.viewportY < buffer.baseY;
    }

    function update() {
        const away = awayFromBottom();
        const selected = term.hasSelection();
        if (lastHistory === away && screen.classList.contains('selecting') === selected) return;
        lastHistory = away;
        screen.classList.toggle('scrolled', away);
        screen.classList.toggle('selecting', selected);
        screen.dispatchEvent(new CustomEvent('terminal-history', {bubbles: true, detail: away && !selected}));
    }

    function stopMomentum() {
        if (!motion) return;
        cancelAnimationFrame(frame);
        frame = 0;
        if (motion.extra) motion.extra.remove();
        grid.style.transform = '';
        viewport.style.clipPath = '';
        motion = null;
    }

    function releaseTouch() {
        clearTimeout(hold);
        gesture = null;
        document.removeEventListener('touchstart', outsideTouch, true);
    }

    function cancelPaneSwipe() {
        gesture?.swipePane?.cancel();
        if (gesture) gesture.swipePane = null;
    }

    function canSwipePane() {
        return screen.classList.contains('active') && !document.hidden && !term.options.disableStdin &&
            !term.hasSelection() && (!imePreview || imePreview.hidden);
    }

    function cancelGesture() {
        cancelPaneSwipe();
        stopMomentum();
        releaseTouch();
        brakeUntil = 0;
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

    function wheel(drag, distance) {
        if (!tracksWheel() || term.options.disableStdin || awayFromBottom()) return;
        drag.remainder += distance;
        const lines = Math.sign(drag.remainder) * Math.round(Math.abs(drag.remainder) / drag.height);
        drag.remainder -= lines * drag.height;
        for (let count = 0; count < Math.min(6, Math.abs(lines)); count++) {
            root.dispatchEvent(new WheelEvent('wheel', {
                clientX: drag.x, clientY: drag.y, deltaMode: WheelEvent.DOM_DELTA_LINE,
                deltaY: Math.sign(lines), cancelable: true
            }));
        }
    }

    // xterm repaints whole rows. Scroll to the far side of the finger's
    // position and keep just the departing row to cover the fractional edge.
    function advance(drag, align = false) {
        const buffer = term.buffer.active;
        const before = buffer.viewportY;
        const height = drag.height;
        const min = -before * height;
        const max = (buffer.baseY - before) * height;
        const target = Math.max(min, Math.min(max, drag.remainder + drag.pending));
        drag.pending = 0;
        if (target === min || target === max) drag.glide = null;
        if (!align && target * drag.remainder > 0 && Math.abs(target) < height - 0.01) {
            drag.remainder = target;
        } else {
            const lines = Math.sign(target) * Math.ceil((Math.abs(target) - 0.01) / height);
            if (lines) term.scrollLines(lines);
            const moved = buffer.viewportY - before;
            drag.moved = moved;
            if (moved) drag.scrolled = true;
            drag.remainder = target - moved * height;
            // The DOM still holds the previous frame until xterm's next rAF.
            const leaving = rows && rows.children[moved > 0 ? moved - 1 : term.rows + moved];
            if (Math.abs(drag.remainder) < 0.01 || !leaving || !moved) {
                drag.remainder = 0;
            } else {
                drag.edge = leaving.cloneNode(true);
            }
        }
        frame = requestAnimationFrame(paint);
    }

    function paintOffset(drag) {
        if (drag.remainder && drag.edge) {
            if (!drag.extra) {
                drag.extra = rows.cloneNode(false);
                drag.extra.setAttribute('aria-hidden', 'true');
                drag.extra.style.position = 'absolute';
                drag.extra.style.left = '0';
                grid.appendChild(drag.extra);
                viewport.style.clipPath = 'inset(0 -100%)';
            }
            const y = drag.remainder < 0 ? -drag.height : term.rows * drag.height;
            drag.extra.style.top = y + 'px';
            drag.extra.textContent = '';
            drag.extra.appendChild(drag.edge);
            drag.edge = null;
        }
        grid.style.transform = drag.remainder ? 'translate3d(0,' + -drag.remainder + 'px,0)' : '';
        drag.visible = drag.remainder;
        drag.moved = 0;
    }

    // Android can merge the final moves or report a tiny correction on lift.
    // Estimate release velocity over recent travel instead of the last delta.
    function releaseSpeed(drag, time) {
        if (!drag.trail.length || time - drag.time > 80 || Math.abs(drag.y - drag.lastY) < 32) return 0;
        const first = drag.trail[0];
        const speed = (first.y - drag.lastY) / Math.max(8, drag.time - first.time);
        if (Math.abs(speed) < 0.3) return 0;
        return Math.max(-3, Math.min(3, speed));
    }

    // Choose the resting row before deceleration. A cubic ease-out starts at
    // the release speed and ends on that row without snapping backwards.
    function settle(drag, speed) {
        const start = drag.remainder + drag.pending;
        const travel = Math.abs(drag.lastY - drag.y);
        const short = travel >= 9 && travel < drag.height / 2;
        const projected = speed * Math.min(300, 175 + Math.abs(speed) * 85);
        const targetRow = short ? 0 : Math.round((start + projected) / drag.height);
        const distance = targetRow * drag.height - start;
        const duration = speed ? 3 * distance / speed : 90;
        if (distance) drag.glide = {start: performance.now(), duration, distance, remaining: distance};
        if (!speed && targetRow && !frame) return advance(drag, true);
        if (!frame) frame = requestAnimationFrame(paint);
    }

    function paint(now) {
        frame = 0;
        const drag = motion;
        if (!drag) return;
        paintOffset(drag);
        const glide = drag.glide;
        if (glide) {
            const fraction = Math.max(0, 1 - Math.max(0, now - glide.start) / glide.duration);
            const remaining = glide.distance * fraction ** 3;
            const next = Math.abs(remaining) < 0.05 ? 0 : remaining;
            drag.pending += glide.remaining - next;
            glide.remaining = next;
            if (!next) drag.glide = null;
        }
        if (drag.pending) advance(drag);
        else if (drag.glide) frame = requestAnimationFrame(paint);
        else if (!gesture) stopMomentum();
    }

    function brake() {
        // A frame may already be queued in xterm. Keep the last visible text
        // still under the new finger, even if it starts dragging immediately.
        cancelAnimationFrame(frame);
        frame = 0;
        if (motion.moved) term.scrollLines(-motion.moved);
        return {remainder: motion.visible || 0, extra: motion.extra};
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
        // xterm can skip onSelectionChange when reselecting the same cells.
        update();
    }

    function notifyFont(phase, size) {
        screen.dispatchEvent(new CustomEvent('terminal-font', {bubbles: true, detail: {phase, size}}));
    }

    function span(a, b) {
        return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    }

    function beginPinch(a, b) {
        stopMomentum();
        cancelPaneSwipe();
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
        if (event.target.closest('.scrollbar')) return cancelGesture();
        const moving = !!motion && !gesture;
        const braking = moving || event.timeStamp < brakeUntil;
        const stopped = moving ? brake() : null;
        if (!moving) cancelGesture();
        brakeUntil = 0;
        // WebView can focus xterm's hidden editor before the first touchmove.
        // Decide whether to focus only once a real tap is known on touchend.
        if (event.cancelable) event.preventDefault();
        const touch = event.touches[0];
        const rect = grid.getBoundingClientRect();
        if (!rect.height || !rect.width) return cancelGesture();
        const {clientX: x, clientY: y} = touch;
        const left = rect.left - (screen.getBoundingClientRect().left - screen.parentElement.getBoundingClientRect().left);
        const fromBody = insideSwipeArea(x) && x >= left && x <= left + rect.width &&
            y >= rect.top && y <= rect.bottom;
        const swipePane = !braking && fromBody && canSwipePane() ? beginPaneSwipe() : null;
        document.addEventListener('touchstart', outsideTouch, {capture: true, passive: false});
        gesture = {
            x, y, lastY: y, time: event.timeStamp, startedAt: event.timeStamp,
            swipePane, crossTravel: 0,
            rect, height: rows?.firstChild?.getBoundingClientRect().height || rect.height / term.rows,
            trail: [], remainder: 0, pending: 0, ...stopped,
            remote: !moving && tracksWheel() && !awayFromBottom(), pages: paging().available, braking, axis: ''
        };
        if (moving) motion = gesture;
        hold = setTimeout(() => {
            const drag = gesture;
            if (motion) {
                stopMomentum();
                drag.rect = grid.getBoundingClientRect();
            }
            clearImage?.();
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
        trackSwipeAxis(drag, x, y);
        if (drag.swipePane && (drag.axis === 'y' || !canSwipePane())) cancelPaneSwipe();
        if (!drag.axis) return;
        clearTimeout(hold);
        if (event.cancelable) event.preventDefault();
        if (drag.axis === 'x') return drag.swipePane?.move(x - drag.x, event.type === 'touchend');
        if (drag.lastY === y) return;
        const previous = drag.lastY;
        const distance = previous - y;
        drag.lastY = y;
        if (drag.pages) return;
        if (drag.remote) return wheel(drag, distance);
        if (term.buffer.active.type !== 'normal') return;
        const trail = drag.trail;
        trail.push({time: drag.time, y: previous});
        drag.time = event.timeStamp;
        while (trail.length > 1 && (trail.length > 12 || drag.time - trail[1].time >= 60)) trail.shift();
        drag.pending += distance;
        motion = drag;
        if (!frame) advance(drag);
    }

    function tap(drag) {
        if (term.hasSelection()) return term.clearSelection();
        if (term.options.disableStdin || !screen.classList.contains('active')) return;
        // Codex enables mouse reporting even where it places a Kitty graphic.
        if (tapImage?.(drag)) return;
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
        releaseTouch();
        if (event.cancelable) event.preventDefault();
        if (!drag.axis && !drag.anchor && !drag.braking) return tap(drag);
        if (drag.axis === 'x' && drag.swipePane) {
            // Full-screen programs still receive taps and vertical wheel or page gestures.
            const direction = swipeDirection(drag, event, drag.rect.width);
            drag.swipePane.finish(direction);
            return;
        }
        if (drag.pages && drag.axis === 'y') return page(drag);
        if (motion !== drag) return;
        const speed = releaseSpeed(drag, event.timeStamp);
        // A brake tap can arrive just after the fling hit a boundary.
        if (speed && drag.scrolled) brakeUntil = event.timeStamp + 165;
        settle(drag, speed);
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
    function interruptScroll() {
        cancelPaneSwipe();
        if (motion) cancelGesture();
    }
    root.addEventListener('wheel', interruptScroll, true);
    term.onData(interruptScroll);
    term.onScroll(update);
    term.onSelectionChange(() => {
        if (term.hasSelection()) cancelPaneSwipe();
        update();
    });
    term.onResize(() => {
        cancelGesture();
        update();
    });
    term.buffer.onBufferChange(() => {
        cancel();
        update();
    });
    term.onWriteParsed(() => {
        if (gesture?.swipePane && !canSwipePane()) cancelPaneSwipe();
        // Live output can replace the clipped row when following the bottom
        // or evict it at the top of a full scrollback ring.
        if (motion && motion.remainder) {
            const buffer = term.buffer.active;
            if (buffer.viewportY === 0 || buffer.viewportY === buffer.baseY) {
                motion.remainder = 0;
                motion.edge = null;
                paintOffset(motion);
            }
        }
        const state = paging();
        if (state.available === lastAvailable) return;
        if (state.available) notifyPaging();
        else cancel();
    });
    update();
    return {cancel, cancelGesture, cancelPaneSwipe, latest, paging, setPaging, syncSelection: update,
        get swipePending() { return !!gesture?.swipePane; }};
}
