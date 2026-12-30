'use strict';

// The tree orders the desktop panes. Keep flat entries that the tree cannot
// describe, such as terminals inside an unsupported desktop container.
function desktopPaneRows(tree, panes) {
    const remaining = new Map(panes.map(pane => [pane.address, pane]));
    const rows = [];
    function visit(node) {
        switch (node?.type) {
            case 'row':
            case 'column':
            case 'stack':
                for (const child of node.children) visit(child);
                break;
            case 'terminal':
                if (remaining.has(node.address)) {
                    rows.push(remaining.get(node.address));
                    remaining.delete(node.address);
                }
                break;
            case 'placeholder':
                rows.push(null);
                break;
        }
    }
    visit(tree);
    return rows.concat(Array.from(remaining.values()));
}

function paneRows(tab) {
    return tab.desktopPanes ?? tab.sessions.filter(info => !tab.inherited.has(info.address));
}

function inheritedPaneTasks(tab) {
    return tab.sessions.filter(info => tab.inherited.has(info.address) && info.status);
}

function paneCount(tab) {
    return paneRows(tab).filter(Boolean).length;
}

// One index per SSH connection. A desktop pane takes precedence over stale labels.
function workspaceIndex(host, state) {
    const groups = new Map();
    const location = new Map();
    const live = new Map(state.terminals.map(info => [info.address, info]));
    const colors = ['blue', 'teal', 'violet', 'amber', 'rose', 'slate'];

    function groupFor(id, layout) {
        if (!groups.has(id)) {
            const key = JSON.stringify([host.id, id]);
            groups.set(id, {
                id, key, host, number: groups.size + 1, name: layout?.name || '', writable: !!layout && state.writable,
                color: colors[groups.size % colors.length], tabs: new Map(), sessions: []
            });
        }
        return groups.get(id);
    }

    function tabFor(group, id, layout) {
        if (!group.tabs.has(id)) {
            group.tabs.set(id, {id, name: layout?.name || '', desktopPanes: layout ? [] : null, writable: !!layout && group.writable,
                index: group.tabs.size + 1, sessions: [], names: new Map(), inherited: new Set()});
        }
        return group.tabs.get(id);
    }

    function add(group, tab, info, paneName = '', inherited = false) {
        if (!info || location.has(info.address)) return;
        group.sessions.push(info);
        tab.sessions.push(info);
        if (paneName) tab.names.set(info.address, paneName);
        if (inherited) tab.inherited.add(info.address);
        location.set(info.address, {group, tab, inherited});
    }

    for (const layout of state.spaces) {
        const group = groupFor(layout.id, layout);
        for (const item of layout.tabs) {
            const tab = tabFor(group, item.id, item);
            for (const pane of desktopPaneRows(item.tree, item.panes)) {
                if (!pane) {
                    tab.desktopPanes.push(null);
                    continue;
                }
                const info = live.get(pane.address);
                if (!info || location.has(pane.address)) continue;
                add(group, tab, info, pane.name);
                tab.desktopPanes.push(info);
            }
        }
    }
    function machine(address) {
        return address.slice(0, address.lastIndexOf('/') + 1);
    }
    for (const info of state.terminals) {
        if (location.has(info.address) || !info.space) continue;
        const prefix = machine(info.address);
        const group = groupFor(prefix + info.space);
        const tab = tabFor(group, prefix + (info.workspaceTab || info.address));
        add(group, tab, info, '', !!info.parent && state.spaces.some(space => space.id === group.id));
    }
    // A child agent can be listed before its parent and need not have its own pane.
    for (const info of state.terminals) {
        if (location.has(info.address)) continue;
        let parent = info;
        const seen = new Set();
        while (parent?.parent && !seen.has(parent.address)) {
            seen.add(parent.address);
            const address = parent.parent.includes('/') ? parent.parent : machine(parent.address) + parent.parent;
            const target = location.get(address);
            if (target) {
                add(target.group, target.tab, info, '', true);
                break;
            }
            parent = live.get(address);
        }
    }
    return {groups, location};
}

