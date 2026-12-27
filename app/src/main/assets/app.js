'use strict';

(() => {
    // Leave the static upgrade instructions in place if xterm failed to parse
    // or the WebView lacks features needed by the terminal and host forms.
    if (typeof window.Terminal !== 'function' || !window.FitAddon || typeof FitAddon.FitAddon !== 'function' ||
        typeof window.WeakRef !== 'function' || typeof Element.prototype.replaceChildren !== 'function' ||
        typeof Object.fromEntries !== 'function') return;

    const $ = selector => document.querySelector(selector);
    const bar = $('#bar');
    const content = $('#content');
    const layer = $('#layer');
    const screen = $('#terminal');
    const termState = $('#term-state');
    const snack = $('#snack');
    const esc = escapeText;
    const connections = new Map();
    const model = {
        hosts: [], keys: [], selectedTab: '',
        background: false, backgroundIssue: '',
        theme: localStorage.getItem('theme') || 'auto',
        font: Math.min(22, Math.max(9, Number(localStorage.getItem('font')) || 13)),
        host: id => model.hosts.find(host => host.id === id),
        key: id => model.keys.find(key => key.id === id),
        connection(id) {
            if (!connections.has(id)) {
                connections.set(id, {phase: 'offline', reason: '', notice: '', version: '', terminals: []});
            }
            return connections.get(id);
        }
    };
    let page = {kind: 'home'};
    const history = [];
    let modal = null;
    let night = false;
    let ready = false;
    let snackTimer;
    let keyBusy = false;
    let saving = false;

    function post(op, payload = {}) {
        window.Pocket.post(JSON.stringify({op, ...payload}));
    }

    const terminal = terminalTabs(post, icon, () => {
        sheet('compose', ui.compose, views.compose(), page.tab);
        $('#compose').focus();
    });
    const {tabs} = terminal;
    const views = createViews(model, terminal);
    terminal.setFontSize(model.font);

    function toast(message) {
        clearTimeout(snackTimer);
        snack.textContent = message;
        snack.hidden = false;
        snackTimer = setTimeout(() => { snack.hidden = true; }, 3200);
    }

    function applyTheme() {
        const dark = model.theme === 'dark' || (model.theme === 'auto' && night);
        document.documentElement.classList.toggle('dark', dark);
        post('theme', {dark});
    }

    function dismiss() {
        modal = null;
        layer.hidden = true;
        layer.replaceChildren();
        bar.removeAttribute('inert');
        content.removeAttribute('inert');
        screen.removeAttribute('inert');
    }

    function sheet(kind, title, body, id = '') {
        modal = {kind, id};
        const menu = kind === 'menu';
        layer.classList.toggle('menu-open', menu);
        layer.innerHTML = `<section role="dialog" aria-modal="true" aria-label="${esc(title)}"
            class="${menu ? 'menu' : 'sheet'}">
            ${menu ? '' : `<h2 class="sheet-title">${esc(title)}</h2>`}${body}</section>`;
        bar.setAttribute('inert', '');
        content.setAttribute('inert', '');
        screen.setAttribute('inert', '');
        layer.hidden = false;
    }

    function confirmAction(title, message, label, callback) {
        sheet('confirm', title, `<div class="inset"><p>${esc(message)}</p><div class="actions">
            ${views.button('dismiss', ui.cancel)}${views.button('confirm', label, '', 'primary destructive')}</div></div>`);
        modal.callback = callback;
    }

    function updateTerminal() {
        const tab = tabs.get(page.tab);
        const state = model.connection(tab.host);
        const live = tab.state === 'live';
        termState.hidden = live;
        for (const key of $('#term-keys').children) key.disabled = !live;
        if (live) return;
        const waiting = state.phase === 'connecting';
        const retry = tab.state === 'ended' && !waiting;
        const label = waiting ? (state.notice || ui[state.reason]) :
            tab.message || ui[tab.reason] || ui[state.reason] || ui.terminalOpening;
        termState.innerHTML = `<span class="spacer wrap">${esc(label)}</span>` +
            (retry ? views.button('retry', ui.reconnect, tab.id) : '') +
            (waiting ? views.button('disconnect', ui.cancel, tab.host) : '');
    }

    function valid(target) {
        if (target.kind === 'terminal') return tabs.has(target.tab);
        if (target.kind === 'host' || (target.kind === 'edit' && target.id)) return !!model.host(target.id);
        return true;
    }

    function render(restore = false) {
        if (!valid(page)) page = {kind: 'home'};
        const hasTerminal = page.kind === 'terminal';
        const grid = page.kind === 'tabs';
        bar.classList.toggle('tabs-bg', grid);
        bar.classList.toggle('terminal-bar', hasTerminal);
        content.classList.toggle('tabs-bg', grid);
        screen.hidden = !hasTerminal;
        content.hidden = hasTerminal;
        terminal.show(hasTerminal ? tabs.get(page.tab) : null);
        bar.innerHTML = views.header(page);
        if (hasTerminal) {
            content.replaceChildren();
            updateTerminal();
        } else {
            content.innerHTML = `<div class="page">${views.pageBody(page)}</div>`;
            content.scrollTop = restore ? (page.scroll || 0) : 0;
        }
        bar.classList.toggle('shadow', !hasTerminal && content.scrollTop > 4);
    }

    function navigate(target, replace = false) {
        dismiss();
        if (!replace) {
            page.scroll = content.scrollTop;
            history.push(page);
        }
        page = target;
        if (page.kind === 'terminal') model.selectedTab = page.tab;
        else if (page.kind === 'home') model.selectedTab = '';
        render();
    }

    function home() {
        history.length = 0;
        navigate({kind: 'home'}, true);
    }

    function back() {
        if (modal) {
            dismiss();
            return true;
        }
        if (!history.length && page.kind === 'home') return false;
        do {
            page = history.pop() || {kind: 'home'};
        } while (!valid(page));
        model.selectedTab = page.tab || '';
        render(true);
        return true;
    }
    window.pocketBack = back;

    function refreshView() {
        // A host event must not replace a form, discard IME composition, or steal focus.
        if (page.kind === 'search') {
            $('#content .page').innerHTML = views.searchResults(page.query);
        } else if (['home', 'host', 'hosts', 'tabs', 'terminal'].includes(page.kind)) {
            page.scroll = content.scrollTop;
            render(true);
        }
    }

    function search() {
        navigate({kind: 'search', query: ''}, page.kind === 'tabs');
        $('#query').focus();
    }

    function runSearch(forceAdd = false) {
        const query = page.query.trim();
        const normalized = query.toLowerCase();
        const matches = model.hosts.find(h => [h.name, h.address, profileAddress(h)]
            .some(value => value && value.toLowerCase() === normalized));
        if (!forceAdd && matches) return visitHost(matches.id);
        const first = $('#content [data-act="terminal"], #content [data-act="host"]');
        if (!forceAdd && first) return first.click();
        const draft = parseDestination(query);
        if (!draft && query) return toast(ui.invalidDestination);
        navigate({kind: 'edit', draft: draft || {}}, true);
    }

    function connect(id) {
        const state = model.connection(id);
        if (state.phase !== 'offline') return;
        Object.assign(state, {phase: 'connecting', reason: 'connectingSsh', notice: '', version: '', loading: true});
        post('connect', {id});
        refreshView();
    }

    function visitHost(id) {
        if (!model.host(id)) return;
        if (page.kind !== 'host' || page.id !== id) {
            navigate({kind: 'host', id}, page.kind === 'search');
        }
        connect(id);
    }

    function openTerminal(id, info) {
        const state = model.connection(id);
        if (!info || state.phase !== 'online') return toast(ui.sessionChanged);
        const tab = terminal.open(id, info);
        navigate({kind: 'terminal', tab: tab.id}, ['tabs', 'search', 'terminal'].includes(page.kind));
        terminal.attach(tab);
        updateTerminal();
    }

    function switchTab(id) {
        if (!id) return home();
        const tab = tabs.get(id);
        if (!tab) return;
        history.length = 0;
        history.push({kind: 'home'}, {kind: 'host', id: tab.host});
        navigate({kind: 'terminal', tab: id}, true);
    }

    function closeTab(id) {
        const tab = tabs.get(id);
        if (!tab) return;
        terminal.close(tab);
        if (model.selectedTab === id) model.selectedTab = '';
        if (page.tab === id) back();
        else refreshView();
    }

    function retry(tab) {
        const state = model.connection(tab.host);
        if (state.phase === 'online') {
            terminal.attach(tab);
            updateTerminal();
        } else {
            state.resume = tab.id;
            connect(tab.host);
        }
    }

    function hostForm() {
        const form = $('#host-form');
        const data = Object.fromEntries(new FormData(form));
        data.id = page.id || '';
        data.mode = $('#modes .active').dataset.id;
        if (data.mode !== 'key') data.key = '';
        return data;
    }

    function clearFieldError(form) {
        const error = form.querySelector('.field-error');
        const invalid = form.querySelector('[aria-invalid="true"]');
        if (error) error.remove();
        if (invalid) {
            invalid.removeAttribute('aria-invalid');
            invalid.removeAttribute('aria-describedby');
        }
    }

    function fieldError(input, message) {
        clearFieldError(input.form);
        const details = input.closest('details');
        if (details) details.open = true;
        const error = document.createElement('small');
        error.className = 'field-error';
        error.id = input.form.id + '-error';
        error.setAttribute('role', 'alert');
        error.textContent = message;
        const row = input.closest('.split') || input.closest('.field');
        row.appendChild(error);
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', error.id);
        input.focus();
        row.scrollIntoView({block: 'center'});
    }

    function saveHost(andConnect) {
        const form = $('#host-form');
        if (saving) return;
        const host = hostForm();
        const fields = form.elements;
        const address = host.address.trim();
        if (!address) return fieldError(fields.address, ui.addressRequired);
        if (/[\s/?#\\@]/.test(address) || address.split(':').length === 2) {
            return fieldError(fields.address, ui.invalidAddress);
        }
        if (!/^\d+$/.test(host.port) || Number(host.port) < 1 || Number(host.port) > 65535) {
            return fieldError(fields.port, ui.invalidPort);
        }
        if (!host.user.trim() || /\s/.test(host.user.trim())) {
            return fieldError(fields.user, ui.invalidUser);
        }
        if (host.mode === 'key' && !host.key) return sheet('newKey', ui.addSshKey, views.newKey());
        if (host.executable.trim() && !/^(\/([a-zA-Z0-9_.+-]+\/)*)?(hc|herdr-core)$/.test(host.executable.trim())) {
            return fieldError(fields.executable, ui.invalidExecutable);
        }
        if (host.session.trim() && !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(host.session.trim())) {
            return fieldError(fields.session, ui.invalidSession);
        }
        clearFieldError(form);
        host.port = Number(host.port);
        saving = true;
        post('save', {host, connect: andConnect});
    }

    function selectMode(button) {
        for (const choice of document.querySelectorAll('#modes button')) {
            choice.classList.toggle('active', choice === button);
            choice.setAttribute('aria-pressed', String(choice === button));
            choice.innerHTML = (choice === button ? icon('check', 17) : '') +
                {password: ui.password, key: ui.privateKey, interactive: ui.interactive}[choice.dataset.id];
        }
        $('#key-input').hidden = button.dataset.id !== 'key';
    }

    function keyInfo(id) {
        const key = model.key(id);
        if (key) sheet('keyInfo', key.name, views.keyInfo(key), id);
    }

    function newKey(op) {
        if (keyBusy) return;
        const name = $('#layer input[name="label"]').value.trim();
        const format = op === 'generate' ? ui.generatedKeyName : ui.importedKeyName;
        const label = name || formatText(format, {number: model.keys.length + 1});
        keyBusy = true;
        post(op, {label});
    }

    function showPin(id) {
        const host = model.host(id);
        sheet('pin', ui.fingerprint, `<div class="inset stack"><p>${esc(profileAddress(host))}</p>
            <pre class="mono-box wrap">${esc(host.fingerprint)}</pre><div class="form-actions">
            ${views.button('forget', ui.removeFingerprint, id, 'text-button danger')}${views.button('dismiss', ui.done, '', 'primary')}
            </div></div>`, id);
    }

    function editFont(delta) {
        model.font = Math.max(9, Math.min(22, model.font + delta));
        localStorage.setItem('font', model.font);
        terminal.setFontSize(model.font);
        render(true);
    }

    function perform(button) {
        const {act, id, address} = button.dataset;
        if (modal && ['menu', 'hostMenu'].includes(modal.kind)) dismiss();
        switch (act) {
            case 'reloadProfiles':
                button.disabled = true;
                button.textContent = ui.retryingLoad;
                return post('init');
            case 'back': return back();
            case 'home': return home();
            case 'dismiss': return dismiss();
            case 'confirm': {
                const callback = modal.callback;
                dismiss();
                return callback();
            }
            case 'menu': return sheet('menu', ui.more, views.menu(page));
            case 'hostMenu': {
                const host = model.host(id);
                if (host) sheet('hostMenu', hostTitle(host), views.hostMenu(host), id);
                return;
            }
            case 'hosts':
            case 'keys':
            case 'settings':
            case 'help':
            case 'tabs': return navigate({kind: act});
            case 'newTab':
            case 'search': return search();
            case 'clearQuery': {
                const input = $('#query');
                input.value = page.query = '';
                refreshView();
                input.focus();
                return;
            }
            case 'useQuery': return runSearch(true);
            case 'addHost': return navigate({kind: 'edit'});
            case 'edit': return navigate({kind: 'edit', id});
            case 'mode': return selectMode(button);
            case 'save': return saveHost(false);
            case 'host':
            case 'connect': {
                if (page.kind === 'terminal' && tabs.get(page.tab).host === id && act === 'connect') {
                    return retry(tabs.get(page.tab));
                }
                return visitHost(id);
            }
            case 'disconnect': return post('disconnect', {id});
            case 'refresh': return post('refresh', {id});
            case 'refreshAll':
                for (const [key, state] of connections) {
                    if (state.phase === 'online') post('refresh', {id: key});
                }
                return;
            case 'remove': return confirmAction(ui.deleteHost,
                formatText(ui.deleteHostHint, {name: hostTitle(model.host(id))}), ui.deleteAction, () => post('remove', {id}));
            case 'pin': return showPin(id);
            case 'forget': return confirmAction(ui.forgetFingerprintTitle, ui.forgetFingerprintHint,
                ui.removeAction, () => post('forget', {id}));
            case 'addKey': return sheet('newKey', ui.addSshKey, views.newKey());
            case 'generate':
            case 'pasteKey':
            case 'chooseKey': return newKey(act);
            case 'keyInfo': return keyInfo(id);
            case 'copyKey': return post('copyKey', {id});
            case 'deleteKey': return confirmAction(ui.deleteKey,
                formatText(ui.deleteKeyHint, {name: model.key(id).name}), ui.deleteAction, () => post('deleteKey', {id}));
            case 'create': return sheet('create', ui.newTerminal, views.newTerminal(), id);
            case 'terminal': {
                const info = model.connection(id).terminals.find(item => item.address === address);
                return openTerminal(id, info);
            }
            case 'switch': return switchTab(id);
            case 'closeTab': return closeTab(id);
            case 'closeAll': return confirmAction(ui.closeAllTabs, ui.closeAllHint, ui.closeAll, () => {
                for (const tab of tabs.values()) terminal.close(tab);
                model.selectedTab = '';
                refreshView();
            });
            case 'retry': return retry(tabs.get(id));
            case 'paste':
            case 'submitText': {
                const tab = tabs.get(modal.id);
                if (!tab || tab.state !== 'live' || page.tab !== modal.id) return toast(ui.terminalClosed);
                const text = $('#compose').value;
                if (!text) return toast(ui.enterText);
                dismiss();
                terminal.paste(text, act === 'submitText');
                return;
            }
            case 'background': return post('background', {enabled: !model.background});
            case 'notificationSettings': return post('notificationSettings');
            case 'language':
                return post('language', {id});
            case 'theme':
                model.theme = id;
                localStorage.setItem('theme', id);
                applyTheme();
                render(true);
                return;
            case 'larger': return editFont(1);
            case 'smaller': return editFont(-1);
        }
    }

    document.addEventListener('click', event => {
        if (event.target === layer) return dismiss();
        const button = event.target.closest('button[data-act]');
        if (button && !button.disabled) perform(button);
    });

    content.addEventListener('scroll', () => bar.classList.toggle('shadow', content.scrollTop > 4));

    document.addEventListener('input', event => {
        if (event.target.getAttribute('aria-invalid') === 'true') clearFieldError(event.target.form);
        if (event.target.id === 'query') {
            page.query = event.target.value;
            refreshView();
        }
    });

    document.addEventListener('submit', event => {
        event.preventDefault();
        const form = event.target;
        if (form.id === 'host-form') return saveHost(true);
        if (form.id === 'search-form') return runSearch();
        if (form.id === 'create-form') {
            if (model.connection(modal.id).phase !== 'online') return toast(ui.reconnectHost);
            const data = Object.fromEntries(new FormData(form));
            const name = data.name.trim();
            if (name && (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(name) || /^t[0-9][0-9a-z]*$/.test(name))) {
                return fieldError(form.elements.namedItem('name'),
                    ui.invalidTerminalName);
            }
            form.querySelector('[type="submit"]').disabled = true;
            post('create', {id: modal.id, name, cwd: data.cwd.trim(), line: data.line.trim()});
        }
    });

    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && (modal || page.kind !== 'terminal')) back();
    });

    function snapshot({action, id, data, night: systemNight}) {
        model.hosts = data.hosts;
        model.keys = data.keys;
        night = systemNight;
        if (!ready) {
            ready = true;
            applyTheme();
            render();
        }
        switch (action) {
            case 'init':
                if (modal && modal.kind === 'hostMenu' && modal.id === id) {
                    sheet('hostMenu', hostTitle(model.host(id)), views.hostMenu(model.host(id)), id);
                }
                return;
            case 'save':
            case 'saveConnect': {
                saving = false;
                if (page.kind === 'edit') back();
                if (action === 'saveConnect') visitHost(id);
                else {
                    refreshView();
                    toast(ui.hostSaved);
                }
                return;
            }
            case 'remove':
                for (const tab of tabs.values()) {
                    if (tab.host === id) terminal.close(tab);
                }
                connections.delete(id);
                if (!valid(page)) home();
                else refreshView();
                toast(ui.hostDeleted);
                return;
            case 'forget':
                refreshView();
                return toast(ui.fingerprintRemoved);
            case 'keyAdded':
                keyBusy = false;
                if (page.kind === 'edit') $('#key-input').innerHTML = views.keyInput(id);
                else if (page.kind === 'keys') render();
                return keyInfo(id);
            case 'deleteKey':
                if (page.kind === 'edit') $('#key-input').innerHTML = views.keyInput('');
                if (page.kind === 'keys') render();
                return toast(ui.keyDeleted);
        }
    }

    function onHost(id, event) {
        if (!model.host(id)) return;
        const state = model.connection(id);
        const tab = tabs.get(event.tab);
        if (event.tab && (!tab || tab.host !== id)) return;
        switch (event.type) {
            case 'phase':
                state.reason = event.reason;
                break;
            case 'notice':
                state.notice = event.message;
                break;
            case 'connected':
                Object.assign(state, {phase: 'online', version: event.version, reason: '', notice: ''});
                post('init');
                break;
            case 'list': {
                state.loading = false;
                state.terminals = event.terminals;
                const current = new Map(event.terminals.map(info => [info.address, info]));
                for (const item of tabs.values()) {
                    if (item.host !== id) continue;
                    const info = current.get(item.info.address);
                    if (info) item.info = info;
                    if (item.id === state.resume) {
                        if (info) terminal.attach(item);
                        else terminal.end(item, 'terminalEnded');
                    }
                }
                state.resume = '';
                break;
            }
            case 'created': {
                const info = event.terminal;
                if (!state.terminals.some(item => item.address === info.address)) state.terminals.push(info);
                if (modal && modal.kind === 'create' && modal.id === id) {
                    dismiss();
                    return openTerminal(id, info);
                }
                toast(formatText(ui.terminalCreated, {name: terminalTitle(info)}));
                break;
            }
            case 'attached':
                terminal.attached(tab);
                break;
            case 'data':
                return terminal.data(tab, event.base64);
            case 'ended':
                terminal.end(tab, 'terminalEnded');
                post('refresh', {id});
                break;
            case 'error':
                if (event.method === 'terminal.list') state.loading = false;
                if (tab) terminal.end(tab, event.reason || 'terminalUnavailable', event.message);
                if (event.method === 'terminal.run' && $('#create-form')) {
                    $('#create-form [type="submit"]').disabled = false;
                }
                toast(event.message || ui[event.reason] || ui.tryAgain);
                break;
            case 'disconnected':
                Object.assign(state, {phase: 'offline', version: '', reason: event.reason, notice: '',
                    terminals: [], loading: false, resume: ''});
                for (const item of tabs.values()) {
                    if (item.host === id) terminal.end(item, event.reason || 'disconnected');
                }
                if (modal && modal.kind === 'create' && modal.id === id) dismiss();
                post('init');
                break;
        }
        refreshView();
    }

    window.pocketEvent = event => {
        switch (event.type) {
            case 'background': {
                if (model.background === event.enabled && model.backgroundIssue === event.issue) return;
                const wasEnabled = model.background;
                model.background = event.enabled;
                model.backgroundIssue = event.issue;
                if (page.kind === 'settings') {
                    page.scroll = content.scrollTop;
                    render(true);
                }
                if (wasEnabled && event.issue && page.kind !== 'settings') toast(ui[event.issue]);
                return;
            }
            case 'language':
                readLanguage();
                terminal.updateLanguage();
                snack.hidden = true;
                if (page.kind === 'settings') render(true);
                else refreshView();
                return;
            case 'snapshot': return snapshot(event);
            case 'host': return onHost(event.id, event.event);
            case 'system':
                night = event.night;
                return applyTheme();
            case 'resume':
                terminal.fitActive();
                return;
            case 'keyCancelled':
                keyBusy = false;
                return;
            case 'copied': return toast(ui.keyCopied);
            case 'error':
                keyBusy = saving = false;
                if (!ready) {
                    night = window.matchMedia('(prefers-color-scheme: dark)').matches;
                    applyTheme();
                    content.innerHTML = views.loadError();
                    return;
                }
                return toast(ui[event.reason] || ui.tryAgain);
        }
    };

    content.replaceChildren();
    post('init');
})();
