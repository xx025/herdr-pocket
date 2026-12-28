'use strict';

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
            group.tabs.set(id, {id, name: layout?.name || '', writable: !!layout && group.writable,
                index: group.tabs.size + 1, sessions: [], names: new Map()});
        }
        return group.tabs.get(id);
    }

    function add(group, tab, info, paneName = '', inherited = false) {
        if (!info || location.has(info.address)) return;
        group.sessions.push(info);
        tab.sessions.push(info);
        if (paneName) tab.names.set(info.address, paneName);
        location.set(info.address, {group, tab, inherited});
    }

    for (const layout of state.spaces) {
        const group = groupFor(layout.id, layout);
        for (const item of layout.tabs) {
            const tab = tabFor(group, item.id, item);
            for (const pane of item.panes) add(group, tab, live.get(pane.address), pane.name);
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

function workspacePane(state, group, tab) {
    const last = state.lastPane.get(workspaceTabKey(group, tab));
    return tab.sessions.find(info => info.address === last) || tab.sessions[0];
}

function workspaceTabKey(group, tab) {
    return JSON.stringify([group.id, tab.id]);
}

function stateToken(info) {
    return [info.createdMs || 0, info.statusMs || 0, info.turn || 0].join('/');
}

function visibleStatus(state, info) {
    if (info.status !== 'done') return info.status;
    const place = state.workspace?.location.get(info.address);
    if (place?.inherited || (!place && info.parent) || (info.turn >= 0 && info.seen >= info.turn) ||
        state.seen.get(info.address) === stateToken(info)) return 'idle';
    return 'done';
}

function attentionLevel(state, info) {
    const status = visibleStatus(state, info);
    if (status === 'blocked' || status === 'error') return 2;
    return status === 'done' ? 1 : 0;
}

// Closing a tab collapses its strip entry until it has new activity or is reopened.
function attentionStamp(state, tab) {
    return JSON.stringify(tab.sessions.filter(info => attentionLevel(state, info))
        .map(info => [info.address, info.status, stateToken(info)]).sort());
}

function attentionTabs(model) {
    const items = new Map();
    for (const host of model.hosts) {
        const state = model.connection(host.id);
        if (state.phase !== 'online') continue;
        for (const info of state.terminals) {
            const level = attentionLevel(state, info);
            if (!level) continue;
            const place = state.workspace?.location.get(info.address);
            const key = JSON.stringify([host.id, place?.group.id, place?.tab.id || info.address]);
            if (!items.has(key)) items.set(key, {host, place, level, sessions: []});
            const item = items.get(key);
            item.level = Math.max(item.level, level);
            item.sessions.push({info, level});
        }
    }
    const ordered = Array.from(items.values());
    for (const item of ordered) item.sessions.sort((a, b) => b.level - a.level);
    return ordered.sort((a, b) => b.level - a.level);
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
