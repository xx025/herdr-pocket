'use strict';

function bindTerminalInput(term) {
    const editor = term.textarea;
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
    term.attachCustomKeyEventHandler(event => {
        const ime = event.keyCode === 229 || event.isComposing || !preview.hidden;
        if (event.type === 'keydown') hardwareKey = !ime;
        if (event.type === 'keyup') hardwareKey = false;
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
            commitText(event.data);
            return;
        }
        preview.hidden = false;
        preview.textContent = event.data;
        preview.style.fontSize = term.options.fontSize + 'px';
        preview.style.top = editor.style.top;
        preview.style.lineHeight = editor.style.lineHeight;
        const lastLeft = term.element.clientWidth - preview.offsetWidth;
        preview.style.left = Math.max(0, Math.min(editor.offsetLeft, lastLeft)) + 'px';
    }

    for (const name of ['compositionstart', 'compositionupdate', 'compositionend']) {
        term.element.addEventListener(name, composition, true);
    }
    editor.addEventListener('blur', () => {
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

function terminalTabs(post, icon, onCompose) {
    const screens = document.querySelector('#screens');
    const keyboard = document.querySelector('#term-keys');
    const tabs = new Map();
    const encoder = new TextEncoder();
    let active = null;
    let nextTab = 1;
    let fontSize = 13;
    let control = false;
    let pendingFit = 0;
    const controls = [
        ['Esc', 'escape', '\x1b'], ['Ctrl', 'control'], ['Tab', 'tabKey', '\t'],
        ['keyboard_arrow_left', 'left', 'D'], ['keyboard_arrow_up', 'up', 'A'],
        ['keyboard_arrow_down', 'down', 'B'], ['keyboard_arrow_right', 'right', 'C'],
        ['keyboard_return', 'enter', '\r'], ['keyboard', 'showKeyboard'],
        ['edit', 'compose']
    ];

    keyboard.innerHTML = controls.map(([label], index) =>
        `<button type="button" data-index="${index}">${index < 3 ? label : icon(label, 23)}</button>`
    ).join('');

    function updateLanguage() {
        document.querySelector('#terminal').setAttribute('aria-label', ui.terminal);
        keyboard.setAttribute('aria-label', ui.terminalKeys);
        controls.forEach(([, title], index) => keyboard.children[index].setAttribute('aria-label', ui[title]));
        for (const tab of tabs.values()) {
            if (tab.term.textarea) tab.term.textarea.setAttribute('aria-label', ui.terminalInput);
        }
    }
    updateLanguage();

    function latchControl(value) {
        control = value;
        const button = keyboard.children[1];
        button.classList.toggle('active', value);
        button.setAttribute('aria-pressed', String(value));
    }

    function send(tab, op, payload = {}) {
        post(op, {id: tab.host, tab: tab.id, ...payload});
    }

    function input(tab, text, binary = false) {
        if (tab.state !== 'live' || active !== tab || document.hidden) return;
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

    function sendKey(index) {
        const tab = active;
        if (!tab || tab.state !== 'live') return;
        const [label, , code] = controls[index];
        if (label === 'Ctrl') {
            latchControl(!control);
        } else if (label === 'keyboard') {
            tab.term.focus();
            post('keyboard');
        } else if (label === 'edit') {
            onCompose();
        } else if (label.startsWith('keyboard_arrow')) {
            const prefix = tab.term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';
            input(tab, control ? '\x1b[1;5' + code : prefix + code);
            latchControl(false);
        } else {
            input(tab, code);
        }
    }

    // Keep the IME attached to xterm while tapping the accessory keys.
    keyboard.addEventListener('mousedown', event => event.preventDefault());
    keyboard.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (button) sendKey(Number(button.dataset.index));
    });

    function fitActive() {
        cancelAnimationFrame(pendingFit);
        pendingFit = requestAnimationFrame(() => {
            if (active && screens.clientHeight > 0) active.fit.fit();
        });
    }

    if (typeof ResizeObserver === 'function') new ResizeObserver(fitActive).observe(screens);
    window.addEventListener('resize', fitActive);
    document.addEventListener('visibilitychange', () => {
        if (active && active.state === 'live') send(active, 'focus', {active: !document.hidden});
        if (!document.hidden) fitActive();
    });

    function open(host, info) {
        let tab = Array.from(tabs.values()).find(item => item.host === host && item.info.address === info.address);
        if (tab) {
            tab.info = info;
            return tab;
        }
        const id = 'terminal-' + nextTab++;
        const screen = document.createElement('div');
        screen.className = 'screen';
        screens.appendChild(screen);
        const term = new Terminal({
            theme: {
                background: '#101318', foreground: '#e3e5ea', cursor: '#a8c7fa',
                selectionBackground: '#254c78', black: '#1b1e24', brightBlack: '#8a929f',
                green: '#86d6a4', blue: '#8ab4f8', red: '#ff928a', yellow: '#fdd663',
                cyan: '#8adbe2', magenta: '#d6b7fa'
            },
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
        term.onResize(size => {
            if (tab.state === 'live' && tab === active) send(tab, 'resize', size);
        });
        return tab;
    }

    function show(tab) {
        if (active === tab) return;
        if (active) {
            active.screen.classList.remove('active');
            active.term.blur();
            if (active.state === 'live') send(active, 'focus', {active: false});
        }
        active = tab;
        latchControl(false);
        if (!active) return;
        active.screen.classList.add('active');
        if (!tab.term.element) {
            tab.term.open(tab.screen);
            bindTerminalInput(tab.term);
        }
        tab.fit.fit();
        if (tab.state === 'live') send(tab, 'focus', {active: true});
        fitActive();
    }

    function attach(tab) {
        if (tab.state === 'live' || tab.state === 'attaching') return;
        tab.generation++;
        tab.state = 'attaching';
        tab.reason = '';
        tab.message = '';
        if (tab === active) tab.fit.fit();
        const {cols, rows} = tab.term;
        send(tab, 'attach', {address: tab.info.address, cols, rows});
    }

    function attached(tab) {
        tab.term.reset();
        tab.term.options.disableStdin = false;
        tab.state = 'live';
        send(tab, 'focus', {active: tab === active && !document.hidden});
        if (tab === active) {
            const {cols, rows} = tab.term;
            send(tab, 'resize', {cols, rows});
        }
    }

    function data(tab, base64) {
        if (tab.state !== 'live') return;
        const generation = tab.generation;
        const raw = atob(base64);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        // Acknowledge only consumed bytes; the core grants 256 KiB of initial stream credit.
        tab.term.write(bytes, () => {
            if (tab.state === 'live' && tab.generation === generation) {
                send(tab, 'credit', {bytes: bytes.length});
            }
        });
    }

    function end(tab, reason, message = '') {
        tab.generation++;
        tab.term.options.disableStdin = true;
        tab.state = 'ended';
        tab.reason = reason;
        tab.message = message;
        if (tab === active) tab.term.blur();
    }

    function close(tab) {
        if (tab === active) show(null);
        if (tab.state === 'live' || tab.state === 'attaching') send(tab, 'detach');
        tab.state = 'closed';
        tabs.delete(tab.id);
        tab.term.dispose();
        tab.screen.remove();
    }

    function preview(tab) {
        const buffer = tab.term.buffer.active;
        const lines = [];
        for (let row = buffer.length - 1; row >= 0 && lines.length < 12; row--) {
            const line = buffer.getLine(row);
            const text = line ? line.translateToString(true).slice(0, 80) : '';
            if (text || lines.length) lines.unshift(text);
        }
        return lines.join('\n');
    }

    function setFontSize(size) {
        fontSize = size;
        for (const tab of tabs.values()) tab.term.options.fontSize = size;
        fitActive();
    }

    function paste(text, enter) {
        if (!active || active.state !== 'live') return;
        latchControl(false);
        if (text) active.term.paste(text);
        if (enter) input(active, '\r');
    }

    return {tabs, open, show, attach, attached, data, end, close, preview, setFontSize, fitActive, paste, updateLanguage};
}
