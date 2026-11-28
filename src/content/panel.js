// 站点内悬浮面板：列出当前目录的文件，一键交给扩展下载。
// 经典脚本（非模块）：自包含，只依赖同源 fetch 与 chrome.runtime 消息。
(() => {
  if (window.__MOHEN_PANEL_LOADED__) return;
  window.__MOHEN_PANEL_LOADED__ = true;

  const API = '/wlxx/home/mpcmd.ashx';
  const HOST_ID = 'mohen-dl-host';

  const state = {
    key: '',
    origin: location.origin,
    folderId: '',
    folderName: '',
    files: [],
    folders: [],
    loading: false,
    error: '',
    collapsed: true,
  };

  const STYLE = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .root {
      position: fixed; right: 20px; bottom: 20px; z-index: 2147483647;
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", "PingFang SC", "Microsoft YaHei", sans-serif;
      color: #000;
    }
    .fab {
      width: 48px; height: 48px; border-radius: 8px; border: 1px solid #000; cursor: pointer;
      background: #000; color: #fff; font-size: 18px; font-weight: 600;
      box-shadow: 0 4px 14px rgba(0,0,0,.18);
      display: grid; place-items: center; transition: background .15s ease, transform .15s ease;
    }
    .fab:hover { background: #333; border-color: #333; }
    .fab:active { transform: scale(.97); }
    .panel {
      position: absolute; right: 0; bottom: 60px; width: 352px; max-height: 460px;
      background: #fff; border-radius: 8px; border: 1px solid #eaeaea;
      box-shadow: 0 12px 32px rgba(0,0,0,.12);
      display: flex; flex-direction: column; overflow: hidden;
    }
    .panel[hidden] { display: none; }
    header {
      display: flex; align-items: center; gap: 8px; padding: 10px 14px;
      border-bottom: 1px solid #eaeaea; background: #fff;
    }
    header .logo {
      width: 18px; height: 18px; border-radius: 4px; background: #000; color: #fff;
      font-size: 10px; font-weight: 600; display: grid; place-items: center;
    }
    header .t { font-weight: 600; font-size: 12px; }
    header .k {
      margin-left: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 10px; color: #999;
    }
    .body { overflow-y: auto; padding: 4px 0; flex: 1; min-height: 70px; }
    .body::-webkit-scrollbar { width: 10px; }
    .body::-webkit-scrollbar-thumb { background: #e0e0e0; border-radius: 999px; border: 3px solid #fff; }
    .row {
      display: flex; align-items: center; gap: 9px; padding: 8px 14px;
      cursor: default; transition: background .1s ease;
    }
    .row:hover { background: #fafafa; }
    .row.folder { cursor: pointer; }
    .ico {
      flex: none; width: 22px; height: 22px; border-radius: 4px; border: 1px solid #eaeaea;
      background: #fafafa; color: #666; display: grid; place-items: center;
      font: 600 7px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-transform: uppercase;
    }
    .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .size { flex: none; font-size: 11px; color: #999; font-variant-numeric: tabular-nums; }
    .dl {
      flex: none; width: 24px; height: 24px; border-radius: 6px; border: 1px solid transparent;
      background: transparent; color: #666; cursor: pointer; display: grid; place-items: center; padding: 0;
      transition: background .15s ease, border-color .15s ease, color .15s ease;
    }
    .dl:hover { background: #fff; border-color: #eaeaea; color: #000; }
    .dl:disabled { opacity: .4; cursor: not-allowed; }
    .dl svg { width: 13px; height: 13px; fill: currentColor; }
    .chev { flex: none; color: #ccc; font-size: 14px; }
    footer {
      border-top: 1px solid #eaeaea; padding: 9px 14px; display: flex; gap: 8px; align-items: center;
      background: #fafafa;
    }
    .btn {
      height: 28px; padding: 0 11px; border-radius: 6px; border: 1px solid #eaeaea;
      background: #fff; font-size: 12px; font-weight: 500; cursor: pointer; color: #000; white-space: nowrap;
      transition: background .15s ease, border-color .15s ease;
    }
    .btn:hover { background: #f2f2f2; border-color: #d4d4d4; }
    .btn.primary { background: #000; border-color: #000; color: #fff; }
    .btn.primary:hover { background: #333; border-color: #333; }
    .btn:disabled { opacity: .45; cursor: not-allowed; }
    .hint { padding: 16px 14px; color: #999; font-size: 12px; line-height: 1.7; }
    .hint b { color: #000; font-weight: 600; }
    .err { color: #ee0000; }
    .stat { margin-left: auto; font-size: 11px; color: #999; font-variant-numeric: tabular-nums; }
    .spinner {
      width: 12px; height: 12px; border: 1.5px solid #eaeaea; border-top-color: #000;
      border-radius: 50%; animation: spin .8s linear infinite; display: inline-block;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .toast {
      position: absolute; right: 0; bottom: 60px; background: #000; color: #fff;
      padding: 9px 12px; border-radius: 6px; font-size: 12px; max-width: 320px;
      box-shadow: 0 8px 24px rgba(0,0,0,.18);
      opacity: 0; transition: opacity .2s; pointer-events: none;
    }
    .toast.show { opacity: 1; }
    .toast.error { background: #ee0000; }
  `;

  function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${Math.round(n)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n;
    let u = -1;
    while (v >= 1024 && u < units.length - 1) {
      v /= 1024;
      u += 1;
    }
    return `${v.toFixed(2).replace(/\.?0+$/, '')} ${units[u]}`;
  }

  function extOf(name) {
    const i = String(name).lastIndexOf('.');
    return i > 0 ? String(name).slice(i + 1).toLowerCase() : '';
  }

  function parseKey() {
    return new URLSearchParams(location.search).get('key') || '';
  }

  function parseRoute() {
    const hash = location.hash || '';
    const qIndex = hash.indexOf('?');
    const params = new URLSearchParams(qIndex >= 0 ? hash.slice(qIndex + 1) : '');
    return { id: params.get('id') || '', name: params.get('name') || '' };
  }

  function apiUrl(mode, params) {
    const url = new URL(API, location.origin);
    url.searchParams.set('cmd', 'MySpace');
    url.searchParams.set('mode', mode);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  async function fetchChild(pid) {
    const res = await fetch(apiUrl('getChild', { pid, rand: Math.random(), key: state.key }), {
      headers: { Accept: 'application/json' },
    });
    if (res.status === 401) throw new Error('AUTH');
    const json = await res.json();
    if (Number(json.result) !== 0) throw new Error(json.data || '接口错误');
    return Array.isArray(json.data) ? json.data : [];
  }

  // ---------- DOM ----------

  const host = document.createElement('div');
  host.id = HOST_ID;
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = STYLE;
  shadow.appendChild(style);

  const root = document.createElement('div');
  root.className = 'root';
  root.innerHTML = `
    <button class="fab" title="墨痕资源下载器">墨</button>
    <div class="toast"></div>
    <div class="panel" hidden>
      <header>
        <span class="logo">墨</span>
        <span class="t">墨痕下载</span>
        <span class="k"></span>
      </header>
      <div class="body"></div>
      <footer>
        <button class="btn primary act-all">全部下载</button>
        <button class="btn act-manager">资源库</button>
        <span class="stat"></span>
      </footer>
    </div>
  `;
  shadow.appendChild(root);

  const fab = root.querySelector('.fab');
  const panel = root.querySelector('.panel');
  const body = root.querySelector('.body');
  const modalKey = root.querySelector('.k');
  const stat = root.querySelector('.stat');
  const toastEl = root.querySelector('.toast');

  let toastTimer = null;
  function toast(message, isError) {
    toastEl.textContent = message;
    toastEl.classList.toggle('error', Boolean(isError));
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  function setExpanded(expanded) {
    state.collapsed = !expanded;
    panel.hidden = !expanded;
    if (expanded) refresh();
  }

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  function renderHint(html) {
    body.innerHTML = `<div class="hint">${html}</div>`;
    stat.textContent = '';
    root.querySelector('.act-all').disabled = true;
  }

  function render() {
    modalKey.textContent = state.key ? `key …${state.key.slice(-4)}` : '未识别 key';

    if (!state.key) {
      renderHint('没有从页面链接中识别到 <b>key</b>。请用带 <code>?key=…</code> 的完整链接打开本页。');
      return;
    }
    if (state.loading) {
      renderHint('<span class="spinner"></span> 正在读取目录…');
      return;
    }
    if (state.error === 'AUTH') {
      renderHint('<span class="err">key 已失效</span>：请重新打开带新 key 的站点链接。');
      return;
    }
    if (state.error) {
      renderHint(`<span class="err">读取失败</span>：${escapeHtml(state.error)}`);
      return;
    }
    if (!state.folderId) {
      renderHint('当前在资源库首页。进入任意年级 / 学科文件夹后，这里会列出可下载的文件。');
      return;
    }
    if (!state.files.length && !state.folders.length) {
      renderHint('这个文件夹里没有可下载的文件。');
      return;
    }

    body.replaceChildren();
    for (const f of state.folders) body.appendChild(folderRow(f));
    for (const f of state.files) body.appendChild(fileRow(f));

    const total = state.files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    stat.textContent = `${state.files.length} 个文件 · ${formatSize(total)}`;
    root.querySelector('.act-all').disabled = state.files.length === 0;
  }

  function folderRow(folder) {
    const row = document.createElement('div');
    row.className = 'row folder';
    const ico = document.createElement('span');
    ico.className = 'ico';
    ico.textContent = 'DIR';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = folder.name;
    name.title = folder.name;
    const count = document.createElement('span');
    count.className = 'size';
    count.textContent = `${folder.nodes || 0} 项`;
    const chev = document.createElement('span');
    chev.className = 'chev';
    chev.textContent = '›';
    row.append(ico, name, count, chev);
    row.addEventListener('click', () => {
      const target = `#/space?id=${folder._id}&name=${encodeURIComponent(folder.name)}`;
      location.hash = target;
    });
    return row;
  }

  function fileRow(file) {
    const row = document.createElement('div');
    row.className = 'row';
    const ext = extOf(file.name);
    const ico = document.createElement('span');
    ico.className = 'ico';
    ico.textContent = (ext || 'file').slice(0, 4).toUpperCase();
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = file.name;
    name.title = file.name;
    const size = document.createElement('span');
    size.className = 'size';
    size.textContent = formatSize(file.size);
    const button = document.createElement('button');
    button.className = 'dl';
    button.title = '下载到本地';
    button.innerHTML =
      '<svg viewBox="0 0 24 24"><path d="M12 3a1 1 0 0 1 1 1v9.6l3.3-3.3 1.4 1.4-5.7 5.7-5.7-5.7 1.4-1.4L11 13.6V4a1 1 0 0 1 1-1zM5 19h14v2H5z"/></svg>';
    button.addEventListener('click', async (e) => {
      e.stopPropagation();
      button.disabled = true;
      try {
        const res = await sendDownload([file]);
        if (res && res.ok) toast(`已开始下载：${file.name}`);
        else toast((res && res.error) || '下载失败', true);
      } finally {
        button.disabled = false;
      }
    });
    row.append(ico, name, size, button);
    return row;
  }

  function folderNameNow() {
    const hash = location.hash || '';
    const q = hash.indexOf('?');
    if (q < 0) return '';
    return new URLSearchParams(hash.slice(q + 1)).get('name') || '';
  }

  async function sendDownload(files) {
    const folder = folderNameNow() || state.folderName;
    return chrome.runtime.sendMessage({
      type: 'download',
      origin: state.origin,
      key: state.key,
      files: files.map((f) => ({
        id: f._id,
        name: f.name,
        path: folder ? [folder] : [],
      })),
    });
  }

  // ---------- 文件项内联下载按钮（图标下方） ----------

  const INLINE_STYLE_ID = 'mohen-inline-style';
  const BTN_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a1 1 0 0 1 1 1v9.6l3.3-3.3 1.4 1.4-5.7 5.7-5.7-5.7 1.4-1.4L11 13.6V4a1 1 0 0 1 1-1zM5 19h14v2H5z"/></svg>';

  const INLINE_CSS = `
    .mohen-dl-btn {
      position: absolute; left: 50%; transform: translateX(-50%); z-index: 3;
      display: inline-flex; align-items: center; justify-content: center; gap: 3px;
      height: 20px; padding: 0 9px; margin: 0;
      border-radius: 999px; border: 1px solid #e5e6eb; background: rgba(255,255,255,.96);
      color: #1d2129; font: 500 10px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      cursor: pointer; box-shadow: 0 2px 6px rgba(0,0,0,.10);
      white-space: nowrap; transition: background .12s ease, color .12s ease, border-color .12s ease;
    }
    .mohen-dl-btn:hover { background: #000; border-color: #000; color: #fff; }
    .mohen-dl-btn:active { transform: translateX(-50%) scale(.96); }
    .mohen-dl-btn[data-state="busy"] { opacity: .65; cursor: default; }
    .mohen-dl-btn svg { width: 10px; height: 10px; fill: currentColor; }
  `;

  function ensureInlineStyle() {
    if (document.getElementById(INLINE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = INLINE_STYLE_ID;
    style.textContent = INLINE_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  /**
   * 内容脚本运行在隔离世界，读不到页面 Vue 实例上的 __vue__ 属性，
   * 因此按当前目录的接口数据 + 文件名匹配来定位每一项。
   */
  const folderCache = { pid: '', items: [], at: 0, promise: null };

  async function ensureFolderItems(pid, { force = false } = {}) {
    if (!pid) return [];
    if (!state.key) state.key = parseKey();
    if (!state.key) return [];
    const fresh = folderCache.pid === pid && folderCache.at > 0 && Date.now() - folderCache.at < 30000;
    if (!force && fresh) return folderCache.items;
    if (folderCache.promise && folderCache.pid === pid && !force) return folderCache.promise;

    folderCache.pid = pid;
    folderCache.promise = fetchChild(pid)
      .then((list) => {
        folderCache.items = list;
        return list;
      })
      .catch(() => {
        folderCache.items = [];
        return [];
      })
      .finally(() => {
        // 失败也记时间，避免 MutationObserver 反复重试造成请求风暴
        folderCache.at = Date.now();
        folderCache.promise = null;
      });
    return folderCache.promise;
  }

  function paintButton(btn, label) {
    btn.innerHTML = `${BTN_ICON}<span>${label}</span>`;
  }

  function positionButton(el, btn) {
    const img = el.querySelector('img.list-item-icon') || el.querySelector('img');
    if (!img) return;
    const itemRect = el.getBoundingClientRect();
    const iconRect = img.getBoundingClientRect();
    const top = Math.round(iconRect.bottom - itemRect.top - 8);
    btn.style.top = `${Math.max(0, Math.min(top, itemRect.height - 24))}px`;
  }

  async function onInlineClick(event) {
    event.preventDefault();
    event.stopPropagation();
    const btn = event.currentTarget;
    const item = btn._item;
    if (!item || btn.dataset.state === 'busy') return;
    btn.dataset.state = 'busy';
    paintButton(btn, '提交中');
    try {
      const res = await sendDownload([item]);
      if (res && res.ok) {
        paintButton(btn, '已提交');
        toast(`已开始下载：${item.name}`);
      } else {
        paintButton(btn, '失败');
        toast((res && res.error) || '下载失败', true);
      }
    } catch (e) {
      paintButton(btn, '失败');
      toast((e && e.message) || '下载失败', true);
    }
    setTimeout(() => {
      delete btn.dataset.state;
      paintButton(btn, '下载');
    }, 1600);
  }

  function decorateFileItems() {
    ensureInlineStyle();
    const pid = parseRoute().id;
    if (!pid) {
      // 首页只有文件夹，清掉可能残留的按钮
      document.querySelectorAll('.mohen-dl-btn').forEach((btn) => btn.remove());
      return;
    }
    const ready = folderCache.pid === pid && folderCache.at > 0;
    if (!ready) {
      ensureFolderItems(pid).then(() => scheduleDecorate(60));
      return;
    }

    try {
      const byName = new Map();
      for (const item of folderCache.items) {
        const arr = byName.get(item.name) || [];
        arr.push(item);
        byName.set(item.name, arr);
      }

      const used = new Map();
      let injected = 0;
      for (const el of document.querySelectorAll('.list-item')) {
        const textEl = el.querySelector('.list-item-text');
        const name = (textEl ? textEl.textContent : '').trim();
        const bucket = byName.get(name);
        const index = used.get(name) || 0;
        const item = bucket && bucket[index];
        if (item) used.set(name, index + 1);

        const isFile = Boolean(item) && Number(item.type) === 1;
        let btn = el.querySelector(':scope > .mohen-dl-btn');
        if (!isFile) {
          if (btn) btn.remove();
          continue;
        }
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'mohen-dl-btn';
          btn.addEventListener('click', onInlineClick);
          paintButton(btn, '下载');
          el.style.position = 'relative';
          el.appendChild(btn);
        }
        if (btn._item !== item) {
          btn._item = item;
          btn.title = `下载：${item.name}`;
        }
        positionButton(el, btn);
        injected += 1;
      }

      // 诊断信息：写在页面 DOM 上，便于排查（跨世界可读）
      document.documentElement.dataset.mohenInline = JSON.stringify({
        pid,
        api: folderCache.items.length,
        dom: document.querySelectorAll('.list-item').length,
        injected,
      });
      delete document.documentElement.dataset.mohenInlineError;
    } catch (e) {
      document.documentElement.dataset.mohenInlineError = String((e && e.stack) || e);
    }
  }

  let decorateTimer = null;
  function scheduleDecorate(delay = 120) {
    clearTimeout(decorateTimer);
    decorateTimer = setTimeout(decorateFileItems, delay);
  }

  function watchListChanges() {
    const target = document.querySelector('#app') || document.body;
    if (!target) return;
    const observer = new MutationObserver(() => scheduleDecorate());
    observer.observe(target, { childList: true, subtree: true });
    scheduleDecorate(300);
  }

  async function refresh() {
    state.key = parseKey();
    const route = parseRoute();
    const changed = route.id !== state.folderId;
    if (changed) {
      state.folderId = route.id;
      state.folderName = route.name;
      state.files = [];
      state.folders = [];
      state.error = '';
    }
    if (state.collapsed) return;
    if (!state.key || !state.folderId) {
      render();
      return;
    }

    state.loading = true;
    render();
    try {
      const list = await fetchChild(state.folderId);
      state.files = list.filter((x) => Number(x.type) === 1);
      state.folders = list.filter((x) => Number(x.type) === 0);
      state.error = '';
    } catch (e) {
      state.error = e.message === 'AUTH' ? 'AUTH' : e.message;
    } finally {
      state.loading = false;
      render();
    }
  }

  fab.addEventListener('click', () => setExpanded(state.collapsed));
  root.querySelector('.act-manager').addEventListener('click', () => {
    chrome.runtime.sendMessage({
      type: 'openManager',
      preset: { key: state.key, origin: state.origin, pid: state.folderId },
    });
  });
  root.querySelector('.act-all').addEventListener('click', async () => {
    if (!state.files.length) return;
    if (state.files.length > 10 && !confirm(`将下载本目录 ${state.files.length} 个文件，继续？`)) return;
    const button = root.querySelector('.act-all');
    button.disabled = true;
    try {
      const res = await sendDownload(state.files);
      if (res && res.ok) {
        toast(`已提交 ${res.downloadIds ? res.downloadIds.length : state.files.length} 个下载`);
      } else {
        toast((res && res.error) || '下载失败', true);
      }
    } finally {
      button.disabled = false;
    }
  });

  window.addEventListener('hashchange', () => {
    if (!state.collapsed) refresh();
    scheduleDecorate(400);
  });
  window.addEventListener('resize', () => scheduleDecorate(200));
  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      if (!state.collapsed) refresh();
      scheduleDecorate(400);
    }
  }, 1200);

  render();
  state.key = state.key || parseKey();
  watchListChanges();
  decorateFileItems();
})();
