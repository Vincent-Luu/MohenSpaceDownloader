// 管理页：建立索引、搜索筛选、批量下载。
import {
  AuthError,
  DEFAULT_ORIGIN,
  SITE_PATH,
  crawlLibrary,
} from '../lib/api.js';
import {
  clearLibrary,
  getAllFiles,
  getDir,
  getDownloads,
  getMeta,
  putDirs,
  putDownload,
  putFiles,
  setMeta,
} from '../lib/db.js';
import { buildDownloadPath, debounce, extOf, formatDate, formatDuration, formatSize, parseKeyInput } from '../lib/format.js';
import {
  facets,
  filterFiles,
  highlight,
  parseTokens,
  prepareRecord,
  sortFiles,
  summarize,
  windowSlice,
} from '../lib/search.js';
import { DownloadQueue, filterPending } from '../lib/queue.js';

const ROW_HEIGHT = 46;
const BATCH_SIZE = 80;

const el = {};
for (const id of [
  'index-status', 'btn-open-site', 'btn-settings', 'btn-build', 'btn-cancel',
  'setup', 'key-input', 'btn-save-key', 'setup-error',
  'progress-panel', 'progress-text', 'progress-eta', 'progress-bar',
  'search', 'sort', 'filter-grades', 'filter-subjects', 'filter-exts',
  'size-filter', 'date-filter', 'btn-reset-filters',
  'result-summary', 'select-all', 'btn-download-selected',
  'list-viewport', 'list-inner', 'list-empty', 'list-empty-text',
  'queue-panel', 'queue-stats', 'btn-queue-toggle', 'btn-queue-retry', 'queue-body',
  'toast',
]) {
  el[id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
}

const state = {
  origin: DEFAULT_ORIGIN,
  key: '',
  meta: null,
  files: [],
  byId: new Map(),
  filtered: [],
  selected: new Set(),
  filters: {
    tokens: [],
    grades: [],
    subjects: [],
    exts: [],
    minSize: null,
    maxSize: null,
    from: null,
    to: null,
    sort: 'relevance',
  },
  available: { grades: [], subjects: [], exts: [] },
  dupMd5: new Set(),
  downloadedIds: new Set(),
  downloadedMd5: new Set(),
  downloading: new Map(), // fileId -> {downloadId, received, total, state, name}
  byDownloadId: new Map(),
  building: false,
  abort: null,
  lastStart: -1,
  queueCollapsed: false,
  validatedAt: 0,
};

// ---------- 基础工具 ----------

function toast(message, isError = false, timeout = 2600) {
  el.toast.textContent = message;
  el.toast.classList.toggle('error', isError);
  el.toast.classList.remove('hidden');
  requestAnimationFrame(() => el.toast.classList.add('show'));
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    el.toast.classList.remove('show');
    setTimeout(() => el.toast.classList.add('hidden'), 220);
  }, timeout);
}

function sendMessage(message) {
  return chrome.runtime.sendMessage(message).catch((e) => ({
    ok: false,
    error: (e && e.message) || '扩展后台无响应',
  }));
}

function fileIcon(ext) {
  const span = document.createElement('span');
  span.className = 'file-icon';
  span.textContent = (ext || 'file').slice(0, 4).toUpperCase();
  return span;
}

function siteUrl() {
  const base = `${state.origin}${SITE_PATH}index.html`;
  return `${base}?key=${encodeURIComponent(state.key)}#/space`;
}

// ---------- 索引状态 ----------

function renderStatus() {
  const meta = state.meta;
  if (!meta || !meta.files || !meta.builtAt) {
    el.indexStatus.textContent = '尚未建立索引';
  } else {
    const when = new Date(meta.builtAt);
    el.indexStatus.textContent =
      `${meta.files.toLocaleString('zh-CN')} 个文件 · ${formatSize(meta.bytes)} · ` +
      `${meta.dirs.toLocaleString('zh-CN')} 个目录 · 更新于 ${when.toLocaleString('zh-CN')}`;
  }
}

