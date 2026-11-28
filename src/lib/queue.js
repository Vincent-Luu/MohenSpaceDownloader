// 纯函数：下载任务筛选与并发队列。不依赖 chrome / DOM，可在 Node 中测试。

/** 去掉已下载 / 批次内重复 / 大小未知的条目 */
export function filterPending(items, { downloadedIds = new Set(), downloadedMd5 = new Set() } = {}) {
  const pending = [];
  const skipped = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || !item.id) {
      skipped.push({ item, reason: 'missing-id' });
      continue;
    }
    if (seen.has(item.id)) {
      skipped.push({ item, reason: 'duplicate' });
      continue;
    }
    seen.add(item.id);
    if (downloadedIds.has(item.id)) {
      skipped.push({ item, reason: 'downloaded' });
      continue;
    }
    if (item.md5 && downloadedMd5.has(item.md5)) {
      skipped.push({ item, reason: 'same-md5' });
      continue;
    }
    pending.push(item);
  }
  return { pending, skipped };
}

/**
 * 下载队列：并发上限 + 启动间隔，失败不阻塞其余任务。
 * start(item) 返回 Promise；onChange(entry) 每次状态变化回调。
 */
export class DownloadQueue {
  constructor({ concurrency = 3, gapMs = 250, start, onChange = () => {} } = {}) {
    if (typeof start !== 'function') throw new Error('DownloadQueue 需要 start 函数');
    this.concurrency = Math.max(1, concurrency);
    this.gapMs = Math.max(0, gapMs);
    this.start = start;
    this.onChange = onChange;
    this.entries = new Map();
    this._order = [];
    this.running = false;
    this.aborted = false;
  }

  add(items) {
    let added = 0;
    for (const item of items) {
      if (!item || !item.id || this.entries.has(item.id)) continue;
      const entry = { item, status: 'queued', error: null, result: null, at: Date.now() };
      this.entries.set(item.id, entry);
      this._order.push(entry);
      added += 1;
      this.onChange(entry);
    }
    return added;
  }

  get stats() {
    const stats = { queued: 0, active: 0, done: 0, failed: 0, total: this.entries.size };
    for (const entry of this.entries.values()) {
      if (entry.status === 'queued') stats.queued += 1;
      else if (entry.status === 'active') stats.active += 1;
      else if (entry.status === 'done') stats.done += 1;
      else if (entry.status === 'failed') stats.failed += 1;
    }
    return stats;
  }

  get isRunning() {
    return this.running;
  }

  abort() {
    this.aborted = true;
  }

  #takeQueued() {
    for (const entry of this._order) {
      if (entry.status === 'queued') return entry;
    }
    return null;
  }

  async #worker() {
    for (;;) {
      if (this.aborted) return;
      const entry = this.#takeQueued();
      if (!entry) return;
      entry.status = 'active';
      entry.startedAt = Date.now();
      this.onChange(entry);
      try {
        entry.result = await this.start(entry.item);
        entry.status = 'done';
        entry.finishedAt = Date.now();
      } catch (e) {
        entry.status = 'failed';
        entry.error = (e && e.message) || String(e);
        entry.finishedAt = Date.now();
      }
      this.onChange(entry);
      if (this.gapMs) await new Promise((r) => setTimeout(r, this.gapMs));
    }
  }

  async run() {
    if (this.running) return this._runningPromise;
    this.running = true;
    this.aborted = false;
    this._runningPromise = Promise.all(
      Array.from({ length: this.concurrency }, () => this.#worker()),
    ).finally(() => {
      this.running = false;
    });
    return this._runningPromise;
  }
}
