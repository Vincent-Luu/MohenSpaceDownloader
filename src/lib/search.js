// 纯函数：本地搜索、筛选、排序与虚拟列表切片。不依赖 chrome / DOM。

export function parseTokens(query) {
  return String(query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** 为记录补充小写检索字段（只做一次） */
export function prepareRecord(record) {
  if (record._prepared) return record;
  record._nameLower = String(record.name ?? '').toLowerCase();
  record._pathLower = String(record.pathText ?? '').toLowerCase();
  record._md5Lower = String(record.md5 ?? '').toLowerCase();
  record._hay = `${record._nameLower}\u0000${record._pathLower}`;
  record._prepared = true;
  return record;
}

export function matchesTokens(record, tokens) {
  if (!tokens.length) return true;
  prepareRecord(record);
  for (const token of tokens) {
    if (!record._hay.includes(token) && !record._md5Lower.startsWith(token)) return false;
  }
  return true;
}

/**
 * 过滤。criteria：
 * tokens 关键词；grades/subjects/exts 多选；minSize/maxSize 字节；from/to 日期（ms）
 * 返回新数组，不修改入参。
 */
export function filterFiles(files, criteria = {}) {
  const {
    tokens = [],
    grades = [],
    subjects = [],
    exts = [],
    minSize = null,
    maxSize = null,
    from = null,
    to = null,
  } = criteria;
  const gradeSet = grades.length ? new Set(grades) : null;
  const subjectSet = subjects.length ? new Set(subjects) : null;
  const extSet = exts.length ? new Set(exts) : null;
  const result = [];
  for (const file of files) {
    if (gradeSet && !gradeSet.has(file.grade)) continue;
    if (subjectSet && !subjectSet.has(file.subject)) continue;
    if (extSet && !extSet.has(file.ext || '')) continue;
    if (minSize !== null && !(file.size >= minSize)) continue;
    if (maxSize !== null && !(file.size <= maxSize)) continue;
    if (from !== null || to !== null) {
      const t = Date.parse(file.updateDate || file.createDate || '') || 0;
      if (from !== null && t < from) continue;
      if (to !== null && t > to) continue;
    }
    if (!matchesTokens(file, tokens)) continue;
    result.push(file);
  }
  return result;
}

/** 相关度：越小越靠前（名称前缀 > 名称包含 > 仅路径命中） */
export function relevanceScore(file, tokens) {
  if (!tokens.length) return 0;
  prepareRecord(file);
  let score = 0;
  for (const token of tokens) {
    if (file._nameLower.startsWith(token)) score -= 3;
    else if (file._nameLower.includes(token)) score -= 2;
    else if (file._pathLower.includes(token)) score -= 1;
  }
  return score;
}

export function sortFiles(files, { sort = 'relevance', tokens = [] } = {}) {
  const list = files.slice();
  if (sort === 'relevance') {
    const scoreCache = new Map();
    for (const f of list) scoreCache.set(f, relevanceScore(f, tokens));
    list.sort(
      (a, b) =>
        scoreCache.get(a) - scoreCache.get(b) ||
        a.name.localeCompare(b.name, 'zh-CN') ||
        (a.pathText || '').localeCompare(b.pathText || '', 'zh-CN'),
    );
  } else if (sort === 'name') {
    list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  } else if (sort === 'size') {
    list.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name, 'zh-CN'));
  } else if (sort === 'date') {
    list.sort((a, b) => {
      const ta = Date.parse(a.updateDate || a.createDate || '') || 0;
      const tb = Date.parse(b.updateDate || b.createDate || '') || 0;
      return tb - ta || a.name.localeCompare(b.name, 'zh-CN');
    });
  }
  return list;
}

export function summarize(files) {
  let bytes = 0;
  for (const f of files) bytes += f.size || 0;
  return { count: files.length, bytes };
}

/** 过滤面板的可选值：按出现次数倒序 */
export function facets(files) {
  const grades = new Map();
  const subjects = new Map();
  const exts = new Map();
  for (const f of files) {
    if (f.grade) grades.set(f.grade, (grades.get(f.grade) || 0) + 1);
    if (f.subject) subjects.set(f.subject, (subjects.get(f.subject) || 0) + 1);
    const ext = f.ext || '';
    exts.set(ext, (exts.get(ext) || 0) + 1);
  }
  const toSorted = (map) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh-CN'))
      .map(([value, count]) => ({ value, count }));
  return { grades: toSorted(grades), subjects: toSorted(subjects), exts: toSorted(exts) };
}

/** 虚拟列表窗口切片 */
export function windowSlice(list, { scrollTop = 0, viewportHeight = 600, rowHeight = 44, overscan = 8 } = {}) {
  const total = list.length;
  if (!total) return { start: 0, end: 0, offset: 0, totalHeight: 0, rows: [] };
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const visible = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
  const end = Math.min(total, start + visible);
  return {
    start,
    end,
    offset: start * rowHeight,
    totalHeight: total * rowHeight,
    rows: list.slice(start, end),
  };
}

/** 搜索关键词高亮：返回 [{text, hit}] */
export function highlight(name, tokens) {
  if (!tokens.length) return [{ text: name, hit: false }];
  const lower = name.toLowerCase();
  const ranges = [];
  for (const token of tokens) {
    let from = 0;
    for (;;) {
      const i = lower.indexOf(token, from);
      if (i < 0) break;
      ranges.push([i, i + token.length]);
      from = i + Math.max(1, token.length);
    }
  }
  if (!ranges.length) return [{ text: name, hit: false }];
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  const out = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) out.push({ text: name.slice(cursor, s), hit: false });
    out.push({ text: name.slice(s, e), hit: true });
    cursor = e;
  }
  if (cursor < name.length) out.push({ text: name.slice(cursor), hit: false });
  return out;
}
