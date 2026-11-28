// 接口自检：Node 直连站点，跑一遍全库爬取，输出统计并抽检一个文件。
// 用法： node scripts/smoke-api.mjs <key>
//        set MOHEN_KEY=xxx && node scripts/smoke-api.mjs
// 可选： set EXPECT_FILES=<n> 给出期望文件数，用于回归比对。
import { DEFAULT_ORIGIN, crawlLibrary, probeFile } from '../src/lib/api.js';

const key = process.argv[2] || process.env.MOHEN_KEY || '';
if (!key) {
  console.error('缺少 key。用法：node scripts/smoke-api.mjs <key>');
  process.exit(2);
}

const EXPECT_FILES = process.env.EXPECT_FILES ? Number(process.env.EXPECT_FILES) : null;

let dirs = 0;
let files = 0;
let bytes = 0;
let firstFile = null;

try {
  const stats = await crawlLibrary({
    origin: DEFAULT_ORIGIN,
    key,
    concurrency: 8,
    onDir: () => {
      dirs += 1;
    },
    onFile: (f) => {
      files += 1;
      bytes += f.size;
      if (!firstFile) firstFile = f;
    },
  });

  const probe = firstFile ? await probeFile({ origin: DEFAULT_ORIGIN, key, id: firstFile.id }) : null;

  const report = {
    ok: files > 0,
    dirs,
    files,
    bytes,
    目录请求数: stats.dirs,
    错误目录: stats.errors.length,
    耗时秒: Math.round(stats.durationMs / 100) / 10,
    probe: probe && { status: probe.status, size: probe.size, acceptRanges: probe.acceptRanges },
  };
  console.log(JSON.stringify(report, null, 2));

  if (!probe || !probe.ok) {
    console.error('文件预检失败');
    process.exit(1);
  }
  if (EXPECT_FILES !== null && files !== EXPECT_FILES) {
    console.error(`文件数不符：期望 ${EXPECT_FILES}，实际 ${files}`);
    process.exit(1);
  }
} catch (e) {
  console.error(`爬取失败：${e.name} - ${e.message}`);
  process.exit(1);
}
