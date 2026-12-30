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

function profileAddress(value, includePort = true) {
    const host = value.address.includes(':') ? '[' + value.address + ']' : value.address;
    return (value.user ? value.user + '@' : '') + host + (includePort && value.port !== 22 ? ':' + value.port : '');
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

// A complete SSH destination must never fall through to a port prefix or a session name.
function searchDestination(query, hosts) {
    const value = query.trim();
    const draft = parseDestination(value);
    const explicit = !/\s/.test(value) && /@|^ssh:\/\/|^\[|:\d+\/?$|:.*:/i.test(value);
    const exact = draft ? hosts.filter(host => host.address.toLowerCase() === draft.address.toLowerCase() &&
        host.port === draft.port && (!draft.user || host.user === draft.user)) : [];
    return {draft, explicit, exact};
}

function createViews(model, terminals) {
    const esc = escapeText;
    const {tabs} = terminals;
    const palettes = ['blue', 'mint', 'peach', 'purple'];
    const divider = '<div class="divider"></div>';

    function action(name, id = '') {
        return `type="button" data-act="${name}" data-id="${esc(id)}"`;
    }

    function iconButton(name, symbol, label, id = '', disabled = false) {
        return `<button ${action(name, id)} class="icon-button" aria-label="${esc(label)}"
            ${disabled ? 'disabled' : ''}>${icon(symbol)}</button>`;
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

    function addressBar(host) {
        const address = profileAddress(host, false);
        const full = profileAddress(host);
        const port = full.slice(address.length);
        return `<button ${action('search')} class="address" aria-label="${esc(ui.searchLabel)} · ${esc(full)}"
            title="${esc(full)}"><span class="cut">${esc(address)}</span>${port ? `<span class="address-port">${esc(port)}</span>` : ''}</button>`;
    }

    function header(page) {
        const back = iconButton('back', 'arrow_back', ui.back);
        const home = iconButton('startPage', 'home', ui.home);
        const menu = iconButton('menu', 'more_vert', ui.more);
        switch (page.kind) {
            case 'workspacePage':
            case 'attention': {
                const total = tabs.size + 1;
                const counter = `<button ${action('tabs')} class="icon-button" aria-label="${esc(formatText(ui.switchTabs, {count: total}))}">
                    <span class="tab-counter">${total > 99 ? ':)' : total}</span></button>`;
                return `<div class="pocket-home-toolbar"><div class="workspace-brand">
                    <img class="mark" src="herdr-pocket.svg" alt="" width="42" height="42">
                    <strong>Herdr <span>Pocket</span></strong></div>
                    ${iconButton('search', 'search', ui.searchLabel)}${counter}${menu}</div>`;
            }
            case 'search':
                return `<form class="search-mode" id="search-form">${back}
                    <input id="query" name="query" type="search" placeholder="${esc(ui.queryHint)}"
                        value="${esc(page.query)}" aria-label="${esc(ui.searchHint)}" enterkeyhint="go"
                        autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
                    ${iconButton('clearQuery', 'close', ui.clear)}</form>`;
            case 'terminal': return back + workspaceHeader(tabs.get(page.tab));
            case 'myHosts':
                return back + `<h2 class="cut">${esc(ui.myHosts)}</h2>` +
                    iconButton('search', 'search', ui.searchLabel) + home;
            case 'host': {
                const host = model.host(page.id);
                return back + `<h2 class="cut">${esc(hostTitle(host))}</h2>` +
                    iconButton('search', 'search', ui.searchLabel) + home +
                    iconButton('menu', 'more_vert', ui.hostOptions);
            }
            case 'tabs':
                return button('search', ui.newTab, '', 'text-button', 'search') +
                    '<span class="spacer"></span>' + iconButton('back', 'close', ui.exitTabs) + menu;
            default: {
                const titles = {edit: page.id ? ui.editHost : ui.addHost,
                    keys: ui.keys, settings: ui.settings, help: ui.help};
                const tools = page.kind === 'keys' && model.keys.length ? iconButton('addKey', 'add', ui.addKey) : '';
                return back + `<h2 class="cut">${titles[page.kind]}</h2>` + tools;
            }
        }
    }

    function statusLabel(value, info) {
        if (value === 'blocked' && info) {
            const kind = blockedKind(info);
            if (kind === 'permission') return ui.waitPermission;
            if (kind === 'question') return ui.waitAnswer;
            if (kind === 'auth') return ui.waitAuth;
        }
        if (value === 'working' && Number.isInteger(info?.progress) && info.progress >= 0 && info.progress <= 100) {
            return formatText(ui.workingProgress, {progress: info.progress});
        }
        const labels = new Map([
            ['online', ui.connected], ['offline', ui.offline], ['connecting', ui.connecting],
            ['done', ui.completed], ['working', ui.working], ['blocked', ui.blocked],
            ['error', ui.failed], ['idle', ui.idle]
        ]);
        return labels.get(value);
    }

    function status(value, label = statusLabel(value), quiet = false) {
        return label ? `<span class="status ${value}${quiet ? ' is-quiet' : ''}">${esc(label)}</span>` : '';
    }

    function quietCompletion(state, info) {
        return info.status === 'done' && (model.noticeAlerts?.done === false ||
            !attentionLevel(state, info) || noticeBucket(state, info) !== 'unread');
    }

    function taskStatus(state, info, phase = info.status) {
        return status(phase, statusLabel(phase, info), phase === 'done' && quietCompletion(state, info));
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

    function workspaceSubtitle(address, details, showHostPath = true) {
        const split = address.lastIndexOf('/');
        const path = split < 0 || !showHostPath ? '' : address.slice(0, split);
        const tail = [path, ...details].filter(Boolean).join(' · ');
        return `<span class="session-address">${esc(address.slice(split + 1))}</span>` +
            (tail ? `<span class="cut"> · ${esc(tail)}</span>` : '');
    }

    function terminalRow(host, info, {context = '', tab, homeWorkspace = false} = {}) {
        const state = model.connection(host.id);
        const place = state.workspace?.location.get(info.address);
        const space = place?.group.id || '';
        const pane = place?.tab.names.get(info.address) || terminalTitle(info);
        const single = tab?.sessions.length === 1;
        const title = single ? workspaceTabTitle(tab) : pane;
        const detail = info.message || info.where || info.cwd || info.program || info.address;
        const phaseLabel = statusLabel(info.status, info);
        let description;
        let label = '';
        if (tab) {
            const details = [...new Set([pane, detail])].filter(item => item !== title && item !== info.address);
            description = workspaceSubtitle(info.address, homeWorkspace ?
                [info.message || info.where].filter(text => text && text !== title && text !== info.address) : details,
                !homeWorkspace);
            if (info.address.includes('/')) {
                const name = [title, info.address, ...details, phaseLabel].filter(Boolean).join(' · ');
                label = ` aria-label="${esc(name)}"`;
            }
        } else {
            const parts = [context, detail, info.address !== title ? info.address : ''];
            description = esc([...new Set(parts.filter(Boolean))].join(' · '));
        }
        const attrs = `data-space="${esc(space)}" data-address="${esc(info.address)}" data-created="${paneCreatedMs(info)}"`;
        const pinLabel = formatText(info.pinned ? ui.unpinAgent : ui.pinAgent, {name: pane});
        const pin = state.canPin && (info.status || info.pinned) ?
            `<button ${action('toggleAgentPin', host.id)} ${attrs} class="icon-button agent-pin"
                aria-pressed="${!!info.pinned}" aria-label="${esc(pinLabel)}"
                ${state.pinning.has(info.address) ? 'disabled' : ''}></button>` : '';
        const quiet = homeWorkspace && single && !phaseLabel && !info.message && !info.where;
        const rowAttrs = single ? `class="row session-row single-tab${quiet ? ' workspace-quiet' : ''}" data-tab="${esc(tab.id)}"`
            : 'class="row session-row"';
        return `<div ${rowAttrs}>
            <button ${action('terminal', host.id)} ${attrs} class="row-main"${label}>
                <span class="row-info"><strong class="cut">${esc(title)}</strong>
                <small class="cut">${description}</small></span>${status(info.status, phaseLabel, quietCompletion(state, info))}
            </button>${pin}</div>`;
    }

    function tabAction(name, group, tab) {
        return `${action(name, group.host.id)} data-space="${esc(group.id)}" data-tab="${esc(tab.id)}"`;
    }

    function closeButton(tab) {
        if (!tab) return '';
        return closeTargetButton(tab.host, tab.info, '', '');
    }

    function closeTargetButton(hostId, info, space, tabId) {
        if (!info?.address) return '';
        const label = formatText(ui.closeNamedTab, {name: info.address});
        return `<button ${action('closeTerminal', hostId)} data-space="${esc(space)}" data-tab="${esc(tabId)}"
            data-address="${esc(info.address)}" data-created="${esc(info.createdMs || 0)}" class="icon-button tab-close"
            aria-haspopup="dialog" aria-label="${esc(label)}" title="${esc(ui.closeTab)}">${icon('close')}</button>`;
    }

    function closeDialog(review) {
        const {scope, split, preview, busy, error, source, tab} = review;
        const targets = preview?.targets || [tab.info];
        const whole = scope === 'tab' || preview?.whole;
        const title = whole ? ui.endTabTitle : split ? ui.endPaneTitle : ui.endTerminalTitle;
        const choice = (id, label) => `<button ${action('closeScope', id)} aria-pressed="${scope === id}"
            ${busy ? 'disabled' : ''}>${esc(label)}</button>`;
        const options = split ? `<div class="close-scope" role="group" aria-label="${esc(ui.closeScope)}">
            ${choice('pane', ui.currentPane)}${choice('tab', ui.entireTab)}</div>` : '';
        const rows = targets.map(item => {
            const name = review.names.get(item.address) || terminalTitle(item);
            const detail = item.program && name !== item.program ? name + ' · ' + item.program : name;
            return `<div class="close-target"><strong>${esc(detail)}</strong><small>${esc(source)}</small>
                <span class="pane-address">${esc(item.address)}</span></div>`;
        }).join('');
        const impact = [];
        if (!error) {
            if (!preview) impact.push(ui.checkingClose);
            else {
                impact.push(ui.closeImpact);
                if (preview.dependent) impact.push(ui.closeDependents);
                if (preview.last) impact.push(ui.closeLastTab);
                if (preview.mixed) impact.push(ui.closeMixed);
            }
        }
        const confirm = targets.length > 1 ? formatText(ui.endTerminals, {count: targets.length}) : ui.endTerminal;
        const buttonText = busy ? ui.endingTerminals : confirm;
        const body = `<div class="close-terminal-body">${options}${rows}
            ${impact.map(text => `<p class="close-impact">${esc(text)}</p>`).join('')}
            ${error ? `<p class="close-error" role="alert">${esc(error)}</p>` : ''}
            <div class="close-actions"><button ${action('dismiss')} class="text-button" ${busy ? 'disabled' : ''}>
            ${esc(error ? ui.done : ui.cancel)}</button>
            ${error ? '' : `<button ${action('confirmClose')} class="primary destructive"
                ${busy || !preview ? 'disabled' : ''}>${esc(buttonText)}</button>`}</div></div>`;
        return {title, body};
    }

    function openPanes(host) {
        const open = new Map();
        for (const tab of tabs.values()) {
            if (tab.host === host.id) open.set(tab.info.address, tab);
        }
        return open;
    }

    function workspaceHeader(tab) {
        const state = model.connection(tab.host);
        const place = state.workspace?.location.get(tab.info.address);
        if (!place) {
            const {address, createdMs} = tab.info;
            const title = terminalTitle(tab.info);
            const host = hostTitle(model.host(tab.host));
            const text = `<span class="row-info"><strong class="cut">${esc(title)}</strong>
                <small class="cut">${esc(address.slice(address.lastIndexOf('/') + 1))} · ${esc(host)}</small></span>`;
            if (tab.state !== 'live' || tab.checking) return `<div class="terminal-title">${text}</div>`;
            const label = [ui.manageTerminal, title, host, address].join(' · ');
            return `<button ${action('terminalDetails', tab.id)} data-created="${esc(createdMs)}" class="terminal-title"
                aria-haspopup="dialog" aria-label="${esc(label)}">${text}${icon('expand_more', 18)}</button>`;
        }
        const {group, tab: current} = place;
        const visible = workspaceTabs(group);
        const buttons = visible.map(item => {
            const selected = current === item;
            const split = selected && paneCount(item) > 1;
            const title = workspaceTabTitle(item);
            const address = tab.info.address;
            const pane = split ? `<span class="pane-address">${esc(address.slice(address.lastIndexOf('/') + 1))}</span>` : '';
            const label = split ? [ui.choosePane, title, address, workspaceTitle(group)] : [title, workspaceTitle(group)];
            return `<div class="workspace-tab-item${selected ? ' is-current' : ''}" data-tab="${esc(item.id)}">
                <button ${tabAction('workspaceTab', group, item)} class="workspace-tab-button"
                aria-pressed="${selected}" ${item.writable ? 'aria-keyshortcuts="F2 Shift+F10"' : ''}
                aria-label="${esc(label.join(' · '))}" ${split ? 'aria-haspopup="dialog"' : ''}>
                <span class="strip-label"><span class="cut">${esc(title)}</span>${pane}
                ${split ? icon('expand_more', 18) : ''}</span></button></div>`;
        });
        const label = formatText(ui.switchWorkspaceTabs, {name: workspaceTitle(group), count: visible.length});
        return `<div class="workspace-tabs" data-color="${group.color}" data-pane="${esc(tab.id)}" role="group"
                aria-label="${esc(workspaceTitle(group))}">${buttons.join('')}</div>
            <button ${action('workspaceTabs', tab.host)} data-space="${esc(group.id)}" class="icon-button"
                aria-haspopup="dialog" aria-label="${esc(label)}"><span class="tab-count">${visible.length}</span></button>`;
    }

    function workspaceTabStatus(state, tab) {
        if (state.phase !== 'online') return '';
        const counts = new Map(['working', 'blocked', 'error', 'done', 'idle'].map(phase => [phase, 0]));
        let total = 0;
        let single;
        let activeDone = false;
        for (const info of tab.sessions) {
            const phase = info.status;
            if (!counts.has(phase)) continue;
            if (phase === 'done' && !quietCompletion(state, info)) activeDone = true;
            single = info;
            counts.set(phase, counts.get(phase) + 1);
            total++;
        }
        const present = Array.from(counts).filter(([, count]) => count);
        if (total <= 1) return total ? taskStatus(state, single) : '';
        const description = present.map(([phase, count]) =>
            formatText(ui.agentStatusCount, {count, status: statusLabel(phase)})).join(', ');
        const marks = present.map(([phase, count]) => {
            if (phase === 'done' && !activeDone) return status(phase, ui.completed + ' ' + count, true);
            return status(phase, count);
        }).join('');
        return `<span class="sr-only">${esc(description)}</span><span class="tab-status-counts" aria-hidden="true">${marks}</span>`;
    }

    function workspaceTabList(group, current) {
        const state = model.connection(group.host.id);
        const visible = workspaceTabs(group);
        const reorderable = group.writable && visible.length > 1;
        const statuses = [];
        const html = visible.map((tab, index) => {
            const title = workspaceTabTitle(tab);
            const selected = tab === current;
            const pane = workspacePane(state, group, tab);
            const count = paneCount(tab);
            const split = count > 1;
            const fullAddress = pane?.address || tab.sessions[0].address;
            const address = fullAddress.slice(fullAddress.lastIndexOf('/') + 1);
            const paneName = tab.names.get(fullAddress) || pane?.name;
            const subtitle = split ? formatText(ui.paneCount, {count}) : paneName;
            const name = title + ' · ' + fullAddress;
            const statusId = 'workspace-tab-status-' + index;
            statuses.push(workspaceTabStatus(state, tab));
            const handle = reorderable
                ? `<button ${tabAction('moveTabHandle', group, tab)} class="icon-button tab-drag-handle"
                    aria-label="${esc(formatText(ui.reorderTab, {name: title}))}" aria-keyshortcuts="ArrowUp ArrowDown"></button>`
                : '';
            const edit = tab.writable ? `<button ${tabAction('renameTab', group, tab)} class="icon-button"
                aria-haspopup="dialog" aria-label="${esc(formatText(ui.renameNamedTab, {name}))}">${icon('edit', 17)}</button>` : '';
            const manage = split ? `<button ${tabAction('tabPanes', group, tab)} class="icon-button tab-panes"
                aria-haspopup="dialog" aria-label="${esc(ui.choosePane + ' · ' + name)}">${icon('expand_more', 20)}</button>`
                : closeTargetButton(group.host.id, pane, group.id, tab.id);
            const related = !split && inheritedPaneTasks(tab).length
                ? `<button ${tabAction('tabPanes', group, tab)} class="icon-button tab-related"
                    aria-haspopup="dialog" aria-label="${esc(ui.relatedAgentTasks + ' · ' + name)}"
                    title="${esc(ui.relatedAgentTasks)}">${icon('chevron_right', 18)}</button>`
                : '';
            return `<div class="workspace-tab-row${selected ? ' is-current' : ''}" data-tab="${esc(tab.id)}">${handle}
                <button ${tabAction('workspaceTab', group, tab)} class="row-main" aria-pressed="${selected}"
                    aria-describedby="${statusId}" ${pane ? '' : 'disabled'}
                    aria-label="${esc(split ? title + ' · ' + formatText(ui.tabPanes, {count, address: fullAddress}) : name)}">
                <span class="row-info"><span class="picker-title-line"><strong class="cut">${esc(title)}</strong>
                    <span class="workspace-tab-status" id="${statusId}" data-picker-status="${index}"></span></span>
                <small class="picker-context">${selected ? icon('check', 16) : ''}
                    <bdi class="cut" dir="rtl">${esc(address)}</bdi>
                    ${subtitle && (split || subtitle !== title) ? `<span class="cut">· ${esc(subtitle)}</span>` : ''}</small></span></button>${edit}${related}${manage}</div>`;
        }).join('');
        return {html, statuses};
    }

    function workspaceGroup(group, page, index, homeWorkspace = false) {
        const id = group.host.id;
        const expanded = page.expanded.has(group.key);
        const name = workspaceTitle(group);
        const title = page.id || homeWorkspace ? name : name + ' · ' + hostTitle(group.host);
        const count = group.sessions.length;
        const groupAction = (act, symbol, label) => `<button ${action(act, id)} data-space="${esc(group.id)}"
            class="icon-button" aria-label="${esc(label)}">${icon(symbol, 20)}</button>`;
        const controls = group.writable ? groupAction('create', 'add', ui.createInWorkspace) +
            groupAction('renameWorkspace', 'edit', ui.renameWorkspace) : '';
        const body = [];
        for (const tab of workspaceTabs(group)) {
            if (tab.sessions.length > 1) {
                body.push(`<h3 class="workspace-tab" data-tab="${esc(tab.id)}"><span class="cut">${esc(workspaceTabTitle(tab))}</span></h3>`);
            }
            for (const info of tab.sessions) body.push(terminalRow(group.host, info, {tab, homeWorkspace}));
        }
        return `<section class="workspace-group" data-color="${group.color}" data-id="${esc(id)}" data-space="${esc(group.id)}">
            <div class="workspace-heading">
                <button ${action('selectWorkspace', id)} data-space="${esc(group.id)}" class="workspace-toggle"
                    aria-expanded="${expanded}" aria-controls="group-${index}">${icon('expand_more', 21)}
                    <span class="workspace-dot" aria-hidden="true"></span><span class="cut">${esc(title)}</span>
                    <span class="workspace-count" aria-label="${esc(formatText(ui.sessionCount, {count}))}">${count}</span>
                </button>${controls}
            </div>
            <div class="workspace-body" id="group-${index}" ${expanded ? '' : 'hidden'}>
                ${body.join('') || `<p class="info-line">${esc(ui.noLivePanes)}</p>`}
            </div></section>`;
    }

    function workspaceList(page) {
        const groups = workspaceGroups(model, page.id);
        const selected = groups.find(group => group.key === page.filter);
        const visible = selected ? [selected] : groups;
        if (!page.expanded && groups.length) {
            const first = visible.find(group => group.sessions.some(item => item.status === 'blocked')) ||
                visible.find(group => group.sessions.length) || visible[0];
            page.expanded = new Set([first.key]);
        }
        const hosts = model.hosts.filter(host => (!page.id || page.id === host.id) &&
            model.connection(host.id).phase === 'online');
        const writable = hosts.filter(host => model.connection(host.id).writable);
        const target = selected?.writable ? selected.host.id : (writable.length === 1 ? writable[0].id : '');
        const canAdd = !page.id && writable.length > 0;
        const heading = selected ? ui.switchWorkspace : ui.allWorkspaces;
        const picker = `<button ${action('workspaces', page.id)} class="workspace-picker${selected ? ' is-filtered' : ''}"
            aria-haspopup="dialog">
            <span class="cut">${esc(heading)}</span>${icon('expand_more', 22)}</button>`;
        const items = allTerminals().filter(({host, info}) => {
            if (page.id && host.id !== page.id) return false;
            return !selected || selected.sessions.includes(info);
        });
        const pinned = items.filter(({info}) => info.pinned);
        const other = items.filter(({host, info}) => !info.pinned &&
            !model.connection(host.id).workspace?.location.has(info.address));
        const rows = list => list.map(({host, info}) =>
            terminalRow(host, info, {context: page.id ? '' : hostTitle(host)})).join('');
        let html = '';
        if (groups.length) {
            const add = canAdd ? iconButton('newWorkspace', 'add', ui.newWorkspace, target) : '';
            html += `<div class="workspace-bar">${picker}${add}</div>`;
        } else if (canAdd) {
            html += button('newWorkspace', ui.newWorkspace, target, 'text-button', 'add');
        }
        if (hosts.some(host => model.connection(host.id).layoutError)) {
            html += `<p class="info-line">${esc(ui.layoutUnavailable)}</p>`;
        }
        if (pinned.length) html += `<div class="pinned-list">${section(ui.pinned)}${rows(pinned)}</div>`;
        const homeWorkspace = page.kind === 'workspacePage';
        if (homeWorkspace) {
            const projectsByHost = new Map();
            visible.forEach((group, index) => {
                if (!projectsByHost.has(group.host.id)) projectsByHost.set(group.host.id, []);
                projectsByHost.get(group.host.id).push(workspaceGroup(group, page, index, true));
            });
            const projectHosts = hosts.filter(host => projectsByHost.has(host.id));
            html += projectHosts.map(host => {
                const name = hostTitle(host);
                const duplicate = projectHosts.some(other => other.id !== host.id && hostTitle(other) === name);
                const label = duplicate ? profileAddress(host) : name;
                return `<section class="workspace-host-group">
                    <h2 class="workspace-host-title">${icon('computer', 17)}<span class="cut">${esc(label)}</span></h2>
                    <div class="workspace-projects">${projectsByHost.get(host.id).join('')}</div>
                </section>`;
            }).join('');
        } else {
            html += visible.map((group, index) => workspaceGroup(group, page, index)).join('');
        }
        if (other.length) {
            const ungrouped = section(groups.length ? ui.otherSessions : ui.herdrSessions) + rows(other);
            html += homeWorkspace ? `<div class="workspace-other">${ungrouped}</div>` : ungrouped;
        }
        return homeWorkspace ? `<section class="workspace-home">${html}</section>` : html;
    }

    function workspacePicker(page) {
        const choice = (id, space, title, subtitle, active) => `<button ${action('filterWorkspace', id)}
            data-space="${esc(space)}" class="setting" aria-pressed="${active}">
            <span class="row-info"><strong class="cut">${esc(title)}</strong>
            ${subtitle ? `<small>${esc(subtitle)}</small>` : ''}</span>${active ? icon('check') : ''}</button>`;
        const groups = workspaceGroups(model, page.id);
        const all = choice('', '', ui.allWorkspaces, '', !groups.some(group => group.key === page.filter));
        const items = groups.map(group => choice(group.host.id, group.id, workspaceTitle(group),
            hostTitle(group.host), group.key === page.filter));
        return `<div class="workspace-picker-list">${all}${items.join('')}</div>`;
    }

    function workspaceForm(group) {
        return `<form id="workspace-form" class="form stack" autocomplete="off">
            ${field(ui.workspaceName, 'workspaceName', group?.name || '', group ? workspaceTitle(group) : '', 'maxlength="96"')}
            ${group ? '' : `<p>${esc(ui.workspaceFirstTerminal)}</p>`}
            <div class="form-actions">${button('dismiss', ui.cancel)}
            <button type="submit" class="primary">${esc(group ? ui.saveName : ui.createWorkspace)}</button></div></form>`;
    }

    function renameTabForm(tab) {
        return `<form id="rename-tab-form" class="form stack" autocomplete="off">
            ${field(ui.tabName, 'tabName', tab.name, workspaceTabTitle(tab, true), 'enterkeyhint="done" aria-describedby="tab-name-hint"')}
            <p id="tab-name-hint">${esc(ui.autoTabName)}</p>
            <div class="form-actions">${button('dismiss', ui.cancel)}
            <button type="submit" class="primary">${esc(ui.saveName)}</button></div></form>`;
    }

    function workspaceHosts() {
        return model.hosts.filter(host => model.connection(host.id).writable)
            .map(host => setting('newWorkspace', 'computer', hostTitle(host), profileAddress(host), host.id)).join('');
    }

    function terminalDetails(tab) {
        const {info} = tab;
        const detail = info.address + ' · ' + profileAddress(model.host(tab.host));
        return row('dismiss', tab.id, '', terminalTitle(info), detail, icon('check'), closeButton(tab), info.address);
    }

    function panes(group, tab, current) {
        const host = group.host.id;
        const state = model.connection(host);
        const open = openPanes(group.host);
        let index = 0;
        const statuses = [];
        const slot = html => `<span class="pane-status-slot" data-picker-status="${statuses.push(html) - 1}"></span>`;
        const panes = paneRows(tab).map(info => {
            if (!info) return `<p class="pane-placeholder">${icon('desktop_windows', 18)}
                <span>${esc(ui.desktopPaneUnavailable)}</span></p>`;
            const {address} = info;
            const createdMs = paneCreatedMs(info);
            const selected = current.address === address && current.createdMs === createdMs;
            const title = tab.names.get(address) || terminalTitle(info);
            const number = formatText(ui.paneNumber, {number: ++index});
            const local = open.get(address);
            const phase = state.phase !== 'online' ? state.phase :
                local?.state === 'attaching' ? 'connecting' :
                local?.state === 'ended' ? 'offline' : info.status;
            return `<div class="row pane-row${selected ? ' is-current' : ''}">
                <button ${tabAction('terminal', group, tab)} data-address="${esc(address)}" data-created="${createdMs}"
                    class="row-main" ${selected ? 'aria-current="true"' : ''}>
                    <span class="pane-index" data-color="${group.color}" aria-hidden="true">${selected ? icon('check', 20) : index}</span>
                    <span class="row-info"><span class="picker-title-line"><strong>${esc(title)}</strong>
                    ${slot(taskStatus(state, info, phase) || status('online', local?.state === 'live' ? ui.connected : ui.paneAvailable))}</span>
                    <small class="picker-context"><span class="sr-only">${esc(number)}</span>
                        <bdi class="cut" dir="rtl">${esc(address)}</bdi>
                        ${info.cwd ? `<span class="cut">· ${esc(info.cwd)}</span>` : ''}</small></span>
                </button>${closeTargetButton(host, info, group.id, tab.id)}
            </div>`;
        }).join('');
        const related = inheritedPaneTasks(tab).map(info => {
            const title = terminalTitle(info);
            const phase = state.phase === 'online' ? info.status : state.phase;
            return `<li class="pane-related-task picker-title-line"><strong class="cut">${esc(title)}</strong>
                ${title === info.address ? '' : `<span class="sr-only">${esc(info.address)}</span>`}
                ${slot(taskStatus(state, info, phase))}</li>`;
        }).join('');
        const html = panes + (related ? `<section class="pane-related" aria-labelledby="pane-related-heading">
            <h3 id="pane-related-heading">${esc(ui.relatedAgentTasks)}</h3><ul role="list">${related}</ul></section>` : '');
        return {html, statuses};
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

    function hostSource(host) {
        const label = hostTitle(host);
        const sameName = model.hosts.some(item => item.id !== host.id && hostTitle(item) === label);
        return {label: sameName ? profileAddress(host) : label, sameName};
    }

    function agentAge(stamp) {
        const minutes = Math.floor((Date.now() - stamp) / 60000);
        if (minutes < 0) return '';
        if (minutes < 60) return formatText(ui.agentMinutes, {count: minutes || '<1'});
        if (minutes < 1440) return formatText(ui.agentHours, {count: Math.floor(minutes / 60)});
        return formatText(ui.agentDays, {count: Math.floor(minutes / 1440)});
    }

    function attentionPage(items, page, headingOnly = false) {
        const later = page.noticeTab === 'later';
        const groups = new Map((later ? ['later'] : ['blocked', 'done', 'working', 'idle'])
            .map(key => [key, {cards: [], count: 0}]));
        let unreadTotal = 0;
        let laterTotal = 0;
        for (const item of items) {
            const cards = new Map();
            for (const session of item.sessions) {
                if (session.bucket === 'later') laterTotal++;
                if (session.bucket === 'unread') unreadTotal++;
                if (later !== (session.bucket === 'later')) continue;
                const state = session.info.status;
                const key = later ? 'later' : state === 'error' ? 'blocked' : state;
                const group = groups.get(key);
                if (!cards.has(key)) {
                    const card = {...item, groupKey: key, sessions: []};
                    cards.set(key, card);
                    group.cards.push(card);
                }
                cards.get(key).sessions.push(session);
                group.count++;
            }
        }
        const destination = later ? 'unread' : 'later';
        const label = later ? formatText(ui.unreadCountLabel, {count: unreadTotal})
            : formatText(ui.laterCountLabel, {count: laterTotal});
        const bookmark = '<span class="notice-bookmark" aria-hidden="true"></span>';
        const laterLabel = laterTotal && unreadTotal
            ? `<span class="notice-later-label">${esc(ui.laterTab)}</span> ${laterTotal}`
            : esc(ui.laterTab) + (laterTotal ? ' ' + laterTotal : '');
        const shortcut = `<button ${action('noticeTab', destination)} class="notice-filter-trigger"
            aria-label="${esc(label)}" title="${esc(label)}">
            ${later ? icon('arrow_back', 18) : bookmark}
            ${later ? esc(ui.unreadTab) : laterLabel}</button>`;
        const markAll = !later && unreadTotal
            ? `<button ${action('markAllRead')} class="text-button notice-mark-all">${esc(ui.markAllRead)}</button>` : '';

        const renderGroup = (item) => {
            const {host, place, sessions} = item;
            const single = sessions.length === 1;
            const title = place ? workspaceTabTitle(place.tab) : terminalTitle(sessions[0].info);
            const {label: source, sameName} = hostSource(host);
            const multiHost = model.hosts.length > 1;
            const workspaceName = place && workspaceTitle(place.group);
            const context = [multiHost || sameName ? source : '', workspaceName].filter(Boolean).join(' · ');
            const rows = sessions.map(({info, bucket}) => {
                const browse = bucket === 'browse';
                const name = place?.tab.names.get(info.address) || terminalTitle(info);
                const statusText = statusLabel(info.status, info);
                const message = info.message?.trim();
                const summary = message && ![name, info.program, statusText, title].includes(message) ? message : '';
                const muted = model.noticeAlerts?.[info.status] === false;
                const showState = muted || blockedKind(info) || (info.status === 'working' && statusText !== ui.working);
                const stateText = showState ? `<span class="notice-state">${esc(statusText)}</span>` : '';
                const detail = stateText || summary
                    ? `<small class="notice-detail">${stateText}${stateText && summary ? ' · ' : ''}${esc(summary)}</small>` : '';
                const origin = [single && multiHost && source, single && workspaceName,
                    !place && info.program, info.address].filter(value => value && value !== name);
                const sourceTag = origin.length
                    ? `<span class="notice-source${single && sameName ? ' has-account' : ' cut'}">${esc(origin.join(' · '))}</span>` : '';
                const stamp = info.statusMs;
                const age = Number.isSafeInteger(stamp) && stamp >= 1e12 &&
                    stamp >= (info.createdMs || 0) && stamp <= Date.now()
                    ? `<span class="agent-age" data-stamp="${stamp}">${esc(agentAge(stamp))}</span>` : '';
                const accessible = [...new Set([name, statusText, message, info.program, place && title,
                    workspaceName, hostTitle(host), source, info.address].filter(Boolean))].join(' · ');
                const actionName = [name, multiHost ? source : '', info.address].filter(Boolean).join(' · ');
                const actions = [];
                if (bucket === 'unread') {
                    actions.push(`<button ${action('markNoticeLater', host.id)} data-address="${esc(info.address)}"
                        class="icon-button notice-later" aria-label="${esc(formatText(ui.laterNamed, {name: actionName}))}"
                        title="${esc(ui.laterTab)}"><span class="notice-bookmark" aria-hidden="true"></span></button>`);
                } else if (bucket === 'later') {
                    actions.push(`<button ${action('markNoticeUnread', host.id)} data-address="${esc(info.address)}"
                        class="icon-button notice-restore" aria-label="${esc(formatText(ui.restoreUnreadNamed, {name: actionName}))}"
                        title="${esc(ui.moveToUnread)}"><span class="notice-undo" aria-hidden="true"></span></button>`);
                }
                if (!browse) actions.push(`<button ${action('markNoticeRead', host.id)} data-address="${esc(info.address)}"
                    class="icon-button notice-read" aria-label="${esc(formatText(ui.markReadNamed, {name: actionName}))}"
                    title="${esc(ui.markRead)}">${icon('check', 20)}</button>`);
                const symbol = {blocked: '!', error: '×'}[info.status] || '';
                const marker = muted ? '' :
                    `<span class="status ${info.status}" aria-hidden="true" title="${esc(statusText)}">${symbol}</span>`;
                return `<div class="row session-row"><button ${action('terminal', host.id)} class="row-main"
                    data-space="${esc(place?.group.id)}" data-tab="${esc(place?.tab.id)}" data-address="${esc(info.address)}"
                    data-notice="${esc(noticeToken(info))}" data-created="${paneCreatedMs(info)}" aria-label="${esc(accessible)}">
                    ${marker}<span class="row-info"><span class="agent-title"><strong class="cut">${esc(name)}</strong>${age}</span>
                    ${detail}${sourceTag}</span>
                    </button>${actions.join('')}</div>`;
            }).join('');
            const heading = single ? '' : `<h3 class="attention-heading"><span class="workspace-dot" aria-hidden="true"></span>
                <span class="cut">${esc(title)}</span>${context ? `<small class="${sameName ? 'has-account' : 'cut'}">${esc(context)}</small>` : ''}</h3>`;
            return `<section class="attention-tab${single ? ' is-single' : ''}" data-group="${item.groupKey}" data-color="${place?.group.color || 'slate'}">${heading}${rows}</section>`;
        };

        const labels = {blocked: ui.needsYou, done: ui.completed, working: ui.working, idle: ui.idle, later: ui.laterTab};
        const sections = [];
        for (const [key, group] of groups) {
            if (!group.count) continue;
            const controls = sections.length ? '' : shortcut + markAll;
            sections.push(`<div class="section-title" data-group="${key}"><h2>${esc(labels[key])}&nbsp;<span class="agent-count">${group.count}</span></h2>${controls}</div>`);
            if (headingOnly) return sections[0];
            for (const card of group.cards) sections.push(renderGroup(card));
        }
        if (!sections.length) {
            sections.push(section(later ? ui.laterTab : ui.attention, shortcut));
            sections.push(empty('check', later ? ui.noLaterNotices : ui.nothingPending, later ? '' : ui.attentionHint));
        }
        return `<div class="attention-page"><div class="notice-results">${sections.join('')}</div></div>`;
    }

    function homeNavButton(page, name, label, unreadCount) {
        const alerts = name === 'attention';
        const count = alerts && unreadCount;
        const badge = count ? `<span class="attention-count" aria-hidden="true">${count > 99 ? '99+' : count}</span>` : '';
        const accessible = count ? formatText(ui.attentionCount, {count}) : label;
        return `<button ${action(name)} ${page.kind === name ? 'aria-current="page"' : ''} aria-label="${esc(accessible)}">
            <span class="cut">${esc(label)}</span>${badge}
            ${page.kind === name ? '<span class="home-line" aria-hidden="true"></span>' : ''}</button>`;
    }

    function safeReasonText(reason, fallback) {
        return reason && Object.prototype.hasOwnProperty.call(ui, reason) && typeof ui[reason] === 'string'
            ? ui[reason] : fallback;
    }

    function workspaceAutoReconnect() {
        const items = model.hosts.map(host => ({host, state: model.connection(host.id)}))
            .filter(({state}) => Boolean(state.autoState));
        if (!items.length) return '';
        const multi = items.length > 1;
        const cards = items.map(({host, state}) => {
            const name = hostTitle(host);
            const endpoint = profileAddress(host);
            const detailLine = endpoint !== name ? endpoint : '';
            const failed = state.autoState === 'failed';
            const verify = failed && ['autoHostKeyRequired', 'authInterrupted'].includes(state.reason);
            const waiting = state.autoState === 'waiting' || state.autoState === 'backoff';
            const canPause = state.resumeEligible || state.canPauseStartup;
            const lead = failed ? icon(state.reason === 'autoHostKeyRequired' ? 'verified_user' : 'error', 17) :
                waiting ? icon(state.autoState === 'waiting' ? 'wifi_off' : 'refresh', 17) :
                    `<span class="spin">${icon('sync', 17)}</span>`;
            const headline = failed ? ui.autoReconnectFailed :
                safeReasonText(state.reason, ui.connectingSsh);
            const messageKey = state.reason === 'authInterrupted' ? 'autoAuthInterrupted' : state.reason;
            const message = failed ? safeReasonText(messageKey, ui.connectionFailed) : '';
            const actions = [];
            if (failed) {
                if (state.reason === 'hostKeyChanged') {
                    actions.push(button('hostMenu', ui.hostOptions, host.id, 'primary', 'verified_user'));
                    actions.push(canPause
                        ? button('disconnect', ui.cancelAutoReconnect, host.id)
                        : button('workspaceConnect', ui.reconnect, host.id));
                } else {
                    actions.push(button('workspaceConnect', ui.reconnect, host.id, 'primary', 'refresh'));
                    if (canPause) {
                        actions.push(button('disconnect', ui.cancelAutoReconnect, host.id));
                    } else if (['authFailed', 'invalidPrivateKey', 'loginSettingsUnavailable',
                        'coreNotFound', 'coreUnavailable', 'sshUnreachable', 'unknownHost', 'sshIncompatible'].includes(state.reason)) {
                        actions.push(button('hostMenu', ui.hostOptions, host.id));
                    }
                }
            } else {
                if (state.canRetry) actions.push(button('retryNow', ui.retryNow, host.id, 'primary'));
                actions.push(button('disconnect', ui.cancel, host.id));
            }
            const role = failed ? 'alert' : 'status';
            const stateClass = verify ? `is-${state.autoState} is-verify` : `is-${state.autoState}`;
            const labelText = multi && failed ? '' : `<p class="workspace-reconnect-label">${esc(headline)}</p>`;
            return `<article class="workspace-reconnect-card ${esc(stateClass)}" data-id="${esc(host.id)}" data-state="${esc(state.autoState)}" role="${role}"${multi && failed ? ` aria-label="${esc(name + ' · ' + headline)}"` : ''}>
                <div class="workspace-reconnect-head">${lead}
                    <div class="workspace-reconnect-title">
                        <strong class="cut">${esc(name)}</strong>
                        ${detailLine ? `<small>${esc(detailLine)}</small>` : ''}
                    </div>
                </div>
                ${labelText}
                ${message ? `<p class="workspace-reconnect-detail">${esc(message)}</p>` : ''}
                <div class="workspace-reconnect-actions">${actions.join('')}</div>
            </article>`;
        }).join('');
        return `<section class="workspace-reconnect-list${multi ? ' is-multi' : ''}" aria-label="${esc(ui.autoReconnectStatus)}">${cards}</section>`;
    }

    function workspaceSavedHosts(hosts) {
        const rows = hosts.map(host => {
            const state = model.connection(host.id);
            const name = hostTitle(host);
            const endpoint = profileAddress(host);
            const detailLine = endpoint !== name ? endpoint : '';
            let statusText, act, lead;
            if (state.phase === 'connecting') {
                statusText = safeReasonText(state.reason, ui.connectingSsh);
                act = button('disconnect', ui.cancel, host.id, 'text-button');
                lead = `<span class="spin">${icon('sync', 17)}</span>`;
            } else if (state.phase === 'online') {
                statusText = state.loading ? ui.loadingSessions : ui.noSessions;
                act = state.writable && !state.loading
                    ? button('newWorkspace', ui.newWorkspace, host.id, 'text-button', 'add') : '';
                lead = icon('computer', 17);
            } else {
                statusText = host.startupPaused ? ui.autoReconnectPaused : ui.offline;
                act = button('workspaceConnect', ui.reconnect, host.id, 'text-button');
                lead = icon('wifi_off', 17);
            }
            const meta = [detailLine, statusText].filter(Boolean).join(' · ');
            return `<div class="workspace-saved-row is-${esc(state.phase)}" data-id="${esc(host.id)}">
                <button ${action('host', host.id)} class="workspace-saved-main" aria-label="${esc(name + ' · ' + meta)}">
                    ${lead}
                    <span class="workspace-saved-info">
                        <strong class="cut">${esc(name)}</strong>
                        <small>${esc(meta)}</small>
                    </span>
                </button>
                ${act}
            </div>`;
        });
        if (!rows.length) return '';
        return `<section class="workspace-saved-list" aria-label="${esc(ui.myHosts)}">${rows.join('')}</section>`;
    }

    function homePage(page) {
        const items = attentionTabs(model);
        const unreadCount = items.filter(item => item.alerting).length;
        const nav = (name, label) => homeNavButton(page, name, label, unreadCount);
        const online = model.hosts.filter(host => model.connection(host.id).phase === 'online');
        let body;
        if (!model.hosts.length) {
            body = firstHost();
        } else if (page.kind === 'attention') {
            if (!online.length) {
                body = empty('wifi_off', ui.noConnectedHosts, ui.chooseHostHint,
                    button('myHosts', ui.myHosts, '', 'primary', 'computer'));
            } else if (online.every(host => model.connection(host.id).loading)) {
                body = `<p class="info-line">${esc(ui.loadingSessions)}</p>`;
            } else {
                body = attentionPage(items, page);
            }
        } else {
            const saved = [];
            let showList = false;
            for (const host of model.hosts) {
                const state = model.connection(host.id);
                if (state.autoState) continue;
                if (state.phase === 'online' && !state.loading) {
                    if (state.layoutError) showList = true;
                    if (state.terminals.length || state.workspace?.groups.size) {
                        showList = true;
                        continue;
                    }
                }
                saved.push(host);
            }
            body = workspaceAutoReconnect() + (showList ? workspaceList(page) : '') + workspaceSavedHosts(saved);
        }
        return `<div class="home-page"><nav class="home-actions" aria-label="${esc(ui.home)}">
            ${nav('attention', ui.attention)}${nav('workspacePage', ui.workspaces)}
            </nav><div class="home-window"><div class="home-body">${body}</div></div></div>`;
    }

    function firstHost() {
        return empty('computer', ui.firstHost, ui.firstHostHint, button('addHost', ui.addHost, '', 'primary', 'add'));
    }

    function hostsPage() {
        if (!model.hosts.length) return firstHost();
        const online = model.hosts.filter(host => model.connection(host.id).phase === 'online');
        const summary = formatText(ui.connectedHosts, {online: online.length, total: model.hosts.length});
        const add = button('addHost', ui.addHost, '', 'text-button', 'add');
        return `<section class="home-hosts">${section(summary, add)}${model.hosts.map(hostRow).join('')}</section>`;
    }

    function connectionActions(state, id, compact = false) {
        const cancel = button('disconnect', compact ? ui.cancel : ui.cancelConnection, id);
        const retry = state.canRetry ? button('retryNow', ui.retryNow, id) : '';
        // Keep Cancel anchored at the top of the host stack or the right of the terminal strip.
        return compact ? retry + cancel : cancel + retry;
    }

    function hostPage(page) {
        const id = page.id;
        const host = model.host(id);
        const state = model.connection(id);
        const extra = state.version ? 'Herdr Core ' + state.version :
            {password: ui.password, key: ui.sshPrivateKey, interactive: ui.interactive}[host.mode];
        const addressLine = host.name
            ? profileAddress(host)
            : [host.user, host.port && host.port !== 22 ? ':' + host.port : ''].filter(Boolean).join(' · ');
        const heading = `<div class="host-meta"><div class="meta">${status(state.phase)}
            <small class="cut">${esc(extra)}</small></div>
            ${addressLine ? `<p class="host-endpoint cut">${esc(addressLine)}</p>` : ''}</div>`;
        if (state.phase === 'connecting') {
            return heading + `<div class="empty"><div class="circle blue"><span class="spin">${icon('sync', 31)}</span></div>
                <h2>${esc(ui[state.reason] || ui.connectingSsh)}</h2>
                ${state.notice ? `<p class="wrap">${esc(state.notice)}</p>` : ''}
                ${connectionActions(state, id)}</div>`;
        }
        if (state.phase === 'offline') {
            return heading + empty('wifi_off', state.reason ? ui.connectionIncomplete : ui.disconnected,
                ui[state.reason] || ui.reconnectHint,
                button('connect', ui.reconnect, id, 'primary', 'refresh') + button('edit', ui.editHost, id));
        }
        const emptyList = !state.loading && !state.terminals.length && !state.workspace?.groups.size;
        const tools = iconButton('refresh', 'refresh', ui.refreshSessions, id) +
            (emptyList ? '' : button('create', ui.newTerminal, id, 'text-button', 'add'));
        const title = `<div class="connected-host host-online-bar">
            ${addressLine ? `<p class="host-endpoint cut">${esc(addressLine)}</p>` : ''}
            <div class="connected-host-actions"><small>${esc(extra)}</small>${tools}</div></div>`;
        if (state.loading) return title + `<p class="info-line">${esc(ui.loadingSessions)}</p>`;
        const rows = workspaceList(page);
        return title + rows +
            (emptyList ? empty('terminal', ui.noSessions, ui.noSessionsHint, button('create', ui.newTerminal, id, 'primary', 'add')) : '');
    }

    function searchResults(query) {
        const key = query.trim().toLowerCase();
        const {draft, explicit, exact} = searchDestination(query, model.hosts);
        const matches = (...fields) => fields.some(field => field && field.toLowerCase().includes(key));
        const hosts = explicit ? exact : model.hosts.filter(h => !key || matches(hostTitle(h), h.address, h.user, profileAddress(h)));
        const items = explicit ? [] : allTerminals().filter(({host, info}) => !key ||
            matches(hostTitle(host), terminalTitle(info), info.address, info.message, info.cwd, info.program, info.where));
        let results = '';
        if (items.length) results += section(ui.sessions) +
            items.map(({host, info}) => terminalRow(host, info, {context: hostTitle(host)})).join('');
        if (hosts.length) results += section(ui.hosts) + hosts.map(hostRow).join('');
        if (draft && !exact.length) {
            results += row('useQuery', '', circle('add', 'blue'), profileAddress(draft), ui.addSshHost);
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

    function newTerminal(folder = '') {
        return `<form id="create-form" class="form stack" autocomplete="off">
            ${field(ui.nameOptional, 'name', '', ui.terminalNameHint, 'maxlength="32"')}
            ${field(ui.directoryOptional, 'cwd', folder, ui.directoryHint, 'maxlength="1024"')}
            ${field(ui.commandOptional, 'line', '', ui.commandHint, 'maxlength="4096"')}
            <div class="form-actions">${button('dismiss', ui.cancel)}<button type="submit" class="primary">${esc(ui.startTerminal)}</button></div>
            </form>`;
    }

    function compose() {
        return `<div class="form stack"><label class="field">${esc(ui.composeLabel)}
            <textarea id="compose" rows="5" maxlength="65536" placeholder="${esc(ui.composeHint)}"
                spellcheck="false" autocorrect="off" autocapitalize="off"></textarea></label>
            <div>${button('readClipboard', ui.fromClipboard, '', 'text-button', 'content_paste')}</div>
            <div class="form-actions">${button('paste', ui.pasteOnly)}${button('submitText', ui.pasteEnter, '', 'primary')}</div></div>`;
    }

    function localTabSource(host) {
        const source = hostSource(host);
        const differentPort = source.sameName && model.hosts.some(other =>
            hostTitle(other) === hostTitle(host) && other.user === host.user &&
            other.address === host.address && other.port !== host.port);
        return differentPort ? `:${host.port} · ${profileAddress(host, false)}` : source.label;
    }

    function tabPage() {
        const items = [setting('switch', 'home', ui.home)];
        for (const tab of tabs.values()) {
            const host = model.host(tab.host);
            const place = model.connection(tab.host).workspace?.location.get(tab.info.address);
            const title = place?.tab.names.get(tab.info.address) || terminalTitle(tab.info);
            const subtitle = [tab.info.address, localTabSource(host), place && workspaceTitle(place.group),
                place && workspaceTabTitle(place.tab)].filter(Boolean).join(' · ');
            const active = tab.id === model.selectedTab ? icon('check', 20) : '';
            const label = formatText(ui.removeNamedTab, {name: subtitle});
            const close = `<button ${action('removeLocal', tab.id)} class="text-button remove-local"
                aria-label="${esc(label)}">${esc(ui.removeLocal)}</button>`;
            items.push(row('switch', tab.id, circle('terminal', 'blue'), title, subtitle, active, close));
        }
        return `<div class="open-tabs">${items.join('')}</div>`;
    }

    function fontControls(label) {
        const {font, fontRange} = model;
        return `<div class="font-controls" role="group" aria-label="${esc(label)}">
            <span class="font-label">${esc(label)}</span>
            ${iconButton('smaller', 'remove', ui.decreaseFont, '', font <= fontRange.min)}
            <output class="font-value">${font} px</output>
            ${iconButton('larger', 'add', ui.increaseFont, '', font >= fontRange.max)}
            ${button('resetFont', ui.resetFont)}</div>`;
    }

    function settingsPage() {
        const alerts = Object.entries(model.noticeAlerts).map(([state, enabled]) =>
            `<button ${action('noticeAlert', state)} class="setting" role="switch" aria-checked="${enabled}">
                <span class="row-info"><strong>${esc(statusLabel(state))}</strong></span>
                <span class="toggle" aria-hidden="true"></span>
            </button>`).join('');
        const positions = [['bottom', ui.navBottom], ['top', ui.navTop]];
        const themes = [['auto', ui.system], ['light', ui.light], ['dark', ui.dark]];
        const languages = [['system', ui.system], ['en', ui.english], ['zh-CN', ui.simplifiedChinese]];
        const hint = model.backgroundIssue ? ui[model.backgroundIssue] : ui.backgroundHint;
        return `<h3 class="subheading">${esc(ui.language)}</h3>
            <div class="inset">${choices('language', languages, locale.preference)}</div>
            ${divider}<h3 class="subheading">${esc(ui.appearance)}</h3>
            <div class="inset">${choices('theme', themes, model.theme)}</div>
            <h3 class="subheading" id="home-nav-label">${esc(ui.homeNavPosition)}</h3>
            <div class="inset" role="group" aria-labelledby="home-nav-label">
                ${choices('homeNavPosition', positions, model.homeNavPosition)}
            </div>
            ${fontControls(ui.fontSize)}
            <div class="inset"><pre class="terminal-sample" style="--terminal-font:${model.font}px">$ hc ls\n<span>Herdr Pocket</span></pre></div>
            ${divider}<h3 class="subheading" id="notice-alerts-label">${esc(ui.noticeAlerts)}</h3>
            <div class="notice-alerts" role="group" aria-labelledby="notice-alerts-label" aria-describedby="notice-alerts-hint">
                ${alerts}
                <p class="info-line" id="notice-alerts-hint">${esc(ui.noticeAlertsHint)}</p>
            </div>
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
            <h3>${esc(ui.attention)}</h3><p>${esc(ui.helpAgents)}</p>
            <h3>${esc(ui.helpTabsTitle)}</h3><p>${esc(ui.helpTabs)}</p><p>${esc(ui.helpManageTerminal)}</p>
            <h3>${esc(ui.helpStorageTitle)}</h3><p>${esc(ui.helpStorage)}</p>
            </div>`;
    }

    function pageBody(page) {
        switch (page.kind) {
            case 'workspacePage':
            case 'attention': return homePage(page);
            case 'myHosts': return hostsPage();
            case 'host': return hostPage(page);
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
        const preferences = setting('settings', 'settings', ui.settings) + setting('help', 'help', ui.help);
        const tools = setting('keys', 'vpn_key', ui.keys) + preferences;
        if (page.kind === 'host') {
            const openTabs = tabs.size ? setting('tabs', 'tab', ui.tabs) : '';
            return openTabs + hostMenu(model.host(page.id), true) + divider + tools;
        }
        const hosts = setting('myHosts', 'computer', ui.myHosts);
        if (page.kind === 'tabs') {
            const bulk = tabs.size > 1 ? setting('closeAll', 'close', ui.closeAllTabs) + divider : '';
            return bulk + hosts + divider + tools;
        }
        const online = model.hosts.some(host => model.connection(host.id).phase === 'online');
        return hosts + (online ? setting('refreshAll', 'refresh', ui.refreshSessions) : '') + divider + tools;
    }

    function hostMenu(host, detail = false) {
        const id = host.id;
        const {phase, writable} = model.connection(id);
        let items = '';
        if (detail && phase === 'online' && writable) {
            items += setting('newWorkspace', 'add_circle', ui.newWorkspace, '', id);
        }
        if (!detail && phase === 'offline') items += setting('connect', 'bolt', ui.connect, '', id);
        if (!detail || phase !== 'offline') items += setting('edit', 'edit', ui.editHost, '', id);
        if (host.fingerprint) items += setting('pin', 'verified_user', ui.fingerprint, '', id);
        if (phase === 'online') items += setting('disconnect', 'logout', ui.disconnect, '', id);
        if (!detail && phase === 'connecting') items += setting('disconnect', 'logout', ui.cancelConnection, '', id);
        return items + (items ? divider : '') + setting('remove', 'delete', ui.deleteHost, '', id);
    }

    return {header, pageBody, agentAge, attentionPage, homeNavButton, searchResults, keyInput, newKey, newTerminal, compose, keyInfo, menu,
        hostMenu, button, iconButton, callout, allTerminals, loadError, workspacePicker, workspaceForm, workspaceHosts,
        workspaceTabList, renameTabForm, panes, terminalDetails, closeDialog, connectionActions, icon};
}