function workspaceTitle(group) {
    if (group.name) return group.name;
    const cwd = group.sessions[0]?.cwd || '';
    const folder = cwd.split('/').filter(Boolean).pop();
    const address = group.sessions[0]?.address || '';
    const prefix = address.slice(0, address.lastIndexOf('/') + 1);
    return prefix + (folder || formatText(ui.workspaceNumber, {number: group.number}));
}

function workspaceTabTitle(tab, automatic = false) {
    const agent = tab.sessions.find(info => info.status && info.name);
    return (!automatic && tab.name) || agent?.name || formatText(ui.tabNumber, {number: tab.index});
}

function workspaceTabs(group) {
    return Array.from(group.tabs.values()).filter(tab => tab.sessions.length);
}

function paneCreatedMs(info) {
    const value = info.createdMs;
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function workspacePane(state, group, tab) {
    const last = state.lastPane.get(workspaceTabKey(group, tab));
    const panes = paneRows(tab).filter(Boolean);
    return panes.find(info => last && info.address === last.address &&
        paneCreatedMs(info) === last.createdMs) || panes[0];
}

function rememberWorkspacePane(state, key, info) {
    state.lastPane.set(key, {address: info.address, createdMs: paneCreatedMs(info)});
}

function workspaceTabKey(group, tab) {
    return JSON.stringify([group.id, tab.id]);
}

function stateToken(info) {
    return [info.createdMs || 0, info.statusMs || 0, info.turn || 0].join('/');
}

// Two 32-bit checksums for local change detection. Never persist the message itself.
function noticeFingerprint(value) {
    let first = 0x811c9dc5;
    let second = 5381;
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        first = Math.imul(first ^ code, 16777619);
        second = Math.imul(second, 33) ^ code;
    }
    return [first, second].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

function blockedKind(info) {
    return info.status === 'blocked' && ['permission', 'question', 'auth'].includes(info.statusKind)
        ? info.statusKind : '';
}

function noticeToken(info, kind = blockedKind(info)) {
    // A different request needs attention even if the message is identical. Progress does not.
    const status = kind ? 'blocked:' + kind : info.status || '';
    return noticeFingerprint([status, stateToken(info), info.message || ''].join('/'));
}

function noticeBucket(state, info) {
    const marker = state.notices.get(info.address);
    if (!marker) return 'unread';
    const token = noticeToken(info);
    if (marker === token) return 'read';
    return marker === '+' + token ? 'later' : 'unread';
}

function attentionLevel(state, info) {
    const status = info.status;
    if (status === 'blocked' || status === 'error') return 2;
    if (status === 'done') {
        const place = state.workspace?.location.get(info.address);
        if (place?.inherited || (!place && info.parent) || (info.turn >= 0 && info.seen >= info.turn)) return 0;
        return 1;
    }
    return 0;
}

function attentionTabs(model) {
    const items = new Map();
    for (const host of model.hosts) {
        const state = model.connection(host.id);
        if (state.phase !== 'online') continue;
        for (const info of state.terminals) {
            if (!['blocked', 'error', 'done', 'working', 'idle'].includes(info.status)) continue;
            // Acknowledging a turn affects the badge, never the lifetime of the agent.
            // Keep the raw Core status on the workspace and derive this view independently.
            const bucket = attentionLevel(state, info) ? noticeBucket(state, info) : 'browse';
            const seen = bucket === 'read' || bucket === 'browse';
            const status = info.status === 'done' && seen ? 'idle' : info.status;
            const place = state.workspace?.location.get(info.address);
            // A split tab can appear in multiple sections but contributes at most one badge.
            const key = JSON.stringify([host.id, place?.group.id, place?.tab.id || info.address]);
            if (!items.has(key)) items.set(key, {host, place, alerting: false, sessions: []});
            const item = items.get(key);
            if (bucket === 'unread' && model.noticeAlerts[info.status]) item.alerting = true;
            item.sessions.push({info, bucket, status});
        }
    }
    return Array.from(items.values());
}

function workspaceGroups(model, hostId) {
    const groups = [];
    for (const host of model.hosts) {
        if (hostId && host.id !== hostId) continue;
        const state = model.connection(host.id);
        if (state.phase === 'online' && state.workspace) groups.push(...state.workspace.groups.values());
    }
    return groups;
}
