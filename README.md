# 墨痕资源库下载器（Chrome 插件）

给「墨痕教育 · 学生共享空间（电子资源库）」加上**本地索引 + 搜索 + 批量下载**能力。

> 背景：这个网站的网页端本身不下载文件。点击文件时，页面会调用 `bridge.callApplication()`
> 把下载交给「墨痕教育」客户端；浏览器里没有这个原生桥接对象，异常又被 `try/catch` 静默吞掉，
> 所以表现为"点了没反应"。本插件直接调用站点背后的 HTTP 接口取文件，绕开这个限制。

## 功能

- **页面内悬浮面板**：在资源库页面右下角出现「墨」按钮，列出当前文件夹的文件，点 ⬇ 直接下载。
- **文件项下载按钮**：资源库列表里每个文件的图标下方直接有「下载」按钮，点一下就下载，不用打开面板；文件夹不显示按钮。
- **全库索引**：一键递归抓取全部目录（实测上万条记录、上百 GB，约十秒级完成），写入浏览器本地 IndexedDB。
- **搜索**：按文件名、路径、MD5 片段搜索，支持空格分隔多关键词（AND）；按年级 / 学科 / 类型 / 大小 / 时间筛选；按相关度、名称、大小、时间排序。
- **批量下载**：勾选后批量下载，3 并发、自动去重（含 MD5 相同的内容重复）、失败可重试，进度实时显示。
- **弹窗快捷搜索**：点浏览器工具栏图标即可搜索并下载，无需打开资源库页面。

界面采用 Vercel 风格：黑白极简、1px 细边框、黑色主按钮、胶囊筛选、等宽数字。

## 安装

1. 打开 Chrome，地址栏输入 `chrome://extensions`。
2. 右上角打开「开发者模式」。
3. 点「加载已解压的扩展程序」，选择本目录（含 `manifest.json` 的文件夹）。
4. 固定到工具栏（可选）。

要求 Chrome ≥ 114。无需构建、无需安装依赖。

## 使用

### 1. 首次：接入资源库

在浏览器里打开你的资源库链接（形如
`https://wlxx.mo-hen.com/wlxx/home/stuspace/index.html?key=…`），点右下角「墨」→「资源库」，
或直接点工具栏图标 →「建立索引」。

首次会要求粘贴链接（或只填 `key`），插件会自动校验并保存在本地。

### 2. 建立索引

点右上角「建立索引」。约 1 分钟完成（视网络），过程中可以取消；完成后状态栏显示文件数、总大小与更新时间。

> 索引只保存元数据（文件名、路径、大小、MD5、时间等），**不会下载文件本身**。

### 3. 搜索与下载

- 搜索框支持多关键词，`/` 键快速聚焦。
- 点击年级 / 学科 / 类型标签筛选；「全部大小」「全部时间」下拉做范围过滤。
- 勾选文件后点「下载所选」，或点行尾的 ⬇ / 双击整行下载单个文件。
- 已下载过的文件会标「已下载」，MD5 相同的会标「重复」。

### 4. 文件保存位置

Chrome 默认下载目录下的 `墨痕资源/`：

```
下载/墨痕资源/高一/语文/xxx.pdf
下载/墨痕资源/高三/历史/章节名/xxx.mp4
```

重名自动变成 `xxx (1).pdf`。批量下载时请保持资源库页面打开（已提交给 Chrome 的下载不受影响）。

## 工作原理

| 能力 | 实现 |
|---|---|
| 目录树 | `GET /wlxx/home/mpcmd.ashx?cmd=MySpace&mode=getGradeSubList`（12 年级 × 13 学科 = 156 根节点） |
| 子项 | `GET …&mode=getChild&pid=<目录id>`（无分页，`nodes` 字段为子项数） |
| 文件 | `GET …&mode=download&id=<文件id>&key=<key>`（支持 `Range` 续传，`HEAD` 可预检） |
| 索引 | 管理页 8 并发 BFS 抓取，批量写 IndexedDB（`files` / `dirs` / `meta` / `downloads` 四个 store） |
| 下载 | 扩展后台统一调 `chrome.downloads.download`，文件名由路径净化后生成 |

站点把 `result` 作为字符串 `"0"` 返回，`key` 失效时返回 `401` + `{"result":-1,"data":"帐号验证错误，请重新登录"}`，插件对这两种情况都做了适配。