// ---------- 筛选控件 ----------

function renderFacets() {
  const build = (container, items, key, allLabel) => {
    container.replaceChildren();
    if (!items.length) return;
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'chip' + (state.filters[key].length ? '' : ' active');
    all.textContent = allLabel;
    all.addEventListener('click', () => {
      state.filters[key] = [];
      renderFacets();
      applyFilters();
    });
    container.appendChild(all);

    for (const item of items) {
      const chip = document.createElement('button');
      chip.type = 'button';
      const active = state.filters[key].includes(item.value);
      chip.className = 'chip' + (active ? ' active' : '');
      chip.appendChild(document.createTextNode(item.value || '无扩展名'));
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = String(item.count);
      chip.appendChild(count);
      chip.addEventListener('click', () => {
        const list = state.filters[key];
        const index = list.indexOf(item.value);
        if (index >= 0) list.splice(index, 1);
        else list.push(item.value);
        renderFacets();
        applyFilters();
      });
      container.appendChild(chip);
    }
  };
  build(el.filterGrades, state.available.grades, 'grades', '全部年级');
  build(el.filterSubjects, state.available.subjects, 'subjects', '全部学科');
  build(el.filterExts, state.available.exts, 'exts', '全部类型');
}

function readSizeFilter() {
  const value = el.sizeFilter.value;
  if (!value) return { minSize: null, maxSize: null };
  const [min, max] = value.split('-');
  return {
    minSize: min ? Number(min) : null,
    maxSize: max ? Number(max) : null,
  };
}

function readDateFilter() {
  const value = el.dateFilter.value;
  const now = Date.now();
  const day = 86400000;
  if (value === '365') return { from: now - 365 * day, to: null };
  if (value === '1095') return { from: now - 1095 * day, to: null };
  if (value === 'older') return { from: null, to: now - 1095 * day };
  return { from: null, to: null };
}

// ---------- 过滤与渲染 ----------

function applyFilters() {
  const { minSize, maxSize } = readSizeFilter();
  const dateRange = readDateFilter();
  state.filters.minSize = minSize;
  state.filters.maxSize = maxSize;
  state.filters.from = dateRange.from;
  state.filters.to = dateRange.to;

  const filtered = filterFiles(state.files, state.filters);
  state.filtered = sortFiles(filtered, { sort: state.filters.sort, tokens: state.filters.tokens });

  const summary = summarize(state.filtered);
  if (!state.files.length) {
    el.resultSummary.textContent = '尚未建立索引';
  } else if (!state.filters.tokens.length && !hasActiveFilters()) {
    el.resultSummary.textContent = `共 ${summary.count.toLocaleString('zh-CN')} 个文件 · ${formatSize(summary.bytes)}`;
  } else {
    el.resultSummary.textContent =
      `命中 ${summary.count.toLocaleString('zh-CN')} 个文件 · ${formatSize(summary.bytes)}` +
      `（全库 ${state.files.length.toLocaleString('zh-CN')} 个）`;
  }

  el.selectAll.checked =
    state.filtered.length > 0 && state.filtered.every((f) => state.selected.has(f.id));
  el.btnDownloadSelected.disabled = state.selected.size === 0;
  el.btnDownloadSelected.textContent = state.selected.size
    ? `下载所选（${state.selected.size}）`
    : '下载所选';
  state.lastStart = -1;
  renderList(true);
  renderEmptyState();
}

function hasActiveFilters() {
  const f = state.filters;
  return Boolean(
    f.grades.length || f.subjects.length || f.exts.length ||
    f.minSize !== null || f.maxSize !== null || f.from !== null || f.to !== null,
  );
}

function renderEmptyState() {
  if (state.files.length === 0) {
    el.listEmpty.classList.remove('hidden');
    el.listEmptyText.textContent = state.building ? '正在建立索引…' : '还没有索引数据，先点右上角「建立索引」';
  } else if (state.filtered.length === 0) {
    el.listEmpty.classList.remove('hidden');
    el.listEmptyText.textContent = '没有匹配的文件，试试换个关键词或重置筛选';
  } else {
    el.listEmpty.classList.add('hidden');
  }
}

