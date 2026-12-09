# textbook-fetcher — 电子课本抓取工具

把头条账号「知语课堂」发布的**电子课本页面图**整本抓下来，作为橙子英语的基础数据（后续喂给 OCR / 抽词流程）。

独立目录、独立依赖，**不参与 App 构建**，也不影响 `english-listen-read/` 与 `admin/`。

## 为什么不能直接爬

头条正文由前端渲染，图片走 `p3-sign.toutiaoimg.com` 签名防盗链：

- 直接 `fetch` 文章页只会拿到一段反爬 JS（72 KB，正文为空）；
- 图片 URL 带 `x-expires` + `x-signature`，**换路径、去参数都会 403**，只能原样带 `Referer` 下载，且要拿到就立刻下（约 30 天过期）。

所以流程是：**真实 Chromium 打开页面 → 从 DOM 里读 `img.syl-page-img` 的 `data-src` → 立刻并发下载**。用本机已装的 Chrome/Edge，不需要额外下浏览器。

## 安装

```bash
cd textbook-fetcher
npm install
```

要求 Node ≥ 20。浏览器按以下顺序找：`CHROME_PATH` 环境变量 → 本机 Chrome → 本机 Edge → playwright 自带 chromium。
都没有时执行 `npx playwright install chromium`。

## 用法

```bash
# 1) 先扫一遍账号主页，导出文章目录（约 20 秒，142 篇）
node src/cli.mjs catalog

# 2) 看看有哪些书
node src/cli.mjs list

# 3) 抓一本（标题模糊匹配，括号/空格/大小写都不敏感）
node src/cli.mjs fetch --title "外研版初中英语七年级上册"

# 或者直接给文章 ID / URL
node src/cli.mjs fetch --article 7525089874895012391

# 4) 合集型文章：正文只有各单元链接（如「四下电子课本」），按顺序拼成一本
node src/cli.mjs fetch --collection 7612975830650388998

# 5) 批量：抓目录里所有标题含「外研版」的书
node src/cli.mjs fetch --match "外研版" --limit 3

# 6) 只探测页数，不下载
node src/cli.mjs probe --match "外研版"
```

常用参数：

| 参数 | 说明 |
|---|---|
| `--out <dir>` | 输出根目录，默认 `data/` |
| `--pages <n>` | 只抓前 n 页，试跑用 |
| `--collection <id>` | 合集模式：该文章正文只有子文章链接，按链接顺序拼成一本、页码连续 |
| `--prefix <文字>` | 只抓标题以此开头的文章，例如 `--prefix "（新版）"` 只取新版，跳过旧版 |
| `--no-pdf` | 不生成 PDF |
| `--force` | 覆盖已存在的图片 |
| `--refresh` | 忽略本地目录，重新滚一遍主页 |
| `--headed` | 显示浏览器窗口，反爬拦截时排查用 |
| `--user <url>` | 换账号主页（默认知语课堂） |
| `--limit <n>` | 批量模式最多抓几本 |

## 输出结构

```
data/
├─ catalog.json                     # 账号全部文章：id / 标题 / 链接 / 阅读量 / 日期
└─ books/
   └─ 外研版初中英语七年级上册/
      ├─ book.json                  # 书名、来源、抓取时间、每页尺寸与 sha256
      ├─ 外研版初中英语七年级上册.pdf  # 175 页，原图直嵌
      └─ pages/
         ├─ 001.jpg
         ├─ ...
         └─ 175.jpg
```

- 图片规格实测 `912×1223`（头条 origin 模板给的最大尺寸），正文可读、适合 OCR。
- 文件名按页码补零排序，`book.json` 的 `pages[]` 与文件名一一对应，带 `sha256` 便于去重与断点续传校验。
- 合集模式拼出来的书，`book.json` 多一个 `sources[]`，记录每个单元对应的文章 ID 与页码区间（`startPage`/`endPage`），出问题能直接定位到哪一篇。
- 断点续传：已存在且 > 4 KB 的图片默认跳过，重跑只补缺的。

## 导入后台（App 端可调用）

抓完之后在 `admin/` 里跑导入命令，把文件复制到 `storage/app/public/textbooks/{stage}/{grade}/{book_key}/` 并写库：

```bash
cd ../admin
php artisan app:import-textbooks --dry-run   # 先看计划
php artisan app:import-textbooks             # 正式导入
php artisan storage:link                     # 首次部署需要，生成 /storage 软链
```

- 幂等：文件按大小比对跳过，`textbook_pages` 整表重建，重复跑只补差异。
- 书名 → 学段 / 年级 / 出版社 / 册次的映射写在命令的 `BOOKS` 常量里；新增书若识别不出年级会提示补映射。
- 导入后 App 端接口：`GET /api/v1/textbooks`（带 `has_content` / `page_count` / `pdf_url`）、`GET /api/v1/textbooks/{id}`（逐页 URL）。

## 常见问题

- **403 / 图片下载失败**：签名过期。程序会自动重开页面换一批地址补下；仍失败就用 `--force` 重跑该本。
- **解析到 0 页**：头条风控换了页面结构或被拦。加 `--headed` 看真实页面，再改 `src/toutiao.mjs` 里的 `img.syl-page-img` 选择器。
- **找不到标题**：标题被作者改过。先 `catalog` 再 `list` 复制准确标题，或直接用 `--article <id>`。
- **下载速度**：默认 6 并发，一本 175 页约 30–60 秒；批量模式每本之间停 3 秒，别把对方打疼。
- **Windows 控制台中文乱码**：那是 PowerShell 代码页问题，先 `chcp 65001` 再跑；文件本身是 UTF-8。

## 版权

这些是出版社教材的扫描页，**只作本机自用的基础数据**，不要再分发、上传或随 APK 发布；`data/` 已加入 `.gitignore`。