## 已知限制

- 只读：不实现上传、改名、删除、移动。
- 下载位置固定为 Chrome 下载目录下的 `墨痕资源/`（浏览器不允许扩展写任意绝对路径）。
- 全库可达上百 GB，不提供"一键下载全部"；批量下载按筛选结果触发并二次确认。
- `key` 会过期。失效时重新复制带新 key 的站点链接，在「设置」里粘贴即可。
- 站点改版可能导致接口不可用；接口集中在 `src/lib/api.js`，便于修改。

## 隐私与数据

- 仓库内**不含真实 key、资源清单、截图或任何学校/个人数据**，示例与测试均使用虚构值。
- 扩展不上报任何数据：索引只存在浏览器本地 IndexedDB，`key` 只存在本地扩展存储。
- 下载直接走你浏览器里的 `key`，不经过任何第三方服务器中转。
- 原开发文档中的界面截图含真实资源名，已在公开发布前删除。

## 排错

| 现象 | 处理 |
|---|---|
| 提示「key 已失效」 | 重新打开站点链接复制新 key，在「设置」粘贴保存 |
| 建立索引中断 | 已抓取数据保留，重新点「建立索引」即可；点「取消」可随时停止 |
| 个别下载失败 | 队列面板「重试失败项」；`SERVER_UNAUTHORIZED` 表示 key 失效，`FILE_NO_SPACE` 表示磁盘满 |
| 看不到悬浮面板 | 确认地址在 `wlxx.mo-hen.com/wlxx/home/stuspace/` 下；刷新页面 |
| 索引数据异常 | `chrome://extensions` 中点插件「检查视图」查看控制台；或在管理页重新建立索引 |

## 构建发布包

```bash
node scripts/build.mjs        # 或 npm run build
```

会生成 `dist/mohen-space-downloader-<version>.zip`：`manifest.json` 位于根目录，可直接
`chrome://extensions → 加载已解压` 解压使用，或上传到 Chrome Web Store；同目录下的
`SHA256SUMS.txt` 是产物校验值。打包只包含运行必需的 `manifest.json`、`src/`、`icons/`
与 README，不含测试与开发脚本，且构建可复现（固定时间戳）。

## 开发

```bash
node --test tests/          # 纯函数单测（format / search / queue）
node scripts/verify.mjs     # 静态自检：导入导出、DOM id、manifest 路径
node scripts/smoke-api.mjs <key>   # 直连站点跑一遍全库爬取，输出统计
python scripts/make-icons.py       # 重新生成图标（需要 Pillow）
```

端到端验证（真实浏览器加载插件，跑 建索引 → 搜索 → 下载 → 页面面板 → 弹窗）。
测试用的目录 / 文件都是运行时从你自己的库里取的，脚本里不含任何真实 id：

```bash
set CHROME_PATH=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe
node scripts/e2e-chrome.mjs <key>                      # 用 Edge
# 可选：额外验证「页面内面板」和「从面板跳转定位目录」
set E2E_FOLDER_ID=<站点里某个文件夹的 id>
set E2E_PRESET_DIR_ID=<同上或另一个文件夹 id>
```

> Chrome 正式版（137+）在命令行下会忽略 `--load-extension`（日志里提示 not allowed in
> Google Chrome），因此自动验证请用 **Edge** 或 Chrome for Testing；日常使用不受影响，
> 手动「加载已解压的扩展程序」在任何 Chrome 上都可用。
> 验证过程的日志写入 `e2e.log`（已在 `.gitignore` 中忽略）。

目录结构：

```
manifest.json
src/background.js          # service worker：下载、校验 key、打开管理页
src/lib/api.js             # 站点接口 + 爬虫（可在 Node 中复用）
src/lib/db.js              # IndexedDB 封装
src/lib/format.js          # 体积/时间格式化、文件名净化
src/lib/search.js          # 搜索、筛选、排序、虚拟列表
src/lib/queue.js           # 下载队列
src/content/panel.js       # 页面内悬浮面板
src/manager/               # 资源库主页（索引 + 搜索 + 下载）
src/popup/                 # 工具栏弹窗
tests/                     # node:test 单测
scripts/                   # 自检与图标脚本
```