function createRow(file, index) {
  const row = document.createElement('div');
  row.className = 'row' + (state.selected.has(file.id) ? ' selected' : '');
  row.style.top = `${index * ROW_HEIGHT}px`;
  row.dataset.id = file.id;

  const check = document.createElement('input');
  check.type = 'checkbox';
  check.checked = state.selected.has(file.id);
  check.addEventListener('change', () => {
    if (check.checked) state.selected.add(file.id);
    else state.selected.delete(file.id);
    row.classList.toggle('selected', check.checked);
    el.btnDownloadSelected.disabled = state.selected.size === 0;
    el.btnDownloadSelected.textContent = state.selected.size
      ? `下载所选（${state.selected.size}）`
      : '下载所选';
  });

  const nameCell = document.createElement('div');
  nameCell.className = 'name-cell';
  nameCell.appendChild(fileIcon(file.ext));
  const name = document.createElement('span');
  name.className = 'file-name';
  name.title = `${file.pathText}\n大小：${formatSize(file.size)}\n更新：${formatDate(file.updateDate)}`;
  for (const part of highlight(file.name, state.filters.tokens)) {
    if (part.hit) {
      const mark = document.createElement('mark');
      mark.textContent = part.text;
      name.appendChild(mark);
    } else {
      name.appendChild(document.createTextNode(part.text));
    }
  }
  nameCell.appendChild(name);

  if (state.downloadedIds.has(file.id)) {
    const badge = document.createElement('span');
    badge.className = 'badge done';
    badge.textContent = '已下载';
    nameCell.appendChild(badge);
  } else if (state.downloading.has(file.id)) {
    const badge = document.createElement('span');
    badge.className = 'badge dl';
    badge.textContent = '下载中';
    nameCell.appendChild(badge);
  }
  if (state.dupMd5.has(file.md5)) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = '重复';
    nameCell.appendChild(badge);
  }

  const pathCell = document.createElement('span');
  pathCell.className = 'path-cell';
  pathCell.textContent = (file.path || []).join(' / ');
  pathCell.title = pathCell.textContent;

  const sizeCell = document.createElement('span');
  sizeCell.className = 'num';
  sizeCell.textContent = formatSize(file.size);

  const dateCell = document.createElement('span');
  dateCell.className = 'num date-cell';
  dateCell.textContent = formatDate(file.updateDate || file.createDate);

  const actions = document.createElement('div');
  actions.className = 'row-actions';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-btn';
  button.title = `下载到 ${buildDownloadPath({ path: file.path, name: file.name })}`;
  button.innerHTML =
    '<svg viewBox="0 0 24 24"><path d="M12 3a1 1 0 0 1 1 1v9.6l3.3-3.3 1.4 1.4-5.7 5.7-5.7-5.7 1.4-1.4L11 13.6V4a1 1 0 0 1 1-1zM5 19h14v2H5z"/></svg>';
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    downloadFiles([file]);
  });
  actions.appendChild(button);

  row.append(check, nameCell, pathCell, sizeCell, dateCell, actions);

  const progress = state.downloading.get(file.id);
  if (progress) {
    const bar = document.createElement('div');
    bar.className = 'row-progress';
    bar.style.width = `${progress.percent || 0}%`;
    row.appendChild(bar);
  }

  row.addEventListener('dblclick', () => downloadFiles([file]));
  return row;
}

function renderList(force = false) {
  const list = state.filtered;
  const viewport = el.listViewport;
  const slice = windowSlice(list, {
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.clientHeight || 600,
    rowHeight: ROW_HEIGHT,
    overscan: 6,
  });
  el.listInner.style.height = `${slice.totalHeight}px`;
  if (!force && slice.start === state.lastStart && slice.end === state.lastEnd) return;
  state.lastStart = slice.start;
  state.lastEnd = slice.end;
  const frag = document.createDocumentFragment();
  slice.rows.forEach((file, i) => frag.appendChild(createRow(file, slice.start + i)));
  el.listInner.replaceChildren(frag);
}

