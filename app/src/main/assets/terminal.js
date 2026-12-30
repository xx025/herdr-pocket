'use strict';

function bindTerminalInput(tab) {
    const {term} = tab;
    let compositionGeneration;
    const editor = term.textarea;
    const grid = term.element.querySelector('.xterm-screen');
    editor.setAttribute('autocapitalize', 'off');
    editor.setAttribute('autocomplete', 'off');
    editor.setAttribute('autocorrect', 'off');
    editor.setAttribute('spellcheck', 'false');
    editor.setAttribute('aria-label', ui.terminalInput);

    // Keep provisional text local. An empty compositionend cancels the edit.
    const preview = document.createElement('span');
    preview.className = 'ime-preview';
    preview.hidden = true;
    term.element.appendChild(preview);

    // Android sends keyCode 229 around IME edits, sometimes immediately before
    // Enter. Let xterm handle real keys, but skip its deferred textarea diff.
    let hardwareKey = false;
    const heldKeys = new Set();
    term.attachCustomKeyEventHandler(event => {
        const ime = event.keyCode === 229 || event.isComposing || !preview.hidden;
        const key = event.code || event.key;
        if (event.type === 'keydown') {
            // A held key can keep repeating after focus moves to another tab.
            if (!ime && event.repeat && !heldKeys.has(key)) {
                event.preventDefault();
                return false;
            }
            hardwareKey = !ime;
            if (!ime) heldKeys.add(key);
        }
        if (event.type === 'keyup') {
            heldKeys.delete(key);
            hardwareKey = false;
        }
        return !ime;
    });

    function clearPreview() {
        preview.hidden = true;
        preview.textContent = '';
    }

    function commitText(text) {
        if (!text) return;
        if (/[\r\n]/.test(text)) term.paste(text);
        else term.input(text);
    }

    function composition(event) {
        if (event.target !== editor) return;
        event.stopPropagation();
        if (event.type === 'compositionend') {
            clearPreview();
            // Android can finish a composition after the stream has been replaced.
            const current = compositionGeneration === undefined || compositionGeneration === tab.generation;
            compositionGeneration = undefined;
            if (current) commitText(event.data);
            return;
        }
        if (event.type === 'compositionstart' || compositionGeneration === undefined) {
            compositionGeneration = tab.generation;
        }
        preview.hidden = false;
        preview.textContent = event.data;
        positionPreview();
    }

    function positionPreview() {
        if (preview.hidden) return;
        // The hidden textarea keeps its previous pixel coordinates until the
        // next cursor move. Read the current grid when a resize occurs mid-IME.
        const buffer = term.buffer.active;
        const height = grid.offsetHeight / term.rows;
        const left = grid.offsetLeft + buffer.cursorX * grid.offsetWidth / term.cols;
        preview.style.fontSize = term.options.fontSize + 'px';
        preview.style.top = buffer.cursorY * height + 'px';
        preview.style.lineHeight = height + 'px';
        const lastLeft = grid.offsetLeft + grid.offsetWidth - preview.offsetWidth;
        preview.style.left = Math.max(grid.offsetLeft, Math.min(left, lastLeft)) + 'px';
    }

    for (const name of ['compositionstart', 'compositionupdate', 'compositionend']) {
        term.element.addEventListener(name, composition, true);
    }
    let edgeRows = null;
    function markEdgeBg(event) {
        if (!edgeRows) edgeRows = term.element.querySelector('.xterm-rows');
        if (!edgeRows) return;
        const buf = term.buffer.active;
        const lastCol = term.cols - 1;
        if (lastCol < 0) return;
        const start = event?.start ?? 0;
        const end = event?.end ?? (term.rows - 1);
        for (let y = start; y <= end; y++) {
            const row = edgeRows.children[y];
            if (!row) continue;
            const line = buf.getLine(buf.viewportY + y);
            const first = row.firstElementChild;
            if (first) {
                const head = line?.getCell(0);
                const headColored = !!(head && (!head.isBgDefault() || head.isInverse()));
                first.classList.toggle('pocket-head-bg', headColored);
            }
            const last = row.lastElementChild;
            if (last) {
                let tail = line?.getCell(lastCol);
                if (tail && tail.getWidth() === 0 && lastCol > 0) tail = line.getCell(lastCol - 1);
                const tailColored = !!(tail && (!tail.isBgDefault() || tail.isInverse()));
                last.classList.toggle('pocket-tail-bg', tailColored);
            }
        }
    }
    term.onRender(event => {
        positionPreview();
        markEdgeBg(event);
    });
    editor.addEventListener('blur', () => {
        heldKeys.clear();
        hardwareKey = false;
        clearPreview();
    });

    // The terminal already handles clipboard events, including bracketed paste.
    editor.addEventListener('paste', event => {
        if (event.clipboardData) event.preventDefault();
    }, true);

    // WebView can split one IME commit at each newline into multiple input
    // events with empty data for the breaks. Paste the intact text once.
    editor.addEventListener('beforeinput', event => {
        if (hardwareKey || !preview.hidden || event.isComposing || !event.cancelable) return;
        if (event.inputType !== 'insertText' && event.inputType !== 'insertReplacementText') return;
        if (/[\r\n]/.test(event.data)) {
            event.preventDefault();
            term.paste(event.data);
        }
    });

    term.element.addEventListener('input', event => {
        if (event.target !== editor || hardwareKey) return;
        event.stopPropagation();
        if (!preview.hidden || event.isComposing) return;
        const text = event.data || '';
        switch (event.inputType) {
            case 'insertText':
            case 'insertReplacementText':
                commitText(text);
                break;
            case 'insertFromPaste':
                if (text) term.paste(text);
                break;
            case 'deleteContentBackward':
                term.input('\x7f');
                break;
            case 'deleteContentForward':
                term.input('\x1b[3~');
                break;
            case 'insertLineBreak':
            case 'insertParagraph':
                term.input('\r');
                break;
        }
    }, true);
}

