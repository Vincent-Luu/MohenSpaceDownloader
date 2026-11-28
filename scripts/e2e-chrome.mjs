// 端到端验证：用真实 Chrome 加载未打包扩展，跑一遍 索引 → 搜索 → 下载 → 页面面板。
// 用法： node scripts/e2e-chrome.mjs <key>
//        set CHROME_PATH=... 指定 Chrome 路径；HEADFUL=1 用有头模式
import { spawn } from 'node:child_process';
import { appendFileSync, openSync, closeSync } from 'node:fs';
import { mkdtemp, rm, mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 默认测源码目录；E2E_EXT_DIR 可指向解压后的发布包，验证产物同样可用
const EXT_DIR = process.env.E2E_EXT_DIR ? path.resolve(ROOT, process.env.E2E_EXT_DIR) : ROOT;
const CHROME =
  process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const KEY = process.argv[2] || process.env.MOHEN_KEY || '';
// 可选：站点里任意文件夹 id，用于验证页面内悬浮面板与「从面板跳转定位」
const FOLDER_ID = process.env.E2E_FOLDER_ID || '';
const PRESET_DIR_ID = process.env.E2E_PRESET_DIR_ID || FOLDER_ID;
const PORT = 9400 + (process.pid % 300);
const HEADLESS = process.env.HEADFUL !== '1';
const LOG_FILE = path.join(ROOT, 'e2e.log');
const WATCHDOG_MS = 10 * 60 * 1000;

if (!KEY) {
  console.error('缺少 key。用法：node scripts/e2e-chrome.mjs <key>');
  process.exit(2);
}

appendFileSync(LOG_FILE, `\n=== E2E 开始 ${new Date().toISOString()} port=${PORT} headless=${HEADLESS} ===\n`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(message) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${message}`;
  appendFileSync(LOG_FILE, line + '\n');
  console.log(line);
}

setTimeout(() => {
  log('看门狗超时，强制退出');
  process.exit(3);
}, WATCHDOG_MS).unref();

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else pending.resolve(msg.result);
        return;
      }
      const list = this.handlers.get(msg.method) || [];
      for (const fn of list) fn(msg);
    });
    ws.addEventListener('close', () => {
      for (const [, pending] of this.pending) {
        pending.reject(new Error('CDP 连接已关闭'));
      }
      this.pending.clear();
    });
    ws.addEventListener('error', () => {});
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error(`无法连接 ${url}`)), { once: true });
  });
  return new Cdp(ws);
}

async function waitFor(fn, { timeout = 30000, interval = 400, label = '' } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      lastError = e;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时${label ? `：${label}` : ''}${lastError ? ` (${lastError.message})` : ''}`);
}

async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send(
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true, userGesture: true },
    sessionId,
  );
  if (result.exceptionDetails) {
    const detail =
      (result.exceptionDetails.exception && result.exceptionDetails.exception.description) ||
      result.exceptionDetails.text;
    throw new Error(detail);
  }
  return result.result.value;
}

async function readMeta(sessionId, cdp) {
  return evaluate(
    cdp,
    sessionId,
    `new Promise((resolve) => {
       const r = indexedDB.open('mohen-space');
       r.onsuccess = () => {
         const db = r.result;
         if (!db.objectStoreNames.contains('meta')) { resolve(null); return; }
         const get = db.transaction('meta','readonly').objectStore('meta').get('index');
         get.onsuccess = () => resolve(get.result || null);
         get.onerror = () => resolve(null);
       };
       r.onerror = () => resolve(null);
     })`,
  );
}