function updateDownloadBadges(fileId) {
  const row = el.listInner.querySelector(`.row[data-id="${CSS.escape(fileId)}"]`);
  if (!row) return;
  const progress = state.downloading.get(fileId);
  let bar = row.querySelector('.row-progress');
  if (progress && !progress.done) {
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'row-progress';
      row.appendChild(bar);
    }
    bar.style.width = `${progress.percent || 0}%`;
  } else if (bar) {
    bar.remove();
  }
}

// ---------- 索引构建 ----------

async function ensureKey() {
  if (state.key) return true;
  const input = el.keyInput.value;
  return saveKey(input);
}

async function saveKey(raw) {
  const parsed = parseKeyInput(raw);
  if (!parsed.key) {
    el.setupError.textContent = '没识别到 key，请粘贴完整链接或 key 本身';
    return false;
  }
  el.setupError.textContent = '正在校验…';
  const result = await sendMessage({
    type: 'validateKey',
    origin: parsed.origin || state.origin,
    key: parsed.key,
  });
  if (!result || !result.ok) {
    el.setupError.textContent = (result && result.error) || 'key 校验失败';
    return false;
  }
  state.key = parsed.key;
  state.origin = parsed.origin || state.origin;
  state.validatedAt = Date.now();
  el.setupError.textContent = '';
  el.setup.classList.add('hidden');
  await setMeta({ k: 'config', origin: state.origin, key: state.key, savedAt: Date.now() });
  toast(`key 校验通过（${result.roots} 个根目录）`);
  await applyPreset();
  return true;
}