// xterm 6 observes geometric intersection, which ignores visibility:hidden.
// Use its existing render pause without hiding the layout box used for fit/reflow.
// Keep the private xterm hooks here so a vendor upgrade has one compatibility seam.
function bindTerminalRendering(term, cancelSwipe) {
    const core = term._core;
    const service = core._renderService;
    const renderer = service._renderer.value;
    const viewport = core._viewport;
    const themeService = core._themeService;
    const mouseService = core.coreMouseService;
    let suspended = false;
    let metricsDirty = false;
    let colorsDirty = false;
    let pendingMouseEvents;

    function whileVisible(owner, method, onSkip) {
        const run = owner[method];
        owner[method] = function (...args) {
            if (suspended) return onSkip?.(...args);
            return run.apply(this, args);
        };
    }

    const intersectionChanged = service._handleIntersectionChange.bind(service);
    service._handleIntersectionChange = entry => {
        if (!suspended) intersectionChanged(entry);
    };
    const requestRefresh = () => { service._needsFullRefresh = true; };
    const refreshRows = service.refreshRows;
    service.refreshRows = function (start, end, redrawOnly) {
        // Keep xterm's bounded DEC 2026 timeout running even while rows are parked.
        if (suspended && core.coreService.decPrivateModes.synchronizedOutput) {
            service._syncOutputHandler.bufferRows(start, end);
        }
        return refreshRows.call(this, start, end, redrawOnly);
    };
    // A frame queued before hiding can fire after the switch. Selection,
    // focus and buffer changes can also call the DOM renderer directly.
    whileVisible(service, '_renderRows', requestRefresh);
    whileVisible(renderer, 'renderRows', requestRefresh);
    whileVisible(renderer, 'clear', requestRefresh);
    whileVisible(renderer, 'handleSelectionChanged', () => { service._needsSelectionRefresh = true; });
    whileVisible(renderer, '_setCellUnderline');
    const deferMetrics = () => { metricsDirty = true; };
    whileVisible(service, 'handleDevicePixelRatioChange', deferMetrics);
    whileVisible(renderer, 'handleCharSizeChanged', deferMetrics);
    whileVisible(viewport, '_sync');
    whileVisible(core, '_syncTextArea');
    // Theme and OSC colors update xterm's model normally. Its DOM subscribers
    // only need the latest palette when the pane is shown.
    whileVisible(themeService._onChangeColors, 'fire', () => { colorsDirty = true; });
    // The protocol itself stays current. Defer its DOM event wiring and class.
    whileVisible(mouseService._onProtocolChange, 'fire', events => { pendingMouseEvents = events; });
    // A program can enable and disable mouse tracking within one write.
    let protocol = mouseService.activeProtocol;
    mouseService.onProtocolChange(() => {
        if (protocol !== mouseService.activeProtocol) cancelSwipe();
        protocol = mouseService.activeProtocol;
    });

    return visible => {
        suspended = !visible;
        intersectionChanged({isIntersecting: visible});
        if (!visible) return;
        if (pendingMouseEvents !== undefined) {
            mouseService._onProtocolChange.fire(pendingMouseEvents);
            pendingMouseEvents = undefined;
        }
        if (metricsDirty) {
            metricsDirty = false;
            service.handleDevicePixelRatioChange();
        }
        if (colorsDirty) {
            colorsDirty = false;
            themeService._onChangeColors.fire(themeService.colors);
        }
        // During suspension, the buffer can trim or change screens without
        // updating the DOM scrollbar. Synchronize to the current buffer on show.
        viewport._latestYDisp = undefined;
        viewport.queueSync();
        term.refresh(0, term.rows - 1);
    };
}

