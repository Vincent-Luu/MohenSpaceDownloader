import { getAllFiles, getMeta } from '../lib/db.js';
import { buildDownloadPath, extOf, formatSize } from '../lib/format.js';
import { filterFiles, parseTokens, prepareRecord, sortFiles } from '../lib/search.js';

const el = {
  q: document.getElementById('q'),
  status: document.getElementById('status'),
  list: document.getElementById('list'),
  open: document.getElementById('open'),
  build: document.getElementById('build'),
};

let files = [];
let meta = null;
let config = null;
let activeFiles = [];

function toast(message) {
  el.status.textContent = message;
}

function openManager(params = {}) {
  const clean = Object.entries(params).filter(
    ([, value]) => value !== undefined && value !== null && value !== '',
  );
  const query = new URLSearchParams(clean).toString();
  const url = chrome.runtime.getURL('src/manager/index.html') + (query ? `?${query}` : '');
  chrome.tabs.create({ url });
  window.close();
}

async function download(file) {
  if (!config || !config.key) {
    toast('缺少 key，请先在资源库页面保存 key');
    return;
  }
  const result = await chrome.runtime.sendMessage({
    type: 'download',
    origin: config.origin,
    key: config.key,
    files: [{ id: file.id, name: file.name, path: file.path || [] }],
  });
  if (result && result.ok) {
    toast(`已开始下载：${file.name}`);
  } else {
    toast((result && result.error) || '下载失败');
  }
}

function render() {
  const tokens = parseTokens(el.q.value);
  const filtered = sortFiles(filterFiles(activeFiles, { tokens }), { sort: 'relevance', tokens });
  const top = filtered.slice(0, 12);

  el.list.replaceChildren();
  if (!activeFiles.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = '还没有索引。<br />点下方「建立索引」抓取整个资源库（约 1 分钟）。';
    el.list.appendChild(empty);
    return;
  }
  if (!top.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '没有匹配的文件';
    el.list.appendChild(empty);
    return;
  }

  for (const file of top) {
    const row = document.createElement('div');
    row.className = 'row';

    const ext = file.ext || extOf(file.name);
    const ico = document.createElement('span');
    ico.className = 'ico';
    ico.textContent = (ext || 'file').slice(0, 4).toUpperCase();

    const main = document.createElement('div');
    main.className = 'main';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = file.name;
    name.title = buildDownloadPath({ path: file.path, name: file.name });
    const path = document.createElement('div');
    path.className = 'path';
    path.textContent = (file.path || []).join(' / ');
    main.append(name, path);

    const size = document.createElement('span');
    size.className = 'size';
    size.textContent = formatSize(file.size);

    const button = document.createElement('button');
    button.className = 'dl';
    button.title = '下载';
    button.innerHTML =
      '<svg viewBox="0 0 24 24"><path d="M12 3a1 1 0 0 1 1 1v9.6l3.3-3.3 1.4 1.4-5.7 5.7-5.7-5.7 1.4-1.4L11 13.6V4a1 1 0 0 1 1-1zM5 19h14v2H5z"/></svg>';
    button.addEventListener('click', () => download(file));

    row.append(ico, main, size, button);
    el.list.appendChild(row);
  }
  toast(`命中 ${filtered.length.toLocaleString('zh-CN')} 个文件，显示前 ${top.length} 个`);
}

el.q.addEventListener('input', render);
el.q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && activeFiles.length) {
    openManager({ q: el.q.value.trim() });
  }
});
el.open.addEventListener('click', () => openManager({ q: el.q.value.trim() }));
el.build.addEventListener('click', () => openManager({ autostart: '1', key: config && config.key, origin: config && config.origin }));

(async () => {
  config = await getMeta('config').catch(() => null);
  meta = await getMeta('index').catch(() => null);
  const stored = await getAllFiles().catch(() => []);
  files = stored.map(prepareRecord);
  activeFiles = files;
  if (!files.length) {
    el.status.textContent = meta && meta.files ? '索引数据读取失败' : '尚未建立索引';
  } else {
    el.status.textContent =
      `${files.length.toLocaleString('zh-CN')} 个文件 · ${formatSize(
        files.reduce((sum, f) => sum + (f.size || 0), 0),
      )}`;
    render();
  }
  if (meta && meta.builtAt) {
    el.status.title = `索引更新于 ${new Date(meta.builtAt).toLocaleString('zh-CN')}`;
  }
})();