async function buildIndex() {
  if (state.building) return;
  if (!(await ensureKey())) {
    el.setup.classList.remove('hidden');
    return;
  }
  if (state.meta && state.meta.files) {
    const ok = confirm(
      `将重新建立索引并覆盖当前 ${state.meta.files} 条记录（约 1–2 分钟，请保持本页打开）。继续？`,
    );
    if (!ok) return;
  }

  state.building = true;
  state.abort = new AbortController();
  el.btnBuild.classList.add('hidden');
  el.btnCancel.classList.remove('hidden');
  el.progressPanel.classList.remove('hidden');
  el.progressBar.style.width = '0%';
  el.progressText.textContent = '正在读取目录结构…';
  el.progressEta.textContent = '';
  el.indexStatus.textContent = '索引构建中…';

  await clearLibrary();
  state.files = [];
  state.byId.clear();
  state.selected.clear();
  applyFilters();

  const startedAt = Date.now();
  let dirs = 0;
  let filesCount = 0;
  let bytes = 0;
  let dirBuffer = [];
  let fileBuffer = [];
  let flushChain = Promise.resolve();

  // 用 splice 取出当前批次，避免 await 期间新到的记录随数组被整体丢弃
  const flush = () => {
    flushChain = flushChain.then(async () => {
      const dirsBatch = dirBuffer.splice(0, dirBuffer.length);
      const filesBatch = fileBuffer.splice(0, fileBuffer.length);
      if (dirsBatch.length) await putDirs(dirsBatch);
      if (filesBatch.length) await putFiles(filesBatch);
    });
    return flushChain;
  };

  const renderProgress = () => {
    const elapsed = Date.now() - startedAt;
    const done = dirs;
    const total = done + (state._queued || 0);
    const percent = total ? Math.min(99, Math.round((done / total) * 100)) : 0;
    el.progressBar.style.width = `${percent}%`;
    el.progressText.textContent =
      `已处理 ${done.toLocaleString('zh-CN')} 个目录 · 发现 ${filesCount.toLocaleString('zh-CN')} 个文件 · ${formatSize(bytes)}`;
    const rate = elapsed > 0 ? (filesCount / (elapsed / 1000)).toFixed(0) : '0';
    el.progressEta.textContent = `已用时 ${formatDuration(elapsed)} · 约 ${rate} 个文件/秒`;
  };

  try {
    const stats = await crawlLibrary({
      origin: state.origin,
      key: state.key,
      concurrency: 8,
      signal: state.abort.signal,
      onDir: async (dir) => {
        dirs += 1;
        dirBuffer.push({ ...dir, pathText: dir.path.join('/') });
        if (dirBuffer.length >= BATCH_SIZE) await flush();
        if (dirs % 20 === 0) renderProgress();
      },
      onFile: async (file) => {
        filesCount += 1;
        bytes += file.size;
        fileBuffer.push({
          ...file,
          ext: extOf(file.name),
          pathText: file.path.concat(file.name).join('/'),
          indexedAt: Date.now(),
        });
        if (fileBuffer.length >= BATCH_SIZE) await flush();
        if (filesCount % 200 === 0) renderProgress();
      },
      onProgress: (p) => {
        state._queued = p.dirsQueued;
        renderProgress();
      },
    });
    await flush();
    await setMeta({
      k: 'index',
      origin: state.origin,
      key: state.key,
      status: 'done',
      builtAt: Date.now(),
      files: stats.files,
      dirs: stats.dirs,
      bytes: stats.bytes,
      durationMs: stats.durationMs,
      errors: stats.errors.slice(0, 20),
    });
    state.meta = await getMeta('index');
    await loadFiles();
    el.progressBar.style.width = '100%';
    el.progressText.textContent =
      `完成：${stats.files.toLocaleString('zh-CN')} 个文件 · ${formatDuration(stats.durationMs)}`;
    toast(`索引完成：${stats.files} 个文件，用时 ${formatDuration(stats.durationMs)}`);
    if (stats.errors.length) {
      toast(`有 ${stats.errors.length} 个目录抓取失败，可稍后重建`, true, 4200);
    }
  } catch (e) {
    await flush();
    if (e.name === 'AbortError') {
      await setMeta({
        k: 'index',
        origin: state.origin,
        key: state.key,
        status: 'aborted',
        builtAt: 0,
        files: filesCount,
        dirs,
        bytes,
        durationMs: Date.now() - startedAt,
      });
      toast('已取消，已抓取的记录已保留（可重新建立索引）');
    } else if (e instanceof AuthError) {
      el.setup.classList.remove('hidden');
      el.setupError.textContent = 'key 已失效，请重新粘贴站点链接';
      toast('key 已失效，请重新粘贴站点链接', true, 4200);
    } else {
      toast(`建立索引失败：${e.message}`, true, 4200);
      await setMeta({
        k: 'index',
        origin: state.origin,
        key: state.key,
        status: 'error',
        builtAt: 0,
        files: filesCount,
        dirs,
        bytes,
        lastError: e.message,
      });
    }
    state.meta = await getMeta('index');
    await loadFiles();
  } finally {
    state.building = false;
    state.abort = null;
    el.btnBuild.classList.remove('hidden');
    el.btnCancel.classList.add('hidden');
    setTimeout(() => el.progressPanel.classList.add('hidden'), 2500);
    renderStatus();
  }
}

// ---------- 数据加载 ----------

async function loadFiles() {
  const files = await getAllFiles();
  state.files = files.map(prepareRecord);
  state.byId = new Map(files.map((f) => [f.id, f]));

  const md5Count = new Map();
  for (const f of files) {
    if (f.md5) md5Count.set(f.md5, (md5Count.get(f.md5) || 0) + 1);
  }
  state.dupMd5 = new Set([...md5Count.entries()].filter(([, n]) => n > 1).map(([m]) => m));

  state.available = facets(state.files);
  renderStatus();
  renderFacets();
  applyFilters();
}

async function loadDownloads() {
  const records = await getDownloads();
  for (const r of records) {
    state.downloadedIds.add(r.id);
    if (r.md5) state.downloadedMd5.add(r.md5);
  }
}

// ---------- 下载 ----------

