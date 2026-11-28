// 站点接口层：URL 构造、请求、错误分类、并发池与全库爬取。
// 只用全局 fetch / URL，不依赖 chrome 或 DOM，因此可在 Node 中复用于接口自检。

export const DEFAULT_ORIGIN = 'https://wlxx.mo-hen.com';
export const API_PATH = '/wlxx/home/mpcmd.ashx';
export const SITE_PATH = '/wlxx/home/stuspace/';

export class ApiError extends Error {
  constructor(message, { code = 'api', status = 0, url = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.url = url;
  }
}

export class AuthError extends ApiError {
  constructor(message = '帐号验证错误，请重新登录', info = {}) {
    super(message, { code: 'auth', status: 401, ...info });
    this.name = 'AuthError';
  }
}

export class NetworkError extends ApiError {
  constructor(message, info = {}) {
    super(message, { code: 'network', ...info });
    this.name = 'NetworkError';
  }
}

export function apiUrl(origin, mode, params = {}) {
  const base = new URL(API_PATH, origin || DEFAULT_ORIGIN);
  base.searchParams.set('cmd', 'MySpace');
  base.searchParams.set('mode', mode);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    base.searchParams.set(k, String(v));
  }
  return base.toString();
}

export function downloadUrl(origin, id, key) {
  return apiUrl(origin, 'download', { id, key });
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('已取消', 'AbortError'));
        },
        { once: true },
      );
    }
  });
}

async function requestJson(url, { signal, retries = 2, retryDelay = 500 } = {}) {
  let attempt = 0;
  let lastError = null;
  for (;;) {
    try {
      const res = await fetch(url, {
        signal,
        headers: { Accept: 'application/json, text/plain, */*' },
      });
      if (res.status === 401) throw new AuthError(undefined, { url });
      if (!res.ok) {
        throw new ApiError(`服务器返回 HTTP ${res.status}`, {
          code: 'http',
          status: res.status,
          url,
        });
      }
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new ApiError('返回内容不是有效的 JSON（可能被登录页拦截）', {
          code: 'parse',
          status: res.status,
          url,
        });
      }
      // 站点把 result 作为字符串返回（成功为 "0"），旧接口也可能返回数字
      if (json && json.result !== undefined && json.result !== null && Number(json.result) !== 0) {
        const detail =
          typeof json.data === 'string'
            ? json.data
            : `接口返回 result=${json.result}`;
        if (Number(json.result) === -1) throw new AuthError(detail, { url });
        throw new ApiError(detail, { code: 'result', url });
      }
      return json;
    } catch (e) {
      if (e instanceof AuthError || e.name === 'AbortError') throw e;
      lastError =
        e instanceof ApiError
          ? e
          : new NetworkError(e && e.message ? e.message : String(e), { url });
      // 明确的业务错误与 4xx 不重试
      if (lastError.code === 'parse' || lastError.code === 'result') throw lastError;
      if (lastError.status && lastError.status < 500) throw lastError;
      attempt += 1;
      if (attempt > retries) throw lastError;
      await delay(retryDelay * attempt, signal);
    }
  }
}

/** 年级 / 学科根目录列表（156 条，同一 grade 名称对应 13 个学科） */
export async function getGradeSubList({ origin = DEFAULT_ORIGIN, key, signal, retries } = {}) {
  if (!key) throw new AuthError('缺少 key');
  const url = apiUrl(origin, 'getGradeSubList', { _sort: 'name', key });
  const json = await requestJson(url, { signal, retries });
  if (!Array.isArray(json.data)) throw new ApiError('目录列表格式异常', { code: 'result', url });
  return json.data;
}

/** 某目录下的直接子项（目录 type=0 / 文件 type=1），无分页 */
export async function getChild({ origin = DEFAULT_ORIGIN, key, pid, signal, retries } = {}) {
  if (!key) throw new AuthError('缺少 key');
  if (!pid) throw new ApiError('缺少目录 id', { code: 'param' });
  const url = apiUrl(origin, 'getChild', { pid, rand: Math.random(), key });
  const json = await requestJson(url, { signal, retries });
  return Array.isArray(json.data) ? json.data : [];
}