async function main() {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'mohen-e2e-'));
  const downloadDir = path.join(profile, 'Downloads');
  await mkdir(downloadDir, { recursive: true });
  // 用配置文件指定下载目录（而不是 CDP 覆盖），以验证扩展给出的子目录是否被保留
  await mkdir(path.join(profile, 'Default'), { recursive: true });
  await writeFile(
    path.join(profile, 'Default', 'Preferences'),
    JSON.stringify({
      download: {
        default_directory: downloadDir,
        prompt_for_download: false,
        directory_upgrade: true,
      },
      savefile: { default_directory: downloadDir },
      profile: { exit_type: 'Normal', exited_cleanly: true },
    }),
    'utf8',
  );
  const chromeErrLog = path.join(profile, 'chrome-stderr.log');
  const errFd = openSync(chromeErrLog, 'a');

  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${PORT}`,
    `--load-extension=${EXT_DIR}`,
    `--disable-extensions-except=${EXT_DIR}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-search-engine-choice-screen',
    '--disable-gpu',
    '--window-size=1280,900',
  ];
  if (HEADLESS) args.push('--headless=new');
  args.push('about:blank');

  log(`启动 Chrome：${CHROME}`);
  const chrome = spawn(CHROME, args, { stdio: ['ignore', 'ignore', errFd] });
  const errors = [];
  let browser = null;

  try {
    await waitFor(
      async () => {
        const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
        return res.ok ? res.json() : null;
      },
      { timeout: 30000, label: 'Chrome 调试端口' },
    );
    const version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
    log(`浏览器：${version.Browser}`);
    browser = await connect(version.webSocketDebuggerUrl);
    browser.on('Inspector.detached', () => log('警告：CDP 会话被断开'));
    await browser.send('Target.setDiscoverTargets', { discover: true });

    // 1) 扩展 id（浏览器可能自带若干组件扩展，优先认本项目后台脚本）
    let extId = '';
    const isOurs = (target) =>
      target.type === 'service_worker' &&
      target.url.startsWith('chrome-extension://') &&
      /\/src\/background\.js$/.test(target.url);
    try {
      const sw = await waitFor(
        async () => {
          const { targetInfos } = await browser.send('Target.getTargets');
          return targetInfos.find(isOurs);
        },
        { timeout: 20000, label: '扩展 service worker' },
      );
      extId = new URL(sw.url).host;
    } catch (e) {
      log(`未发现 service worker（${e.message}），改从 chrome://extensions 读取 id`);
      const t = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
      const { sessionId } = await browser.send('Target.attachToTarget', {
        targetId: t.targetId,
        flatten: true,
      });
      await sleep(2500);
      extId = await evaluate(
        browser,
        sessionId,
        `(() => {
           const m = document.querySelector('extensions-manager');
           if (!m || !m.shadowRoot) return '';
           const list = m.shadowRoot.querySelector('extensions-item-list');
           const items = list && list.shadowRoot ? list.shadowRoot.querySelectorAll('extensions-item') : [];
           return items && items[0] ? items[0].getAttribute('id') : '';
         })()`,
      );
    }
    if (!extId) throw new Error('未能获取扩展 id（扩展可能加载失败）');
    log(`扩展 id：${extId}`);

    // 下载目录由临时 profile 的 Preferences 指定，这里不再用 CDP 覆盖，
    // 以便验证扩展给出的「墨痕资源/年级/学科」子目录是否真的被保留。

    // 2) 管理页 + 自动建索引
    const managerUrl = `chrome-extension://${extId}/src/manager/index.html?key=${encodeURIComponent(KEY)}&autostart=1`;
    const page = await browser.send('Target.createTarget', { url: managerUrl });
    const { sessionId: session } = await browser.send('Target.attachToTarget', {
      targetId: page.targetId,
      flatten: true,
    });
    await browser.send('Runtime.enable', {}, session);
    await browser.send('Log.enable', {}, session);
    browser.on('Runtime.exceptionThrown', (msg) => {
      if (msg.sessionId === session) {
        errors.push((msg.params.exceptionDetails.exception || {}).description || 'exception');
      }
    });
    browser.on('Log.entryAdded', (msg) => {
      if (msg.sessionId === session && msg.params.entry.level === 'error') {
        errors.push(msg.params.entry.text);
      }
    });

    await waitFor(
      async () => (await evaluate(browser, session, 'document.readyState')) === 'complete',
      { timeout: 20000, label: '管理页加载' },
    );
    log('管理页已加载');

    // 3) 等待索引完成
    let lastStatus = '';
    const status = await waitFor(
      async () => {
        const state = await evaluate(
          browser,
          session,
          `({
             status: document.getElementById('index-status').textContent,
             building: !document.getElementById('btn-cancel').classList.contains('hidden'),
             progress: document.getElementById('progress-text').textContent
           })`,
        );
        if (state.status !== lastStatus) {
          lastStatus = state.status;
          log(`状态：${state.status}${state.building ? '（构建中）' : ''}`);
        }
        if (!state.building && state.status.includes('个文件') && !state.status.includes('构建中')) {
          return state;
        }
        return null;
      },
      { timeout: 240000, interval: 1500, label: '索引构建完成' },
    );
    const meta = await readMeta(session, browser);
    log(`索引记录：files=${meta && meta.files} dirs=${meta && meta.dirs} bytes=${meta && meta.bytes}`);
    const dbCount = await evaluate(
      browser,
      session,
      `new Promise((resolve) => {
         const r = indexedDB.open('mohen-space');
         r.onsuccess = () => {
           const db = r.result;
           const c = db.transaction('files','readonly').objectStore('files').count();
           c.onsuccess = () => resolve(c.result);
           c.onerror = () => resolve(-1);
         };
         r.onerror = () => resolve(-1);
       })`,
    );
    log(`索引表实际记录数：${dbCount}`);

    // 4) 搜索：从索引里取一个样本文件，用它的完整文件名搜索
    const samples = await evaluate(
      browser,
      session,
      `new Promise((resolve) => {
         const r = indexedDB.open('mohen-space');
         r.onsuccess = () => {
           const db = r.result;
           const c = db.transaction('files','readonly').objectStore('files').openCursor();
           let first = null;
           let smallest = null;
           c.onsuccess = () => {
             const cur = c.result;
             if (!cur) return resolve({ first, smallest });
             const f = cur.value;
             if (!first) first = { name: f.name, path: f.path || [], size: f.size || 0 };
             if (f.size > 0 && f.size < 1024 * 1024 && (!smallest || f.size < smallest.size)) {
               smallest = { name: f.name, path: f.path || [], size: f.size };
             }
             cur.continue();
           };
           c.onerror = () => resolve({ first, smallest });
         };
         r.onerror = () => resolve({ first: null, smallest: null });
       })`,
    );
    const sample = samples && samples.first;
    if (!sample) throw new Error('索引为空，无法进行搜索测试');

    const searchFor = async (term) => {
      await evaluate(
        browser,
        session,
        `(() => {
           const input = document.getElementById('search');
           input.value = ${JSON.stringify(term)};
           input.dispatchEvent(new Event('input', { bubbles: true }));
           return true;
         })()`,
      );
      await sleep(700);
      return evaluate(
        browser,
        session,
        `({
           summary: document.getElementById('result-summary').textContent,
           first: (document.querySelector('#list-inner .row .file-name') || {}).textContent || '',
           rows: document.querySelectorAll('#list-inner .row').length
         })`,
      );
    };

    const searchResult = await searchFor(sample.name);
    log(`搜索：${JSON.stringify(searchResult)}`);

    // 5) 下载一个 1 MB 以内的文件（从索引里自动挑选，避免拉大文件）
    const small = (samples && samples.smallest) || sample;
    const downloadResult = await searchFor(small.name);
    await evaluate(
      browser,
      session,
      `(() => {
         const btn = document.querySelector('#list-inner .row .icon-btn');
         if (!btn) return false;
         btn.click();
         return true;
       })()`,
    );
    await sleep(5000);
    const downloads = await evaluate(
      browser,
      session,
      `chrome.downloads.search({}).then(items => items.map(i => ({ state: i.state, filename: i.filename, error: i.error || '', bytes: i.bytesReceived })))`,
    );
    log(`下载：${JSON.stringify(downloads)}`);
    try {
      const tree = (await readdir(downloadDir, { recursive: true })).slice(0, 20);
      log(`下载目录内容：${JSON.stringify(tree)}`);
    } catch (e) {
      log(`读取下载目录失败：${e.message}`);
    }

    // 6) 页面内悬浮面板（需要 E2E_FOLDER_ID）
    let panel = null;
    let inlineDownload = null;
    if (FOLDER_ID) {
      const siteUrl = `https://wlxx.mo-hen.com/wlxx/home/stuspace/index.html?key=${encodeURIComponent(KEY)}#/space?id=${encodeURIComponent(FOLDER_ID)}`;
      const siteTarget = await browser.send('Target.createTarget', { url: siteUrl });
      const { sessionId: siteSession } = await browser.send('Target.attachToTarget', {
        targetId: siteTarget.targetId,
        flatten: true,
      });
      await sleep(7000);
      panel = await evaluate(
        browser,
        siteSession,
        `(async () => {
           const host = document.getElementById('mohen-dl-host');
           if (!host || !host.shadowRoot) return { injected: false };
           host.shadowRoot.querySelector('.fab').click();
           await new Promise(r => setTimeout(r, 2500));
           const body = host.shadowRoot.querySelector('.panel .body');
           return {
             injected: true,
             panelOpen: !host.shadowRoot.querySelector('.panel').hidden,
             text: (body.textContent || '').trim().slice(0, 120),
             rows: host.shadowRoot.querySelectorAll('.panel .row').length
           };
         })()`,
      );
      log(`页面面板：${JSON.stringify(panel)}`);

      // 6.1) 文件图标下方的内联下载按钮
      // 站点不支持深链直接进入文件夹，这里像用户一样双击根列表里的「英语」进入 初二英语（含 1 个文件）
      const nav = await evaluate(
        browser,
        siteSession,
        `(() => {
           const items = [...document.querySelectorAll('.list-item')];
           const target = items
             .slice(0, 6)
             .find(el => (el.querySelector('.list-item-text')?.textContent || '').trim() === '英语');
           if (!target) return { ok: false, count: items.length };
           target.click();
           target.click();
           return { ok: true };
         })()`,
      );
      await sleep(4500);
      const inlineDebug = await evaluate(
        browser,
        siteSession,
        `({
           hash: location.hash,
           buttonCount: document.querySelectorAll('.mohen-dl-btn').length,
           debug: document.documentElement.dataset.mohenInline || '',
           error: document.documentElement.dataset.mohenInlineError || '',
           domItems: document.querySelectorAll('.list-item').length,
           styleInjected: !!document.getElementById('mohen-inline-style')
         })`,
      );
      log(`内联调试：${JSON.stringify({ nav, ...inlineDebug })}`);
      const inline = await evaluate(
        browser,
        siteSession,
        `({
           count: document.querySelectorAll('.mohen-dl-btn').length,
           labels: [...document.querySelectorAll('.mohen-dl-btn')].slice(0, 3).map(b => (b.textContent || '').trim())
         })`,
      );
      const countBefore = await evaluate(
        browser,
        session,
        `chrome.downloads.search({}).then(items => items.length)`,
      );
      const clicked = await evaluate(
        browser,
        siteSession,
        `(() => {
           const btn = document.querySelector('.mohen-dl-btn');
           if (!btn) return false;
           btn.click();
           return true;
         })()`,
      );
      await sleep(4500);
      const afterInline = await evaluate(
        browser,
        session,
        `chrome.downloads.search({}).then(items => ({
           count: items.length,
           last: items.length ? {
             state: items[items.length - 1].state,
             filename: items[items.length - 1].filename,
             bytes: items[items.length - 1].bytesReceived
           } : null
         }))`,
      );
      inlineDownload = { ...inline, clicked, countBefore, after: afterInline };
      log(`内联按钮：${JSON.stringify(inlineDownload)}`);
    } else {
      log('跳过页面面板测试（未提供 E2E_FOLDER_ID）');
    }

    // 7) popup 快捷搜索
    const popupTarget = await browser.send('Target.createTarget', {
      url: `chrome-extension://${extId}/src/popup/popup.html`,
    });
    const { sessionId: popupSession } = await browser.send('Target.attachToTarget', {
      targetId: popupTarget.targetId,
      flatten: true,
    });
    await sleep(2500);
    const popup = await evaluate(
      browser,
      popupSession,
      `(() => {
         const input = document.getElementById('q');
         input.value = ${JSON.stringify(small.name.slice(0, 2))};
         input.dispatchEvent(new Event('input', { bubbles: true }));
         return {
           rows: document.querySelectorAll('#list .row').length
         };
       })()`,
    );
    log(`弹窗：${JSON.stringify(popup)}`);

    // 8) 从页面面板跳转到管理页并定位目录（需要 E2E_PRESET_DIR_ID）
    let preset = null;
    if (PRESET_DIR_ID) {
      const presetTarget = await browser.send('Target.createTarget', {
        url: `chrome-extension://${extId}/src/manager/index.html?key=${encodeURIComponent(KEY)}&pid=${encodeURIComponent(PRESET_DIR_ID)}`,
      });
      const { sessionId: presetSession } = await browser.send('Target.attachToTarget', {
        targetId: presetTarget.targetId,
        flatten: true,
      });
      await sleep(2500);
      preset = await evaluate(
        browser,
        presetSession,
        `({
           summary: document.getElementById('result-summary').textContent,
           chips: [...document.querySelectorAll('.chip.active')].map(c => c.textContent).join(' | ')
         })`,
      );
      log(`目录定位：${JSON.stringify(preset)}`);
    } else {
      log('跳过目录定位测试（未提供 E2E_PRESET_DIR_ID）');
    }

    const report = {
      extId,
      index: meta && { files: meta.files, dirs: meta.dirs, bytes: meta.bytes, status: meta.status, dbCount },
      search: searchResult,
      download: { query: downloadResult.summary, items: downloads },
      panel,
      inlineDownload,
      popup,
      preset,
      errors: errors.slice(0, 10),
    };
    log('RESULT ' + JSON.stringify(report));

    const inlinePass = inlineDownload
      ? inlineDownload.count > 0 &&
        inlineDownload.clicked &&
        inlineDownload.after.count > inlineDownload.countBefore &&
        (inlineDownload.after.last.state === 'complete' ||
          inlineDownload.after.last.state === 'in_progress')
      : true;

    const pass =
      meta &&
      meta.files > 0 &&
      dbCount === meta.files &&
      searchResult.rows > 0 &&
      downloads.some(
        (d) =>
          (d.state === 'complete' || d.state === 'in_progress') && d.filename.includes('墨痕资源'),
      ) &&
      popup.rows > 0 &&
      (panel ? panel.injected && panel.panelOpen && panel.rows > 0 : true) &&
      inlinePass &&
      (preset ? preset.summary.includes('命中') : true) &&
      errors.length === 0;
    log(pass ? 'E2E PASS' : 'E2E FAIL');
    if (!pass) process.exitCode = 1;
  } catch (e) {
    log(`E2E 出错：${e.message}`);
    if (errors.length) log('页面错误：' + errors.slice(0, 5).join(' | '));
    try {
      const stderr = await readFile(chromeErrLog, 'utf8');
      if (stderr.trim()) log('Chrome stderr:\n' + stderr.trim().slice(-1200));
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
  } finally {
    if (browser) browser.close();
    chrome.kill();
    await sleep(1200);
    closeSync(errFd);
    if (process.env.KEEP_PROFILE === '1') log(`保留临时配置：${profile}`);
    else await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

main();