async function validateBeforeDownload() {
  if (Date.now() - state.validatedAt < 5 * 60 * 1000) return true;
  const result = await sendMessage({ type: 'validateKey', origin: state.origin, key: state.key });
  if (!result || !result.ok) {
    toast((result && result.error) || 'key 校验失败', true, 4200);
    return false;
  }
  state.validatedAt = Date.now();
  return true;
}

async function downloadFiles(items) {
  if (!items.length) return;
  if (!state.key) {
    el.setup.classList.remove('hidden');
    toast('请先保存并校验 key', true);
    return;
  }
  if (!(await validateBeforeDownload())) return;

  const { pending, skipped } = filterPending(items, {
    downloadedIds: state.downloadedIds,
    downloadedMd5: state.downloadedMd5,
  });
  if (skipped.length) {
    const byReason = skipped.reduce((acc, s) => {
      acc[s.reason] = (acc[s.reason] || 0) + 1;
      return acc;
    }, {});
    const parts = [];
    if (byReason.downloaded) parts.push(`${byReason.downloaded} 个已下载过`);
    if (byReason['same-md5']) parts.push(`${byReason['same-md5']} 个内容重复`);
    if (byReason.duplicate) parts.push(`${byReason.duplicate} 个重复选择`);
    if (parts.length) toast(`已跳过：${parts.join('、')}`);
  }
  if (!pending.length) return;

  if (pending.length > 1) {
    const totalBytes = pending.reduce((sum, f) => sum + (f.size || 0), 0);
    const ok = confirm(
      `即将下载 ${pending.length} 个文件，共 ${formatSize(totalBytes)}。\n` +
        '保存位置：Chrome 默认下载目录下的「墨痕资源」文件夹。\n继续？',
    );
    if (!ok) return;
  }

  for (const item of pending) {
    state.downloading.set(item.id, {
      percent: 0,
      received: 0,
      total: item.size || 0,
      state: 'queued',
      name: item.name,
      md5: item.md5 || '',
    });
  }
  renderList(true);
  el.queuePanel.classList.remove('hidden');

  const queue = new DownloadQueue({
    concurrency: 3,
    gapMs: 250,
    start: async (item) => {
      const result = await sendMessage({
        type: 'download',
        origin: state.origin,
        key: state.key,
        files: [{ id: item.id, name: item.name, path: item.path || [] }],
      });
      if (!result || !result.ok) {
        throw new Error((result && result.error) || '启动下载失败');
      }
      const entry = result.downloadIds && result.downloadIds[0];
      if (entry) {
        const progress = state.downloading.get(item.id);
        progress.downloadId = entry.downloadId;
        progress.state = 'in_progress';
        state.byDownloadId.set(entry.downloadId, item.id);
      }
      return entry;
    },
    onChange: (entry) => {
      const progress = state.downloading.get(entry.item.id);
      if (progress && entry.status === 'failed') {
        progress.state = 'failed';
        progress.error = entry.error;
      }
      renderQueue();
    },
  });

  queue.add(pending);
  renderQueue();
  await queue.run();

  const stats = queue.stats;
  if (stats.failed) {
    toast(`${stats.failed} 个文件启动失败，可在下方重试`, true, 4200);
  } else {
    toast(`已提交 ${stats.done} 个下载任务`);
  }
  renderQueue();
  renderList(true);
}

