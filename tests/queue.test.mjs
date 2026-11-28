import test from 'node:test';
import assert from 'node:assert/strict';
import { DownloadQueue, filterPending } from '../src/lib/queue.js';

test('filterPending 去重与跳过已下载', () => {
  const items = [
    { id: '1', name: 'a', md5: 'M1' },
    { id: '1', name: 'a-dup', md5: 'M1' },
    { id: '2', name: 'b', md5: 'M2' },
    { id: '3', name: 'c', md5: 'M3' },
    { name: 'no-id' },
  ];
  const { pending, skipped } = filterPending(items, {
    downloadedIds: new Set(['3']),
    downloadedMd5: new Set(['M2']),
  });
  assert.deepEqual(pending.map((p) => p.id), ['1']);
  assert.deepEqual(
    skipped.map((s) => s.reason).sort(),
    ['downloaded', 'duplicate', 'missing-id', 'same-md5'],
  );
});

test('DownloadQueue 遵守并发上限并完成全部任务', async () => {
  let active = 0;
  let maxActive = 0;
  const finished = [];
  const q = new DownloadQueue({
    concurrency: 3,
    gapMs: 0,
    start: async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      finished.push(item.id);
      return { ok: true };
    },
  });
  q.add(Array.from({ length: 10 }, (_, i) => ({ id: String(i), name: `f${i}` })));
  assert.equal(q.stats.queued, 10);
  await q.run();
  assert.equal(finished.length, 10);
  assert.ok(maxActive <= 3, `并发超过上限：${maxActive}`);
  assert.deepEqual(q.stats, { queued: 0, active: 0, done: 10, failed: 0, total: 10 });
});

test('DownloadQueue 单个失败不阻塞其余任务', async () => {
  const q = new DownloadQueue({
    concurrency: 2,
    gapMs: 0,
    start: async (item) => {
      if (item.id === '2') throw new Error('磁盘已满');
      return { ok: true };
    },
  });
  q.add([{ id: '1' }, { id: '2' }, { id: '3' }]);
  await q.run();
  const stats = q.stats;
  assert.equal(stats.done, 2);
  assert.equal(stats.failed, 1);
  const failed = [...q.entries.values()].find((e) => e.item.id === '2');
  assert.equal(failed.error, '磁盘已满');
});

test('DownloadQueue 忽略重复加入与无效条目', () => {
  const q = new DownloadQueue({ concurrency: 1, start: async () => ({}) });
  assert.equal(q.add([{ id: 'a' }, { id: 'a' }, { name: 'x' }, null]), 1);
});

test('DownloadQueue onChange 先 queued 后 done', async () => {
  const states = [];
  const q = new DownloadQueue({
    concurrency: 1,
    gapMs: 0,
    start: async () => ({ id: 7 }),
    onChange: (entry) => states.push(`${entry.item.id}:${entry.status}`),
  });
  q.add([{ id: 'a' }]);
  await q.run();
  assert.deepEqual(states, ['a:queued', 'a:active', 'a:done']);
});
