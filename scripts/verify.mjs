// 静态自检：模块导入导出一致性、页面元素 id、manifest 引用路径。
// 用法： node scripts/verify.mjs
import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const notes = [];

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

const files = await walk(root);
const jsFiles = files.filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));

// 1) 收集导出
const exportsByFile = new Map();
for (const file of jsFiles) {
  const text = await readFile(file, 'utf8');
  const names = new Set();
  for (const m of text.matchAll(/export\s+(?:async\s+)?(?:function|class|const|let)\s+([A-Za-z0-9_$]+)/g)) {
    names.add(m[1]);
  }
  for (const m of text.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name.trim());
    }
  }
  exportsByFile.set(file, names);
}

// 2) 校验导入
for (const file of jsFiles) {
  const text = await readFile(file, 'utf8');
  const dir = path.dirname(file);
  for (const m of text.matchAll(/import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g)) {
    if (m[2].startsWith('node:')) continue;
    const target = path.resolve(dir, m[2]);
    if (!existsSync(target)) {
      problems.push(`${path.relative(root, file)}: 找不到模块 ${m[2]}`);
      continue;
    }
    const available = exportsByFile.get(target);
    if (!available) continue;
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/)[0];
      if (name && !available.has(name)) {
        problems.push(`${path.relative(root, file)}: 导入了 ${target.slice(root.length + 1)} 未导出的 ${name}`);
      }
    }
  }
}

// 3) 页面元素 id 一致性
async function checkPageIds(htmlPath, jsPath) {
  const html = await readFile(htmlPath, 'utf8');
  const js = await readFile(jsPath, 'utf8');
  const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const used = new Set();
  const listMatch = js.match(/for \(const id of \[([\s\S]*?)\]\)/);
  if (listMatch) {
    for (const m of listMatch[1].matchAll(/'([^']+)'/g)) used.add(m[1]);
  }
  for (const m of js.matchAll(/getElementById\('([^']+)'\)/g)) used.add(m[1]);
  const missing = [...used].filter((id) => !htmlIds.has(id));
  const real = missing.filter((id) => !id.startsWith('no-'));
  if (real.length) problems.push(`${path.relative(root, jsPath)}: HTML 中缺少 id -> ${real.join(', ')}`);
  notes.push(`${path.relative(root, htmlPath)}: ${htmlIds.size} 个 id，脚本引用 ${used.size} 个`);
}

await checkPageIds(path.join(root, 'src/manager/index.html'), path.join(root, 'src/manager/manager.js'));
await checkPageIds(path.join(root, 'src/popup/popup.html'), path.join(root, 'src/popup/popup.js'));

// 4) manifest 引用文件
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
function checkRef(rel, label) {
  if (!existsSync(path.join(root, rel))) problems.push(`manifest.${label}: 文件不存在 ${rel}`);
}
checkRef(manifest.background.service_worker, 'background.service_worker');
checkRef(manifest.action.default_popup, 'action.default_popup');
for (const [size, rel] of Object.entries(manifest.icons)) checkRef(rel, `icons.${size}`);
for (const [size, rel] of Object.entries(manifest.action.default_icon)) checkRef(rel, `action.default_icon.${size}`);
for (const script of manifest.content_scripts) {
  for (const js of script.js) checkRef(js, 'content_scripts');
  for (const css of script.css || []) checkRef(css, 'content_scripts.css');
}
if (manifest.manifest_version !== 3) problems.push('manifest_version 必须是 3');

// 5) HTML 引用的本地资源
for (const html of files.filter((f) => f.endsWith('.html'))) {
  const text = await readFile(html, 'utf8');
  for (const m of text.matchAll(/(?:src|href)="([^"#?]+)"/g)) {
    const ref = m[1];
    if (/^(https?:|data:|chrome:)/.test(ref)) continue;
    const target = path.resolve(path.dirname(html), ref);
    if (!existsSync(target)) problems.push(`${path.relative(root, html)}: 引用不存在 ${ref}`);
  }
}

// 6) chrome-extension 页面基础文件大小
for (const f of ['src/manager/index.html', 'src/popup/popup.html', 'manifest.json']) {
  const info = await stat(path.join(root, f));
  if (info.size === 0) problems.push(`${f} 为空`);
}

console.log(notes.join('\n'));
if (problems.length) {
  console.error(`\n发现 ${problems.length} 个问题：`);
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}
console.log('\n静态自检通过');