function renderQueue() {
  const entries = [...state.downloading.entries()];
  if (!entries.length) {
    el.queuePanel.classList.add('hidden');
    return;
  }
  el.queuePanel.classList.remove('hidden');
  const active = entries.filter(([, p]) => p.state === 'in_progress' || p.state === 'queued');
  const finished = entries.filter(([, p]) => p.state === 'complete' || p.state === 'done');
  const failed = entries.filter(([, p]) => p.state === 'interrupted' || p.state === 'failed');
  el.queueStats.textContent =
    `${active.length} 进行中 · ${finished.length} 已完成 · ${failed.length} 失败`;

  el.btnQueueRetry.classList.toggle('hidden', failed.length === 0);

  if (state.queueCollapsed) {
    el.queueBody.classList.add('hidden');
    return;
  }
  el.queueBody.classList.remove('hidden');

  const rows = [...failed, ...active].slice(0, 40);
  const frag = document.createDocumentFragment();
  for (const [fileId, progress] of rows) {
    const item = document.createElement('div');
    item.className = 'queue-item' + (progress.state === 'failed' || progress.state === 'interrupted' ? ' failed' : '');
    const name = document.createElement('span');
    name.className = 'qname';
    name.textContent = progress.name;
    const ratio = progress.total ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : 0;
    const status = document.createElement('span');
    status.className = 'num';
    status.textContent =
      progress.state === 'interrupted'
        ? `失败：${progress.error || '已中断'}`
        : progress.state === 'failed'
          ? `失败：${progress.error || '未知错误'}`
          : `${ratio}%`;
    item.append(name, status);
    item.dataset.fileId = fileId;
    frag.appendChild(item);
  }
  el.queueBody.replaceChildren(frag);
}

function retryFailed() {
  const failed = [...state.downloading.entries()]
    .filter(([, p]) => p.state === 'interrupted' || p.state === 'failed')
    .map(([id]) => state.byId.get(id))
    .filter(Boolean);
  if (!failed.length) return;
  for (const item of failed) state.downloading.delete(item.id);
  downloadFiles(failed);
}

// ---------- 下载进度事件 ----------

chrome.downloads.onChanged.addListener((delta) => {
  const fileId = state.byDownloadId.get(delta.id);
  if (!fileId) return;
  const progress = state.downloading.get(fileId);
  if (!progress) return;
  if (delta.state) progress.state = delta.state.current;
  if (delta.bytesReceived) progress.received = delta.bytesReceived.current;
  if (delta.totalBytes && delta.totalBytes.current) progress.total = delta.totalBytes.current;
  if (delta.error) progress.error = delta.error.current;
  progress.percent = progress.total
    ? Math.min(100, Math.round((progress.received / progress.total) * 100))
    : progress.percent;

  if (progress.state === 'complete') {
    progress.percent = 100;
    state.downloadedIds.add(fileId);
    const file = state.byId.get(fileId);
    if (file && file.md5) state.downloadedMd5.add(file.md5);
    putDownload({ id: fileId, at: Date.now(), md5: (file && file.md5) || '' });
  }
  updateDownloadBadges(fileId);
  renderQueue();
  if (progress.state === 'complete' || progress.state === 'interrupted') renderList(true);
});

// ---------- 预设（由页面面板跳转而来） ----------

async function applyPreset() {
  const params = new URLSearchParams(location.search);
  const pid = params.get('pid');
  const q = params.get('q');
  if (q) {
    el.search.value = q;
    state.filters.tokens = parseTokens(q);
  }
  if (pid) {
    const dir = await getDir(pid).catch(() => null);
    if (dir) {
      state.filters.grades = dir.grade ? [dir.grade] : [];
      state.filters.subjects = dir.subject ? [dir.subject] : [];
      const depthName = dir.path && dir.path.length > 2 ? dir.path[dir.path.length - 1] : '';
      if (depthName && depthName !== dir.subject) {
        state.filters.tokens = [depthName];
        el.search.value = depthName;
      }
      toast(`已定位到目录：${(dir.path || []).join(' / ')}`);
    }
  }
}

// ---------- 事件绑定 ----------

el.btnBuild.addEventListener('click', buildIndex);
el.btnCancel.addEventListener('click', () => {
  if (state.abort) state.abort.abort();
});
el.btnSettings.addEventListener('click', () => {
  el.setup.classList.toggle('hidden');
  if (!el.setup.classList.contains('hidden')) {
    el.keyInput.value = state.key ? `${state.origin}${SITE_PATH}index.html?key=${state.key}#/space` : '';
    el.keyInput.focus();
  }
});
el.btnSaveKey.addEventListener('click', async () => {
  if (await saveKey(el.keyInput.value)) {
    renderFacets();
    applyFilters();
  }
});
el.keyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.btnSaveKey.click();
});
el.btnOpenSite.addEventListener('click', async () => {
  if (!state.key) {
    el.setup.classList.remove('hidden');
    toast('请先保存并校验 key', true);
    return;
  }
  await chrome.tabs.create({ url: siteUrl() });
});

