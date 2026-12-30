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
    const screens = $('#screens');
    const fontHint = screens.querySelector('.font-hint');
    const termState = $('#term-state');
    const snack = $('#snack');
    const esc = escapeText;
    const connections = new Map();
    const fontRange = {min: 9, max: 22};
    const defaultFont = 13;
    function fontSize(value) {
        return Math.max(fontRange.min, Math.min(fontRange.max, Math.round(Number(value) || defaultFont)));
    }
    const model = {
        hosts: [], keys: [], selectedTab: '',
        background: false, backgroundIssue: '',
        homeNavPosition: localStorage.getItem('homeNavPosition') === 'top' ? 'top' : 'bottom',
        noticeAlerts: Object.fromEntries(['blocked', 'error', 'done'].map(status =>
            [status, localStorage.getItem('noticeAlert/' + status) !== '0'])),
        theme: localStorage.getItem('theme') || 'auto',
        fontRange, font: fontSize(localStorage.getItem('font')),
        host: id => model.hosts.find(host => host.id === id),
        key: id => model.keys.find(key => key.id === id),
        connection(id) {
            if (!connections.has(id)) {
                connections.set(id, {phase: 'offline', reason: '', notice: '', version: '', terminals: [],
                    spaces: [], writable: false, autoState: '', resumeEligible: false, canPauseStartup: false,
                    manualRetry: false, canRetry: false, pinning: new Set(),
                    lastPane: new Map(), identities: new Map(), terminalChecks: new Map(),
                    notices: loadMarkers('notices/' + id)});
            }
            return connections.get(id);
        }
    };
    const roots = {attention: {kind: 'attention'}, workspacePage: {kind: 'workspacePage'}};
    let selectedRoot = roots.workspacePage;
    let page = selectedRoot;
    let foreground = true;
    let order = 0;
    const history = [];
    let modal = null;
    let night = false;
    let ready = false;
    let snackTimer;
    let fontTimer;
    let keyBusy = false;
    let saving = false;
    let requestId = 0;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const ease = 'cubic-bezier(.2, 0, 0, 1)';

    function post(op, payload = {}) {
        if (op === 'attach' || op === 'create') payload.dark = document.documentElement.classList.contains('dark');
        window.Pocket.post(JSON.stringify({op, ...payload}));
    }

    function compose() {
        const tab = tabs.get(page.tab);
        if (tab?.state !== 'live') return toast(ui.terminalClosed);
        sheet('compose', ui.composeOrPaste, views.compose(), page.tab);
        modal.generation = tab.generation;
        $('#compose').focus();
    }
    const terminal = terminalTabs(post, compose, fontRange, beginPaneSwipe, tab =>
        foreground && !modal && layer.hidden && !sliding && page.kind === 'terminal' &&
        tabs.get(page.tab) === tab && model.connection(tab.host).phase === 'online');
    const {tabs} = terminal;
    const views = createViews(model, terminal);
    terminal.setFontSize(model.font);

    function toast(message) {
        clearNoticeUndo();
        clearTimeout(snackTimer);
        snack.textContent = message;
        snack.hidden = false;
        snackTimer = setTimeout(() => { snack.hidden = true; }, 3200);
    }

    screens.addEventListener('terminal-paging', event => {
        if (event.target === tabs.get(page.tab)?.screen && event.detail.prompt) toast(ui.swipePageHint);
    });

    function savePreference(key, value) {
        try {
            localStorage.setItem(key, String(value));
            return true;
        } catch {
            toast(ui.storageWriteFailed);
        }
    }

    function loadMarkers(key) {
        try {
            const entries = JSON.parse(localStorage.getItem(key) || '[]');
            return new Map(entries.filter(entry => Array.isArray(entry) && entry.length === 2 &&
                typeof entry[0] === 'string' && typeof entry[1] === 'string'));
        } catch {
            return new Map();
        }
    }

    const migratingNotices = new Set();

    function clearLegacyNotices(id) {
        for (const name of ['seen/', 'later/', 'read/']) localStorage.removeItem(name + id);
        migratingNotices.delete(id);
    }

    function saveMarkers(id, markers, terminals) {
        // Preserve every live choice, but bound addresses absent from recent snapshots.
        if (terminals && markers.size > 512) {
            const live = new Set(terminals.map(info => info.address));
            for (const address of markers.keys()) {
                if (markers.size <= 512) break;
                if (!live.has(address)) markers.delete(address);
            }
        }
        const key = 'notices/' + id;
        if (markers.size) {
            if (!savePreference(key, JSON.stringify(Array.from(markers)))) return;
        } else localStorage.removeItem(key);
        // A failed upgrade keeps both the in-memory choices and the old keys for retry.
        if (migratingNotices.has(id)) clearLegacyNotices(id);
    }

    function migrateNotices(hosts) {
        const ids = new Set(hosts.map(host => host.id));
        for (const key of Object.keys(localStorage)) {
            const match = /^(seen|read|later|notices)\/(.+)$/.exec(key);
            if (!match) continue;
            const [, type, id] = match;
            if (!ids.has(id)) localStorage.removeItem(key);
            else if (type !== 'notices') migratingNotices.add(id);
        }
        for (const id of migratingNotices) {
            const {notices} = model.connection(id);
            // A committed new marker wins even if cleanup was interrupted.
            for (const [address, token] of loadMarkers('read/' + id)) {
                if (!notices.has(address)) notices.set(address, noticeFingerprint(token));
            }
            for (const [address, token] of loadMarkers('later/' + id)) {
                if (!notices.has(address)) notices.set(address, '+' + noticeFingerprint(token));
            }
            // Old seen-only entries match creation time, status time and turn once.
            for (const [address, stamp] of loadMarkers('seen/' + id)) {
                if (!notices.has(address)) notices.set(address, '~' + noticeFingerprint(stamp));
            }
            saveMarkers(id, notices);
        }
    }

    function reconcileNotices(id, state) {
        const markers = state.notices;
        let changed = markers.size > 512;
        for (const info of state.terminals) {
            const marker = markers.get(info.address);
            if (!marker) continue;
            if (info.status === 'done' && marker === '~' + noticeFingerprint(stateToken(info))) {
                markers.set(info.address, noticeToken(info));
                changed = true;
            } else if (noticeBucket(state, info) === 'unread') {
                // Older bridges omitted the blocked kind. Bind an existing choice once.
                const prefix = marker.startsWith('+') ? '+' : '';
                if (blockedKind(info) && marker === prefix + noticeToken(info, '')) {
                    markers.set(info.address, prefix + noticeToken(info));
                } else markers.delete(info.address);
                changed = true;
            }
        }
        if (changed) saveMarkers(id, markers, state.terminals);
    }

    const undoBar = $('#notice-undo');
    let noticeUndo;
    let undoTimer;

    function clearNoticeUndo(restoring = false) {
        if (!noticeUndo) return;
        clearTimeout(undoTimer);
        noticeUndo = null;
        const focused = undoBar.contains(document.activeElement);
        undoBar.hidden = true;
        undoBar.querySelector('button').remove();
        if (restoring) return; // Keep the scroll range until the restored rows are back.
        content.classList.remove('has-notice-undo');
        if (focused && page.kind === 'attention') content.querySelector('.notice-filter-trigger')?.focus({preventScroll: true});
    }

    function validNoticeUndo() {
        if (!noticeUndo || page.kind !== 'attention') return false;
        for (const [id, changes] of noticeUndo) {
            const state = connections.get(id);
            if (!model.host(id) || state !== changes.state || state.phase !== 'online') return false;
            const current = new Map(state.terminals.map(info => [info.address, info]));
            for (const {address, token, bucket} of changes.rows) {
                const info = current.get(address);
                if (!info || noticeToken(info) !== token || !attentionLevel(state, info) ||
                    state.terminalChecks.has(address) || noticeBucket(state, info) !== bucket) return false;
            }
        }
        return true;
    }

    function saveNoticeChanges(changes, restore = false) {
        for (const [id, {state, rows}] of changes) {
            for (const row of rows) {
                const marker = restore ? row.before : row.after;
                state.notices.delete(row.address);
                if (marker) state.notices.set(row.address, marker);
            }
            saveMarkers(id, state.notices, state.terminals);
        }
    }

    function finishNoticeSlide() {
        if (tabPress?.slide) abortTabPress();
        sliding?.clear();
    }

    function switchNotices(id) {
        if (!['later', 'unread'].includes(id) || (page.noticeTab || 'unread') === id) return;
        finishNoticeSlide();
        clearNoticeUndo();
        page.noticeTab = id;
        content.scrollTop = 0;
        refreshView({filterDirection: id === 'later' ? 1 : -1});
        content.querySelector('.notice-filter-trigger')?.focus({preventScroll: true});
    }

    // Update elapsed labels in place so a minute tick cannot replace a pressed row.
    setInterval(() => {
        if (!foreground || document.hidden || page.kind !== 'attention') return;
        for (const node of content.querySelectorAll('.agent-age')) {
            const age = views.agentAge(Number(node.dataset.stamp));
            if (node.textContent !== age) node.textContent = age;
        }
    }, 60000);

    function markNotices(bucket, label, button) {
        if (page.kind !== 'attention' || !content.contains(button)) return;
        const {id, address} = button.dataset;
        const shown = button.closest('.session-row')?.querySelector('.row-main').dataset.notice;
        const pending = refreshPending;
        finishNoticeSlide();
        // A deferred list can contain unseen new messages, especially for Mark all.
        if (pending && shown === undefined) return;
        const changes = new Map();
        const filter = page.noticeTab || 'unread';
        for (const {host, sessions} of attentionTabs(model)) {
            if (id && host.id !== id) continue;
            const state = model.connection(host.id);
            for (const session of sessions) {
                const {info} = session;
                if (session.bucket !== filter || (id ? info.address !== address : filter !== 'unread')) continue;
                const token = noticeToken(info);
                if (pending && token !== shown) return;
                const before = state.notices.get(info.address);
                const after = bucket === 'read' ? token : bucket === 'later' ? '+' + token : undefined;
                if (!changes.has(host.id)) changes.set(host.id, {state, rows: []});
                changes.get(host.id).rows.push({address: info.address, token, bucket, before, after});
            }
        }
        if (!changes.size) return;
        saveNoticeChanges(changes);
        clearNoticeUndo();
        snack.hidden = true;
        noticeUndo = changes;
        // A press begun on a previous Undo must never activate its replacement.
        undoBar.querySelector('span').textContent = label;
        undoBar.insertAdjacentHTML('beforeend', views.button('undoNotices', ui.undoAction));
        undoBar.hidden = false;
        content.classList.add('has-notice-undo');
        undoTimer = setTimeout(clearNoticeUndo, 6000);
        refreshView(changes);
    }

    undoBar.addEventListener('focusin', () => clearTimeout(undoTimer));
    undoBar.addEventListener('focusout', () => {
        if (noticeUndo) undoTimer = setTimeout(clearNoticeUndo, 6000);
    });

    function undoNotices() {
        finishNoticeSlide();
        if (!validNoticeUndo()) return clearNoticeUndo();
        const scroll = content.scrollTop;
        const changes = noticeUndo;
        saveNoticeChanges(changes, true);
        clearNoticeUndo(true);
        refreshView({restore: changes, scroll});
        toast(ui.noticeUndone);
    }

    function restoreNoticeFocus(changes, scroll) {
        content.classList.remove('has-notice-undo');
        content.scrollTop = scroll;
        let target = content.querySelector('.notice-filter-trigger');
        const {top, bottom} = homeViewport();
        if (target && target.getBoundingClientRect().top < top) {
            let visible;
            for (const title of content.querySelectorAll('.attention-page .row-main')) {
                const rect = title.getBoundingClientRect();
                if (rect.top >= bottom) break;
                if (rect.top < top || rect.bottom > bottom) continue;
                visible ||= title;
                const {id, address} = title.dataset;
                if (changes.get(id)?.rows.some(row => row.address === address)) {
                    visible = title;
                    break;
                }
            }
            target = visible || target;
        }
        target?.focus({preventScroll: true});
    }

    function markVisible() {
        const tab = tabs.get(page.tab);
        if (!tab || tab.state !== 'live' || tab.info.status !== 'done' || modal || document.hidden || !foreground) return;
        const state = model.connection(tab.host);
        if (noticeBucket(state, tab.info) !== 'unread') return;
        const token = noticeToken(tab.info);
        requestAnimationFrame(() => {
            if (page.tab !== tab.id || tab.state !== 'live' || tab.info.status !== 'done' ||
                tab.screen.hidden || !tab.screen.clientHeight || modal || document.hidden || !foreground ||
                noticeToken(tab.info) !== token || noticeBucket(state, tab.info) !== 'unread') return;
            state.notices.set(tab.info.address, token);
            saveMarkers(tab.host, state.notices, state.terminals);
        });
    }
    document.addEventListener('visibilitychange', resumePage);

    function hideFontHint() {
        clearTimeout(fontTimer);
        fontHint.hidden = true;
    }

    function setFont(value, applied = false) {
        const size = fontSize(value);
        if (model.font === size) return;
        model.font = size;
        if (!applied) terminal.setFontSize(size);
        savePreference('font', size);
        for (const controls of document.querySelectorAll('.font-controls')) {
            controls.querySelector('.font-value').value = size + ' px';
            controls.querySelector('[data-act="smaller"]').disabled = size === fontRange.min;
            controls.querySelector('[data-act="larger"]').disabled = size === fontRange.max;
        }
        const sample = $('.terminal-sample');
        if (sample) sample.style.setProperty('--terminal-font', size + 'px');
    }

    screens.addEventListener('terminal-font', event => {
        if (event.target !== tabs.get(page.tab)?.screen) return;
        const {phase, size} = event.detail;
        if (phase === 'cancel') return hideFontHint();
        clearTimeout(fontTimer);
        fontHint.value = size + ' px';
        fontHint.hidden = false;
        if (phase === 'commit') {
            setFont(size, true);
            fontTimer = setTimeout(hideFontHint, 700);
        }
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            hideFontHint();
            abortTabPress();
            sliding?.clear();
        }
    });

    let barsFrame;
    let lastBars = '';
    function syncBars() {
        if (barsFrame) return;
        barsFrame = requestAnimationFrame(() => {
            barsFrame = null;
            // Resolve the same surfaces and scrim as the WebView, including the closing transition.
            const rgb = element => getComputedStyle(element).backgroundColor.match(/[\d.]+/g).map(Number);
            const [red, green, blue, alpha = 1] = layer.hidden ? [0, 0, 0, 0] : rgb(layer);
            function blend(element, opacity = alpha) {
                const [r, g, b] = rgb(element);
                const mix = (value, tint) => Math.round(value * (1 - opacity) + tint * opacity);
                return (mix(r, red) << 16) + (mix(g, green) << 8) + mix(b, blue);
            }
            const pageSurface = roots[page.kind] || page.kind === 'tabs' ? content : document.documentElement;
            const surface = screen.hidden ? pageSurface : screen;
            const bottom = screen.hidden ? surface : $('#term-keys');
            const sheet = !layer.hidden && !layer.classList.contains('closing') && layer.querySelector('.sheet');
            const flush = sheet && sheet.offsetWidth === window.innerWidth && sheet.offsetHeight + sheet.offsetTop >= window.innerHeight;
            const colors = {
                top: blend(bar.offsetHeight ? bar : surface), surface: blend(surface),
                bottom: flush ? blend(sheet, 0) : blend(bottom),
                headerHeight: bar.offsetHeight,
                footerHeight: screen.hidden ? 0 : screen.clientHeight - screens.clientHeight
            };
            const dark = document.documentElement.classList.contains('dark');
            const key = JSON.stringify([dark, colors]);
            if (lastBars !== key) {
                lastBars = key;
                post('theme', {dark, colors});
            }
            if (!layer.hidden && layer.getAnimations().length) syncBars();
        });
    }
    if (typeof ResizeObserver === 'function') {
        const observer = new ResizeObserver(syncBars);
        observer.observe(bar);
        observer.observe(screens);
    }

    function applyTheme() {
        const dark = model.theme === 'dark' || (model.theme === 'auto' && night);
        document.documentElement.classList.toggle('dark', dark);
        terminal.setTheme(dark);
        syncBars();
    }

    function panelFrame(panel) {
        const {opacity, transform} = getComputedStyle(panel);
        return {opacity, transform};
    }

    function foldedPanel(menu) {
        return {opacity: 0, transform: menu ? 'translateY(-6px) scale(.92)' : 'translateY(min(18%, 72px))'};
    }

    function dismiss(animate = true) {
        if (!modal) return;
        if (modal.kind === 'closeTerminal' && modal.request && !modal.busy) {
            post('cancelClose', {id: modal.id, request: modal.request});
        }
        const panes = modal.kind === 'panes';
        if (modal.kind === 'workspaceTabs') clearDragVisuals();
        modal = null;
        const panel = layer.firstElementChild;
        function clear() {
            if (modal || layer.firstElementChild !== panel) return;
            layer.hidden = true;
            layer.replaceChildren();
            syncBars();
        }
        if (!animate || reducedMotion.matches) clear();
        else {
            const backgroundColor = getComputedStyle(layer).backgroundColor;
            layer.getAnimations().forEach(animation => animation.cancel());
            layer.classList.add('closing');
            layer.animate([{backgroundColor}, {backgroundColor: 'transparent'}], {duration: 160});
            syncBars();
            panel.setAttribute('inert', '');
            const start = panelFrame(panel);
            panel.getAnimations().forEach(animation => animation.cancel());
            panel.animate([start, foldedPanel(panel.classList.contains('menu'))],
                {duration: 160, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards'}).onfinish = clear;
        }
        bar.removeAttribute('inert');
        content.removeAttribute('inert');
        screen.removeAttribute('inert');
        if (panes) focusPaneTitle();
        if (tabs.get(page.tab)?.resume) queueMicrotask(resumePage);
        else markVisible();
    }

    function sheet(kind, title, body, id = '') {
        tabs.get(page.tab)?.touch?.cancelPaneSwipe();
        if (tabPress?.root) abortTabPress();
        clearNoticeUndo();
        const menu = kind === 'menu';
        const previous = layer.firstElementChild;
        const replacing = previous?.classList.contains('menu') === menu;
        const resume = replacing && layer.classList.contains('closing');
        const refresh = modal?.kind === kind && modal.id === id;
        const start = resume || refresh ? panelFrame(previous) : replacing ?
            {opacity: .72, transform: 'translateY(16px)'} : foldedPanel(menu);
        const scrim = previous && getComputedStyle(layer).backgroundColor;
        layer.getAnimations().forEach(animation => animation.cancel());
        layer.classList.remove('closing');
        modal = {kind, id};
        if (menu || kind === 'hostMenu') modal.items = body;
        layer.classList.toggle('menu-open', menu);
        layer.innerHTML = `<section role="dialog" aria-modal="true" aria-label="${esc(title)}"
            class="${menu ? 'menu' : 'sheet'}${kind === 'renameTab' ? ' rename-tab-sheet' : ''}${kind === 'closeTerminal' ? ' close-terminal-sheet' : ''}">
            ${menu ? '' : `<h2 class="sheet-title">${esc(title)}</h2>`}${body}</section>`;
        bar.setAttribute('inert', '');
        content.setAttribute('inert', '');
        screen.setAttribute('inert', '');
        layer.hidden = false;
        if (!reducedMotion.matches) {
            if (!refresh) layer.animate([{backgroundColor: scrim || 'transparent'}, {}], {duration: 200, easing: ease});
            if (!refresh || previous.getAnimations().length) {
                layer.firstElementChild.animate([start, {opacity: 1, transform: 'none'}],
                    {duration: menu || replacing ? 190 : 260, easing: ease});
            }
        }
        syncBars();
    }

    function confirmAction(title, message, label, callback) {
        const text = esc(message).replace(/\u200b/g, '<wbr>');
        sheet('confirm', title, `<div class="inset"><p>${text}</p><div class="actions">
            ${views.button('dismiss', ui.cancel)}${views.button('confirm', label, '', 'primary destructive')}</div></div>`);
        modal.callback = callback;
    }

    function resumePage() {
        if (tabs.get(page.tab)?.resume) updateTerminal();
        else markVisible();
    }

    function updateTerminal() {
        const tab = tabs.get(page.tab);
        const state = model.connection(tab.host);
        if (tab.resume && foreground && !document.hidden && !modal && !tab.checking &&
            state.phase === 'online' && !state.loading) {
            // A check can confirm survival, but only a fresh list can authorize reattachment.
            const identity = state.identities.get(tab.info.address);
            if (!identity?.finished && identity?.createdMs === tab.resume && paneCreatedMs(tab.info) === tab.resume) {
                terminal.attach(tab);
            }
        }
        const live = tab.state === 'live';
        if (modal?.kind === 'terminalDetails') {
            // The same address can reappear with a different process or move into a workspace.
            if (modal.tab !== tab || !live || tab.checking || tab.generation !== modal.generation ||
                tab.info.createdMs !== modal.createdMs || tab.info.address !== modal.address ||
                state.workspace?.location.has(tab.info.address)) {
                dismiss(false);
            } else {
                const row = views.terminalDetails(tab);
                if (row !== modal.row) layer.querySelector('.pane-list').innerHTML = modal.row = row;
            }
        }
        termState.hidden = live;
        terminal.updateKeys();
        if (live) return markVisible();
        const waiting = state.phase === 'connecting';
        const loading = state.phase === 'online' && state.loading;
        const retry = tab.state === 'ended' && !waiting && !loading;
        let label = tab.message || ui[tab.reason] || ui[state.reason] || ui.terminalOpening;
        if (waiting) label = state.notice || ui[state.reason] || ui.connectingSsh;
        else if (loading) label = ui.loadingSessions;
        else if (retry && (tab.checking || !paneCreatedMs(tab.info))) label = ui.sessionChanged;
        let actions = '';
        if (waiting) actions = views.connectionActions(state, tab.host, true);
        else if (retry && !paneCreatedMs(tab.info)) actions = views.button('host', ui.hostSessions, tab.host);
        else if (retry) actions = views.button('retry', ui.reconnect, tab.id);
        termState.innerHTML = '<span class="spacer wrap">' + esc(label) + '</span>' + actions;
    }

    function valid(target) {
        if (target.kind === 'terminal') return tabs.has(target.tab);
        if (target.kind === 'host' || (target.kind === 'edit' && target.id)) return !!model.host(target.id);
        return true;
    }

    function render(restore = false) {
        // This render consumes any model changes queued during the slide.
        refreshPending = false;
        if (!committingSlide) sliding?.clear();
        hideFontHint();
        if (!valid(page)) page = selectedRoot;
        if (noticeUndo && !validNoticeUndo()) clearNoticeUndo();
        const hasTerminal = page.kind === 'terminal';
        const grid = page.kind === 'tabs';
        const home = !!roots[page.kind];
        bar.classList.toggle('home-root', home);
        content.classList.toggle('home-root', home);
        content.classList.toggle('nav-bottom', home && model.homeNavPosition === 'bottom');
        bar.classList.toggle('tabs-bg', grid);
        bar.classList.toggle('terminal-bar', hasTerminal);
        content.classList.toggle('tabs-bg', grid);
        screen.hidden = !hasTerminal;
        content.hidden = hasTerminal;
        terminal.show(hasTerminal ? tabs.get(page.tab) : null);
        if (hasTerminal) {
            tabs.get(page.tab).visited = ++order;
            rememberPane();
        }
        updateHeader();
        if (hasTerminal) {
            content.replaceChildren();
            updateTerminal();
        } else {
            const focus = page.kind === 'settings' && document.activeElement.dataset;
            const restoreSetting = focus && ['homeNavPosition', 'noticeAlert'].includes(focus.act);
            const scroll = restoreSetting ? content.scrollTop : page.scroll;
            content.innerHTML = `<div class="page">${views.pageBody(page)}</div>`;
            content.scrollTop = restore ? (scroll || 0) : 0;
            if (restoreSetting) {
                content.querySelector(`[data-act="${focus.act}"][data-id="${focus.id}"]`)?.focus({preventScroll: true});
            }
        }
        bar.classList.toggle('shadow', !hasTerminal && content.scrollTop > 4);
        syncBars();
    }

    function centerOffset(strip, item) {
        const bounds = strip.getBoundingClientRect();
        const rect = item.getBoundingClientRect();
        return rect.left + rect.width / 2 - bounds.left - bounds.width / 2;
    }

    function tabScrollTarget(strip, item) {
        return Math.max(0, strip.scrollLeft + centerOffset(strip, item));
    }

    // Only add space at the end so the last tab can reach the center.
    function setTabEndSpace(strip) {
        const last = strip.lastElementChild;
        if (!last) return;
        const right = last.getBoundingClientRect().width / 2;
        last.style.marginRight = 'calc(50% - ' + right + 'px)';
    }

    function centerTappedTab(id, offset) {
        const strip = bar.querySelector('.workspace-tabs');
        const item = strip?.querySelector('.workspace-tab-item.is-current');
        if (!item || item.dataset.tab !== id) return;
        const center = strip.scrollLeft + centerOffset(strip, item);
        // Selection can change the preceding label width and add a pane number.
        // Start the native scroll at the previous on-screen center of the tap.
        if (!reducedMotion.matches) strip.scrollLeft = center - offset;
        strip.scrollTo({left: Math.max(0, center), behavior: reducedMotion.matches ? 'auto' : 'smooth'});
        updateStripFade(strip);
    }

    function revealTab(smooth = false) {
        const strip = bar.querySelector('.workspace-tabs');
        const current = strip?.querySelector('.workspace-tab-item.is-current');
        if (!current) return;
        const bounds = strip.getBoundingClientRect();
        const button = current.getBoundingClientRect();
        const inset = Math.min(12, Math.max(0, (bounds.width - button.width) / 2));
        const delta = Math.min(0, button.left - bounds.left - inset) || Math.max(0, button.right - bounds.right + inset);
        if (delta) strip.scrollBy({left: delta, behavior: smooth && !reducedMotion.matches ? 'smooth' : 'auto'});
    }

    let lastHeader = '';
    let stripTimer;
    let pendingHeader = false;

    function updateStripFade(strip = bar.querySelector('.workspace-tabs')) {
        if (!strip) return;
        const bounds = strip.getBoundingClientRect();
        strip.classList.toggle('has-left-fade', strip.firstElementChild?.getBoundingClientRect().left < bounds.left - 1);
        strip.classList.toggle('has-right-fade', strip.lastElementChild?.getBoundingClientRect().right > bounds.right + 1);
    }

    // Let native flings finish before applying remote title, order or status changes.
    bar.addEventListener('scroll', event => {
        if (!event.target.matches('.workspace-tabs')) return;
        updateStripFade(event.target);
        clearTimeout(stripTimer);
        stripTimer = setTimeout(() => {
            stripTimer = null;
            if (pendingHeader && !tabPress) updateHeader();
        }, 150);
    }, true);

    function updateHeader() {
        const markup = views.header(page);
        pendingHeader = false;
        if (markup === lastHeader && page.kind === 'terminal') return;
        const strip = bar.querySelector('.workspace-tabs');
        const selected = strip?.querySelector('[aria-pressed="true"]');
        const active = tabs.get(page.tab);
        const place = active && model.connection(active.host).workspace?.location.get(active.info.address);
        const sameGroup = place && selected?.dataset.id === active.host && selected.dataset.space === place.group.id;
        const sameTab = sameGroup && selected.dataset.tab === place.tab.id;
        const samePane = sameTab && strip.dataset.pane === active.id;
        if (samePane && (stripTimer || tabPress)) {
            pendingHeader = true;
            return;
        }
        const position = sameGroup ? strip.scrollLeft : 0;
        // A tab pinned at the start is also aligned. Re-evaluate it after a rename.
        const aligned = !sameGroup || (sameTab && Math.abs(tabScrollTarget(strip, selected) - position) <= 1);
        // If a label before the visible range changes width, keep the first visible tab in place.
        const anchor = sameTab && position > 0 && Array.from(strip.children)
            .find(item => item.getBoundingClientRect().right > strip.getBoundingClientRect().left);
        const offset = anchor && anchor.getBoundingClientRect().left;
        const focused = strip?.contains(document.activeElement) && document.activeElement.closest('.workspace-tab-item')?.dataset.tab;
        lastHeader = markup;
        bar.innerHTML = markup;
        const next = bar.querySelector('.workspace-tabs');
        if (!next) return;
        setTabEndSpace(next);
        const find = id => Array.from(next.children).find(item => item.dataset.tab === id);
        if (sameGroup && focused) find(focused)?.querySelector('.workspace-tab-button')?.focus({preventScroll: true});
        const item = anchor ? find(anchor.dataset.tab) : null;
        if (aligned) next.scrollLeft = tabScrollTarget(next, next.querySelector('.is-current'));
        else if (item) next.scrollLeft = item.getBoundingClientRect().left - offset;
        else next.scrollLeft = position;
        if (!samePane && !aligned) revealTab(!!sameGroup);
        updateStripFade(next);
    }
    let layoutWidth = window.innerWidth;
    window.addEventListener('resize', () => {
        syncBars();
        if (window.innerWidth !== layoutWidth) {
            layoutWidth = window.innerWidth;
            abortTabPress();
            tabs.get(page.tab)?.touch?.cancelPaneSwipe();
            sliding?.clear();
            const strip = bar.querySelector('.workspace-tabs');
            if (strip) {
                setTabEndSpace(strip);
                const current = strip.querySelector('.is-current');
                if (current) strip.scrollLeft = tabScrollTarget(strip, current);
            }
        }
        updateStripFade();
    });

    let entrance;

    function transition(direction, surface = page.kind === 'terminal' ? screen : content) {
        entrance?.cancel();
        if (committingSlide || reducedMotion.matches) return;
        // Deeper screens enter from the right. Back reveals the previous
        // level from slightly behind, along the same horizontal axis.
        const forward = direction > 0;
        entrance = surface.animate([
            {opacity: forward ? .62 : .76, transform: forward ? 'translateX(18%)' : 'translateX(-10%) scale(.975)'},
            {opacity: 1, transform: 'none'}
        ], {duration: forward ? 290 : 240, easing: 'cubic-bezier(.18,.75,.2,1)'});
    }

    function renderRoute(previous, restore, direction) {
        if (committingSlide || reducedMotion.matches) return render(restore);
        const nav = roots[previous.kind] && roots[page.kind] && content.querySelector('.home-actions');
        const source = tabs.get(previous.tab);
        const target = tabs.get(page.tab);
        const body = nav ? content.querySelector('.home-body') : source?.screen;
        if (body && (nav || (source && target && source !== target))) {
            let step;
            if (nav) {
                const pages = Object.keys(roots);
                step = pages.indexOf(page.kind) - pages.indexOf(previous.kind);
            } else if (source.host === target.host) {
                const order = paneSwipeOrder(model.connection(source.host), source);
                const index = tab => order?.rows.findIndex(info => info?.address === tab.info.address);
                if (index(source) >= 0 && index(target) >= 0) step = index(target) - index(source);
            }
            if (step || !nav) {
                const slide = startSlide(body, null, () => {
                    render(restore);
                    return nav ? content.querySelector('.home-body') : target.screen;
                }, nav || null);
                return slide.jump(step || direction);
            }
        }
        render(restore);
        transition(direction);
    }

    function navigate(target, replace = false) {
        dismiss(false);
        if (!replace) {
            page.scroll = content.scrollTop;
            history.push(page);
        }
        const previous = page;
        page = target;
        if (page.kind === 'terminal') model.selectedTab = page.tab;
        renderRoute(previous, false, target.direction || 1);
    }

    function home(kind) {
        if (roots[page.kind]) page.scroll = content.scrollTop;
        if (kind) selectedRoot = roots[kind];
        if (page === selectedRoot) return;
        const previous = page;
        dismiss(false);
        history.length = 0;
        page = selectedRoot;
        model.selectedTab = '';
        renderRoute(previous, true, -1);
    }

    function back() {
        if (!modal && terminal.closeImage()) return true;
        if (modal) {
            if (modal.kind === 'panes' && modal.fromList) return showWorkspaceTabs(modal.id, modal.space);
            if (modal.kind === 'closeTerminal' && modal.picker && !modal.busy) return cancelPaneClose();
            dismiss();
            return true;
        }
        if (page.kind === 'attention' && page.noticeTab === 'later') {
            switchNotices('unread');
            return true;
        }
        if (page.kind === 'terminal' && terminal.hideExtra()) return true;
        if (!history.length && roots[page.kind]) return false;
        const previous = page;
        do {
            page = history.pop() || selectedRoot;
        } while (!valid(page));
        model.selectedTab = page.tab || '';
        renderRoute(previous, true, -1);
        if (page.kind === 'tabs' && previous.kind === 'myHosts') {
            bar.querySelector('[data-act="menu"]')?.focus({preventScroll: true});
        }
        return true;
    }
    window.pocketBack = back;

    const noticeExitMs = 40;

    function noticeAnimation(element, frames, timing) {
        const animation = element.animate(frames, timing);
        // Align the first visible frame with the click instead of waiting for play readiness.
        animation.startTime = document.timeline.currentTime;
        return animation;
    }

    function exitNotices(before, changes) {
        const container = content.querySelector('.page');
        const bounds = container.getBoundingClientRect();
        for (const [id, {rows}] of changes) {
            for (const {address} of rows) {
                const old = before.get(JSON.stringify([id, address]));
                if (!old) continue;
                // Never reconnect a pressed element. Only the inert copy outlives the render.
                const card = old.row.closest('.attention-tab').cloneNode(false);
                card.append(old.row.cloneNode(true));
                card.setAttribute('inert', '');
                card.setAttribute('aria-hidden', 'true');
                for (const button of card.querySelectorAll('button')) button.removeAttribute('data-act');
                card.classList.add('notice-exit');
                card.style.transformOrigin = 'top center';
                card.style.top = (old.top - bounds.top) + 'px';
                card.style.left = (old.left - bounds.left) + 'px';
                card.style.width = old.width + 'px';
                container.append(card);
                const animation = noticeAnimation(card, [{opacity: 1, transform: 'none'},
                    {opacity: 0, transform: 'translateX(-10px) scale(.74)'}],
                    {duration: noticeExitMs, easing: 'ease-out', fill: 'forwards'});
                animation.onfinish = animation.oncancel = () => card.remove();
            }
        }
    }

    function animateNotices(before, headings, motion) {
        const list = content.querySelector('.attention-page');
        if (!list) return;
        const removing = motion instanceof Map;
        if (removing) exitNotices(before, motion);
        const options = {duration: 180, easing: ease, fill: 'backwards'};
        const empty = list.querySelector('.empty');
        if (motion.filterDirection) {
            // One composited transition, independent of the number of visible rows.
            noticeAnimation(list.querySelector('.notice-results'), [{opacity: .76}, {opacity: 1}],
                {duration: 105, easing: ease});
            return;
        }
        if (empty) {
            noticeAnimation(empty, [{opacity: 0, transform: 'translateY(6px)'}, {opacity: 1, transform: 'none'}],
                {...options, duration: 95, delay: noticeExitMs});
            return;
        }

        // Keep live controls at their visible positions until the departing text is gone.
        const offsets = new Map();
        // The first heading owns the persistent Later/Unread shortcut, even when
        // its title, count or actions change. Only move subsequent dividers.
        for (const heading of list.querySelectorAll('.section-title:not(:first-child)')) {
            const old = headings.get(heading.dataset.group);
            offsets.set(heading, old === undefined ? null : old - heading.getBoundingClientRect().top);
        }
        let lastTop = -Infinity;
        let reordered = false;
        for (const [key, {row, top}] of sessionPositions()) {
            const card = row.closest('.attention-tab');
            const target = card.classList.contains('is-single') ? card : row;
            const old = before.get(key);
            offsets.set(target, old ? old.top - top : null);
            if (!removing && target === row && (!old || old.row.closest('.is-single'))) reordered = true;
            if (!old) continue;
            // A surviving first pane gains a source line where its removed sibling was.
            if (removing && target === card && old.row.nextElementSibling) offsets.set(card, null);
            if (old.top < lastTop) reordered = true;
            lastTop = old.top;
        }
        // A mixed tab can change priority and pass other rows. Bring the affected
        // cards and their headings in at their final positions instead of crossing.
        if (reordered) {
            const entering = new Set();
            for (const [target, delta] of offsets) {
                if (delta !== 0) entering.add(target.closest('.attention-tab') || target);
            }
            offsets.clear();
            for (const target of entering) offsets.set(target, null);
        }
        // Keep the moving bottom row inside the clipped home swipe viewport.
        const drop = Math.max(0, ...offsets.values());
        if (drop) list.style.paddingBottom = drop + 'px';
        for (const [target, delta] of offsets) {
            if (delta === 0) continue;
            const fresh = delta === null;
            // Fade at the final position so a new divider never crosses a row.
            // Block taps during the delay without hiding the keyboard focus target.
            let animation;
            if (fresh) {
                const delay = removing ? noticeExitMs : reordered ? 0 : 120;
                if (delay) noticeAnimation(target, {pointerEvents: ['none', 'none']}, delay);
                animation = noticeAnimation(target, [{opacity: 0}, {opacity: 1}], {...options, duration: 105, delay});
            } else {
                const timing = removing ? {duration: 155, easing: 'cubic-bezier(.38,.22,.31,1)'} : options;
                animation = noticeAnimation(target, [{transform: `translateY(${delta}px)`}, {transform: 'none'}], timing);
            }
            if (delta === drop) animation.onfinish = () => { list.style.paddingBottom = ''; };
        }
    }

    // A single standalone row with a neighbour in the same section cannot
    // reorder the other groups. Keep those nodes and their existing layout.
    function removeNoticeCard(list, items, before, motion) {
        if (!before || !(motion instanceof Map) || motion.size !== 1 || list.style.paddingBottom) return false;
        const [id, {rows}] = motion.entries().next().value;
        if (rows.length !== 1) return false;
        const old = before.get(JSON.stringify([id, rows[0].address]));
        const card = old?.row.closest('.attention-tab.is-single');
        if (!card || !(card.previousElementSibling?.matches('.attention-tab') ||
                card.nextElementSibling?.matches('.attention-tab'))) return false;
        const heading = list.querySelector(`.section-title[data-group="${card.dataset.group}"]`);
        card.remove();
        const first = list.querySelector('.section-title');
        if (heading && heading !== first) {
            const count = heading.querySelector('.agent-count');
            count.textContent = Number(count.textContent) - 1;
        }
        first.outerHTML = views.attentionPage(items, page, true);
        return true;
    }

    function refreshNotices(motion) {
        const animate = motion && !reducedMotion.matches;
        const before = animate && !motion.filterDirection ? sessionPositions() : null;
        const headings = new Map();
        const headerBottom = () => content.querySelector('.attention-page .section-title')?.getBoundingClientRect().bottom;
        const oldBottom = before && headerBottom();
        if (before) {
            for (const title of content.querySelectorAll('.attention-page .section-title:not(:first-child)')) {
                headings.set(title.dataset.group, title.getBoundingClientRect().top);
            }
        }
        const focused = !modal && content.querySelector(
            '.attention-page button:focus-visible, .notice-filter-trigger:focus');
        const row = focused && focused.closest('.session-row');
        const index = row ? Array.from(content.querySelectorAll('.attention-page .session-row')).indexOf(row) : -1;
        const list = motion && !refreshPending && content.querySelector('.attention-page');
        if (list) {
            // Local actions change only the inbox and its unread group count.
            content.querySelectorAll('.notice-exit').forEach(card => card.remove());
            const items = attentionTabs(model);
            if (!removeNoticeCard(list, items, before, motion)) list.outerHTML = views.attentionPage(items, page);
            if (!motion.filterDirection) {
                const count = items.filter(item => item.alerting).length;
                content.querySelector('.home-actions [data-act="attention"]').outerHTML =
                    views.homeNavButton(page, 'attention', ui.attention, count);
            }
        } else render(true);
        // Choose a visible row in the final layout before the animation translates it.
        if (motion?.restore) restoreNoticeFocus(motion.restore, motion.scroll);
        // Reserve space for a taller first heading before moving the old stack.
        const shift = before && headerBottom() - oldBottom;
        if (shift > 0) {
            for (const position of before.values()) position.top += shift;
            for (const [title, top] of headings) headings.set(title, top + shift);
        }
        if (animate) animateNotices(before, headings, motion);
        if (!focused || motion?.restore) return;
        const buttons = content.querySelectorAll('.attention-page button');
        const same = Array.from(buttons).find(button =>
            ['act', 'id', 'address'].every(key => button.dataset[key] === focused.dataset[key]));
        if (same) {
            const title = same.closest('.session-row')?.querySelector('.row-main');
            const oldToken = row?.querySelector('.row-main').dataset.notice;
            const target = title && oldToken !== title.dataset.notice ? title : same;
            return target.focus({preventScroll: true});
        }
        // A read or saved row disappears. Continue on a title, never on another quick action.
        const titles = content.querySelectorAll('.attention-page .session-row .row-main');
        const next = titles[Math.min(index, titles.length - 1)];
        (next || content.querySelector('.notice-filter-trigger'))?.focus();
    }

    function refreshView(motion) {
        if (noticeUndo && sliding && !validNoticeUndo()) clearNoticeUndo();
        if (roots[page.kind] && sliding && !committingSlide) {
            refreshPending = true;
            return;
        }
        // A host event must not replace a form, discard IME composition, or steal focus.
        if (page.kind === 'search') {
            $('#content .page').innerHTML = views.searchResults(page.query);
        } else if (page.kind === 'terminal') {
            updateHeader();
            updateTerminal();
        } else if (roots[page.kind] || ['host', 'myHosts', 'tabs'].includes(page.kind)) {
            page.scroll = content.scrollTop;
            if (page.kind === 'attention') refreshNotices(motion);
            else render(true);
        }
        refreshMenu();
    }

    function search() {
        navigate({kind: 'search', query: ''}, page.kind === 'tabs');
        $('#query').focus();
    }

    function runSearch(forceAdd = false) {
        const query = page.query.trim();
        const {draft, explicit, exact} = searchDestination(query, model.hosts);
        if (explicit && exact.length) {
            if (exact.length === 1) visitHost(exact[0].id);
            return;
        }
        if (!forceAdd && !explicit) {
            const normalized = query.toLowerCase();
            const match = model.hosts.find(h => [h.name, h.address].some(value => value && value.toLowerCase() === normalized));
            if (match) return visitHost(match.id);
            const first = $('#content [data-act="terminal"], #content [data-act="host"]');
            if (first) return first.click();
        }
        if (!draft && query) return toast(ui.invalidDestination);
        navigate({kind: 'edit', draft: draft || {}}, true);
    }

    function connect(id, immediate = false, fromAuto = false) {
        if (!model.host(id)) return;
        const state = model.connection(id);
        if (immediate ? !state.canRetry : state.phase !== 'offline') return;
        const keepGuidance = immediate || fromAuto || state.autoState === 'failed';
        Object.assign(state, {phase: 'connecting', reason: 'connectingSsh', notice: '', version: '',
            canRetry: false, resumeEligible: false, canPauseStartup: false, loading: true,
            manualRetry: keepGuidance, autoState: keepGuidance ? 'connecting' : state.autoState});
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

    function rememberPane() {
        const tab = tabs.get(page.tab);
        if (!tab) return;
        const state = model.connection(tab.host);
        const place = state.workspace?.location.get(tab.info.address);
        if (!place) return;
        const key = workspaceTabKey(place.group, place.tab);
        tab.place = {space: place.group.id, tab: place.tab.id, key};
        rememberWorkspacePane(state, key, tab.info);
    }

    function indexWorkspaces(id, state) {
        const current = tabs.get(page.tab);
        const tracking = current?.host === id && current.touch?.swipePending;
        const previous = tracking ? paneSwipeOrder(state, current)?.key : undefined;
        state.workspace = workspaceIndex(model.host(id), state);
        if (previous !== undefined && previous !== paneSwipeOrder(state, current)?.key) {
            current.touch?.cancelPaneSwipe();
        }
        for (const tab of tabs.values()) {
            if (tab.host !== id) continue;
            const place = state.workspace.location.get(tab.info.address);
            if (place) tab.place = {space: place.group.id, tab: place.tab.id,
                key: workspaceTabKey(place.group, place.tab)};
        }
        if (tabs.get(page.tab)?.host === id) rememberPane();
    }

    function openTerminal(id, info, direction = 1) {
        const state = model.connection(id);
        const identity = info && state.identities.get(info.address);
        if (state.phase !== 'online' || !identity || identity.finished ||
            identity.createdMs !== paneCreatedMs(info)) return toast(ui.sessionChanged);
        const tab = terminal.open(id, info);
        navigate({kind: 'terminal', tab: tab.id, direction}, ['tabs', 'terminal'].includes(page.kind));
        terminal.attach(tab);
        updateTerminal();
    }

    function switchTab(id) {
        if (!id) return home();
        const tab = tabs.get(id);
        if (!tab) return;
        if (history[history.length - 1]?.kind === 'terminal') history.pop();
        navigate({kind: 'terminal', tab: id}, true);
    }

    function forgetPane(state, address) {
        for (const [key, last] of state.lastPane) {
            if (last.address === address) state.lastPane.delete(key);
        }
    }

    function releaseTab(tab) {
        const state = model.connection(tab.host);
        const {address} = tab.info;
        terminal.close(tab);
        if (model.selectedTab === tab.id) model.selectedTab = '';
        if (state.terminalChecks.get(address)?.tab === tab.id) state.terminalChecks.delete(address);
        for (let i = history.length - 1; i >= 0; i--) {
            if (history[i].tab === tab.id) history.splice(i, 1);
        }
        forgetPane(state, address);
        const key = tab.place?.key;
        if (!key) return;
        const siblings = Array.from(tabs.values()).filter(item => item.host === tab.host && item.place?.key === key);
        siblings.sort((a, b) => b.visited - a.visited);
        if (siblings.length) rememberWorkspacePane(state, key, siblings[0].info);
    }

    function closingPane(state, info) {
        return state.closing?.targets.get(info.address) === paneCreatedMs(info);
    }

    function paneSwipeOrder(state, tab) {
        const place = state.workspace?.location.get(tab.info.address);
        if (!place || place.inherited) return;
        // Traverse the strip in desktop order, including tabs not yet opened on this phone.
        // Enter a split tab at its near edge so reversing the swipe retraces the same path.
        const rows = [];
        const layout = workspaceTabs(place.group).map(item => {
            const panes = paneRows(item);
            rows.push(...panes);
            return [item.id, panes.map(info => info && [info.address, paneCreatedMs(info)])];
        });
        return {key: JSON.stringify([place.group.id, layout]), rows};
    }

    let sliding;
    let committingSlide = false;
    let refreshPending = false;

    // Only the visible body and its immediate neighbor move. The navigation
    // change is synchronous at release, before either page starts coasting.
    function startSlide(body, neighbor, commit, nav = null) {
        const width = body.offsetWidth;
        const buttons = nav ? Array.from(nav.children) : [];
        const selected = buttons.findIndex(button => button.matches('[aria-current]'));
        const bounds = buttons.map(button => button.getBoundingClientRect());
        const centers = bounds.map(rect => rect.left + rect.width / 2);
        let line = nav?.querySelector('.home-line');
        let offset = 0;
        let carry = 0;
        let direction = 0;
        let side;
        let trailing;
        let indicator = 0;
        let widthChange = 0;
        let lineWidth = line?.offsetWidth || 1;
        const animations = [];
        const translate = x => 'translate3d(' + x + 'px,0,0)';

        function clear() {
            if (sliding !== slide) return;
            sliding = null;
            animations.forEach(animation => animation.cancel());
            body.style.transform = '';
            delete body.dataset.sliding;
            if (line) line.style.transform = '';
            side?.remove();
            trailing?.remove();
            if (refreshPending) queueMicrotask(() => {
                // A tap may have already rendered newer content, including
                // an animated notice change, before this microtask runs.
                if (refreshPending && !sliding) refreshView();
            });
        }

        function releaseSide() {
            // Never retain an inert preview of the terminal being activated.
            if (side?.node === tabs.get(page.tab)?.screen) return;
            const outgoing = side;
            side = null;
            return outgoing;
        }

        function takeOver(step = 0) {
            entrance?.cancel();
            if (sliding?.body === body) {
                carry = sliding.position();
                ({indicator, widthChange} = sliding.indicator());
                // A second tap in the same direction can leave part of the
                // first outgoing page exposed until the middle page crosses zero.
                if (step * carry > 0) trailing = sliding.releaseSide();
            }
            sliding?.clear();
            sliding = slide;
            body.dataset.sliding = '';
        }

        function jump(step) {
            takeOver(step);
            offset = carry;
            finish(step);
        }

        function move(dx, releasing) {
            if (reducedMotion.matches || !width) return;
            // A coalesced touchend can be well ahead of the last painted frame.
            // Use its distance to decide the destination, never to jump the track.
            if (releasing && sliding === slide) return;
            if (sliding !== slide) takeOver();
            // A second forward stroke can start while the previous page is
            // still arriving. Consume its residual offset over the first 64px.
            const residual = carry * dx < 0 ? carry * Math.max(0, 1 - Math.abs(dx) / 64) : carry;
            const distance = releasing ? 0 : Math.max(-width, Math.min(width, residual + dx));
            const next = -Math.sign(releasing ? dx : distance);
            if (direction !== next) {
                side?.remove();
                direction = next;
                side = direction ? neighbor(direction) : null;
            }
            offset = side ? distance : distance / (4 + Math.abs(distance) / 35);
            body.style.transform = translate(offset);
            if (side) side.node.style.transform = translate(offset + direction * width);
            if (line) {
                const progress = side ? Math.abs(offset) / width : 0;
                indicator = side ? (centers[selected + direction] - centers[selected]) * progress : 0;
                widthChange = side ? (bounds[selected + direction].width - bounds[selected].width) * progress : 0;
                line.style.transform = indicatorTransform();
            }
        }

        function indicatorTransform() {
            return translate(indicator) + ` scaleX(${1 + widthChange / lineWidth})`;
        }

        function finish(choice) {
            if (sliding !== slide) {
                if (choice && reducedMotion.matches) commit(choice);
                return;
            }
            // The validated destination belongs to this gesture, independent
            // of how far the preceding animation had travelled.
            if (choice) {
                const old = body;
                const scroll = content.scrollTop;
                if (side && direction !== Math.sign(choice)) trailing = side;
                else side?.remove();
                side = null;
                committingSlide = true;
                try {
                    body = commit(choice) || old;
                } finally {
                    committingSlide = false;
                }
                if (old !== body) {
                    old.style.transform = '';
                    delete old.dataset.sliding;
                    direction = -Math.sign(choice);
                    offset -= direction * width;
                    if (nav) {
                        indicator -= centers[selected + choice] - centers[selected];
                        // Keep both edges in place when the wider middle button takes ownership.
                        widthChange -= bounds[selected + choice].width - bounds[selected].width;
                        line = content.querySelector('.home-line');
                        lineWidth = line.offsetWidth || 1;
                        side = homePreview(old, scroll);
                    } else {
                        side = parkedScreen(old);
                    }
                } else if (trailing) {
                    side = trailing;
                    trailing = null;
                }
            }
            if (!offset || reducedMotion.matches) return clear();
            const options = {
                duration: 140 + 160 * Math.min(1, Math.abs(offset) / width),
                easing: 'cubic-bezier(.18,.65,.28,1)',
                fill: 'both'
            };
            function coast(node, from, to) {
                node.style.transform = '';
                animations.push(node.animate([{transform: translate(from)}, {transform: translate(to)}], options));
            }
            body.dataset.sliding = '';
            coast(body, offset, 0);
            if (side) coast(side.node, offset + direction * width, direction * width);
            if (trailing) coast(trailing.node, offset + 2 * direction * width, 2 * direction * width);
            if (line) {
                line.style.transform = '';
                animations.push(line.animate([{transform: indicatorTransform()}, {transform: 'none'}], options));
            }
            animations[0].onfinish = clear;
        }

        function remaining() {
            return 1 - (animations[0]?.effect.getComputedTiming().progress || 0);
        }

        const slide = {
            get body() { return body; },
            position: () => offset * remaining(),
            indicator: () => ({indicator: indicator * remaining(), widthChange: widthChange * remaining()}),
            move, jump, finish, clear, releaseSide, cancel: () => finish(0)
        };
        return slide;
    }

    function parkedScreen(node) {
        node.inert = true;
        node.style.visibility = 'visible';
        return {node, remove() {
            node.style.visibility = '';
            node.style.transform = '';
            node.inert = false;
        }};
    }

    function panePreview(host, info, direction) {
        if (!info) return;
        const mounted = Array.from(tabs.values()).find(item => item.host === host &&
            item.info.address === info.address && paneCreatedMs(item.info) === paneCreatedMs(info));
        if (mounted?.term.element && mounted.state === 'live') return parkedScreen(mounted.screen);
        const node = document.createElement('div');
        node.className = 'pane-preview';
        node.style.justifyItems = direction > 0 ? 'start' : 'end';
        node.inert = true;
        const place = model.connection(host).workspace.location.get(info.address);
        const label = document.createElement('span');
        label.textContent = place?.tab.names.get(info.address) || terminalTitle(info);
        node.append(label);
        screens.append(node);
        return {node, remove: () => node.remove()};
    }

    function homeViewport() {
        const nav = content.querySelector('.home-actions').getBoundingClientRect();
        const bounds = content.getBoundingClientRect();
        const below = content.classList.contains('nav-bottom');
        return {
            left: nav.left, width: nav.width,
            top: below ? bounds.top : nav.bottom,
            bottom: below ? nav.top : bounds.bottom
        };
    }

    function homePreview(body, scroll) {
        const node = document.createElement('div');
        node.className = 'home-page home-preview';
        node.inert = true;
        const {left, top, width, bottom} = homeViewport();
        Object.assign(node.style, {
            left: left + 'px', top: top + 'px', width: width + 'px', height: bottom - top + 'px'
        });
        node.append(body);
        document.body.append(node);
        node.scrollTop = scroll || 0;
        return {node, remove: () => node.remove()};
    }

    function beginHomeSwipe() {
        const pages = Object.values(roots);
        const index = pages.indexOf(page);
        return startSlide(content.querySelector('.home-body'), direction => {
            const target = pages[index + direction];
            if (!target) return;
            const template = document.createElement('template');
            template.innerHTML = views.pageBody({...target});
            return homePreview(template.content.querySelector('.home-body'), target.scroll);
        }, direction => {
            const target = pages[index + direction];
            if (target) home(target.kind);
            return content.querySelector('.home-body');
        }, content.querySelector('.home-actions'));
    }

    function beginPaneSwipe(tab) {
        const state = model.connection(tab.host);
        const generation = tab.generation;
        const available = () => {
            if (!foreground || document.hidden || modal || !layer.hidden || page.kind !== 'terminal' ||
                tabs.get(page.tab) !== tab || tab.generation !== generation || tab.state !== 'live' ||
                tab.checking || state.phase !== 'online') return;
            const order = paneSwipeOrder(state, tab);
            if (!order) return;
            const panes = order.rows.filter(info => info && !closingPane(state, info) &&
                !state.identities.get(info.address)?.finished && !state.terminalChecks.has(info.address));
            const index = panes.findIndex(info => info.address === tab.info.address &&
                paneCreatedMs(info) === paneCreatedMs(tab.info));
            if (index !== -1 && panes.length > 1) return {key: order.key, panes, index};
        };
        const start = available();
        if (!start) return;
        return startSlide(tab.screen, direction =>
            panePreview(tab.host, start.panes[start.index + direction], direction), direction => {
            const current = available();
            if (current?.key !== start.key) return;
            const previous = start.panes[start.index + direction];
            const next = current.panes[current.index + direction];
            // Re-read the pane and its generation before using the normal open path.
            if (next && previous?.address === next.address && paneCreatedMs(previous) === paneCreatedMs(next)) {
                openTerminal(tab.host, next, direction);
                return tabs.get(page.tab)?.screen;
            }
        });
    }

    function showAfterClose(tab, remoteExit) {
        dismiss(false);
        if (tab.place) {
            const {space, tab: tabId, key} = tab.place;
            const state = model.connection(tab.host);
            const siblings = Array.from(tabs.values()).filter(item =>
                item.host === tab.host && item.place?.space === space &&
                item.state === 'live' && state.workspace?.location.has(item.info.address) &&
                !closingPane(state, item.info));
            siblings.sort((a, b) => b.visited - a.visited);
            const sameTab = siblings.find(item => item.place.key === key);
            if (sameTab) return navigate({kind: 'terminal', tab: sameTab.id}, true);
            if (remoteExit) {
                const opened = new Set(Array.from(tabs.values()).filter(item => item.host === tab.host)
                    .map(item => item.info.address));
                const target = state.workspace?.groups.get(space)?.tabs.get(tabId);
                const next = target?.desktopPanes?.find(info =>
                    info && !opened.has(info.address) && !closingPane(state, info));
                if (next) return openTerminal(tab.host, next);
            }
            if (siblings.length) return navigate({kind: 'terminal', tab: siblings[0].id}, true);
        }
        while (history[history.length - 1]?.kind === 'terminal') history.pop();
        back();
    }

    function closeTab(tab, manual) {
        if (!tab) return;
        const current = page.tab === tab.id;
        if (modal?.kind === 'closeTerminal' && modal.tab === tab && !modal.busy) dismiss(false);
        releaseTab(tab);
        if (current) showAfterClose(tab, !manual);
        else {
            refreshTabPicker(tab.host);
            refreshView();
        }
        if (manual || current) toast(formatText(manual ? ui.closedHere : ui.remoteEnded, {address: tab.info.address}));
    }

    function renderClose(review) {
        const {title, body} = views.closeDialog(review);
        if (modal !== review) {
            sheet('closeTerminal', title, body, review.id);
            modal = review;
        } else {
            const panel = layer.querySelector('.close-terminal-sheet');
            panel.setAttribute('aria-label', title);
            panel.querySelector('.sheet-title').textContent = title;
            panel.querySelector('.close-terminal-body').outerHTML = body;
        }
        if (!review.busy) layer.querySelector('[data-act="dismiss"]').focus({preventScroll: true});
    }

    function openCloseDialog(target, scope = 'pane') {
        if (!target) return toast(ui.sessionChanged);
        const isLocal = !!target.info && tabs.get(target.id) === target;
        const id = isLocal ? target.host : target.hostId;
        const address = isLocal ? target.info.address : target.address;
        const tab = isLocal ? target : Array.from(tabs.values()).find(item => item.host === id && item.info.address === address) || null;
        const state = model.connection(id);
        const info = state.terminals.find(item => item.address === address) || tab?.info;
        if (!info) return toast(ui.sessionChanged);
        if (state.closing) return toast(ui.closeBusy);
        const expectedCreated = isLocal ? target.info.createdMs : (Number(target.createdMs) || 0);
        if (!isLocal && expectedCreated && info.createdMs !== expectedCreated) {
            return toast(ui.closeChanged);
        }
        const createdMs = expectedCreated || info.createdMs || 0;
        const place = state.workspace?.location.get(address);
        // A child agent can appear under a tab without owning a desktop pane.
        const space = state.spaces.find(item => item.id === place?.group.id);
        const layout = space?.tabs.find(item => item.id === place.tab.id && item.panes.some(pane => pane.address === address));
        const split = layout && layout.panes.filter(pane =>
            state.terminals.some(item => item.address === pane.address)).length > 1;
        if (scope === 'tab' && !split) return toast(ui.closeChanged);
        const source = [profileAddress(model.host(id)), place && workspaceTitle(place.group),
            place && workspaceTabTitle(place.tab)].filter(Boolean).join(' · ');
        const displayTab = tab || {host: id, info};
        const picker = modal?.kind === 'panes' ? modal : modal?.picker;
        const review = {kind: 'closeTerminal', id, tab: displayTab, localTab: tab, picker,
            generation: tab ? tab.generation : -1, scope, split, source,
            names: place?.tab.names || new Map(), address, createdMs, request: String(++requestId)};
        if (state.phase !== 'online') review.error = ui.reconnectHost;
        else if (!state.canClose || state.layoutError) review.error = ui.closeUnavailable;
        else if (!createdMs || !state.terminals.some(item => item.address === address && item.createdMs === createdMs)) {
            review.error = ui.closeChanged;
        }
        if (modal?.kind === 'closeTerminal') dismiss(false);
        tabs.get(page.tab)?.term.blur();
        renderClose(review);
        if (!review.error) post('prepareClose', {id, request: review.request, address, createdMs, scope,
            space: layout ? space.id : '', tabId: layout?.id || ''});
    }

    function confirmClose() {
        const review = modal;
        if (review?.kind !== 'closeTerminal' || !review.preview || review.busy || review.error) return;
        const {id, localTab, request, scope, preview} = review;
        const state = model.connection(id);
        const localValid = !localTab || (tabs.get(localTab.id) === localTab &&
            localTab.generation === review.generation && localTab.info.createdMs === review.createdMs);
        if (state.phase !== 'online' || state.closing || !localValid ||
            preview.scope !== scope || !preview.targets.every(target => state.terminals.some(info =>
                info.address === target.address && info.createdMs === target.createdMs))) {
            review.error = ui.closeChanged;
            return renderClose(review);
        }
        review.busy = true;
        state.closing = {request, targets: new Map(preview.targets.map(item => [item.address, item.createdMs]))};
        renderClose(review);
        post('confirmClose', {id, request, token: preview.token, scope});
    }

    function closeResult(id, state, event) {
        const running = state.closing?.request === event.request;
        const showing = modal?.kind === 'closeTerminal' && modal.id === id && modal.request === event.request;
        if (!running && !showing) return;
        const ended = event.ended || [];
        if (running) {
            for (const address of ended) {
                const createdMs = state.closing.targets.get(address);
                if (createdMs > 0) terminalGone(id, state, address, createdMs);
            }
            state.closing = null;
        }
        const message = event.reason && (ui[event.reason] || ui.closeFailed);
        const error = message && ended.length ? formatText(ui.closePartial, {addresses: ended.join(', '), message}) : message;
        if (showing && modal?.request === event.request) {
            if (!error) return dismiss();
            Object.assign(modal, {busy: false, request: '', error});
            return renderClose(modal);
        }
        if (error) toast(error);
    }

    function clearPaneHistory(id, state, address) {
        state.pinning.delete(address);
        if (state.notices.delete(address)) saveMarkers(id, state.notices, state.terminals);
        forgetPane(state, address);
    }

    function terminalGone(id, state, address, createdMs) {
        const identity = state.identities.get(address);
        if (!address || state.phase !== 'online' || identity?.finished ||
            (identity && identity.createdMs !== createdMs)) return;
        const tab = Array.from(tabs.values()).find(item => item.host === id &&
            item.info.address === address && paneCreatedMs(item.info) === createdMs);
        if (!identity && !tab && !createdMs) return;
        state.identities.set(address, {createdMs, finished: true});
        state.terminalChecks.delete(address);
        state.terminals = state.terminals.filter(info => info.address !== address);
        clearPaneHistory(id, state, address);
        indexWorkspaces(id, state);
        if (tab) return closeTab(tab, false);
        refreshTabPicker(id);
        refreshView();
    }

    function checkTerminal(id, state, address, tab, afterExit = false) {
        const identity = state.identities.get(address);
        if (state.phase !== 'online' || identity?.finished || (!identity && !tab)) return;
        const createdMs = identity?.createdMs ?? paneCreatedMs(tab.info);
        const pending = state.terminalChecks.get(address);
        if (pending?.createdMs === createdMs && (!afterExit || pending.afterExit)) return;
        if (noticeUndo?.get(id)?.rows.some(row => row.address === address)) clearNoticeUndo();
        const request = String(++requestId);
        state.terminalChecks.set(address, {request, createdMs, tab: tab?.id, afterExit});
        post('checkTerminal', {id, tab: tab?.id, address, request, afterExit});
    }

    function updateTerminals(id, state, incoming, append = false) {
        const previous = new Map(state.terminals.map(info => [info.address, info]));
        const current = append ? new Map(previous) : new Map();
        for (const info of incoming) {
            const {address} = info;
            const createdMs = paneCreatedMs(info);
            const known = state.identities.get(address);
            if (known && (createdMs < known.createdMs ||
                (known.finished && (!known.createdMs || createdMs === known.createdMs)))) {
                // A stale snapshot must neither resurrect the old session nor hide the new one.
                if (!known.finished && previous.has(address) && !current.has(address)) {
                    current.set(address, previous.get(address));
                }
                continue;
            }
            if (known && known.createdMs !== createdMs) {
                state.terminalChecks.delete(address);
                clearPaneHistory(id, state, address);
            }
            state.identities.set(address, {createdMs, finished: false});
            current.set(address, info);
        }

        let replaced;
        for (const tab of tabs.values()) {
            if (tab.host !== id) continue;
            const info = current.get(tab.info.address);
            if (!info || paneCreatedMs(info) === paneCreatedMs(tab.info)) continue;
            if (page.tab === tab.id) replaced = tab;
            if (modal?.kind === 'closeTerminal' && modal.tab === tab && !modal.busy) dismiss(false);
            releaseTab(tab);
        }
        state.terminals = Array.from(current.values());
        reconcileNotices(id, state);
        indexWorkspaces(id, state);
        if (replaced) showAfterClose(replaced, false);
        return current;
    }

    function retry(tab) {
        if (!tab || tab.id !== page.tab || tab.state !== 'ended') return;
        const state = model.connection(tab.host);
        tab.resume = paneCreatedMs(tab.info);
        if (!tab.resume) return toast(ui.sessionChanged);
        if (state.phase === 'offline') return connect(tab.host);
        if (tab.checking || !state.identities.has(tab.info.address)) {
            state.loading = true;
            post('refresh', {id: tab.host});
        }
        updateTerminal();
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

    function toggleGroup(button, group) {
        if (!group) return refreshView();
        const body = document.getElementById(button.getAttribute('aria-controls'));
        const expand = !page.expanded.has(group.key);
        if (expand) page.expanded.add(group.key);
        else page.expanded.delete(group.key);
        button.setAttribute('aria-expanded', String(expand));
        const height = body.getBoundingClientRect().height;
        body.getAnimations().forEach(animation => animation.cancel());
        body.hidden = false;
        if (reducedMotion.matches) {
            body.hidden = !expand;
            return;
        }
        const target = expand ? body.getBoundingClientRect().height : 0;
        body.style.overflow = 'hidden';
        const animation = body.animate([{height: height + 'px'}, {height: target + 'px'}],
            {duration: expand ? 245 : 190, easing: ease});
        animation.onfinish = () => {
            body.hidden = !expand;
            body.style.overflow = '';
        };
    }

    function activePlace(id, space) {
        const active = tabs.get(page.tab);
        if (!active || active.host !== id) return;
        const place = model.connection(id).workspace?.location.get(active.info.address);
        if (place?.group.id === space) return place;
    }

    function showTerminalDetails(id) {
        const tab = tabs.get(page.tab);
        if (!tab || tab.id !== id || tab.state !== 'live' || tab.checking) return;
        const {address, createdMs} = tab.info;
        if (model.connection(tab.host).workspace?.location.has(address)) return;
        const row = views.terminalDetails(tab);
        sheet('terminalDetails', ui.manageTerminal, `<div class="pane-list">${row}</div>`, tab.host);
        Object.assign(modal, {tab, address, createdMs, generation: tab.generation, row});
        layer.querySelector('.row-main').focus({preventScroll: true});
    }

    function showWorkspaceTabs(id, space) {
        const place = activePlace(id, space);
        if (!place) {
            dismiss();
            toast(ui.sessionChanged);
            return true;
        }
        const title = workspaceTitle(place.group);
        sheet('workspaceTabs', title, '<div class="workspace-tab-list"></div><div id="tab-reorder-live" class="sr-only" aria-live="polite"></div>', id);
        modal.space = space;
        const panel = layer.firstElementChild;
        panel.classList.add('workspace-tabs-sheet');
        panel.querySelector('.sheet-title').innerHTML = '<span class="workspace-dot" aria-hidden="true"></span><span class="cut"></span>';
        refreshTabPicker(id);
        panel.querySelector('[aria-pressed="true"]')?.scrollIntoView({block: 'nearest'});
        return true;
    }

    function updatePickerRows(list, {html, statuses}) {
        if (modal.rows !== html) {
            const focused = list.contains(document.activeElement) ? document.activeElement.dataset : null;
            list.innerHTML = modal.rows = html;
            if (focused) {
                const match = Array.from(list.querySelectorAll('button:not(:disabled)')).find(button =>
                    ['act', 'tab', 'address', 'created'].every(key => button.dataset[key] === focused[key]));
                match?.focus({preventScroll: true});
            }
        }
        // Update status text independently of the controls and their focus.
        for (const item of list.querySelectorAll('[data-picker-status]')) {
            const status = statuses[Number(item.dataset.pickerStatus)];
            if (item.innerHTML !== status) item.innerHTML = status;
        }
    }

    function refreshTabPicker(id) {
        if (modal?.id !== id || !['workspaceTabs', 'panes'].includes(modal.kind)) return;
        const place = activePlace(id, modal.space);
        if (!place) return dismiss();
        const {group, tab} = place;
        const panel = layer.firstElementChild;
        if (modal.kind === 'panes') {
            const target = group.tabs.get(modal.tabId);
            if (!target || !canShowPanePicker(target, modal.fromList)) return dismiss();
            const list = panel.querySelector('.pane-list');
            const count = paneCount(target);
            const tabTitle = workspaceTabTitle(target);
            const title = count > 1 ? ui.choosePane + ' · ' + tabTitle : tabTitle;
            panel.setAttribute('aria-label', title);
            panel.querySelector('.sheet-title').textContent = tabTitle;
            const badge = panel.querySelector('.pane-count');
            badge.hidden = !count;
            badge.textContent = count === 1 ? ui.singlePane : formatText(ui.paneCount, {count});
            const info = tabs.get(page.tab).info;
            updatePickerRows(list, views.panes(group, target, {address: info.address, createdMs: paneCreatedMs(info)}));
            return;
        }
        panel.dataset.color = group.color;
        panel.setAttribute('aria-label', workspaceTitle(group));
        panel.querySelector('.sheet-title .cut').textContent = workspaceTitle(group);
        if (dragState) {
            // Keep active drag alive for same-space compatible updates; cancel cleanly if dragged tab disappeared.
            if (!group.tabs.get(dragState.tabId)?.sessions.length || !group.writable) {
                clearDragVisuals();
            } else {
                return;
            }
        }
        updatePickerRows(panel.querySelector('.workspace-tab-list'), views.workspaceTabList(group, tab));
    }

    function announceReorder(message) {
        const live = layer.querySelector('#tab-reorder-live');
        if (live) live.textContent = message;
    }

    function moveTab(id, space, tabId, toIndex, frozenOrder = null) {
        const place = activePlace(id, space);
        if (!place?.group.writable || modal?.kind !== 'workspaceTabs' || modal.moveRequest) return;
        const visible = workspaceTabs(place.group);
        const expectedOrder = frozenOrder || visible.map(item => item.id);
        const fromIndex = expectedOrder.indexOf(tabId);
        if (fromIndex < 0 || toIndex < 0 || toIndex >= expectedOrder.length || toIndex === fromIndex) return;
        const item = place.group.tabs.get(tabId);
        const req = String(++requestId);
        modal.request = req;
        modal.moveRequest = req;
        modal.pendingAnnouncement = formatText(ui.movedTab, {name: item ? workspaceTabTitle(item) : tabId, position: toIndex + 1});
        post('moveTab', {id, space, tabId, toIndex, expectedOrder, request: req});
    }

    function focusPaneTitle() {
        bar.querySelector('.workspace-tab-button[aria-pressed="true"]')?.focus({preventScroll: true});
    }

    function focusPaneRow(target) {
        const list = layer.querySelector('.pane-list');
        const match = target && Array.from(list.querySelectorAll('button')).find(button =>
            ['act', 'address', 'created'].every(key => button.dataset[key] === target[key]));
        (match || list.querySelector('[aria-current="true"]') || list.querySelector('.row-main') ||
            list.closest('.sheet')).focus();
    }

    function canShowPanePicker(tab, fromList) {
        return paneCount(tab) > 1 || fromList && inheritedPaneTasks(tab).length > 0;
    }

    function showPanePicker(id, space, tabId, fromList, focus) {
        const item = activePlace(id, space)?.group.tabs.get(tabId);
        if (!item || !canShowPanePicker(item, fromList)) return dismiss();
        sheet('panes', ui.choosePane, '<p class="pane-count"></p><div class="pane-list"></div>', id);
        Object.assign(modal, {space, tabId, fromList});
        layer.firstElementChild.classList.add('panes-sheet');
        layer.firstElementChild.tabIndex = -1;
        refreshTabPicker(id);
        focusPaneRow(focus);
    }

    function panePickerTarget(button) {
        const {id, space, tab, address, created} = button.dataset;
        if (modal.id !== id || modal.space !== space || modal.tabId !== tab) return;
        const item = activePlace(id, space)?.group.tabs.get(tab);
        return item && paneRows(item).find(info =>
            info?.address === address && paneCreatedMs(info) === Number(created));
    }

    function cancelPaneClose() {
        const {picker, address, createdMs} = modal;
        const {id, space, tabId, fromList} = picker;
        dismiss(false);
        showPanePicker(id, space, tabId, fromList, {act: 'closeTerminal', address, created: String(createdMs)});
        if (!modal) focusPaneTitle();
        return true;
    }

    function chooseTab(id, space, tabId, showPanes = false) {
        const place = activePlace(id, space);
        const item = place?.group.tabs.get(tabId);
        if (!item?.sessions.length) return toast(ui.sessionChanged);
        if (showPanes || item === place.tab) {
            return showPanePicker(id, space, tabId, modal?.kind === 'workspaceTabs');
        }
        const target = workspacePane(model.connection(id), place.group, item);
        openTerminal(id, target, item.index < place.tab.index ? -1 : 1);
    }

    function renameTabDialog(button) {
        const {id, space, tab: tabId} = button.dataset;
        const state = model.connection(id);
        const tab = state.workspace?.groups.get(space)?.tabs.get(tabId);
        if (!activePlace(id, space)) return toast(ui.sessionChanged);
        if (!tab?.writable || !tab.sessions.length) return toast(ui.workspaceUnavailable);
        sheet('renameTab', ui.renameTab, views.renameTabForm(tab), id);
        Object.assign(modal, {space, tabId, previous: tab.name});
        const input = $('#rename-tab-form input');
        input.focus();
        input.select();
    }

    function workspaceDialog(id, group) {
        if (!id) return sheet('workspaceHosts', ui.chooseHost, views.workspaceHosts());
        if (!model.connection(id).writable) return toast(ui.workspaceUnavailable);
        sheet('workspace', group ? ui.renameWorkspace : ui.newWorkspace, views.workspaceForm(group), id);
        modal.group = group;
        const input = $('#workspace-form input');
        input.focus();
        input.select();
    }

    function refreshMenu() {
        const row = modal?.kind === 'hostMenu';
        if (!row && modal?.kind !== 'menu') return;
        const host = row && model.host(modal.id);
        if ((row && !host) || !valid(page)) return dismiss(false);
        const items = row ? views.hostMenu(host) : views.menu(page);
        if (items === modal.items) return;
        const focus = document.activeElement.dataset.act;
        const title = row ? hostTitle(host) : layer.firstElementChild.getAttribute('aria-label');
        sheet(modal.kind, title, items, modal.id);
        if (focus) layer.querySelector(`[data-act="${focus}"]`)?.focus({preventScroll: true});
    }

    function perform(button) {
        const {act, id, address, space} = button.dataset;
        if (act === 'larger') return setFont(model.font + 1);
        if (act === 'smaller') return setFont(model.font - 1);
        if (act === 'resetFont') return setFont(defaultFont);
        const group = space && model.connection(id).workspace?.groups.get(space);
        if (modal && ['menu', 'hostMenu', 'checkCreation'].includes(modal.kind)) dismiss();
        switch (act) {
            case 'reloadProfiles':
                button.disabled = true;
                button.textContent = ui.retryingLoad;
                return post('init');
            case 'back': return back();
            case 'startPage': return home();
            case 'workspacePage':
            case 'attention': return home(act);
            case 'dismiss':
                if (modal?.kind === 'closeTerminal' && modal.picker && !modal.busy) return cancelPaneClose();
                return dismiss();
            case 'confirm': {
                const callback = modal.callback;
                dismiss();
                return callback();
            }
            case 'menu': return sheet('menu', page.kind === 'host' ? ui.hostOptions : ui.more, views.menu(page));
            case 'hostMenu': {
                const host = model.host(id);
                if (host) sheet('hostMenu', hostTitle(host), views.hostMenu(host), id);
                return;
            }
            case 'myHosts':
            case 'tabs':
            case 'keys':
            case 'settings':
            case 'help': return navigate({kind: act});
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
            case 'connect': return visitHost(id);
            case 'workspaceConnect': return connect(id, false, true);
            case 'retryNow': return connect(id, true, true);
            case 'disconnect': {
                const host = model.host(id);
                if (!host) return;
                host.startupPaused = true;
                Object.assign(model.connection(id), {canRetry: false,
                    autoState: '', resumeEligible: false, canPauseStartup: false, manualRetry: false});
                for (const item of tabs.values()) {
                    if (item.host === id) item.resume = 0;
                }
                post('disconnect', {id});
                return refreshView();
            }
            case 'refresh': return post('refresh', {id});
            case 'refreshAll':
                for (const [key, state] of connections) {
                    if (state.phase === 'online') post('refresh', {id: key});
                }
                return;
            case 'remove': {
                const host = model.host(id);
                if (!host) return toast(ui.hostNotFound);
                const endpoint = profileAddress(host, false) + '\u200b:' + host.port;
                const name = host.name ? host.name + ' · ' + endpoint : endpoint;
                return confirmAction(ui.deleteHost, formatText(ui.deleteHostHint, {name}),
                    ui.deleteAction, () => post('remove', {id}));
            }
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
            case 'workspaces': return sheet('workspaces', ui.allWorkspaces, views.workspacePicker(page));
            case 'selectWorkspace': return toggleGroup(button, group);
            case 'filterWorkspace':
                if (space && !group) return toast(ui.sessionChanged);
                page.filter = group?.key || '';
                if (group) page.expanded = new Set([group.key]);
                dismiss();
                render();
                return transition(1, content.querySelector('.home-body') || content);
            case 'newWorkspace': return workspaceDialog(id);
            case 'renameWorkspace':
                if (!group?.writable) return toast(ui.workspaceUnavailable);
                return workspaceDialog(id, group);
            case 'renameTab': return renameTabDialog(button);
            case 'terminalDetails': return showTerminalDetails(id);
            case 'workspaceTabs': return showWorkspaceTabs(id, space);
            case 'workspaceTab': {
                const strip = button.closest('.workspace-tabs');
                const offset = strip && centerOffset(strip, button);
                chooseTab(id, space, button.dataset.tab);
                if (strip) centerTappedTab(button.dataset.tab, offset);
                return;
            }
            case 'tabPanes': return chooseTab(id, space, button.dataset.tab, true);
            case 'noticeTab':
                if (page.kind === 'attention' && content.contains(button)) switchNotices(id);
                return;
            case 'markNoticeLater': return markNotices('later', ui.noticeSaved, button);
            case 'markNoticeUnread': return markNotices('unread', ui.noticeRestored, button);
            case 'markNoticeRead': return markNotices('read', ui.noticeRead, button);
            case 'markAllRead': return markNotices('read', ui.noticesAllRead, button);
            case 'undoNotices': return undoNotices();
            case 'toggleAgentPin': {
                const state = model.connection(id);
                const info = state.terminals.find(item => item.address === address);
                if (!state.canPin || !info || !(info.status || info.pinned) || state.phase !== 'online' ||
                    state.terminalChecks.has(address) || paneCreatedMs(info) !== Number(button.dataset.created) ||
                    String(!!info.pinned) !== button.getAttribute('aria-pressed')) return toast(ui.sessionChanged);
                if (state.pinning.has(address)) return;
                state.pinning.add(address);
                button.disabled = true;
                return post('toggleAgentPin', {id, address, pinned: !info.pinned});
            }
            case 'create': {
                if (space && !group?.writable) return toast(ui.workspaceUnavailable);
                const name = group ? ui.newTerminal + ' · ' + workspaceTitle(group) : ui.newTerminal;
                sheet('create', name, views.newTerminal(group?.sessions[0]?.cwd || ''), id);
                modal.space = group?.id || '';
                return;
            }
            case 'terminal': {
                if (page.kind === 'attention') {
                    const place = model.connection(id).workspace?.location.get(address);
                    if ((place?.group.id || '') !== space || (place?.tab.id || '') !== button.dataset.tab) {
                        return toast(ui.sessionChanged);
                    }
                }
                if (modal?.kind === 'panes') {
                    const info = panePickerTarget(button);
                    if (!info) return toast(ui.sessionChanged);
                    const active = tabs.get(page.tab).info;
                    if (active.address === address && paneCreatedMs(active) === paneCreatedMs(info)) return dismiss();
                    const keyboard = button.matches(':focus-visible');
                    openTerminal(id, info);
                    if (keyboard && !modal) focusPaneTitle();
                    return;
                }
                // Pushes can replace a session while its old row is still
                // visible in a sliding list. Match the binding that was drawn.
                const state = model.connection(id);
                const info = state.terminals.find(item => item.address === address);
                const {created, notice} = button.dataset;
                if (!info || state.terminalChecks.has(address) ||
                    (created !== undefined && paneCreatedMs(info) !== Number(created)) ||
                    (notice !== undefined && refreshPending && notice !== noticeToken(info))) {
                    return toast(ui.sessionChanged);
                }
                return openTerminal(id, info);
            }
            case 'switch': return switchTab(id);
            case 'closeTab': return openCloseDialog(tabs.get(id));
            case 'closeTerminal':
                if (modal?.kind === 'panes' && !panePickerTarget(button)) return toast(ui.sessionChanged);
                return openCloseDialog({hostId: id, address, createdMs: Number(button.dataset.created) || 0});
            case 'closeScope':
                if (modal?.kind === 'closeTerminal' && !modal.busy && id !== modal.scope) {
                    openCloseDialog(modal.localTab || {hostId: modal.id, address: modal.address, createdMs: modal.createdMs}, id);
                }
                return;
            case 'confirmClose': return confirmClose();
            case 'removeLocal': return closeTab(tabs.get(id), true);
            case 'moveTabHandle': return;
            case 'closeAll': return confirmAction(ui.closeAllTabs, ui.closeAllHint, ui.closeAll, () => {
                for (const tab of tabs.values()) releaseTab(tab);
                refreshView();
            });
            case 'retry': return retry(tabs.get(id));
            case 'readClipboard':
                if (modal?.kind !== 'compose') return;
                modal.clipboard = String(++requestId);
                return post('readClipboard', {request: modal.clipboard});
            case 'paste':
            case 'submitText': {
                const tab = tabs.get(modal.id);
                if (!tab || tab.state !== 'live' || page.tab !== modal.id ||
                    modal.generation !== tab.generation) return toast(ui.terminalClosed);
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
            case 'noticeAlert': {
                const enabled = !model.noticeAlerts[id];
                if (!savePreference('noticeAlert/' + id, enabled ? '1' : '0')) return;
                model.noticeAlerts[id] = enabled;
                button.setAttribute('aria-checked', String(enabled));
                return;
            }
            case 'homeNavPosition':
                if (model.homeNavPosition === id) return;
                model.homeNavPosition = id;
                savePreference('homeNavPosition', id);
                page.scroll = content.scrollTop;
                render(true);
                return;
            case 'theme':
                model.theme = id;
                savePreference('theme', id);
                applyTheme();
                render(true);
                return;
        }
    }

    // A list refresh or a closed pane can replace the control under a finger.
    const closeActions = '[data-act="closeTab"], [data-act="closeTerminal"], [data-act="removeLocal"]';
    const tabActions = closeActions + ', [data-act="moveTabHandle"], [data-act="workspaceTab"], [data-act="terminal"], ' +
        '[data-act="terminalDetails"], .pane-list [data-act="dismiss"], ' +
        '.home-page .row-main, .home-hosts .row-main, .home-page .workspace-toggle, .attention-page [data-act], #notice-undo button, ' +
        '[data-act="renameTab"], [data-act="tabPanes"], [data-act="workspaceTabs"], [data-act="toggleAgentPin"], ' +
        '[data-act="switch"], .close-terminal-sheet [data-act], #layer .setting, .workspace-reconnect-card [data-act], .workspace-saved-row [data-act]';
    const reconnectRetryActions = '.workspace-reconnect-card [data-act="retryNow"], [data-act="workspaceConnect"]';
    const reconnectCancelAction = '.workspace-reconnect-card [data-act="disconnect"], .workspace-saved-row [data-act="disconnect"]';
    let pressedAction = null;
    let tabPress;
    let suppressTap = false;
    let lastClose = -Infinity;
    let lastReconnectTap = {id: '', at: -Infinity};
    function cancelTabPress() {
        if (tabPress) {
            tabPress.slide?.cancel();
            tabPress.target.removeEventListener('touchmove', checkTabDrag, true);
            tabPress.target.removeEventListener('touchend', endTabPress, true);
            tabPress.target.removeEventListener('touchcancel', abortTabPress, true);
        }
        tabPress = null;
        if (pendingHeader && !stripTimer) updateHeader();
    }

    function canSwipeHome(target, x) {
        if (!roots[page.kind] || !content.contains(target) || modal || !layer.hidden ||
            !insideSwipeArea(x) || window.visualViewport?.scale > 1) return false;
        // Lists often fill the screen. Their titles can start a swipe, their tools cannot.
        const control = target.closest('button, input, textarea, select, a, .home-actions');
        return !control || control.matches('.row-main, .workspace-toggle, .workspace-saved-main');
    }

    document.addEventListener('touchstart', event => {
        if (event.touches.length !== 1) {
            if (tabPress) suppressTap = true;
            return cancelTabPress();
        }
        suppressTap = false;
        const target = event.target;
        const button = target.closest(tabActions);
        const {clientX: x, clientY: y} = event.touches[0];
        const root = canSwipeHome(target, x) ? page : null;
        if (!root && (!button || (modal && !layer.contains(button)))) return;
        // A remote exit can detach the pressed element. Its touchend still
        // targets that element, but no longer reaches document.
        tabPress = {button, target, root, x, y, startedAt: event.timeStamp, axis: '', crossTravel: 0};
        target.addEventListener('touchmove', checkTabDrag, {passive: !root, capture: true});
        target.addEventListener('touchend', endTabPress, {passive: false, capture: true});
        target.addEventListener('touchcancel', abortTabPress, true);
    }, {passive: true, capture: true});
    function checkTabDrag(event) {
        if (!tabPress) return;
        const {clientX, clientY} = event.changedTouches[0];
        if (tabPress.root && tabPress.root === page) {
            trackSwipeAxis(tabPress, clientX, clientY);
            if (tabPress.axis === 'x') {
                if (!tabPress.slide) tabPress.slide = beginHomeSwipe();
                if (event.cancelable) event.preventDefault();
                tabPress.slide.move(clientX - tabPress.x, event.type === 'touchend');
            }
        }
        if (Math.hypot(clientX - tabPress.x, clientY - tabPress.y) > 9) suppressTap = true;
    }
    function abortTabPress() {
        if (!tabPress) return;
        suppressTap = true;
        cancelTabPress();
    }
    function endTabPress(event) {
        if (!tabPress) return;
        checkTabDrag(event);
        const {root, button, target, startedAt} = tabPress;
        if (!target.isConnected) suppressTap = true;
        const slide = tabPress.slide;
        const direction = root === page && foreground && !document.hidden && !modal ?
            swipeDirection(tabPress, event, content.clientWidth) : 0;
        tabPress.slide = null;
        // Wait for release so a slow drag cannot select text or hit a button in a new sheet.
        if (button && !suppressTap && event.timeStamp - startedAt >= 500) {
            suppressTap = true;
            if (button.hasAttribute('aria-keyshortcuts') && bar.contains(button) && !modal) renameTabDialog(button);
        }
        if (suppressTap && event.cancelable) event.preventDefault();
        cancelTabPress();
        slide?.finish(direction);
    }
    bar.addEventListener('contextmenu', event => {
        const button = event.target.closest('.workspace-tab-button[aria-keyshortcuts]');
        if (!button) return;
        event.preventDefault();
        if (!modal && !tabPress && !suppressTap && !event.sourceCapabilities?.firesTouchEvents) renameTabDialog(button);
    });
    bar.addEventListener('keydown', event => {
        const button = event.target.closest('.workspace-tab-button[aria-keyshortcuts]');
        if (!button || modal || event.isComposing) return;
        if (event.key === 'F2' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            renameTabDialog(button);
        }
    });

    document.addEventListener('animationend', event => {
        if (event.animationName === 'press-feedback') event.target.classList.remove('press-feedback');
    });
    document.addEventListener('pointerdown', event => {
        if (event.isPrimary) {
            pressedAction = event.target.closest(tabActions);
            const button = event.target.closest('button[data-act]:enabled');
            if (button?.matches('.notice-later, .notice-filter-trigger') && !reducedMotion.matches) {
                button.animate({backgroundColor: ['var(--selected)', 'var(--touch)']}, 180);
            } else if (button && !reducedMotion.matches && !button.matches('.agent-pin, .tab-drag-handle')) {
                const rect = button.getBoundingClientRect();
                button.style.setProperty('--press-x', event.clientX - rect.left + 'px');
                button.style.setProperty('--press-y', event.clientY - rect.top + 'px');
                button.classList.add('press-feedback');
            }
        }
        if (event.pointerType !== 'touch') suppressTap = false;
    }, true);
    document.addEventListener('click', event => {
        // Chrome can retarget the synthetic click after touchend. Keyboard
        // and accessibility activations have no matching pointer press.
        const action = event.target.closest(tabActions);
        const redirected = action !== pressedAction;
        if (event.detail) pressedAction = null;
        const close = action?.matches(closeActions);
        const cancelAfterRetry = action?.matches(reconnectCancelAction) &&
            action.dataset.id === lastReconnectTap.id && event.timeStamp - lastReconnectTap.at < 380;
        if (event.detail && (redirected || suppressTap || cancelAfterRetry || (close && event.timeStamp - lastClose < 380))) {
            event.preventDefault();
            event.stopPropagation();
        } else if (close) {
            lastClose = event.timeStamp;
        } else if (event.detail && action?.matches(reconnectRetryActions)) {
            lastReconnectTap = {id: action.dataset.id, at: event.timeStamp};
        }
    }, true);

    document.addEventListener('click', event => {
        if (modal && !layer.contains(event.target)) return;
        if (event.target === layer) return dismiss();
        if (layer.contains(event.target) && !modal) return;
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
        if (['workspace-form', 'create-form', 'rename-tab-form'].includes(form.id)) {
            if (!modal || modal.request) return;
            if (model.connection(modal.id).phase !== 'online') return toast(ui.reconnectHost);
        }
        if (form.id === 'rename-tab-form') {
            const {id, space, tabId, previous} = modal;
            const input = form.elements.tabName;
            const name = input.value.trim();
            const tab = activePlace(id, space)?.group.tabs.get(tabId);
            if (!tab?.writable || !tab.sessions.length || (tab.name !== previous && tab.name !== name)) {
                return fieldError(input, ui.tabChanged);
            }
            if (name === tab.name) return dismiss();
            if (name.length > 96 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return fieldError(input, ui.invalidTabName);
            modal.request = String(++requestId);
            form.querySelector('[type="submit"]').disabled = true;
            input.readOnly = true;
            post('renameTab', {id, space, tabId, previous, name, request: modal.request});
            return;
        }
        if (form.id === 'workspace-form') {
            const input = form.elements.workspaceName;
            const name = input.value.trim();
            if (!name) return fieldError(input, ui.workspaceNameRequired);
            modal.request = String(++requestId);
            form.querySelector('[type="submit"]').disabled = true;
            const {id, group, request} = modal;
            if (group) post('renameWorkspace', {id, request, name, space: group.id, previous: group.name});
            else post('create', {id, request, newWorkspace: name});
            return;
        }
        if (form.id === 'create-form') {
            const data = Object.fromEntries(new FormData(form));
            const name = data.name.trim();
            if (name && (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(name) || /^t[0-9][0-9a-z]*$/.test(name))) {
                return fieldError(form.elements.namedItem('name'),
                    ui.invalidTerminalName);
            }
            form.querySelector('[type="submit"]').disabled = true;
            modal.request = String(++requestId);
            post('create', {id: modal.id, request: modal.request, space: modal.space, name,
                cwd: data.cwd.trim(), line: data.line.trim()});
        }
    });

    let dragState = null;
    function clearDragVisuals() {
        if (!dragState) return;
        if (dragState.scrollFrame) {
            cancelAnimationFrame(dragState.scrollFrame);
            dragState.scrollFrame = 0;
        }
        for (const row of dragState.rows) {
            row.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
            row.style.transform = '';
        }
        dragState = null;
    }

    function updateDragTarget() {
        if (!dragState) return;
        const {row, rows, fromIndex, startY, startScrollTop, scroller, lastClientY} = dragState;
        const scrollDelta = scroller ? scroller.scrollTop - startScrollTop : 0;
        const prevOffset = dragState.lastOffset || 0;
        const ownRect = row.getBoundingClientRect();
        const firstRect = rows[0].getBoundingClientRect();
        const lastRect = rows[rows.length - 1].getBoundingClientRect();
        const ownBaseTop = ownRect.top - prevOffset;
        const listTop = firstRect.top - (fromIndex === 0 ? prevOffset : 0);
        const listBottom = lastRect.bottom - (fromIndex === rows.length - 1 ? prevOffset : 0);
        const rawOffset = (lastClientY - startY) + scrollDelta;
        const dragOffset = Math.max(listTop - ownBaseTop, Math.min(listBottom - ownBaseTop - ownRect.height, rawOffset));
        dragState.lastOffset = dragOffset;
        row.style.transform = `translateY(${dragOffset}px)`;
        let nextIndex = fromIndex;
        for (let i = 0; i < rows.length; i++) {
            const rect = rows[i].getBoundingClientRect();
            const mid = rect.top + rect.height / 2 - (i === fromIndex ? dragOffset : 0);
            if (lastClientY <= mid) {
                nextIndex = i;
                break;
            }
            nextIndex = i;
        }
        dragState.targetIndex = nextIndex;
        for (let i = 0; i < rows.length; i++) {
            rows[i].classList.remove('is-drop-before', 'is-drop-after');
            if (i === nextIndex && nextIndex !== fromIndex) {
                rows[i].classList.add(nextIndex < fromIndex ? 'is-drop-before' : 'is-drop-after');
            }
        }
    }

    function stepDragScroll() {
        if (!dragState) return;
        dragState.scrollFrame = 0;
        const {scroller, lastClientY} = dragState;
        if (!scroller) return;
        const bounds = scroller.getBoundingClientRect();
        const edge = Math.min(48, Math.max(24, bounds.height * 0.16));
        let delta = 0;
        if (lastClientY < bounds.top + edge) {
            const ratio = Math.min(1, (bounds.top + edge - lastClientY) / edge);
            delta = -Math.ceil(4 + ratio * 12);
        } else if (lastClientY > bounds.bottom - edge) {
            const ratio = Math.min(1, (lastClientY - (bounds.bottom - edge)) / edge);
            delta = Math.ceil(4 + ratio * 12);
        }
        if (delta) {
            const before = scroller.scrollTop;
            scroller.scrollTop += delta;
            if (scroller.scrollTop !== before) {
                updateDragTarget();
                dragState.scrollFrame = requestAnimationFrame(stepDragScroll);
            }
        }
    }

    layer.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button > 0) return;
        const handle = event.target.closest('.tab-drag-handle');
        if (!handle || modal?.kind !== 'workspaceTabs' || modal.moveRequest) return;
        const list = layer.querySelector('.workspace-tab-list');
        const scroller = layer.querySelector('.sheet');
        const rows = Array.from(list.querySelectorAll('.workspace-tab-row'));
        const row = handle.closest('.workspace-tab-row');
        const fromIndex = rows.indexOf(row);
        if (fromIndex < 0 || rows.length < 2) return;
        event.preventDefault();
        try { handle.setPointerCapture?.(event.pointerId); } catch {}
        dragState = {
            pointerId: event.pointerId,
            handle,
            row,
            rows,
            scroller,
            expectedOrder: rows.map(item => item.dataset.tab),
            fromIndex,
            targetIndex: fromIndex,
            startY: event.clientY,
            lastClientY: event.clientY,
            startScrollTop: scroller ? scroller.scrollTop : 0,
            scrollFrame: 0,
            id: handle.dataset.id,
            space: handle.dataset.space,
            tabId: handle.dataset.tab
        };
        row.classList.add('is-dragging');
    });

    layer.addEventListener('pointermove', event => {
        if (!dragState || event.pointerId !== dragState.pointerId) return;
        event.preventDefault();
        dragState.lastClientY = event.clientY;
        updateDragTarget();
        if (!dragState.scrollFrame) dragState.scrollFrame = requestAnimationFrame(stepDragScroll);
    });

    layer.addEventListener('pointerup', event => {
        if (!dragState || event.pointerId !== dragState.pointerId) return;
        const {id, space, tabId, fromIndex, targetIndex, startY, startScrollTop, scroller, expectedOrder} = dragState;
        const totalMove = Math.abs(event.clientY - startY) + (scroller ? Math.abs(scroller.scrollTop - startScrollTop) : 0);
        clearDragVisuals();
        if (totalMove >= 6 && targetIndex !== fromIndex) {
            moveTab(id, space, tabId, targetIndex, expectedOrder);
        }
        refreshTabPicker(id);
    });

    layer.addEventListener('pointercancel', event => {
        if (!dragState || event.pointerId !== dragState.pointerId) return;
        const {id} = dragState;
        clearDragVisuals();
        refreshTabPicker(id);
    });

    layer.addEventListener('keydown', event => {
        if (event.key === 'Tab' && modal?.kind === 'panes') {
            const buttons = layer.querySelectorAll('.pane-row button:not(:disabled)');
            const first = buttons[0], last = buttons[buttons.length - 1];
            if (!first) {
                event.preventDefault();
                return;
            }
            if (event.target === (event.shiftKey ? first : last)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            }
            return;
        }
        const handle = event.target.closest('.tab-drag-handle');
        if (!handle || modal?.kind !== 'workspaceTabs' || modal.moveRequest) return;
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        const rows = Array.from(layer.querySelectorAll('.workspace-tab-list .workspace-tab-row'));
        const fromIndex = rows.indexOf(handle.closest('.workspace-tab-row'));
        const toIndex = fromIndex + (event.key === 'ArrowUp' ? -1 : 1);
        if (toIndex < 0 || toIndex >= rows.length) return;
        moveTab(handle.dataset.id, handle.dataset.space, handle.dataset.tab, toIndex);
    });

    document.addEventListener('keydown', event => {
        if (event.repeat && event.key === 'Enter' && event.target.closest('.attention-page, #notice-undo')) {
            event.preventDefault();
            return;
        }
        if (event.key === 'Escape' && !event.isComposing && dragState) {
            const {id} = dragState;
            clearDragVisuals();
            refreshTabPicker(id);
            return;
        }
        if (event.key === 'Escape' && !event.isComposing && (modal || page.kind !== 'terminal')) back();
    });

    function invalidateHost(id) {
        if (noticeUndo?.has(id)) clearNoticeUndo();
        for (const tab of tabs.values()) {
            if (tab.host !== id) continue;
            if (tab.id === model.selectedTab) model.selectedTab = '';
            terminal.close(tab);
        }
        connections.delete(id);
        localStorage.removeItem('notices/' + id);
        clearLegacyNotices(id);
        for (const target of new Set([...history, page, roots.workspacePage])) {
            if (target.kind !== 'workspacePage' && target.id !== id) continue;
            if (target.filter && JSON.parse(target.filter)[0] === id) delete target.filter;
            if (target.expanded) {
                for (const key of target.expanded) {
                    if (JSON.parse(key)[0] === id) target.expanded.delete(key);
                }
                if (!target.expanded.size) delete target.expanded;
            }
        }
    }

    function snapshot({action, id, data, night: systemNight}) {
        // A profile's UUID survives edits, but terminal addresses are scoped to a Core.
        const identity = ['address', 'port', 'user', 'session', 'executable'];
        for (const old of model.hosts) {
            const current = data.hosts.find(host => host.id === old.id);
            if (!current || identity.some(key => (old[key] ?? '') !== (current[key] ?? ''))) invalidateHost(old.id);
        }
        const oldPaused = new Map(model.hosts.map(host => [host.id, Boolean(host.startupPaused)]));
        if (!ready) migrateNotices(data.hosts);
        model.hosts = data.hosts;
        const pausedChanged = data.hosts.some(host =>
            oldPaused.has(host.id) && oldPaused.get(host.id) !== Boolean(host.startupPaused));
        model.keys = data.keys;
        night = systemNight;
        if (!ready) {
            ready = true;
            applyTheme();
            render();
        }
        switch (action) {
            case 'init':
                if (pausedChanged && page.kind === 'workspacePage') return refreshView();
                return refreshMenu();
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
                if (!valid(page)) back();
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

    function sessionPositions() {
        const positions = new Map();
        if (sliding || reducedMotion.matches || !['workspacePage', 'host', 'attention'].includes(page.kind)) return positions;
        const notices = page.kind === 'attention';
        const selector = notices ? '.attention-page .session-row .row-main' : '.session-row .row-main';
        for (const row of content.querySelectorAll(selector)) {
            const rect = (notices ? row.parentElement : row).getBoundingClientRect();
            if (notices && rect.top > window.innerHeight) break;
            if (!rect.height || rect.bottom < 0 || rect.top > window.innerHeight) continue;
            const key = JSON.stringify([row.dataset.id, row.dataset.address]);
            if (!positions.has(key)) positions.set(key, {row: row.parentElement, top: rect.top, left: rect.left, width: rect.width});
        }
        return positions;
    }

    function onHost(id, event) {
        if (!model.host(id)) return;
        const state = model.connection(id);
        const tab = tabs.get(event.tab);
        if (event.tab && (!tab || tab.host !== id)) return;
        const pending = event.request && modal?.id === id && modal.request === event.request;
        // Keep the pressed node and running transitions on identical snapshots.
        // Process the event normally so connection and terminal bookkeeping still runs.
        const sameInbox = page.kind === 'attention' && !state.loading && !refreshPending &&
            ((event.type === 'list' && state.terminals.length === event.terminals.length &&
                JSON.stringify(state.terminals) === JSON.stringify(event.terminals)) ||
             (event.type === 'layout' && !state.layoutError && state.writable === event.writable &&
                JSON.stringify(state.spaces) === JSON.stringify(event.spaces)));
        const before = page.kind !== 'attention' && (event.type === 'pinResult' || event.type === 'list') ?
            sessionPositions() : null;
        switch (event.type) {
            case 'phase': {
                const retryInMs = Number(event.retryInMs) > 0 ? Number(event.retryInMs) : 0;
                model.host(id).startupPaused = false;
                state.canRetry = Boolean(event.auto && (retryInMs > 0 || event.reason === 'waitingForNetwork'));
                state.reason = retryInMs > 0 ? 'retryScheduled' : event.reason;
                if (event.auto) {
                    state.phase = 'connecting';
                    state.resumeEligible = false;
                    state.canPauseStartup = false;
                    state.autoState = retryInMs > 0 ? 'backoff' :
                        event.reason === 'waitingForNetwork' ? 'waiting' : 'connecting';
                    const current = tabs.get(page.tab);
                    if (current?.host === id) current.touch?.cancelPaneSwipe();
                } else {
                    state.resumeEligible = false;
                    state.canPauseStartup = false;
                    state.autoState = state.manualRetry ? 'connecting' : '';
                }
                break;
            }
            case 'notice':
                state.notice = event.message;
                break;
            case 'connected':
                if (noticeUndo?.has(id)) clearNoticeUndo();
                model.host(id).startupPaused = false;
                state.identities.clear();
                state.terminalChecks.clear();
                Object.assign(state, {phase: 'online', version: event.version, reason: '', notice: '',
                    autoState: '', resumeEligible: false, canPauseStartup: false, manualRetry: false,
                    canRetry: false, loading: true, canPin: event.canPin, canClose: event.canClose});
                post('init');
                break;
            case 'layout':
                state.spaces = event.spaces;
                state.writable = event.writable;
                state.layoutError = false;
                indexWorkspaces(id, state);
                break;
            case 'layoutUnavailable':
                state.layoutError = true;
                state.writable = false;
                indexWorkspaces(id, state);
                break;
            case 'workspaceSaved':
                if (pending) {
                    if (modal.kind === 'workspaceTabs' && modal.moveRequest === event.request) {
                        modal.request = '';
                        modal.moveRequest = '';
                        if (modal.pendingAnnouncement) {
                            announceReorder(modal.pendingAnnouncement);
                            modal.pendingAnnouncement = '';
                        }
                    } else {
                        dismiss();
                    }
                }
                return;
            case 'closePreview':
                if (pending && modal.kind === 'closeTerminal' && !modal.busy && event.scope === modal.scope) {
                    modal.preview = event;
                    renderClose(modal);
                }
                return;
            case 'closeResult': return closeResult(id, state, event);
            case 'createUnknown':
                if (pending) {
                    sheet('checkCreation', ui.checkSessions, views.callout(ui.creationUnknown) +
                        views.button('host', ui.hostSessions, id, 'text-button'), id);
                } else toast(ui.creationUnknown);
                return;
            case 'pinResult': {
                state.pinning.delete(event.address);
                const info = state.terminals.find(item => item.address === event.address);
                if (info && event.ok) info.pinned = event.pinned;
                if (!event.ok) toast(event.message || ui.pinFailed);
                break;
            }
            case 'list': {
                if (state.phase !== 'online') return;
                state.loading = false;
                const current = updateTerminals(id, state, event.terminals);
                for (const item of tabs.values()) {
                    if (item.host !== id) continue;
                    const info = current.get(item.info.address);
                    if (info) {
                        item.info = info;
                        item.checking = false;
                    } else if (!item.checking) {
                        item.checking = true;
                        checkTerminal(id, state, item.info.address, item);
                    }
                }
                break;
            }
            case 'created': {
                const {address} = event.terminal;
                const info = updateTerminals(id, state, [event.terminal], true).get(address);
                if (!info || paneCreatedMs(info) !== paneCreatedMs(event.terminal)) {
                    if (pending) dismiss();
                    return toast(formatText(ui.remoteEnded, {address}));
                }
                if (pending) {
                    const group = state.workspace.location.get(info.address)?.group;
                    if (group && ['workspacePage', 'host'].includes(page.kind)) {
                        if (page.filter) page.filter = group.key;
                        if (!page.expanded) page.expanded = new Set();
                        page.expanded.add(group.key);
                    }
                    return openTerminal(id, info);
                }
                toast(formatText(ui.terminalCreated, {name: terminalTitle(info)}));
                break;
            }
            case 'attached':
                if (tab.state !== 'attaching') return;
                terminal.attached(tab, state.version);
                break;
            case 'inlineImage':
                return terminal.inlineImage(tab, event);
            case 'data':
                return terminal.data(tab, event.base64);
            case 'terminalGone': {
                const createdMs = paneCreatedMs(event);
                if (createdMs) return terminalGone(id, state, event.address, createdMs);
                // Subscription notices without identity can describe an earlier use of the address.
                const target = Array.from(tabs.values()).find(item =>
                    item.host === id && item.info.address === event.address);
                return checkTerminal(id, state, event.address, target, true);
            }
            case 'terminalChecked': {
                const check = state.terminalChecks.get(event.address);
                if (check?.request !== event.request) return;
                state.terminalChecks.delete(event.address);
                const createdMs = paneCreatedMs(event);
                if (event.gone && (!createdMs || createdMs === check.createdMs)) {
                    return terminalGone(id, state, event.address, check.createdMs);
                }
                // One list retry per absence. Repeated omissions keep checking set.
                if (!event.gone && tab?.resume && tab.checking && page.tab === tab.id &&
                    foreground && !document.hidden && (!createdMs || createdMs === tab.resume)) {
                    post('refresh', {id, layout: false});
                }
                return;
            }
            case 'ended':
                if (event.finished) return terminalGone(id, state, tab.info.address, paneCreatedMs(tab.info));
                if (tab.state === 'ended') return;
                terminal.end(tab, 'streamClosed');
                tab.checking = true;
                checkTerminal(id, state, tab.info.address, tab);
                post('refresh', {id});
                break;
            case 'error':
                if (event.method === 'terminal.list') state.loading = false;
                if (tab) terminal.end(tab, event.reason || 'terminalUnavailable', event.message);
                if (pending) {
                    modal.request = '';
                    const submit = $('#layer [type="submit"]');
                    if (submit) submit.disabled = false;
                    if (modal.kind === 'renameTab') {
                        const input = $('#rename-tab-form input');
                        input.readOnly = false;
                        return fieldError(input, event.message || ui[event.reason] || ui.tryAgain);
                    }
                    if (modal.kind === 'workspaceTabs' && modal.moveRequest === event.request) {
                        modal.moveRequest = '';
                        modal.pendingAnnouncement = '';
                        const message = event.message || ui[event.reason] || ui.tryAgain;
                        announceReorder(message);
                        refreshTabPicker(id);
                    }
                }
                toast(event.message || ui[event.reason] || ui.tryAgain);
                break;
            case 'disconnected': {
                if (state.closing) toast(ui.closeUnknown);
                if (typeof event.startupPaused === 'boolean') model.host(id).startupPaused = event.startupPaused;
                const willReconnect = Boolean(event.willReconnect);
                const autoFailed = !willReconnect && Boolean(event.auto || (state.manualRetry && event.reason));
                const resumeEligible = autoFailed && Boolean(event.resumeEligible);
                const canPauseStartup = autoFailed && Boolean(event.canPauseStartup);
                // Keep the previous strip read-only while the native retry is pending.
                Object.assign(state, {phase: willReconnect ? 'connecting' : 'offline',
                    version: '', reason: willReconnect ? 'retryScheduled' : (event.reason || ''),
                    notice: '', loading: false, writable: false, canRetry: false,
                    autoState: willReconnect ? 'backoff' : (autoFailed ? 'failed' : ''),
                    resumeEligible,
                    canPauseStartup,
                    manualRetry: false,
                    canPin: false, canClose: false, closing: null, layoutError: false});
                if (!willReconnect) Object.assign(state, {terminals: [], spaces: [], workspace: null});
                state.pinning.clear();
                state.terminalChecks.clear();
                for (const item of tabs.values()) {
                    if (item.host === id) {
                        const open = item.state === 'live' || item.state === 'attaching' || item.resume;
                        item.resume = (willReconnect || resumeEligible) && open ? paneCreatedMs(item.info) : 0;
                        item.checking = false;
                        terminal.end(item, event.reason || 'disconnected');
                    }
                }
                if (modal?.id === id && ['create', 'workspace', 'panes', 'workspaceTabs', 'renameTab', 'closeTerminal'].includes(modal.kind)) {
                    if (modal.kind === 'renameTab') toast(ui.reconnectHost);
                    dismiss(false);
                }
                if (modal?.kind === 'compose' && tabs.get(modal.id)?.host === id) dismiss(false);
                post('init');
                break;
            }
        }
        if (modal?.kind === 'panes' || ['layout', 'layoutUnavailable', 'list'].includes(event.type)) refreshTabPicker(id);
        if (sameInbox && (!noticeUndo || validNoticeUndo())) return refreshMenu();
        refreshView();
        if (before?.size) {
            for (const [key, item] of sessionPositions()) {
                const old = before.get(key);
                if (!old || old.top === item.top) continue;
                const delta = Math.max(-70, Math.min(70, old.top - item.top));
                item.row.animate([{transform: `translateY(${delta}px)`, opacity: .45},
                    {transform: 'none', opacity: 1}], {duration: 220, easing: ease});
            }
        }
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
                clearNoticeUndo();
                readLanguage();
                terminal.updateLanguage();
                if (modal) refreshTabPicker(modal.id);
                snack.hidden = true;
                if (page.kind === 'settings') render(true);
                else refreshView();
                return;
            case 'snapshot': return snapshot(event);
            case 'host': return onHost(event.id, event.event);
            case 'system':
                night = event.night;
                terminal.syncTextScale();
                terminal.fitActive();
                return applyTheme();
            case 'pause':
                terminal.resetImage();
                clearNoticeUndo();
                tabs.get(page.tab)?.touch?.cancelPaneSwipe();
                abortTabPress();
                sliding?.clear();
                foreground = false;
                return;
            case 'resume':
                foreground = true;
                resumePage();
                if (typeof event.night === 'boolean' && event.night !== night) {
                    night = event.night;
                    applyTheme();
                }
                terminal.fitActive();
                for (const [id, state] of connections) {
                    if (state.phase === 'online') post('refresh', {id});
                }
                return;
            case 'keyboardHidden': {
                const input = document.activeElement;
                if (input?.matches('.xterm-helper-textarea') && input === tabs.get(page.tab)?.term.textarea &&
                    input.closest('.xterm')?.querySelector('.ime-preview')?.hidden) input.blur();
                return;
            }
            case 'selectionCopied': return toast(ui.selectionCopied);
            case 'clipboard': {
                if (modal?.kind !== 'compose' || modal.clipboard !== event.request ||
                    page.tab !== modal.id || tabs.get(modal.id)?.generation !== modal.generation) return;
                modal.clipboard = '';
                const input = $('#compose');
                if (input.value.length - (input.selectionEnd - input.selectionStart) + event.text.length > input.maxLength) {
                    return toast(ui.clipboardTooLarge);
                }
                input.setRangeText(event.text, input.selectionStart, input.selectionEnd, 'end');
                input.focus();
                return;
            }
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
