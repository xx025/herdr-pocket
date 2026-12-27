'use strict';

function escapeText(value) {
    const characters = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
    return String(value == null ? '' : value)
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/[&<>"']/g, char => characters[char]);
}

function icon(name, size = 24) {
    return `<span class="ico" aria-hidden="true" style="--size:${size}px">${name}</span>`;
}

function profileAddress(value) {
    const host = value.address.includes(':') ? '[' + value.address + ']' : value.address;
    return (value.user ? value.user + '@' : '') + host + (value.port === 22 ? '' : ':' + value.port);
}

function hostTitle(host) {
    return host.name || host.address;
}

function terminalTitle(info) {
    return info.name || info.program || info.address;
}

function parseDestination(raw) {
    const value = raw.trim().replace(/^ssh:\/\//i, '').replace(/\/$/, '');
    if (!value || /[\s/?#\\]/.test(value)) return null;
    const parts = value.split('@');
    if (parts.length > 2 || !parts[0] || (parts.length === 2 && parts[0].includes(':'))) return null;
    const user = parts.length === 2 ? parts.shift() : '';
    const target = parts[0];
    let address;
    let port = 22;
    if (target.startsWith('[')) {
        const match = target.match(/^\[([0-9a-f:.%_\-a-z]+)\](?::(\d+))?$/i);
        if (!match || !match[1].includes(':')) return null;
        address = match[1];
        if (match[2]) port = Number(match[2]);
    } else {
        const fields = target.split(':');
        address = fields.length > 2 ? target : fields[0];
        if (fields.length === 2) {
            if (!/^\d+$/.test(fields[1])) return null;
            port = Number(fields[1]);
        }
    }
    if (!address || address.length > 253 || !/^[\w.:%\-\u0080-\uffff]+$/.test(address)) return null;
    if (port < 1 || port > 65535) return null;
    return {address, user, port};
}

function createViews(model, terminals) {
    const esc = escapeText;
    const {tabs} = terminals;
    const palettes = ['blue', 'mint', 'peach', 'purple'];
    const divider = '<div class="divider"></div>';
    const brand = `<div class="brand"><img class="mark" src="herdr-pocket.svg" alt="" width="42" height="42">
        <span>Herdr <span class="pocket">Pocket</span></span></div>`;

    function action(name, id = '') {
        return `type="button" data-act="${name}" data-id="${esc(id)}"`;
    }

    function iconButton(name, symbol, label, id = '') {
        return `<button ${action(name, id)} class="icon-button" aria-label="${esc(label)}">${icon(symbol)}</button>`;
    }

    function button(name, label, id = '', style = 'text-button', symbol = '') {
        return `<button ${action(name, id)} class="${style}">${symbol ? icon(symbol, 20) : ''}${esc(label)}</button>`;
    }

    function setting(name, symbol, title, subtitle = '', id = '') {
        return `<button ${action(name, id)} class="setting">${icon(symbol)}
            <span class="row-info"><strong class="cut">${esc(title)}</strong>
            ${subtitle ? `<small>${esc(subtitle)}</small>` : ''}</span></button>`;
    }

    function circle(symbol, color = '') {
        return `<span class="circle ${color}">${icon(symbol, 23)}</span>`;
    }

    function section(title, extra = '') {
        return `<div class="section-title"><h2>${esc(title)}</h2>${extra}</div>`;
    }

    function callout(text, symbol = 'info') {
        return `<div class="callout">${icon(symbol, 20)}<p>${esc(text)}</p></div>`;
    }

    function empty(symbol, title, message, extra = '') {
        return `<div class="empty">${circle(symbol, 'blue')}<h2>${esc(title)}</h2>
            <p>${esc(message)}</p>${extra}</div>`;
    }

    function loadError() {
        return `<div class="page" role="alert">${empty('lock', ui.storageError, ui.loadErrorHint,
            button('reloadProfiles', ui.retryLoad, '', 'primary', 'sync'))}</div>`;
    }

    function shortcut(name, symbol, color, title, id = '') {
        return `<button class="shortcut" ${action(name, id)}>${circle(symbol, color)}
            <span class="cut">${esc(title)}</span></button>`;
    }

    function addressBar(title, symbol = 'tune') {
        return `<button ${action('search')} class="address" aria-label="${esc(ui.searchLabel)}">${icon(symbol, 20)}
            <span class="cut">${esc(title)}</span></button>`;
    }

    function header(page) {
        const back = iconButton('back', 'arrow_back', ui.back);
        const home = iconButton('home', 'home', ui.home);
        const menu = iconButton('menu', 'more_vert', ui.more);
        const total = tabs.size + 1;
        const counter = `<button ${action('tabs')} class="icon-button" aria-label="${esc(formatText(ui.switchTabs, {count: total}))}">
            <span class="tab-counter">${total > 99 ? ':)' : total}</span></button>`;
        switch (page.kind) {
            case 'home':
                return home + '<span class="spacer"></span>' + counter + menu;
            case 'search':
                return `<form class="search-mode" id="search-form">${back}
                    <input id="query" name="query" type="search" placeholder="${esc(ui.queryHint)}"
                        value="${esc(page.query)}" aria-label="${esc(ui.searchHint)}" enterkeyhint="go"
                        autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
                    ${iconButton('clearQuery', 'close', ui.clear)}</form>`;
            case 'terminal': {
                const tab = tabs.get(page.tab);
                const host = model.host(tab.host);
                return home + addressBar(hostTitle(host) + ' / ' + terminalTitle(tab.info),
                    tab.state === 'live' ? 'lock' : 'terminal') + counter + menu;
            }
            case 'host': {
                const host = model.host(page.id);
                return home + addressBar(profileAddress(host), model.connection(host.id).phase === 'online' ?
                    'lock' : 'tune') + counter + menu;
            }
            case 'tabs':
                return button('newTab', ui.newTab, '', 'text-button', 'add') +
                    '<span class="spacer"></span>' + iconButton('back', 'close', ui.exitTabs) + menu;
            default: {
                const titles = {hosts: ui.hosts, edit: page.id ? ui.editHost : ui.addHost,
                    keys: ui.keys, settings: ui.settings, help: ui.help};
                const tools = page.kind === 'hosts' ? iconButton('addHost', 'add', ui.addHost) :
                    page.kind === 'keys' ? iconButton('addKey', 'add', ui.addKey) : '';
                return back + `<h2 class="cut">${titles[page.kind]}</h2>` + tools;
            }
        }
    }

    function status(value) {
        const labels = new Map([
            ['online', ui.connected], ['offline', ui.offline], ['connecting', ui.connecting],
            ['done', ui.completed], ['working', ui.working], ['blocked', ui.blocked],
            ['error', ui.failed], ['idle', ui.idle]
        ]);
        return labels.has(value) ? `<span class="status ${value}">${labels.get(value)}</span>` : '';
    }

    function row(actionName, id, graphic, title, subtitle, trailing = '', tools = '', address = '') {
        return `<div class="row"><button ${action(actionName, id)} data-address="${esc(address)}" class="row-main">
            ${graphic}<span class="row-info"><strong class="cut">${esc(title)}</strong>
            <small class="cut">${esc(subtitle)}</small></span>${trailing}</button>${tools}</div>`;
    }

    function hostRow(host) {
        const state = model.connection(host.id);
        const color = palettes[model.hosts.indexOf(host) % palettes.length];
        return row('host', host.id, circle('computer', color), hostTitle(host), profileAddress(host),
            status(state.phase), iconButton('hostMenu', 'more_vert', formatText(ui.optionsForHost, {name: hostTitle(host)}), host.id));
    }

    function terminalRow(host, info, includeHost = true) {
        const detail = info.message || info.where || info.cwd || info.program || info.address;
        const description = includeHost ? hostTitle(host) + ' · ' + detail : detail;
        const graphic = info.status === 'blocked' ? circle('pause', 'peach') :
            info.status ? circle('smart_toy', 'purple') : circle('terminal', 'blue');
        return row('terminal', host.id, graphic, terminalTitle(info), description,
            status(info.status), '', info.address);
    }

    function allTerminals() {
        const items = [];
        const order = ['blocked', 'error', 'done', 'working', 'idle', ''];
        for (const host of model.hosts) {
            const state = model.connection(host.id);
            if (state.phase !== 'online') continue;
            for (const info of state.terminals) {
                const index = order.indexOf(info.status);
                items.push({host, info, rank: index === -1 ? order.length : index});
            }
        }
        return items.sort((a, b) => a.rank - b.rank);
    }

    function homePage() {
        const search = `<div class="search-box">
            <button ${action('search')} class="search-main">${icon('search')}<span class="cut">${esc(ui.searchHint)}</span></button>
            ${iconButton('addHost', 'add', ui.addHost)}</div>`;
        const shortcuts = `<div class="shortcuts">
            ${shortcut('hosts', 'computer', 'blue', ui.hosts)}
            ${shortcut('keys', 'vpn_key', 'mint', ui.keys)}
            ${shortcut('tabs', 'grid_view', 'peach', ui.tabs)}
            ${shortcut('help', 'help', 'purple', ui.helpShortcut)}</div>`;
        let body = '';
        if (!model.hosts.length) {
            body = `<div class="empty first-host">
                <div class="illustration" aria-hidden="true"><div class="halo"></div>
                <div class="window"><span class="prompt">›</span><span class="commands"><b></b><b></b><b></b></span></div>
                <div class="shield">${icon('verified_user', 30)}</div></div>
                <h2>${esc(ui.firstHost)}</h2><p>${esc(ui.firstHostHint)}</p>
                ${button('addHost', ui.addHost, '', 'primary', 'add')}</div>`;
        } else {
            const items = allTerminals();
            const extra = button('addHost', ui.add, '', 'text-button', 'add');
            body = section(ui.myHosts, extra) + model.hosts.map(hostRow).join('');
            if (items.length) {
                body += divider + section(ui.herdrSessions, iconButton('refreshAll', 'refresh', ui.refreshSessions)) +
                    items.map(({host, info}) => terminalRow(host, info)).join('');
            }
        }
        return brand + search + shortcuts + body;
    }

    function hostsPage() {
        return model.hosts.length ? model.hosts.map(hostRow).join('') :
            empty('computer', ui.noHosts, ui.noHostsHint, button('addHost', ui.addHost, '', 'primary', 'add'));
    }

    function hostPage(id) {
        const host = model.host(id);
        const state = model.connection(id);
        const extra = state.version ? 'Herdr Core ' + state.version :
            {password: ui.password, key: ui.sshPrivateKey, interactive: ui.interactive}[host.mode];
        const heading = `<div class="header-block"><div class="meta">${status(state.phase)}
            <small class="cut">${esc(extra)}</small><span class="spacer"></span>
            ${iconButton('hostMenu', 'more_vert', ui.hostOptions, id)}</div>
            <h1>${esc(hostTitle(host))}</h1><p>${esc(profileAddress(host))}</p></div>`;
        if (state.phase === 'connecting') {
            return heading + `<div class="empty"><div class="circle blue"><span class="spin">${icon('sync', 31)}</span></div>
                <h2>${esc(ui[state.reason] || ui.connectingSsh)}</h2>
                ${state.notice ? `<p class="wrap">${esc(state.notice)}</p>` : ''}
                ${button('disconnect', ui.cancelConnection, id)}</div>`;
        }
        if (state.phase === 'offline') {
            return heading + empty('wifi_off', state.reason ? ui.connectionIncomplete : ui.disconnected,
                ui[state.reason] || ui.reconnectHint,
                button('connect', ui.reconnect, id, 'primary', 'refresh') + button('edit', ui.editHost, id));
        }
        const tools = iconButton('refresh', 'refresh', ui.refreshSessions, id) + iconButton('create', 'add', ui.newTerminal, id);
        const title = section(ui.herdrSessions, `<div class="inline">${tools}</div>`);
        if (state.loading) return heading + title + `<p class="info-line">${esc(ui.loadingSessions)}</p>`;
        const rows = state.terminals.map(info => terminalRow(host, info, false)).join('');
        return heading + title + (rows || empty('terminal', ui.noSessions,
            ui.noSessionsHint, button('create', ui.newTerminal, id, 'primary', 'add')));
    }

    function searchResults(query) {
        const key = query.trim().toLowerCase();
        const matches = (...fields) => fields.some(field => field && field.toLowerCase().includes(key));
        const hosts = model.hosts.filter(h => !key || matches(hostTitle(h), h.address, h.user, profileAddress(h)));
        const items = allTerminals().filter(({host, info}) => !key ||
            matches(hostTitle(host), terminalTitle(info), info.address, info.message, info.cwd, info.program, info.where));
        const candidate = parseDestination(query);
        let results = '';
        if (items.length) results += section(ui.sessions) + items.map(({host, info}) => terminalRow(host, info)).join('');
        if (hosts.length) results += section(ui.hosts) + hosts.map(hostRow).join('');
        if (candidate && !hosts.some(h => profileAddress(h).toLowerCase() === profileAddress(candidate).toLowerCase())) {
            results += row('useQuery', '', circle('add', 'blue'), profileAddress(candidate), ui.addSshHost);
        } else if (!results) {
            results = `<p class="info-line">${key ? ui.noMatch :
                ui.addressExample}</p>${setting('addHost', 'add', ui.addHost)}`;
        }
        return results;
    }

    function field(label, name, value, placeholder = '', extra = '') {
        return `<label class="field">${esc(label)}<input name="${name}" value="${esc(value)}"
            placeholder="${esc(placeholder)}" autocapitalize="off" autocorrect="off" spellcheck="false" ${extra}></label>`;
    }

    function choices(name, options, value) {
        return `<div class="segment">${options.map(([id, label]) =>
            `<button ${action(name, id)} aria-pressed="${id === value}" class="${id === value ? 'active' : ''}">
            ${id === value ? icon('check', 17) : ''}${esc(label)}</button>`).join('')}</div>`;
    }

    function keyInput(selected) {
        const options = model.keys.map(key =>
            `<option value="${esc(key.id)}" ${key.id === selected ? 'selected' : ''}>${esc(key.name)} · ${esc(key.algorithm)}</option>`
        ).join('');
        return `<div class="inline">${options ? `<label class="field spacer">${esc(ui.selectKey)}
            <select name="key">${options}</select></label>${iconButton('addKey', 'add', ui.addKey)}` :
            button('addKey', ui.importOrCreate, '', 'secondary', 'vpn_key')}</div>`;
    }

    function editPage(page) {
        const profile = page.draft || model.host(page.id) || {};
        const mode = profile.mode || 'password';
        const advanced = profile.session || profile.executable;
        const modes = [['password', ui.password], ['key', ui.privateKey], ['interactive', ui.interactive]];
        return `<form id="host-form" class="form stack" autocomplete="off" novalidate>
            ${field(ui.nameOptional, 'name', profile.name, ui.workHost, 'maxlength="64"')}
            <div class="split">
            ${field(ui.host, 'address', profile.address, ui.address, 'required maxlength="255"')}
            ${field(ui.port, 'port', profile.port || 22, '22', 'required inputmode="numeric" maxlength="5"')}</div>
            ${field(ui.user, 'user', profile.user, ui.sshUser, 'required maxlength="128"')}
            <span class="field-label">${esc(ui.loginMethod)}</span>
            <div id="modes">${choices('mode', modes, mode)}</div>
            <div id="key-input" ${mode === 'key' ? '' : 'hidden'}>${keyInput(profile.key)}</div>
            ${callout(ui.twoStepHint, 'verified_user')}
            <details ${advanced ? 'open' : ''}><summary>${esc(ui.advanced)}</summary><div class="stack">
                ${field(ui.corePath, 'executable', profile.executable, ui.findCore, 'maxlength="512"')}
                ${field(ui.coreSession, 'session', profile.session, ui.defaultInstance, 'maxlength="64"')}
            </div></details>
            <div class="form-actions">${button('save', ui.save)}
                <button type="submit" class="primary">${esc(ui.saveConnect)}</button></div>
            </form>`;
    }

    function keysPage() {
        if (!model.keys.length) return empty('vpn_key', ui.addSshKey,
            ui.newKeyHint,
            button('addKey', ui.addKey, '', 'primary', 'add'));
        const rows = model.keys.map(key => row('keyInfo', key.id, circle('vpn_key', 'mint'), key.name,
            key.algorithm + (key.encrypted ? ' · ' + ui.passphraseRequired : ''), icon('chevron_right', 20))).join('');
        return rows + '<div class="inset">' + callout(ui.keyStorage, 'lock') + '</div>';
    }

    function keyInfo(key) {
        const body = key.publicKey ?
            `<pre class="mono-box wrap">${esc(key.publicKey)}</pre>${button('copyKey', ui.copyKey, key.id, 'secondary', 'content_copy')}
            <p>${esc(ui.authorizeKey)}</p>` :
            `<p>${esc(ui.keyPreviewLocked)}</p>`;
        return `<div class="inset stack"><p class="wrap">${esc(key.algorithm)} · ${key.encrypted ? ui.passphraseRequired : ui.localEncryption}</p>
            ${key.fingerprint ? `<code class="wrap">${esc(key.fingerprint)}</code>` : ''}${body}
            <div class="form-actions">${button('deleteKey', ui.deleteKey, key.id, 'text-button danger')}
            ${button('dismiss', ui.done, '', 'primary')}</div></div>`;
    }

    function newKey() {
        return `<div class="inset">${field(ui.keyName, 'label', '', ui.workKey, 'maxlength="64"')}</div>
            ${setting('chooseKey', 'upload_file', ui.keyFromFile, ui.keyFormat)}
            ${setting('pasteKey', 'content_paste', ui.pasteKey)}
            ${setting('generate', 'vpn_key', ui.generateKey, ui.generateKeyHint)}`;
    }

    function newTerminal() {
        return `<form id="create-form" class="form stack" autocomplete="off">
            ${field(ui.nameOptional, 'name', '', ui.terminalNameHint, 'maxlength="32"')}
            ${field(ui.directoryOptional, 'cwd', '', ui.directoryHint, 'maxlength="1024"')}
            ${field(ui.commandOptional, 'line', '', ui.commandHint, 'maxlength="4096"')}
            <div class="form-actions">${button('dismiss', ui.cancel)}<button type="submit" class="primary">${esc(ui.startTerminal)}</button></div>
            </form>`;
    }

    function compose() {
        return `<div class="form stack"><label class="field">${esc(ui.composeLabel)}
            <textarea id="compose" rows="5" maxlength="65536" placeholder="${esc(ui.composeHint)}"
                spellcheck="false" autocorrect="off" autocapitalize="off"></textarea></label>
            <div class="form-actions">${button('paste', ui.pasteOnly)}${button('submitText', ui.pasteEnter, '', 'primary')}</div></div>`;
    }

    function tabPage() {
        const selected = model.selectedTab;
        const card = (id, title, body) => `<div class="tab-card ${id === selected ? 'selected' : ''}">
            <div class="tab-label"><button class="tab-title" ${action('switch', id)}>
                ${icon(id ? 'terminal' : 'home', 18)}<span class="cut">${esc(title)}</span></button>
                ${id ? iconButton('closeTab', 'close', formatText(ui.closeNamedTab, {name: title}), id) : ''}</div>
            <button ${action('switch', id)} class="tab-preview ${id ? '' : 'home'}" aria-label="${esc(title)}">${body}</button></div>`;
        const mini = `<span class="brand"><span>Herdr <span class="pocket">Pocket</span></span></span>
            <span class="mini-pill"></span><span class="mini-dots"><i class="blue"></i><i class="mint"></i>
            <i class="peach"></i><i class="purple"></i></span>`;
        let cards = card('', ui.home, mini);
        for (const tab of tabs.values()) {
            const host = model.host(tab.host);
            const caption = tab.state === 'ended' ? formatText(ui.offlineTab, {name: hostTitle(host)}) : hostTitle(host);
            const preview = `<small class="cut">${esc(caption)}</small><pre>${esc(terminals.preview(tab))}</pre>`;
            cards += card(tab.id, terminalTitle(tab.info), preview);
        }
        return `<div class="tab-grid">${cards}</div>`;
    }

    function settingsPage() {
        const themes = [['auto', ui.system], ['light', ui.light], ['dark', ui.dark]];
        const languages = [['system', ui.system], ['en', ui.english], ['zh-CN', ui.simplifiedChinese]];
        const hint = model.backgroundIssue ? ui[model.backgroundIssue] : ui.backgroundHint;
        return `<h3 class="subheading">${esc(ui.language)}</h3>
            <div class="inset">${choices('language', languages, locale.preference)}</div>
            ${divider}<h3 class="subheading">${esc(ui.appearance)}</h3>
            <div class="inset">${choices('theme', themes, model.theme)}</div>
            <div class="setting">${icon('terminal')}<div class="row-info"><strong>${esc(ui.fontSize)}</strong>
            <small>${model.font}px</small></div>${iconButton('smaller', 'remove', ui.decreaseFont)}
            ${iconButton('larger', 'add', ui.increaseFont)}</div>
            <div class="inset"><pre class="terminal-sample" style="font-size:${model.font}px">$ hc ls\n<span>Herdr Pocket</span></pre></div>
            ${divider}<h3 class="subheading">${esc(ui.connections)}</h3>
            <button ${action('background')} class="setting" role="switch" aria-checked="${model.background}"
                aria-labelledby="background-label" aria-describedby="background-hint">
                ${icon('sync')}<span class="row-info">
                    <strong id="background-label">${esc(ui.backgroundSsh)}</strong>
                    <small id="background-hint">${esc(hint)}</small>
                </span><span class="toggle" aria-hidden="true"></span>
            </button>
            ${model.backgroundIssue === 'backgroundBlocked'
                ? `<div class="inset">${button('notificationSettings', ui.notificationSettings)}</div>` : ''}
            ${setting('hosts', 'computer', ui.manageHosts) + setting('keys', 'vpn_key', ui.keys) +
                setting('help', 'help', ui.help)}
            ${divider}<p class="info-line">${esc(formatText(ui.about, {version: locale.version}))}</p>`;
    }

    function helpPage() {
        const install = formatText(esc(ui.helpInstall), {command: '<code>hc connect</code>'});
        const addHost = formatText(esc(ui.helpHost), {address: '<code>user@host:22</code>'});
        return `<div class="stack inset"><h2>${esc(ui.helpTitle)}</h2>
            <p>${install}</p>
            <h3>${esc(ui.addHost)}</h3><p>${addHost}</p>
            <h3>${esc(ui.twoStep)}</h3><p>${esc(ui.helpAuthentication)}</p>
            <p>${esc(ui.helpDuo)}</p>
            <h3>${esc(ui.helpTabsTitle)}</h3><p>${esc(ui.helpTabs)}</p>
            <h3>${esc(ui.helpStorageTitle)}</h3><p>${esc(ui.helpStorage)}</p>
            </div>`;
    }

    function pageBody(page) {
        switch (page.kind) {
            case 'home': return homePage();
            case 'hosts': return hostsPage();
            case 'host': return hostPage(page.id);
            case 'search': return searchResults(page.query);
            case 'edit': return editPage(page);
            case 'keys': return keysPage();
            case 'tabs': return tabPage();
            case 'settings': return settingsPage();
            case 'help': return helpPage();
            default: return '';
        }
    }

    function menu(page) {
        let special = '';
        const id = page.kind === 'terminal' ? tabs.get(page.tab).host : page.id;
        if (page.kind === 'terminal' || page.kind === 'host') {
            if (model.connection(id).phase === 'online') {
                special += setting('create', 'add', ui.newTerminal, '', id);
                if (page.kind === 'terminal') special += setting('host', 'computer', ui.hostSessions, '', id);
                else special += setting('refresh', 'refresh', ui.refreshSessions, '', id);
                special += setting('disconnect', 'logout', ui.disconnect, '', id);
            } else if (model.connection(id).phase === 'offline') {
                special += setting('connect', 'refresh', ui.reconnect, '', id);
            }
            if (page.kind === 'terminal') special += setting('closeTab', 'close', ui.closeTab, '', page.tab);
            special += setting('edit', 'edit', ui.editHost, '', id) + divider;
        } else if (page.kind === 'tabs' && tabs.size) {
            special = setting('closeAll', 'close', ui.closeAllTabs) + divider;
        }
        return special + setting('newTab', 'add', ui.newTab) + setting('addHost', 'add_circle', ui.addHost) +
            setting('hosts', 'computer', ui.hosts) + setting('keys', 'vpn_key', ui.keys) + divider +
            setting('settings', 'settings', ui.settings) + setting('help', 'help', ui.help);
    }

    function hostMenu(host) {
        const id = host.id;
        const phase = model.connection(id).phase;
        const main = phase === 'offline' ? setting('connect', 'bolt', ui.connect, '', id) :
            setting('disconnect', 'logout', phase === 'online' ? ui.disconnect : ui.cancelConnection, '', id);
        const pin = host.fingerprint ? setting('pin', 'verified_user', ui.fingerprint, '', id) : '';
        return main + setting('edit', 'edit', ui.editHost, '', id) + pin + divider +
            setting('remove', 'delete', ui.deleteHost, '', id);
    }

    return {header, pageBody, searchResults, keyInput, newKey, newTerminal, compose, keyInfo, menu,
        hostMenu, button, iconButton, callout, allTerminals, loadError};
}