el.search.addEventListener(
  'input',
  debounce(() => {
    state.filters.tokens = parseTokens(el.search.value);
    applyFilters();
  }, 120),
);
el.search.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    el.search.value = '';
    state.filters.tokens = [];
    applyFilters();
  }
});

const SORT_VALUES = ['relevance', 'name', 'size', 'date'];

function setSort(value, { apply = true } = {}) {
  const next = SORT_VALUES.includes(value) ? value : 'relevance';
  state.filters.sort = next;
  for (const button of el.sort.querySelectorAll('button[data-value]')) {
    button.classList.toggle('active', button.dataset.value === next);
  }
  if (apply) applyFilters();
}

el.sort.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-value]');
  if (button) setSort(button.dataset.value);
});
el.sizeFilter.addEventListener('change', applyFilters);
el.dateFilter.addEventListener('change', applyFilters);
el.btnResetFilters.addEventListener('click', () => {
  el.search.value = '';
  el.sizeFilter.value = '';
  el.dateFilter.value = '';
  state.filters = {
    tokens: [], grades: [], subjects: [], exts: [],
    minSize: null, maxSize: null, from: null, to: null, sort: 'relevance',
  };
  setSort('relevance', { apply: false });
  renderFacets();
  applyFilters();
});

el.selectAll.addEventListener('change', () => {
  if (el.selectAll.checked) {
    for (const f of state.filtered) state.selected.add(f.id);
  } else {
    state.selected.clear();
  }
  el.btnDownloadSelected.disabled = state.selected.size === 0;
  el.btnDownloadSelected.textContent = state.selected.size
    ? `下载所选（${state.selected.size}）`
    : '下载所选';
  renderList(true);
});

el.btnDownloadSelected.addEventListener('click', () => {
  const items = [...state.selected].map((id) => state.byId.get(id)).filter(Boolean);
  downloadFiles(items);
});

el.btnQueueToggle.addEventListener('click', () => {
  state.queueCollapsed = !state.queueCollapsed;
  el.btnQueueToggle.textContent = state.queueCollapsed ? '展开' : '收起';
  renderQueue();
});
el.btnQueueRetry.addEventListener('click', retryFailed);

let scrollTick = false;
el.listViewport.addEventListener('scroll', () => {
  if (scrollTick) return;
  scrollTick = true;
  requestAnimationFrame(() => {
    scrollTick = false;
    renderList();
  });
});
window.addEventListener('resize', debounce(() => renderList(true), 120));
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== el.search) {
    e.preventDefault();
    el.search.focus();
  }
});

// ---------- 启动 ----------

async function init() {
  const config = await getMeta('config').catch(() => null);
  state.meta = await getMeta('index').catch(() => null);
  state.origin = (config && config.origin) || (state.meta && state.meta.origin) || DEFAULT_ORIGIN;
  state.key = (config && config.key) || (state.meta && state.meta.key) || '';

  const params = new URLSearchParams(location.search);
  const linkKey = parseKeyInput(params.get('key') || '');
  if (linkKey.key) state.key = linkKey.key;
  if (params.get('origin')) state.origin = params.get('origin');
  if (state.key) {
    await setMeta({ k: 'config', origin: state.origin, key: state.key, savedAt: Date.now() });
  }

  await loadDownloads();
  await loadFiles();

  if (!state.key) {
    el.setup.classList.remove('hidden');
    el.indexStatus.textContent = '请先保存 key';
  } else {
    await applyPreset();
    renderFacets();
    applyFilters();
  }

  if (params.get('autostart') === '1' && state.key && !state.files.length) {
    buildIndex();
  }
}

init().catch((e) => {
  toast(`初始化失败：${e.message}`, true, 6000);
  console.error(e);
});
