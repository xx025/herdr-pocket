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

    function tabFor(group, id, name = '') {
        if (!group.tabs.has(id)) {
            group.tabs.set(id, {id, name, index: group.tabs.size + 1, sessions: [], names: new Map()});
        }
        return group.tabs.get(id);
    }

    function add(group, tab, info, paneName = '') {
        if (!info || location.has(info.address)) return;
        group.sessions.push(info);
        tab.sessions.push(info);
        if (paneName) tab.names.set(info.address, paneName);
        location.set(info.address, {group, tab});
    }

    for (const layout of state.spaces) {
        const group = groupFor(layout.id, layout);
        for (const item of layout.tabs) {
            const tab = tabFor(group, item.id, item.name);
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
        add(group, tab, info);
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
                add(target.group, target.tab, info);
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

function workspaceTabTitle(tab) {
    const agent = tab.sessions.find(info => info.status && info.name);
    return tab.name || agent?.name || formatText(ui.tabNumber, {number: tab.index});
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
