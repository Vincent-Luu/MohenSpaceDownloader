// 纯函数：格式化与文件名/路径处理。不依赖 chrome / DOM，可在 Node 中测试。

export const DOWNLOAD_ROOT = '墨痕资源';

const ILLEGAL = /[<>:"/\\|?*\u0000-\u001F]/g;
const TRAILING_DOTS = /^[.\s]+|[.\s]+$/g;

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** 人类可读体积，如 1.2 GB */
export function formatSize(bytes) {
  if (bytes === null || bytes === undefined || bytes === '') return '未知';
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '未知';
  if (n < 1024) return `${Math.round(n)} B`;
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // 保留 2 位并去掉多余的 0：2 KB / 60.44 MB / 140.89 GB
  const text = value.toFixed(2).replace(/\.?0+$/, '');
  return `${text} ${SIZE_UNITS[unit]}`;
}

/** 去掉扩展名后的小写后缀，没有则空串 */
export function extOf(name) {
  const s = String(name ?? '');
  const dot = s.lastIndexOf('.');
  if (dot <= 0 || dot === s.length - 1) return '';
  const ext = s.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : '';
}

/** 单段路径净化：替换 Windows 非法字符、压缩空白、去掉首尾点与空格、限长并保留扩展名 */
export function sanitizeSegment(input, maxLen = 60) {
  let s = String(input ?? '')
    .replace(ILLEGAL, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TRAILING_DOTS, '');
  if (!s) return '未命名';
  if (s.length <= maxLen) return s;

  const ext = extOf(s);
  const suffix = ext ? `.${ext}` : '';
  const keep = Math.max(8, maxLen - suffix.length);
  return s.slice(0, keep) + suffix;
}

/**
 * 构造下载相对路径。path 为完整目录链（如 ['高一','语文','课件']），name 为文件名。
 * 结果形如 墨痕资源/高一/语文/课件/xxx.pdf
 */
export function buildDownloadPath({ path = [], name = '' } = {}, { maxDepth = 12 } = {}) {
  const dirs = (Array.isArray(path) ? path : [])
    .filter((p) => p !== undefined && p !== null && String(p).trim() !== '')
    .slice(0, maxDepth)
    .map((p) => sanitizeSegment(p));
  const parts = [DOWNLOAD_ROOT, ...dirs, sanitizeSegment(name)];
  return parts.join('/');
}

/** 若 taken 中已有同名，追加 (1) (2)…；taken 为 Set 或可 has 的集合 */
export function dedupeName(name, taken) {
  if (!taken || !taken.has(name)) return name;
  const ext = extOf(name);
  const base = ext ? name.slice(0, name.length - ext.length - 1) : name;
  for (let i = 1; i < 1000; i += 1) {
    const candidate = ext ? `${base} (${i}).${ext}` : `${base} (${i})`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base} (${Date.now()}).${ext || ''}`;
}

export function formatDate(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0) / 1000);
  if (total < 60) return `${total.toFixed(1)} 秒`;
  const m = Math.floor(total / 60);
  const s = Math.round(total % 60);
  return `${m} 分 ${s} 秒`;
}

/** 从站点链接中解析 key / origin，兼容直接粘贴纯 key */
export function parseKeyInput(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { key: '', origin: '' };
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      return { key: u.searchParams.get('key') || '', origin: u.origin };
    } catch {
      return { key: '', origin: '' };
    }
  }
  return { key: raw, origin: '' };
}

/** 简易节流 */
export function throttle(fn, wait = 200) {
  let last = 0;
  let timer = null;
  return function throttled(...args) {
    const now = Date.now();
    const remain = wait - (now - last);
    if (remain <= 0) {
      last = now;
      fn.apply(this, args);
    } else if (!timer) {
      timer = setTimeout(() => {
        last = Date.now();
        timer = null;
        fn.apply(this, args);
      }, remain);
    }
  };
}

export function debounce(fn, wait = 120) {
  let timer = null;
  return function debounced(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}
