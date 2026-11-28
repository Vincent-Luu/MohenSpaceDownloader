// 构建发布包：把运行所需文件打成 zip（manifest.json 在根目录，可直接上传 Chrome Web Store）。
// 零依赖：自己写 ZIP（deflate + CRC32），产物可重复构建。
// 用法： node scripts/build.mjs
import { deflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

// 运行必需的目录 / 文件（白名单，避免把 tests、scripts、配置带进包）
const INCLUDE_DIRS = ['src', 'icons'];
const INCLUDE_FILES = ['manifest.json', 'README.md'];

// 固定时间戳，保证同样的源码构建出同样的字节
const DOS_TIME = 0;
const DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 生成 zip 字节：entries = [{ name, data }]，name 使用 / 分隔 */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

async function walk(dir, prefix = '') {
  const out = [];
  const items = await readdir(dir, { withFileTypes: true });
  items.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    if (item.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${item.name}` : item.name;
    const full = path.join(dir, item.name);
    if (item.isDirectory()) out.push(...(await walk(full, rel)));
    else if (item.isFile()) out.push({ rel, full });
  }
  return out;
}

function fail(message) {
  console.error(`构建失败：${message}`);
  process.exit(1);
}

async function main() {
  const manifestPath = path.join(ROOT, 'manifest.json');
  if (!existsSync(manifestPath)) fail('找不到 manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const version = manifest.version;
  if (!version) fail('manifest.json 缺少 version');

  // 1) 收集文件
  const files = [];
  for (const file of INCLUDE_FILES) {
    if (!existsSync(path.join(ROOT, file))) fail(`缺少必需文件 ${file}`);
    files.push({ rel: file, full: path.join(ROOT, file) });
  }
  for (const dir of INCLUDE_DIRS) {
    const full = path.join(ROOT, dir);
    if (!existsSync(full)) fail(`缺少必需目录 ${dir}`);
    for (const item of await walk(full, dir)) files.push(item);
  }

  // 2) 校验 manifest 里引用的文件都在包里
  const included = new Set(files.map((f) => f.rel));
  const refs = [];
  if (manifest.background && manifest.background.service_worker) {
    refs.push(['background.service_worker', manifest.background.service_worker]);
  }
  if (manifest.action && manifest.action.default_popup) {
    refs.push(['action.default_popup', manifest.action.default_popup]);
  }
  for (const [size, rel] of Object.entries(manifest.icons || {})) refs.push([`icons.${size}`, rel]);
  for (const [size, rel] of Object.entries((manifest.action && manifest.action.default_icon) || {})) {
    refs.push([`action.default_icon.${size}`, rel]);
  }
  for (const script of manifest.content_scripts || []) {
    for (const js of script.js || []) refs.push(['content_scripts', js]);
    for (const css of script.css || []) refs.push(['content_scripts.css', css]);
  }
  for (const [label, rel] of refs) {
    if (!included.has(rel)) fail(`manifest 引用的文件不在包内：${label} -> ${rel}`);
  }

  // 3) 打包
  const entries = [];
  for (const file of files) {
    entries.push({ name: file.rel, data: await readFile(file.full) });
  }
  const zip = makeZip(entries);
  const zipName = `mohen-space-downloader-${version}.zip`;

  await mkdir(DIST, { recursive: true });
  await writeFile(path.join(DIST, zipName), zip);
  await writeFile(path.join(DIST, 'SHA256SUMS.txt'), `${createHash('sha256').update(zip).digest('hex')}  ${zipName}\n`);

  const rawBytes = entries.reduce((sum, e) => sum + e.data.length, 0);
  const hash = createHash('sha256').update(zip).digest('hex');
  console.log(JSON.stringify({
    version,
    files: entries.length,
    rawBytes,
    zipBytes: zip.length,
    zip: path.relative(ROOT, path.join(DIST, zipName)),
    sha256: hash,
  }, null, 2));
}

main().catch((e) => fail(e.message));