/** HEAD 预检：校验 key 与文件是否存在，不传输正文 */
export async function probeFile({ origin = DEFAULT_ORIGIN, key, id, signal } = {}) {
  const url = downloadUrl(origin, id, key);
  let res;
  try {
    res = await fetch(url, { method: 'HEAD', signal });
  } catch (e) {
    throw new NetworkError(e.message || '网络请求失败', { url });
  }
  if (res.status === 401) throw new AuthError(undefined, { url });
  return {
    ok: res.ok,
    status: res.status,
    size: Number(res.headers.get('content-length')) || null,
    acceptRanges: (res.headers.get('accept-ranges') || '').toLowerCase() === 'bytes',
    url,
  };
}

/** 并发映射，保持结果顺序；支持 AbortSignal */
export async function mapLimit(items, limit, worker, { signal } = {}) {
  const list = Array.from(items);
  const results = new Array(list.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, async () => {
    for (;;) {
      if (signal && signal.aborted) throw new DOMException('已取消', 'AbortError');
      const index = cursor;
      cursor += 1;
      if (index >= list.length) return;
      results[index] = await worker(list[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 全库爬取（BFS）。通过 onDir / onFile 回调把结果交给调用方（管理页写 IndexedDB，smoke 脚本只统计）。
 * 返回统计：目录数、文件数、总字节、错误列表、耗时。
 */
export async function crawlLibrary({
  origin = DEFAULT_ORIGIN,
  key,
  concurrency = 8,
  maxDepth = 12,
  signal,
  onDir = async () => {},
  onFile = async () => {},
  onProgress = () => {},
  retries = 2,
} = {}) {
  const startedAt = Date.now();
  const stats = { dirs: 0, files: 0, bytes: 0, errors: [], startedAt, durationMs: 0 };
  const roots = await getGradeSubList({ origin, key, signal, retries });

  const queue = [];
  const seen = new Set();

  for (const raw of roots) {
    const grade = raw.name || '';
    const subject = raw.label || '';
    const dir = {
      id: raw._id,
      pid: raw.pid || '',
      name: subject || grade,
      grade,
      subject,
      path: [grade, subject].filter(Boolean),
      depth: 1,
      nodes: Number(raw.nodes) || 0,
      size: Number(raw.size) || 0,
    };
    stats.dirs += 1;
    await onDir(dir);
    if (dir.nodes > 0 && !seen.has(dir.id)) {
      seen.add(dir.id);
      queue.push(dir);
    }
  }

  let dirsDone = 0;
  const tick = () => {
    onProgress({
      dirsDone,
      dirsQueued: queue.length,
      dirs: stats.dirs,
      files: stats.files,
      bytes: stats.bytes,
      elapsedMs: Date.now() - startedAt,
    });
  };
  tick();

  const worker = async () => {
    for (;;) {
      if (signal && signal.aborted) throw new DOMException('已取消', 'AbortError');
      const dir = queue.shift();
      if (!dir) return;
      let children;
      try {
        children = await getChild({ origin, key, pid: dir.id, signal, retries });
      } catch (e) {
        if (e.name === 'AbortError' || e instanceof AuthError) throw e;
        stats.errors.push({ pid: dir.id, path: dir.path.join('/'), message: e.message });
        dirsDone += 1;
        tick();
        continue;
      }
      for (const child of children) {
        if (Number(child.type) === 0) {
          const sub = {
            id: child._id,
            pid: dir.id,
            name: child.name || '',
            grade: dir.grade,
            subject: dir.subject,
            path: dir.path.concat(child.name || ''),
            depth: dir.depth + 1,
            nodes: Number(child.nodes) || 0,
            size: Number(child.size) || 0,
          };
          stats.dirs += 1;
          await onDir(sub);
          if (sub.nodes > 0 && sub.depth <= maxDepth && !seen.has(sub.id)) {
            seen.add(sub.id);
            queue.push(sub);
          }
        } else {
          const file = {
            id: child._id,
            name: child.name || '',
            size: Number(child.size) || 0,
            md5: child.MD5 || '',
            exttype: child.exttype ?? null,
            icon: child.icon || '',
            creator: (child.creator && child.creator.name) || '',
            createDate: child.createDate || '',
            updateDate: child.updateDate || '',
            pid: dir.id,
            grade: dir.grade,
            subject: dir.subject,
            path: dir.path,
          };
          stats.files += 1;
          stats.bytes += file.size;
          await onFile(file);
        }
      }
      dirsDone += 1;
      tick();
    }
  };

  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(concurrency, 16)) }, () => worker()),
  );

  stats.durationMs = Date.now() - startedAt;
  tick();
  return stats;
}
