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
    const brand = `<div class="brand"><span class="mark" aria-hidden="true"><i></i></span>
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

    function shortcut(name, symbol, color, title, id = '') {
        return `<button class="shortcut" ${action(name, id)}>${circle(symbol, color)}
            <span class="cut">${esc(title)}</span></button>`;
    }

    function addressBar(title, symbol = 'tune') {
        return `<button ${action('search')} class="address" aria-label="搜索主机和会话">${icon(symbol, 20)}
            <span class="cut">${esc(title)}</span></button>`;
    }

    function header(page) {
        const back = iconButton('back', 'arrow_back', '返回');
        const home = iconButton('home', 'home', '首页');
        const menu = iconButton('menu', 'more_vert', '更多选项');
        const total = tabs.size + 1;
        const counter = `<button ${action('tabs')} class="icon-button" aria-label="切换标签页，共 ${total} 个">
            <span class="tab-counter">${total > 99 ? ':)' : total}</span></button>`;
        switch (page.kind) {
            case 'home':
                return home + '<span class="spacer"></span>' + counter + menu;
            case 'search':
                return `<form class="search-mode" id="search-form">${back}
                    <input id="query" name="query" type="search" placeholder="搜索或输入 user@host:22"
                        value="${esc(page.query)}" aria-label="搜索或输入 SSH 地址" enterkeyhint="go"
                        autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
                    ${iconButton('clearQuery', 'close', '清空')}</form>`;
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
                return button('newTab', '新建标签页', '', 'text-button', 'add') +
                    '<span class="spacer"></span>' + iconButton('back', 'close', '退出标签页视图') + menu;
            default: {
                const titles = {hosts: '主机', edit: page.id ? '编辑主机' : '添加主机',
                    keys: 'SSH 密钥', settings: '设置', help: '连接帮助'};
                const tools = page.kind === 'hosts' ? iconButton('addHost', 'add', '添加主机') :
                    page.kind === 'keys' ? iconButton('addKey', 'add', '添加密钥') : '';
                return back + `<h2 class="cut">${titles[page.kind]}</h2>` + tools;
            }
        }
    }

    function status(value) {
        const labels = new Map([
            ['online', '已连接'], ['offline', '未连接'], ['connecting', '连接中'],
            ['done', '已完成'], ['working', '进行中'], ['blocked', '待处理'],
            ['error', '出错'], ['idle', '空闲']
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
            status(state.phase), iconButton('hostMenu', 'more_vert', hostTitle(host) + ' 的选项', host.id));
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
            <button ${action('search')} class="search-main">${icon('search')}<span class="cut">搜索或输入 SSH 地址</span></button>
            ${iconButton('addHost', 'add', '添加主机')}</div>`;
        const shortcuts = `<div class="shortcuts">
            ${shortcut('hosts', 'computer', 'blue', '主机')}
            ${shortcut('keys', 'vpn_key', 'mint', 'SSH 密钥')}
            ${shortcut('tabs', 'grid_view', 'peach', '标签页')}
            ${shortcut('help', 'help', 'purple', '连接帮助')}</div>`;
        let body = '';
        if (!model.hosts.length) {
            body = `<div class="empty first-host">
                <div class="illustration" aria-hidden="true"><div class="halo"></div>
                <div class="window"><span class="prompt">›</span><span class="commands"><b></b><b></b><b></b></span></div>
                <div class="shield">${icon('verified_user', 30)}</div></div>
                <h2>连接第一台主机</h2><p>通过 SSH 打开远程 Herdr 会话，支持私钥、密码和两步验证。</p>
                ${button('addHost', '添加主机', '', 'primary', 'add')}</div>`;
        } else {
            const items = allTerminals();
            const extra = button('addHost', '添加', '', 'text-button', 'add');
            body = section('我的主机', extra) + model.hosts.map(hostRow).join('');
            if (items.length) {
                body += divider + section('Herdr 会话', iconButton('refreshAll', 'refresh', '刷新会话')) +
                    items.map(({host, info}) => terminalRow(host, info)).join('');
            }
        }
        return brand + search + shortcuts + body;
    }

    function hostsPage() {
        return model.hosts.length ? model.hosts.map(hostRow).join('') :
            empty('computer', '还没有主机', '添加运行 Herdr Core 的电脑或服务器。', button('addHost', '添加主机', '', 'primary', 'add'));
    }

    function hostPage(id) {
        const host = model.host(id);
        const state = model.connection(id);
        const extra = state.version ? 'Herdr Core ' + state.version :
            {password: '密码', key: 'SSH 私钥', interactive: '交互验证'}[host.mode];
        const heading = `<div class="header-block"><div class="meta">${status(state.phase)}
            <small class="cut">${esc(extra)}</small><span class="spacer"></span>
            ${iconButton('hostMenu', 'more_vert', '主机选项', id)}</div>
            <h1>${esc(hostTitle(host))}</h1><p>${esc(profileAddress(host))}</p></div>`;
        if (state.phase === 'connecting') {
            return heading + `<div class="empty"><div class="circle blue"><span class="spin">${icon('sync', 31)}</span></div>
                <h2>${esc(state.message || '正在连接 SSH…')}</h2>
                ${state.notice ? `<p class="wrap">${esc(state.notice)}</p>` : ''}
                ${button('disconnect', '取消连接', id)}</div>`;
        }
        if (state.phase === 'offline') {
            return heading + empty('wifi_off', state.message ? '连接未完成' : '已断开连接',
                state.message || '重新连接后可以继续查看远程会话。',
                button('connect', '重新连接', id, 'primary', 'refresh') + button('edit', '编辑主机', id));
        }
        const tools = iconButton('refresh', 'refresh', '刷新会话', id) + iconButton('create', 'add', '新建终端', id);
        const title = section('Herdr 会话', `<div class="inline">${tools}</div>`);
        if (state.loading) return heading + title + '<p class="info-line">正在读取会话…</p>';
        const rows = state.terminals.map(info => terminalRow(host, info, false)).join('');
        return heading + title + (rows || empty('terminal', '还没有运行中的会话',
            '可以在这台主机上启动一个新终端。', button('create', '新建终端', id, 'primary', 'add')));
    }

    function searchResults(query) {
        const key = query.trim().toLowerCase();
        const matches = (...fields) => fields.some(field => field && field.toLowerCase().includes(key));
        const hosts = model.hosts.filter(h => !key || matches(hostTitle(h), h.address, h.user, profileAddress(h)));
        const items = allTerminals().filter(({host, info}) => !key ||
            matches(hostTitle(host), terminalTitle(info), info.address, info.message, info.cwd, info.program, info.where));
        const candidate = parseDestination(query);
        let results = '';
        if (items.length) results += section('会话') + items.map(({host, info}) => terminalRow(host, info)).join('');
        if (hosts.length) results += section('主机') + hosts.map(hostRow).join('');
        if (candidate && !hosts.some(h => profileAddress(h).toLowerCase() === profileAddress(candidate).toLowerCase())) {
            results += row('useQuery', '', circle('add', 'blue'), profileAddress(candidate), '添加 SSH 主机');
        } else if (!results) {
            results = `<p class="info-line">${key ? '没有匹配的主机或会话，请检查 SSH 地址。' :
                '可输入 user@host:22 或 user@[IPv6]:22'}</p>${setting('addHost', 'add', '添加主机')}`;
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
        return `<div class="inline">${options ? `<label class="field spacer">选择私钥
            <select name="key">${options}</select></label>${iconButton('addKey', 'add', '添加密钥')}` :
            button('addKey', '导入或生成 SSH 密钥', '', 'secondary', 'vpn_key')}</div>`;
    }

    function editPage(page) {
        const profile = page.draft || model.host(page.id) || {};
        const mode = profile.mode || 'password';
        const advanced = profile.session || profile.executable;
        const modes = [['password', '密码'], ['key', '私钥'], ['interactive', '交互验证']];
        return `<form id="host-form" class="form stack" autocomplete="off" novalidate>
            ${field('名称（可选）', 'name', profile.name, '例如，工作电脑', 'maxlength="64"')}
            <div class="split">
            ${field('主机', 'address', profile.address, 'IP 地址或域名', 'required maxlength="255"')}
            ${field('端口', 'port', profile.port || 22, '22', 'required inputmode="numeric" maxlength="5"')}</div>
            ${field('用户名', 'user', profile.user, 'SSH 用户名', 'required maxlength="128"')}
            <span class="field-label">登录方式</span>
            <div id="modes">${choices('mode', modes, mode)}</div>
            <div id="key-input" ${mode === 'key' ? '' : 'hidden'}>${keyInput(profile.key)}</div>
            ${callout('服务器要求两步验证时，会继续提示你输入验证码或批准登录。', 'verified_user')}
            <details ${advanced ? 'open' : ''}><summary>高级设置</summary><div class="stack">
                ${field('Herdr Core 路径（可选）', 'executable', profile.executable, '自动查找 hc 或 herdr-core', 'maxlength="512"')}
                ${field('Core 实例名（可选）', 'session', profile.session, '默认实例', 'maxlength="64"')}
            </div></details>
            <div class="form-actions">${button('save', '仅保存')}
                <button type="submit" class="primary">保存并连接</button></div>
            </form>`;
    }

    function keysPage() {
        if (!model.keys.length) return empty('vpn_key', '添加 SSH 密钥',
            '从文件导入、粘贴已有私钥，或在这台设备上生成 Ed25519 密钥。',
            button('addKey', '添加密钥', '', 'primary', 'add'));
        const rows = model.keys.map(key => row('keyInfo', key.id, circle('vpn_key', 'mint'), key.name,
            key.algorithm + (key.encrypted ? ' · 需要口令' : ''), icon('chevron_right', 20))).join('');
        return rows + '<div class="inset">' + callout('私钥使用 Android 密钥库加密保存在本机。', 'lock') + '</div>';
    }

    function keyInfo(key) {
        const body = key.publicKey ?
            `<pre class="mono-box wrap">${esc(key.publicKey)}</pre>${button('copyKey', '复制公钥', key.id, 'secondary', 'content_copy')}
            <p>将公钥加入远程账户的 ~/.ssh/authorized_keys 后，即可用这把密钥登录。</p>` :
            '<p>该格式需要在登录时解锁，当前无法预览公钥。</p>';
        return `<div class="inset stack"><p class="wrap">${esc(key.algorithm)} · ${key.encrypted ? '需要口令' : '本机加密保存'}</p>
            ${key.fingerprint ? `<code class="wrap">${esc(key.fingerprint)}</code>` : ''}${body}
            <div class="form-actions">${button('deleteKey', '删除密钥', key.id, 'text-button danger')}
            ${button('dismiss', '完成', '', 'primary')}</div></div>`;
    }

    function newKey() {
        return `<div class="inset">${field('密钥名称', 'label', '', '例如，工作密钥', 'maxlength="64"')}</div>
            ${setting('chooseKey', 'upload_file', '从文件导入', '选择 OpenSSH 或 PEM 私钥')}
            ${setting('pasteKey', 'content_paste', '粘贴私钥')}
            ${setting('generate', 'vpn_key', '生成 Ed25519 密钥', '完成后可复制公钥')}`;
    }

    function newTerminal() {
        return `<form id="create-form" class="form stack" autocomplete="off">
            ${field('名称（可选）', 'name', '', '小写字母、数字、-、_ 或 .', 'maxlength="32"')}
            ${field('工作目录（可选）', 'cwd', '', '远端绝对路径', 'maxlength="1024"')}
            ${field('启动命令（可选）', 'line', '', '留空使用默认 Shell', 'maxlength="4096"')}
            <div class="form-actions">${button('dismiss', '取消')}<button type="submit" class="primary">启动终端</button></div>
            </form>`;
    }

    function compose() {
        return `<div class="form stack"><label class="field">发送到当前终端
            <textarea id="compose" rows="5" maxlength="65536" placeholder="输入或粘贴多行文本"
                spellcheck="false" autocorrect="off" autocapitalize="off"></textarea></label>
            <div class="form-actions">${button('paste', '仅粘贴')}${button('submitText', '粘贴并回车', '', 'primary')}</div></div>`;
    }

    function tabPage() {
        const selected = model.selectedTab;
        const card = (id, title, body) => `<div class="tab-card ${id === selected ? 'selected' : ''}">
            <div class="tab-label"><button class="tab-title" ${action('switch', id)}>
                ${icon(id ? 'terminal' : 'home', 18)}<span class="cut">${esc(title)}</span></button>
                ${id ? iconButton('closeTab', 'close', '关闭 ' + title, id) : ''}</div>
            <button ${action('switch', id)} class="tab-preview ${id ? '' : 'home'}" aria-label="${esc(title)}">${body}</button></div>`;
        const mini = `<span class="brand"><span>Herdr <span class="pocket">Pocket</span></span></span>
            <span class="mini-pill"></span><span class="mini-dots"><i class="blue"></i><i class="mint"></i>
            <i class="peach"></i><i class="purple"></i></span>`;
        let cards = card('', '首页', mini);
        for (const tab of tabs.values()) {
            const host = model.host(tab.host);
            const caption = (tab.state === 'ended' ? '已断开 · ' : '') + hostTitle(host);
            const preview = `<small class="cut">${esc(caption)}</small><pre>${esc(terminals.preview(tab))}</pre>`;
            cards += card(tab.id, terminalTitle(tab.info), preview);
        }
        return `<div class="tab-grid">${cards}</div>`;
    }

    function settingsPage() {
        const themes = [['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']];
        return `<h3 class="subheading">外观</h3>
            <div class="inset">${choices('theme', themes, model.theme)}</div>
            <div class="setting">${icon('terminal')}<div class="row-info"><strong>终端字号</strong>
            <small>${model.font}px</small></div>${iconButton('smaller', 'remove', '减小字号')}
            ${iconButton('larger', 'add', '增大字号')}</div>
            <div class="inset"><pre class="terminal-sample" style="font-size:${model.font}px">$ hc ls\n<span>Herdr Pocket</span></pre></div>
            ${divider}<h3 class="subheading">连接</h3>
            ${setting('hosts', 'computer', '管理主机') + setting('keys', 'vpn_key', 'SSH 密钥') +
                setting('help', 'help', '连接帮助')}
            ${divider}<p class="info-line">Herdr Pocket 0.1.0 · 独立 Android 客户端</p>`;
    }

    function helpPage() {
        return `<div class="stack inset"><h2>连接 Herdr Core</h2>
            <p>在电脑上打开 Herdr 桌面版，或安装 herdr-core。确认远程账户能执行 <code>hc connect</code>。</p>
            <h3>添加主机</h3><p>在首页输入 <code>user@host:22</code>，选择登录方式。若 SSH 登录后找不到 hc，可在高级设置里填写完整路径。</p>
            <h3>两步验证</h3><p>先核对服务器指纹。选择私钥或密码后，按服务器提示输入一次性验证码。若服务器只使用 keyboard-interactive，选择「交互验证」。</p>
            <p>使用 Duo 时按服务器菜单选择推送或输入口令。切换到验证器批准请求后，回到这里继续连接。</p>
            <h3>终端与标签页</h3><p>轻触终端或键盘图标开始输入。先点 Ctrl 再按字母可发送组合键。关闭标签页只断开当前视图，远端程序会继续运行。</p>
            <h3>密钥保管</h3><p>导入或生成的私钥加密保存在本机，卸载应用会清除密钥。登录密码、私钥口令和验证码仅用于当次认证。</p>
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
                special += setting('create', 'add', '新建终端', '', id);
                if (page.kind === 'terminal') special += setting('host', 'computer', '查看主机会话', '', id);
                else special += setting('refresh', 'refresh', '刷新会话', '', id);
                special += setting('disconnect', 'logout', '断开连接', '', id);
            } else if (model.connection(id).phase === 'offline') {
                special += setting('connect', 'refresh', '重新连接', '', id);
            }
            if (page.kind === 'terminal') special += setting('closeTab', 'close', '关闭标签页', '', page.tab);
            special += setting('edit', 'edit', '编辑主机', '', id) + divider;
        } else if (page.kind === 'tabs' && tabs.size) {
            special = setting('closeAll', 'close', '关闭所有终端标签页') + divider;
        }
        return special + setting('newTab', 'add', '新建标签页') + setting('addHost', 'add_circle', '添加主机') +
            setting('hosts', 'computer', '主机') + setting('keys', 'vpn_key', 'SSH 密钥') + divider +
            setting('settings', 'settings', '设置') + setting('help', 'help', '连接帮助');
    }

    function hostMenu(host) {
        const id = host.id;
        const phase = model.connection(id).phase;
        const main = phase === 'offline' ? setting('connect', 'bolt', '连接', '', id) :
            setting('disconnect', 'logout', phase === 'online' ? '断开连接' : '取消连接', '', id);
        const pin = host.fingerprint ? setting('pin', 'verified_user', '主机指纹', '', id) : '';
        return main + setting('edit', 'edit', '编辑主机', '', id) + pin + divider +
            setting('remove', 'delete', '删除主机', '', id);
    }

    return {header, pageBody, searchResults, keyInput, newKey, newTerminal, compose, keyInfo, menu,
        hostMenu, button, iconButton, callout, allTerminals};
}
