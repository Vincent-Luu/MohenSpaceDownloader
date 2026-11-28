import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDownloadPath,
  dedupeName,
  extOf,
  formatDate,
  formatDuration,
  formatSize,
  parseKeyInput,
  sanitizeSegment,
} from '../src/lib/format.js';

test('formatSize 输出可读单位', () => {
  assert.equal(formatSize(0), '0 B');
  assert.equal(formatSize(1023), '1023 B');
  assert.equal(formatSize(2048), '2 KB');
  assert.equal(formatSize(60 * 1024 * 1024), '60 MB');
  assert.equal(formatSize(150 * 1024 ** 3), '150 GB');
  assert.equal(formatSize(null), '未知');
  assert.equal(formatSize(-1), '未知');
});

test('extOf 提取扩展名', () => {
  assert.equal(extOf('a.PDF'), 'pdf');
  assert.equal(extOf('无扩展名'), '');
  assert.equal(extOf('.hidden'), '');
  assert.equal(extOf('a.'), '');
  assert.equal(extOf('a.b.c'), 'c');
});

test('sanitizeSegment 净化非法字符并保留中文', () => {
  assert.equal(sanitizeSegment('a/b:c*d?e"f<g>h|i'), 'a_b_c_d_e_f_g_h_i');
  assert.equal(sanitizeSegment('  数学  '), '数学');
  assert.equal(sanitizeSegment('...file.pdf.'), 'file.pdf');
  assert.equal(sanitizeSegment(''), '未命名');
  assert.equal(sanitizeSegment('a\tb\nc'), 'a_b_c');
});

test('sanitizeSegment 限长且保留扩展名', () => {
  const long = '很长的中文文件名'.repeat(20) + '.pptx';
  const out = sanitizeSegment(long, 60);
  assert.ok(out.length <= 60, `长度 ${out.length}`);
  assert.ok(out.endsWith('.pptx'));
});

test('buildDownloadPath 生成分级目录', () => {
  assert.equal(
    buildDownloadPath({ path: ['高一', '语文'], name: '笔记.pdf' }),
    '墨痕资源/高一/语文/笔记.pdf',
  );
  assert.equal(
    buildDownloadPath({ path: ['高一', '语文', '第一章'], name: 'a b.pptx' }),
    '墨痕资源/高一/语文/第一章/a b.pptx',
  );
  assert.equal(buildDownloadPath({ path: [], name: 'x.docx' }), '墨痕资源/x.docx');
  // 超深目录被截断
  const deep = Array.from({ length: 20 }, (_, i) => `d${i}`);
  const parts = buildDownloadPath({ path: deep, name: 'f.txt' }).split('/');
  assert.equal(parts.length, 1 + 12 + 1);
});

test('dedupeName 处理同名冲突', () => {
  const taken = new Set(['a.pdf', 'a (1).pdf']);
  assert.equal(dedupeName('a.pdf', taken), 'a (2).pdf');
  assert.equal(dedupeName('b.pdf', taken), 'b.pdf');
  const noExt = new Set(['abc']);
  assert.equal(dedupeName('abc', noExt), 'abc (1)');
});

test('formatDate / formatDuration', () => {
  assert.equal(formatDate('2023-09-25T03:19:57.202Z').length, 10);
  assert.equal(formatDate(''), '');
  assert.equal(formatDate('not a date'), '');
  assert.equal(formatDuration(1500), '1.5 秒');
  assert.equal(formatDuration(65000), '1 分 5 秒');
});

test('parseKeyInput 支持链接与纯 key', () => {
  const fromUrl = parseKeyInput(
    'https://example.com/wlxx/home/stuspace/index.html?key=-1234567890123456789#/space',
  );
  assert.equal(fromUrl.key, '-1234567890123456789');
  assert.equal(fromUrl.origin, 'https://example.com');
  assert.deepEqual(parseKeyInput('-123'), { key: '-123', origin: '' });
  assert.deepEqual(parseKeyInput(''), { key: '', origin: '' });
});
