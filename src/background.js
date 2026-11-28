// Service worker：唯一负责启动下载、校验 key、打开管理页。
import { AuthError, DEFAULT_ORIGIN, downloadUrl, getGradeSubList, probeFile } from './lib/api.js';
import { buildDownloadPath } from './lib/format.js';

const MANAGER_PATH = 'src/manager/index.html';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => sendResponse(result))
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error && error.message ? error.message : String(error),
        code: (error && error.code) || 'error',
      });
    });
  return true; // 异步响应
});

async function handleMessage(message) {
  if (!message || typeof message !== 'object') return { ok: false, error: '无效消息' };
  switch (message.type) {
    case 'ping':
      return { ok: true, version: chrome.runtime.getManifest().version };
    case 'openManager':
      return openManager(message.preset, message.q);
    case 'validateKey':
      return validateKey(message.origin, message.key);
    case 'download':
      return startDownloads(message);
    default:
      return { ok: false, error: `未知消息类型：${message.type}` };
  }
}

async function openManager(preset, q) {
  const params = new URLSearchParams();
  if (preset) {
    for (const [k, v] of Object.entries(preset)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
  }
  if (q) params.set('q', q);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  await chrome.tabs.create({ url: chrome.runtime.getURL(MANAGER_PATH) + suffix });
  return { ok: true };
}

async function validateKey(origin, key) {
  const actualOrigin = origin || DEFAULT_ORIGIN;
  try {
    const list = await getGradeSubList({ origin: actualOrigin, key, retries: 0 });
    return { ok: true, roots: list.length };
  } catch (e) {
    if (e instanceof AuthError) {
      return { ok: false, code: 'auth', error: 'key 已失效：帐号验证错误，请重新打开站点链接获取新 key' };
    }
    return { ok: false, code: e.code || 'error', error: e.message };
  }
}

/**
 * 启动下载。files: [{id, name, path?, size?}]
 * 文件名统一为 墨痕资源/<目录链>/<文件名>，由 Chrome 处理重名冲突。
 */
async function startDownloads({ origin, key, files = [], probe = false }) {
  const actualOrigin = origin || DEFAULT_ORIGIN;
  if (!key) return { ok: false, code: 'auth', error: '缺少 key' };
  if (!Array.isArray(files) || !files.length) return { ok: false, error: '没有要下载的文件' };

  if (probe && files[0]) {
    try {
      const info = await probeFile({ origin: actualOrigin, key, id: files[0].id });
      if (!info.ok) return { ok: false, error: `文件预检失败（HTTP ${info.status}）` };
    } catch (e) {
      if (e instanceof AuthError) {
        return { ok: false, code: 'auth', error: 'key 已失效：帐号验证错误，请重新获取链接' };
      }
      return { ok: false, code: e.code || 'error', error: e.message };
    }
  }

  const downloadIds = [];
  const failures = [];
  for (const file of files) {
    const filename = buildDownloadPath({ path: file.path || [], name: file.name || 'file' });
    const url = downloadUrl(actualOrigin, file.id, key);
    try {
      const downloadId = await chrome.downloads.download({
        url,
        filename,
        conflictAction: 'uniquify',
        saveAs: false,
      });
      downloadIds.push({ id: file.id, downloadId, filename });
    } catch (e) {
      failures.push({ id: file.id, error: (e && e.message) || String(e) });
    }
  }
  return {
    ok: downloadIds.length > 0,
    downloadIds,
    failures,
    error: failures.length ? `${failures.length} 个文件启动下载失败` : undefined,
  };
}