// Terminal text is untrusted. Resolve a single selected token without activating
// xterm links or changing the cells that Copy will read.
function terminalTarget(value, osc) {
    if (!value || value.length > 8192 || /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\\<>"]/.test(value)) return;
    try {
        if (/^https:\/\//i.test(value)) {
            if (/\s|%(?![\da-f]{2})/i.test(value) || !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value)) return;
            const url = new URL(value);
            if (url.href.length <= 2048 && url.hostname && !url.username && !url.password &&
                !/[\\\x00-\x1f\x7f-\x9f]/.test(decodeURIComponent(url.href))) {
                return {kind: 'link', target: url.href};
            }
            return;
        }
        if (osc && /^file:\/\/\//i.test(value)) {
            if (/[?#]|%2f/i.test(value)) return;
            value = decodeURIComponent(value.slice(7));
        }
    } catch {
        return;
    }
    if (!/^\/(?!\/).+\.(?:png|jpe?g|webp|gif)$/i.test(value) ||
        /[\\?#\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|\/\.{1,2}\//.test(value)) return;
    if (value.includes('//') || new TextEncoder().encode(value).length > 1024) return;
    return {kind: 'image', target: value};
}

function selectedTerminalTarget(term, bounds = {}) {
    const selection = term.getSelectionPosition();
    if (!selection) return;
    const {start, end} = selection;
    const {cols} = term;
    const buffer = term.buffer.active;
    const first = start.y * cols + start.x;
    const last = end.y * cols + end.x;
    if (last <= first || last - first > 16384) return;

    // Core can repaint soft wraps as physical rows. Codex also uses cursor
    // positioning and a two-cell hanging indent for long paths on narrow grids.
    function continuation(y) {
        const line = buffer.getLine(y);
        const prev = buffer.getLine(y - 1);
        if (!line || !prev) return -1;
        if (line.isWrapped) return 0;
        const text = line.translateToString(true);
        const indent = /^  \S/.test(text) ? 2 : 0;
        if (!text || (!indent && /^\s/.test(text))) return -1;
        const previous = prev.translateToString(true);
        if (!previous || /\s$/.test(previous)) return -1;
        if (indent && !/^(?:• |  )/.test(previous)) return -1;
        if (!indent && /^(?:• |  )/.test(previous)) return -1;
        // A complete image followed by another absolute path starts a new row,
        // even if the first image happened to fill the last column.
        const next = text.slice(indent);
        if (/^https:\/\//i.test(next)) return -1;
        const imageEnd = /\.(?:png|jpe?g|webp|gif)$/i;
        if (next.startsWith('/') && (imageEnd.test(previous) || imageEnd.test(next))) return -1;

        // Codex can wrap at a hyphen well before the edge (e.g. preview-
        // followed by fc60cad60/390-workspace.png). Only bridge that gap
        // when the next component wouldn't fit in the remaining cells.
        let gap = 0;
        while (gap < cols) {
            const cell = prev.getCell(cols - gap - 1);
            if (!cell.getWidth() || cell.getChars()) break;
            gap++;
        }
        if (gap < line.getCell(indent).getWidth()) return indent;
        if (!indent || !/[-/]$/.test(previous) || gap > cols / 4) return -1;
        // The break comes after the separator, so "5b672518b/" needs ten cells.
        for (let x = indent; x <= indent + gap; x++) {
            const cell = line.getCell(x);
            if (!cell) return -1;
            if (!cell.getWidth()) continue;
            const char = cell.getChars();
            if (!char || /\s/.test(char)) return -1;
            if (x < indent + gap && /[\/-]/.test(char)) return -1;
        }
        return indent;
    }

    let top = start.y;
    let bottom = start.y;
    while (top > 0 && continuation(top) >= 0) {
        top--;
        if ((start.y - top) * cols > 16384) return;
    }
    while (bottom + 1 < buffer.length && continuation(bottom + 1) >= 0) {
        bottom++;
        if ((bottom - top) * cols > 16384) return;
    }
    if (last > (bottom + 1) * cols) return;

    bounds.top = top;
    bounds.bottom = bottom;
    let text = '';
    let from, to, linkId;
    const linked = [];
    for (let y = top; y <= bottom; y++) {
        const line = buffer.getLine(y);
        const offset = y === top ? 0 : continuation(y);
        let width = cols;
        if (y < bottom) {
            while (width > offset) {
                const tail = line.getCell(width - 1);
                if (!tail.getWidth() || tail.getChars()) break;
                width--;
            }
        }
        for (let x = offset; x < width; x++) {
            const cell = line.getCell(x);
            if (!cell.getWidth()) continue;
            const index = y * cols + x;
            const id = cell.extended?.urlId || 0;
            const chars = cell.getChars() || ' ';
            if (id) linked.push(text.length);
            if (index < last && index + cell.getWidth() > first) {
                if (linkId !== undefined && linkId !== id) return;
                linkId = id;
                from ??= text.length;
                to = text.length + chars.length;
            }
            text += chars;
        }
    }
    if (from === undefined) return;
    if (linkId) {
        // The bundled xterm exposes the OSC 8 id on cells, but no public URI lookup.
        return terminalTarget(term._core._oscLinkService?.getLinkData(linkId)?.uri, true);
    }

    // Only matching quotes delimit a path with spaces. Never expand a bare
    // selection across whitespace or open a prefix of an ellipsized target.
    const tokens = /(?:^|[\s(\[<“‘（【：\x60])(?:"([^"]+)"|'([^']+)'|((?:https:\/\/|\/)[^\s"'<>\x60“”‘’。，；！？、【】（）]+))/gi;
    for (const match of text.matchAll(tokens)) {
        const quoted = !match[3];
        let value = match[1] || match[2] || match[3];
        const begin = match.index + match[0].length - value.length - Number(quoted);
        if (begin > from) break;
        if (/…|\.{3}/.test(value)) continue;
        if (quoted) {
            const end = begin + value.length;
            if (to <= end && !linked.some(i => i >= begin && i < end)) return terminalTarget(value, false);
            continue;
        }
        const rest = text.slice(begin + value.length);
        if (value.startsWith('/') && /^\s+(?!\/|https:\/\/)\S+\.(?:png|jpe?g|webp|gif)\b/i.test(rest)) continue;
        value = value.replace(/[.,;:!]+$/, '');
        for (const [open, close] of [['(', ')'], ['[', ']']]) {
            if (value.endsWith(close) && value.split(close).length > value.split(open).length) value = value.slice(0, -1);
        }
        const limit = begin + value.length;
        if (to <= limit && !linked.some(i => i >= begin && i < limit)) return terminalTarget(value, false);
    }
}

function terminalTabs(post, onCompose, {min = 9, max = 22} = {}, beginPaneSwipe, canOpenMedia) {
    const screens = document.querySelector('#screens');
    const keyboard = document.querySelector('#term-keys');
    const extra = document.querySelector('#term-extra');
    const more = keyboard.querySelector('[data-key="more"]');
    const latestButton = keyboard.querySelector('[data-key="scrollToBottom"]');
    const keyboardButton = keyboard.querySelector('[data-key="showKeyboard"]');
    const cancelButton = keyboard.querySelector('[data-key="cancelSelection"]');
    const mediaButton = keyboard.querySelector('[data-key="openTerminalMedia"]');
    let media;
    const copyButton = keyboard.querySelector('[data-key="copySelection"]');
    const controlButton = extra.querySelector('[data-key="control"]');
    const swipePage = extra.querySelector('[data-key="swipePage"]');
    const tabs = new Map();
    const encoder = new TextEncoder();
    let active = null;
    let nextTab = 1;
    let fontSize = 13;

    // WebView scales DOM fonts but xterm measures its cell grid on a canvas.
    function syncTextScale() {
        const probe = document.createElement('span');
        probe.style.cssText = 'position:absolute;visibility:hidden;font:100px monospace';
        probe.textContent = 'W';
        document.body.appendChild(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        const context = document.createElement('canvas').getContext('2d');
        if (!context) return;
        context.font = '100px monospace';
        const scale = Math.round(100 * width / context.measureText('W').width) / 100;
        if (Number.isFinite(scale) && scale > 0) document.documentElement.style.setProperty('--web-text-scale', scale);
    }
    syncTextScale();

    const lightTheme = {
        background: '#ffffff', foreground: '#202124', cursor: '#0b57d0', cursorAccent: '#ffffff',
        selectionBackground: '#bed7fb', selectionForeground: '#0b2856', selectionInactiveBackground: '#dbe5f1',
        black: '#202124', red: '#b3261e', green: '#146c43', yellow: '#8a5300',
        blue: '#0b57d0', magenta: '#8136a0', cyan: '#006970', white: '#e1e5ea',
        brightBlack: '#606873', brightRed: '#c21c36', brightGreen: '#00784b', brightYellow: '#9c5900',
        brightBlue: '#185abc', brightMagenta: '#9b268d', brightCyan: '#00747c', brightWhite: '#ffffff'
    };
    const darkTheme = {
        background: '#101318', foreground: '#e3e5ea', cursor: '#a8c7fa', cursorAccent: '#101318',
        selectionBackground: '#254c78', selectionForeground: '#ffffff', selectionInactiveBackground: '#303d50',
        black: '#1b1e24', red: '#ff928a', green: '#86d6a4', yellow: '#fdd663',
        blue: '#8ab4f8', magenta: '#d6b7fa', cyan: '#8adbe2', white: '#e3e5ea',
        brightBlack: '#8a929f', brightRed: '#ffb4ab', brightGreen: '#a7efbc', brightYellow: '#ffe392',
        brightBlue: '#bad5ff', brightMagenta: '#e6c8ff', brightCyan: '#a0edf4', brightWhite: '#ffffff'
    };
    let theme = document.documentElement.classList.contains('dark') ? darkTheme : lightTheme;
    let control = false;
    let pendingFit = 0;
    const arrows = {up: 'A', down: 'B', right: 'C', left: 'D'};
    const sequences = {
        escape: '\x1b', tabKey: '\t', enter: '\r', shiftTab: '\x1b[Z',
        pageUp: '\x1b[5~', pageDown: '\x1b[6~', ctrlC: '\x03', ctrlD: '\x04'
    };

    function updateKeyboardLabel() {
        const focused = active && document.activeElement === active.term.textarea;
        keyboardButton.setAttribute('aria-label', focused ? ui.hideKeyboard : ui.showKeyboard);
    }

    function updateLanguage() {
        document.querySelector('#terminal').setAttribute('aria-label', ui.terminal);
        keyboard.setAttribute('aria-label', ui.terminalKeys);
        extra.setAttribute('aria-label', ui.moreKeys);
        swipePage.textContent = ui.swipePage;
        cancelButton.textContent = ui.cancel;
        copyButton.textContent = ui.copySelection;
        updateMedia();
        const labels = {more: ui.moreKeys, compose: ui.composeOrPaste, cancelSelection: ui.cancel};
        for (const button of document.querySelectorAll('#term-keys > [data-key], #term-extra > [data-key]')) {
            const key = button.dataset.key;
            const label = labels[key] || ui[key];
            if (label) button.setAttribute('aria-label', label);
        }
        updateKeyboardLabel();
        for (const tab of tabs.values()) {
            if (tab.term.textarea) tab.term.textarea.setAttribute('aria-label', ui.terminalInput);
        }
    }
    updateLanguage();

    function updatePaging(state) {
        swipePage.hidden = !state.available;
        swipePage.setAttribute('aria-pressed', String(state.enabled));
    }

    screens.addEventListener('terminal-paging', event => {
        if (event.target !== active?.screen) return;
        updatePaging(event.detail);
        if (event.detail.prompt) showExtra();
    });

    const preview = terminalPreview(send, tab => tab === active && !document.hidden &&
        !tab.screen.inert && !tab.checking && tab.state === 'live' && canOpenMedia(tab));

    function sameMedia(a, b) {
        return a && b && a.tab === b.tab && a.buffer === b.buffer &&
            Object.keys(a.payload).every(key => a.payload[key] === b.payload[key]);
    }

    function selectedMedia() {
        const tab = active;
        if (!tab || tab.state !== 'live' || tab.checking || !tab.term.hasSelection()) return;
        const createdMs = paneCreatedMs(tab.info);
        if (!createdMs) return;
        const bounds = {};
        const target = selectedTerminalTarget(tab.term, bounds);
        if (!target) return;
        const payload = {address: tab.info.address, createdMs, generation: tab.generation, ...target};
        return {tab, buffer: tab.term.buffer.active, payload, ...bounds};
    }

    function updateMedia() {
        const next = selectedMedia();
        if (media && !sameMedia(media, next)) cancelKeyPress();
        media = next;
        mediaButton.hidden = mediaButton.disabled = !media;
        if (media) mediaButton.textContent = media.payload.kind === 'image' ? ui.viewTerminalImage : ui.openTerminalLink;
    }

    function updateKeys() {
        const selecting = !!active?.screen.classList.contains('selecting');
        const away = !!active?.screen.classList.contains('scrolled');
        // Keep the landscape split at the same width while the primary keys change.
        screens.parentElement.classList.toggle('has-history', away);
        screens.parentElement.classList.toggle('is-selecting', selecting);
        latestButton.hidden = !away || selecting;
        cancelButton.hidden = copyButton.hidden = !selecting;
        updateMedia();
        const disabled = selecting || active?.state !== 'live';
        for (const key of screens.parentElement.querySelectorAll('#term-keys > [data-key], #term-extra > [data-key]')) {
            if (key !== cancelButton && key !== copyButton && key !== latestButton && key !== mediaButton) key.disabled = disabled;
        }
    }

    screens.addEventListener('terminal-history', event => {
        if (event.target === active?.screen) updateKeys();
    });

    // A mouse drag can end outside xterm, including on the toolbar.
    document.addEventListener('mouseup', () => active?.touch?.syncSelection(), true);

    function latchControl(value) {
        control = value;
        controlButton.setAttribute('aria-pressed', String(value));
    }

    function showExtra() {
        if (!active || active.state !== 'live') return;
        extra.hidden = false;
        more.setAttribute('aria-expanded', 'true');
        extra.scrollLeft = 0;
    }

    function hideExtra() {
        if (extra.hidden) return false;
        extra.hidden = true;
        more.setAttribute('aria-expanded', 'false');
        latchControl(false);
        return true;
    }

    function send(tab, op, payload = {}) {
        if (op === 'attach' || op === 'focus') payload.generation = tab.generation;
        post(op, {id: tab.host, tab: tab.id, ...payload});
    }

    function input(tab, text, binary = false) {
        if (tab.state !== 'live' || active !== tab || document.hidden) return;
        // DEC focus reports can accompany the native confirmation dialog.
        if (text !== '\x1b[I' && text !== '\x1b[O') preview.clear();
        if (control && text.length === 1) {
            const code = text.toUpperCase().charCodeAt(0);
            if (code >= 64 && code <= 95) text = String.fromCharCode(code - 64);
            else if (code === 32) text = '\0';
            else if (code === 63) text = '\x7f';
            latchControl(false);
        }
        const bytes = binary ? Uint8Array.from(text, char => char.charCodeAt(0)) : encoder.encode(text);
        for (let offset = 0; offset < bytes.length; offset += 16384) {
            const chunk = bytes.subarray(offset, offset + 16384);
            send(tab, 'input', {base64: btoa(String.fromCharCode(...chunk))});
        }
    }

    function sendKey(key) {
        const tab = active;
        if (key === 'openTerminalMedia') {
            if (!media || media.tab !== tab || document.hidden || tab.screen.inert || !canOpenMedia(tab)) return;
            const current = selectedMedia();
            if (!sameMedia(media, current)) return;
            if (current.payload.kind === 'image') preview.request(current);
            else send(tab, key, current.payload);
            return;
        }
        if (key === 'cancelSelection' || key === 'copySelection') {
            if (!tab?.term.hasSelection()) return;
            if (key === 'copySelection') {
                const text = tab.term.getSelection();
                if (text) post('copySelection', {text});
            }
            tab.term.clearSelection();
            return;
        }
        if (tab?.term.hasSelection()) return;
        if (key === 'scrollToBottom') return tab?.touch.latest();
        if (!tab || tab.state !== 'live') return;
        if (key === 'more') {
            if (extra.hidden) showExtra();
            else hideExtra();
        } else if (key === 'swipePage') {
            tab.touch.setPaging(!tab.touch.paging().enabled);
        } else if (key === 'control') {
            latchControl(!control);
        } else if (key === 'showKeyboard') {
            if (document.activeElement === tab.term.textarea) {
                tab.term.blur();
            } else {
                tab.term.focus();
                post('keyboard');
            }
        } else if (key === 'compose') {
            latchControl(false);
            onCompose();
        } else if (arrows[key]) {
            const prefix = tab.term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';
            input(tab, (control ? '\x1b[1;5' : prefix) + arrows[key]);
            if (control) latchControl(false);
        } else if (sequences[key]) {
            if (control) latchControl(false);
            input(tab, sequences[key]);
        }
    }

    // Both rows are shared. Cancel a held button and keyboard repeat when
    // its terminal ends or changes, before another tab can receive the click.
    let pressedKey = null;
    function rememberPress(event) {
        const button = event.target.closest('button[data-key]:enabled');
        // Output may overwrite the selected cells without moving either endpoint.
        const selection = button === mediaButton || button === copyButton || button === cancelButton;
        pressedKey = {button, text: selection ? active?.term.getSelection() : null};
    }

    function cancelKeyPress() {
        pressedKey = null;
        const focused = document.activeElement;
        if (keyboard.contains(focused) || extra.contains(focused)) focused.blur();
    }

    function resetKeys() {
        cancelKeyPress();
        hideExtra();
    }

    for (const row of [keyboard, extra]) {
        row.addEventListener('pointerdown', event => {
            if (event.isPrimary) rememberPress(event);
        });
        row.addEventListener('keydown', event => {
            if (event.key === ' ' && !event.repeat) rememberPress(event);
        });
        row.addEventListener('pointercancel', () => { pressedKey = null; });
        // Keep the IME attached to xterm while tapping the accessory keys.
        row.addEventListener('mousedown', event => event.preventDefault());
        row.addEventListener('click', event => {
            const button = event.target.closest('button[data-key]');
            const press = pressedKey;
            pressedKey = null;
            if (!button || button.disabled || (event.detail && button !== press?.button)) return;
            if (button === press?.button && press.text !== null && press.text !== active?.term.getSelection()) return;
            sendKey(button.dataset.key);
        });
    }

    // A physical row can split, merge, or fall out of the scrollback ring.
    // Count logical lines from the end so the same text stays at the top.
    function historyAnchor(buffer, cols) {
        if (buffer.viewportY === buffer.baseY) return null;
        let following = 0;
        for (let y = buffer.viewportY + 1; y < buffer.length; y++) {
            if (!buffer.getLine(y).isWrapped) following++;
        }
        let start = buffer.viewportY;
        while (start > 0 && buffer.getLine(start).isWrapped) start--;
        return {following, offset: (buffer.viewportY - start) * cols};
    }

    function historyRow(buffer, cols, anchor) {
        let y = buffer.length - 1;
        let remaining = anchor.following;
        while (y > 0 && (remaining || buffer.getLine(y).isWrapped)) {
            if (!buffer.getLine(y).isWrapped) remaining--;
            y--;
        }
        for (let offset = anchor.offset; offset >= cols && buffer.getLine(y + 1)?.isWrapped; offset -= cols) y++;
        return Math.min(y, buffer.baseY - 1);
    }

    function fitTab(tab) {
        // Core's history and screen replacement use the geometry requested in
        // terminal.attach. Changing it before xterm parses the paint erases rows.
        if (tab.paint) return;
        const {term, fit, layout} = tab;
        const root = term.element;
        const width = root.clientWidth;
        const height = root.clientHeight;
        if (!width || !height) return;
        const dpr = window.devicePixelRatio;
        const changed = term.options.fontSize !== fontSize;
        // FitAddon divides rounded canvas pixels by the current row/column
        // count. Measuring the same layout again can change the result by one.
        if (!changed && layout && layout.width === width && layout.height === height && layout.dpr === dpr) return;
        if (changed) {
            tab.screen.style.setProperty('--terminal-font', fontSize + 'px');
            term.options.fontSize = fontSize;
        }
        const proposed = fit.proposeDimensions();
        if (!proposed) return;
        // FitAddon reads the border-box parent, which includes the screen padding.
        const grid = root.querySelector('.xterm-screen');
        const cols = Math.max(2, Math.min(proposed.cols, Math.floor(width * term.cols / grid.offsetWidth)));
        const rows = Math.max(1, Math.min(proposed.rows, Math.floor(height * term.rows / grid.offsetHeight)));
        tab.layout = {width, height, dpr};
        const sameSize = !changed && cols === term.cols && rows === term.rows;
        const buffer = term.buffer.active;
        const anchor = sameSize ? null : historyAnchor(buffer, term.cols);
        if (!sameSize) term.resize(cols, rows);
        // WebView also zooms explicit pixel line heights. A unitless value
        // follows the corrected font size and the actual rounded grid height.
        root.style.setProperty('--terminal-leading', grid.offsetHeight / term.rows / fontSize);
        const slack = Math.max(0, width - grid.offsetWidth);
        root.style.setProperty('--grid-shift', Math.floor(slack / 2) + 'px');
        if (sameSize) return;
        term.refresh(0, term.rows - 1);
        if (buffer.type !== 'normal' || !buffer.baseY) return;

        // Register after reflow so output arriving before the next frame can
        // trim history without moving our anchor to an unrelated line.
        const marker = anchor && term.registerMarker(historyRow(buffer, cols, anchor) - buffer.baseY - buffer.cursorY);
        const generation = tab.generation;
        const position = buffer.viewportY;
        requestAnimationFrame(() => {
            if (tab.generation === generation && tab.state !== 'closed' && term.buffer.active === buffer &&
                buffer.viewportY === position && buffer.baseY) {
                // xterm keeps the old pixel offset across cell-size changes.
                // Synchronize that offset before its relative scrollToLine call.
                term.scrollLines(position ? -1 : 1);
                term.scrollToLine(marker ? Math.max(0, marker.line) : buffer.baseY);
            }
            if (marker) marker.dispose();
        });
    }

    function fitActive() {
        cancelAnimationFrame(pendingFit);
        pendingFit = requestAnimationFrame(() => {
            if (active) fitTab(active);
        });
    }

    if (typeof ResizeObserver === 'function') new ResizeObserver(fitActive).observe(screens);
    window.addEventListener('resize', fitActive);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            preview.reset();
            cancelKeyPress();
            active?.touch?.cancel();
        }
        active?.graphics.setVisible(!document.hidden);
        if (active && active.state === 'live') send(active, 'focus', {active: !document.hidden});
        if (!document.hidden) fitActive();
    });

    function open(host, info) {
        let tab = Array.from(tabs.values()).find(item => item.host === host && item.info.address === info.address &&
            paneCreatedMs(item.info) === paneCreatedMs(info));
        if (tab) {
            tab.info = info;
            return tab;
        }
        const id = 'terminal-' + nextTab++;
        const screen = document.createElement('div');
        screen.className = 'screen';
        screen.style.setProperty('--terminal-font', fontSize + 'px');
        screens.appendChild(screen);
        const term = new Terminal({
            theme: {...theme}, minimumContrastRatio: 4.5, reflowCursorLine: true,
            fontSize, fontFamily: 'monospace', lineHeight: 1.12,
            cursorBlink: true, cursorStyle: 'block', cursorInactiveStyle: 'outline',
            scrollback: 1500, allowTransparency: false, scrollOnUserInput: true,
            linkHandler: {activate() {}}, disableStdin: true
        });
        const fit = new FitAddon.FitAddon();
        term.loadAddon(fit);
        tab = {id, host, info, term, fit, screen, state: 'new', reason: '', message: '', generation: 0};
        tabs.set(id, tab);
        term.onData(text => input(tab, text));
        term.onBinary(text => input(tab, text, true));
        term.onWriteParsed(() => {
            if (tab === active && (media || term.hasSelection())) updateMedia();
        });
        term.onResize(size => {
            if (tab.state === 'live' && tab === active) {
                if (media) cancelKeyPress();
                updateMedia();
                send(tab, 'resize', size);
            }
        });
        return tab;
    }

    function show(tab) {
        if (active === tab) return;
        preview.reset();
        if (active) {
            active.touch.cancel();
            active.term.blur();
            active.graphics.setVisible(false);
            active.setRendering(false);
            active.screen.classList.remove('active');
            if (active.state === 'live') send(active, 'focus', {active: false});
        }
        resetKeys();
        active = tab;
        updateKeys();
        if (!active) return;
        active.screen.classList.add('active');
        if (!tab.term.element) {
            tab.term.open(tab.screen);
            tab.graphics = bindTerminalGraphics(tab.term);
            tab.kitty = bindKitty(tab.term, tab.graphics);
            tab.setRendering = bindTerminalRendering(tab.term, () => tab.touch?.cancelPaneSwipe());
            bindTerminalInput(tab);
            tab.term.textarea.addEventListener('focus', updateKeyboardLabel);
            tab.term.textarea.addEventListener('blur', updateKeyboardLabel);
            // A different nonempty selection reuses the same buttons. Invalidate
            // both a held pointer and a pending Space activation on every change.
            tab.term.onSelectionChange(() => {
                if (tab !== active) return;
                cancelKeyPress();
                updateMedia();
            });
            tab.touch = bindTerminalTouch(tab.term, tab.screen, {min, max, setFontSize},
                () => beginPaneSwipe(tab), drag => preview.tap(tab, drag), preview.clear);
        } else {
            tab.setRendering(true);
            tab.graphics.setVisible(!document.hidden);
        }
        fitTab(tab);
        updatePaging(tab.touch.paging());
        if (tab.state === 'live') send(tab, 'focus', {active: !document.hidden});
        fitActive();
    }

    function attach(tab) {
        if (tab.state === 'live' || tab.state === 'attaching') return;
        const resume = tab.state === 'ended';
        if (resume && !paneCreatedMs(tab.info)) return;
        tab.resume = 0;
        tab.generation++;
        tab.state = 'attaching';
        tab.reason = '';
        tab.message = '';
        if (tab === active) fitTab(tab);
        const {cols, rows} = tab.term;
        tab.paint = {tail: '', timer: 0};
        const target = {address: tab.info.address, createdMs: paneCreatedMs(tab.info), cols, rows};
        if (resume) target.resume = true;
        send(tab, 'attach', target);
    }

    function flushCredit(tab) {
        if (tab.creditTimer) {
            clearTimeout(tab.creditTimer);
            tab.creditTimer = 0;
        }
        const bytes = tab.pendingCredit || 0;
        if (!bytes) return;
        tab.pendingCredit = 0;
        if (tab.state === 'live') send(tab, 'credit', {bytes});
    }

    function queueCredit(tab, length, immediate = false) {
        tab.pendingCredit = (tab.pendingCredit || 0) + length;
        if (immediate || tab.pendingCredit >= 32768) {
            flushCredit(tab);
        } else if (!tab.creditTimer) {
            tab.creditTimer = setTimeout(() => flushCredit(tab), 16);
        }
    }

    function resetCredit(tab) {
        if (tab.creditTimer) {
            clearTimeout(tab.creditTimer);
            tab.creditTimer = 0;
        }
        tab.pendingCredit = 0;
    }

    function attached(tab, version) {
        if (tab.touch) tab.touch.cancel();
        resetCredit(tab);
        tab.term.clearSelection();
        tab.kitty.reset();
        tab.graphics.clear();
        tab.term.reset();
        tab.term.options.disableStdin = false;
        tab.state = 'live';
        const paint = tab.paint;
        if (paint) {
            // 0.1.23 may stream a large paint over a slow connection. Older
            // cores can send no bytes or omit the marker even on a busy stream.
            const timeout = version === '0.1.23' ? 45000 : 2000;
            paint.timer = setTimeout(() => finishPaint(tab, paint), timeout);
        }
        send(tab, 'focus', {active: tab === active && !document.hidden});
    }

    function finishPaint(tab, paint = tab.paint) {
        if (!paint || paint !== tab.paint) return;
        clearTimeout(paint.timer);
        tab.paint = null;
        if (tab === active && tab.state === 'live') fitActive();
    }

    function data(tab, base64) {
        if (tab.state !== 'live') return;
        const {generation, paint} = tab;
        const raw = atob(base64);
        let last = false;
        if (paint) {
            // Core 0.1.23 finishes its initial paint with DECSET/DECRST 9001.
            // A paint can span many DATA frames, including a split final CSI.
            const chunk = paint.tail + raw;
            last = /\x1b\[\?9001[hl]/.test(chunk);
            paint.tail = chunk.slice(-7);
        }
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        // Acknowledge only consumed bytes; the core grants 256 KiB of initial stream credit.
        tab.term.write(tab.kitty.translate(bytes), () => {
            if (tab.state === 'live' && tab.generation === generation) {
                queueCredit(tab, bytes.length, last);
                if (last) finishPaint(tab, paint);
            }
        });
    }

    function end(tab, reason, message = '') {
        if (tab.touch) tab.touch.cancel();
        resetCredit(tab);
        if (tab === active) preview.reset();
        tab.kitty?.reset();
        tab.generation++;
        tab.term.options.disableStdin = true;
        tab.state = 'ended';
        finishPaint(tab);
        tab.reason = reason;
        tab.message = message;
        if (tab === active) {
            resetKeys();
            updateMedia();
            tab.term.blur();
        }
    }

    function close(tab) {
        if (tab === active) show(null);
        resetCredit(tab);
        if (tab.state === 'live' || tab.state === 'attaching') send(tab, 'detach');
        tab.state = 'closed';
        finishPaint(tab);
        tabs.delete(tab.id);
        tab.kitty?.dispose();
        tab.graphics?.dispose();
        tab.term.dispose();
        tab.screen.remove();
    }

    function setTheme(dark) {
        const next = dark ? darkTheme : lightTheme;
        if (theme === next) return;
        theme = next;
        for (const {term} of tabs.values()) {
            term.options.theme = {...theme};
            if (term.element) term.refresh(0, term.rows - 1);
        }
    }

    function setFontSize(size) {
        if (!Number.isFinite(size)) return;
        const next = Math.max(min, Math.min(max, Math.round(size)));
        if (next === fontSize) return;
        fontSize = next;
        if (active) {
            active.touch.cancelGesture();
            fitActive();
        }
    }

    function paste(text, enter) {
        if (!active || active.state !== 'live') return;
        latchControl(false);
        if (text) active.term.paste(text);
        if (enter) input(active, '\r');
    }

    return {
        tabs, open, show, attach, attached, data, end, close, setFontSize, setTheme, fitActive, syncTextScale,
        paste, updateLanguage, updateKeys, showExtra, hideExtra,
        inlineImage: preview.receive, closeImage: preview.close, resetImage: preview.reset
    };
}
