import test from 'node:test';
import assert from 'node:assert/strict';
import {
  facets,
  filterFiles,
  highlight,
  parseTokens,
  sortFiles,
  summarize,
  windowSlice,
} from '../src/lib/search.js';

// 全部使用虚构数据，避免把真实资源名带进仓库
const files = [
  { id: '1', name: '示例讲义 第一章.pdf', pathText: '示例年级/示例学科/示例讲义 第一章.pdf', path: ['示例年级', '示例学科'], grade: '示例年级', subject: '示例学科', ext: 'pdf', size: 5242880, md5: 'aa11', updateDate: '2023-09-25T03:19:57.202Z' },
  { id: '2', name: '课堂课件 第二章.pptx', pathText: '示例年级/另一学科/课堂课件 第二章.pptx', path: ['示例年级', '另一学科'], grade: '示例年级', subject: '另一学科', ext: 'pptx', size: 1048576, md5: 'bb22', updateDate: '2024-01-01T00:00:00.000Z' },
  { id: '3', name: '教学视频 第三章.mp4', pathText: '另一个年级/示例学科/教学视频 第三章.mp4', path: ['另一个年级', '示例学科'], grade: '另一个年级', subject: '示例学科', ext: 'mp4', size: 20971520, md5: 'cc33', updateDate: '2022-05-05T00:00:00.000Z' },
];

test('parseTokens 按空白分词并小写', () => {
  assert.deepEqual(parseTokens('  示例  讲义 '), ['示例', '讲义']);
  assert.deepEqual(parseTokens(''), []);
});

test('filterFiles 支持关键词、年级、扩展名与大小', () => {
  assert.equal(filterFiles(files, { tokens: ['示例讲义'] }).length, 1);
  assert.equal(filterFiles(files, { tokens: ['pdf'] }).length, 1); // 命中的是 .pdf 扩展名
  assert.equal(filterFiles(files, { tokens: [], grades: ['另一个年级'] }).length, 1);
  assert.equal(filterFiles(files, { exts: ['mp4'] }).length, 1);
  assert.equal(filterFiles(files, { minSize: 10000000 }).length, 1);
  assert.equal(filterFiles(files, { maxSize: 2000000 }).length, 1);
  assert.equal(filterFiles(files, { tokens: ['示例年级'], subjects: ['另一学科'] }).length, 1);
});

test('filterFiles 关键词在路径中也能命中', () => {
  assert.equal(filterFiles(files, { tokens: ['示例年级'] }).length, 2);
  assert.equal(filterFiles(files, { tokens: ['aa11'] }).length, 1); // MD5 前缀
});

test('filterFiles 多词为 AND', () => {
  assert.equal(filterFiles(files, { tokens: ['示例讲义', '第一章'] }).length, 1);
  assert.equal(filterFiles(files, { tokens: ['示例讲义', '第二章'] }).length, 0);
});

test('sortFiles 排序稳定且可切换', () => {
  const bySize = sortFiles(files, { sort: 'size' });
  assert.deepEqual(bySize.map((f) => f.id), ['3', '1', '2']);
  const byDate = sortFiles(files, { sort: 'date' });
  assert.deepEqual(byDate.map((f) => f.id), ['2', '1', '3']);
  const rel = sortFiles(files, { sort: 'relevance', tokens: ['教学视频'] });
  assert.equal(rel[0].id, '3');
});

test('summarize 统计条数与总量', () => {
  assert.deepEqual(summarize(files), { count: 3, bytes: 5242880 + 1048576 + 20971520 });
  assert.deepEqual(summarize([]), { count: 0, bytes: 0 });
});

test('facets 统计可选值', () => {
  const f = facets(files);
  assert.deepEqual(f.grades.map((x) => x.value).sort(), ['另一个年级', '示例年级'].sort());
});

test('windowSlice 计算虚拟窗口', () => {
  const list = Array.from({ length: 1000 }, (_, i) => i);
  const w = windowSlice(list, { scrollTop: 440, viewportHeight: 440, rowHeight: 44, overscan: 2 });
  assert.equal(w.start, 8);
  assert.ok(w.rows.length > 0);
  assert.equal(w.totalHeight, 44000);
  const empty = windowSlice([], {});
  assert.equal(empty.rows.length, 0);
  assert.equal(empty.totalHeight, 0);
});

test('highlight 标记命中片段', () => {
  const parts = highlight('示例讲义 第一章.pdf', ['示例']);
  assert.ok(parts.some((p) => p.hit && p.text === '示例'));
  assert.equal(parts.map((p) => p.text).join(''), '示例讲义 第一章.pdf');
  assert.deepEqual(highlight('abc', []), [{ text: 'abc', hit: false }]);
});
