#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { PATHS, DEFAULT_USER_URL, TUNING } from './config.mjs';
import { openBrowser } from './browser.mjs';
import { collectCatalog, findArticle, extractArticle, extractCollection, toSlug, normTitle } from './toutiao.mjs';
import { downloadPages, writeJson, readJson } from './download.mjs';
import { imagesToPdf } from './pdf.mjs';

const HELP = `
textbook-fetcher — 抓取头条电子课本页面图（独立工具，与 App 构建无关）

用法:
  node src/cli.mjs catalog [--user <主页URL>] [--out data/catalog.json]
      滚动账号主页，导出文章目录（标题 / 链接 / 阅读量 / 日期）

  node src/cli.mjs list
      查看已导出的目录

  node src/cli.mjs fetch --title "外研版初中英语七年级上册"
      按标题（模糊匹配）找到文章并下载全部页面图 + 生成 PDF

  node src/cli.mjs fetch --article 7525089874895012391
      直接按文章 ID / URL 抓取

  node src/cli.mjs fetch --match "外研版" [--limit 5]
      按目录批量抓取所有标题匹配的书（可加 --prefix "（新版）" 只取新版）

  node src/cli.mjs fetch --collection 7612975830650388998
      合集模式：正文只有单元链接的「电子课本」文章，按顺序拼成一本

  node src/cli.mjs probe --match "人教精通版" --prefix "（新版）"
      只探测：列出匹配文章各有几页图，不下载

  node src/cli.mjs pdf data/books/外研版初中英语七年级上册
      只重新生成 PDF

可选参数:
  --out <dir>        输出根目录，默认 data/
  --no-pdf           不生成 PDF
  --force            覆盖已存在的图片
  --pages <n>        只抓前 n 页（试跑用）
  --prefix <文字>    只抓标题以此开头的文章，如 --prefix "（新版）"
  --refresh          忽略本地目录，重新滚一遍主页
  --headed           显示浏览器窗口（反爬拦截时排查用）
  --user <url>       账号主页地址，默认知语课堂
  --limit <n>        批量模式最多抓几本
`;

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) opts[key] = true;
      else {
        opts[key] = next;
        i++;
      }
    } else opts._.push(a);
  }
  return opts;
}

const log = (...a) => console.log(...a);

/** 进度条：TTY 下原地刷新，重定向时每 25 张打一行，避免日志刷屏 */
function makeProgress(label) {
  let last = 0;
  return (done, total) => {
    const now = Date.now();
    const tty = process.stdout.isTTY;
    if (!tty && done !== total && done % 25 !== 0) return;
    if (tty && done !== total && now - last < 200) return;
    last = now;
    process.stdout.write(`${tty ? '\r' : ''}  ${label} ${done}/${total}   ${done === total ? '\n' : ''}`);
  };
}

/** 目录文件位置：--out 时跟着输出目录走 */
const catalogFile = (opts) => (opts.out ? path.join(opts.out, 'catalog.json') : PATHS.catalog);

async function cmdCatalog(opts) {
  const userUrl = opts.user || DEFAULT_USER_URL;
  const out = catalogFile(opts);
  const { browser, page } = await openBrowser({ headless: !opts.headed });
  try {
    log(`Scanning profile: ${userUrl}`);
    const items = await collectCatalog(page, userUrl, {
      onProgress: ({ scroll, found }) => process.stdout.write(`\r  scroll #${scroll}  articles: ${found}   `),
    });
    process.stdout.write('\n');
    await writeJson(out, { fetchedAt: new Date().toISOString(), userUrl, count: items.length, items });
    log(`Saved ${items.length} articles -> ${out}`);
  } finally {
    await browser.close();
  }
}

async function cmdList(opts) {
  const catalog = await readJson(catalogFile(opts));
  if (!catalog) return log('No catalog yet. Run: node src/cli.mjs catalog');
  catalog.items.forEach((it, i) => log(`${String(i + 1).padStart(3)}. ${it.title}\n     ${it.url}`));
  log(`\n${catalog.count} articles`);
}

async function fetchOne(page, target, opts) {
  const bookRoot = opts.out ? path.join(opts.out, 'books') : PATHS.books;

  let article;
  if (target.articleId) {
    const url = /^https?:/.test(target.articleId)
      ? target.articleId
      : `https://www.toutiao.com/article/${target.articleId}/`;
    log(`Article: ${url}`);
    article = await extractArticle(page, url);
  } else {
    log(`Looking for: ${target.title}`);
    const hit = await resolveByTitle(page, target.title, opts);
    if (!hit) throw new Error(`Title not found on profile page: ${target.title}`);
    log(`Matched: ${hit.title}\n  ${hit.url}`);
    article = await extractArticle(page, hit.url);
  }

  const articleId = article.articleId || extractId(target);
  const slug = toSlug(article.title);
  const dir = path.join(bookRoot, slug);
  const pagesDir = path.join(dir, 'pages');
  await fs.mkdir(dir, { recursive: true });

  const wanted = opts.pages ? article.images.slice(0, Number(opts.pages)) : article.images;
  log(`  "${article.title}"  ${wanted.length} pages${opts.pages ? ` (of ${article.images.length})` : ''}`);

  let pages = await downloadPages(wanted, pagesDir, {
    concurrency: TUNING.concurrency,
    force: !!opts.force,
    onProgress: makeProgress('downloading'),
  });

  // 签名过期（页面开着太久）时重新抓一次地址再补下载
  if (pages.some((p) => p?.failed)) {
    log(`  ${pages.filter((p) => p?.failed).length} pages failed, re-extracting signed urls ...`);
    const again = await extractArticle(page, article.sourceUrl);
    pages = await downloadPages(again.images.slice(0, wanted.length), pagesDir, {
      concurrency: TUNING.concurrency,
    });
  }
  const failed = pages.filter((p) => p?.failed);
  if (failed.length) log(`  WARNING: ${failed.length} pages still failed: ${failed.map((p) => p.file).join(', ')}`);

  const book = {
    slug,
    title: article.title,
    articleId,
    sourceUrl: article.sourceUrl,
    author: article.author,
    publishedAt: article.publishedAt,
    fetchedAt: new Date().toISOString(),
    totalPages: article.images.length,
    pageCount: pages.filter((p) => !p?.failed).length,
    pages,
  };
  await writeJson(path.join(dir, 'book.json'), book);
  log(`  meta -> ${path.join(dir, 'book.json')}`);

  if (!opts['no-pdf']) {
    const pdfFile = path.join(dir, `${slug}.pdf`);
    const r = await imagesToPdf(pagesDir, pdfFile);
    log(`  pdf  -> ${pdfFile} (${r.pages} pages)`);
  }
  return { dir, book };
}

function extractId(target) {
  const m = String(target.articleId || '').match(/(\d{10,})/);
  return m ? m[1] : '';
}

/** 先查本地目录，命中就不必再滚一遍主页；--refresh 可强制重扫 */
async function resolveByTitle(page, title, opts) {
  if (!opts.refresh) {
    const catalog = await readJson(catalogFile(opts));
    const hit = catalog?.items?.find((x) => normTitle(x.title).includes(normTitle(title)));
    if (hit) return hit;
  }
  const { hit } = await findArticle(page, opts.user || DEFAULT_USER_URL, title);
  return hit;
}

/** 批量模式共用的筛选：--match 正则 + --prefix 前缀 + --limit 上限 */
async function selectArticles(page, opts) {
  const catalog = (await readJson(catalogFile(opts))) || {
    items: await collectCatalog(page, opts.user || DEFAULT_USER_URL),
  };
  const re = new RegExp(opts.match || '.', 'i');
  const prefix = opts.prefix ? normTitle(opts.prefix) : '';
  return catalog.items
    .filter((x) => re.test(x.title) && (!prefix || normTitle(x.title).startsWith(prefix)))
    .slice(0, Number(opts.limit || 99));
}

async function cmdProbe(opts) {
  if (!opts.match && !opts.title) return log('Need --match or --title. See: node src/cli.mjs --help');
  const { browser, page } = await openBrowser({ headless: !opts.headed });
  try {
    const hits = opts.match
      ? await selectArticles(page, opts)
      : [{ title: opts.title, url: '', id: '' }];
    const rows = [];
    for (const h of hits) {
      const url = h.url || `https://www.toutiao.com/article/${h.id}/`;
      try {
        const a = await extractArticle(page, url);
        rows.push({ title: a.title, pages: a.images.length, url });
        log(`  ${String(a.images.length).padStart(3)}p  ${a.title}`);
      } catch (e) {
        rows.push({ title: h.title, pages: 0, error: e.message, url });
        log(`  ERR   ${h.title} -> ${e.message}`);
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
    const total = rows.reduce((s, r) => s + r.pages, 0);
    log(`\n${rows.length} articles, ${total} pages total`);
  } finally {
    await browser.close();
  }
}

/**
 * 合集模式：一篇「电子课本」文章正文只有各单元的链接，
 * 按链接顺序把每篇的页面图依次拼成一本，页码连续。
 */
async function fetchCollection(page, target, opts) {
  const bookRoot = opts.out ? path.join(opts.out, 'books') : PATHS.books;

  let url;
  if (target.collectionId) {
    url = /^https?:/.test(target.collectionId)
      ? target.collectionId
      : `https://www.toutiao.com/article/${target.collectionId}/`;
  } else {
    const hit = await resolveByTitle(page, target.title, opts);
    if (!hit) throw new Error(`Title not found on profile page: ${target.title}`);
    url = hit.url;
  }

  const coll = await extractCollection(page, url);
  const slug = toSlug(coll.title);
  const dir = path.join(bookRoot, slug);
  const pagesDir = path.join(dir, 'pages');
  await fs.mkdir(dir, { recursive: true });
  log(`Collection: ${coll.title}  (${coll.links.length} parts)`);

  const sources = [];
  const allPages = [];
  let offset = 0;
  for (const [i, link] of coll.links.entries()) {
    const label = `[${i + 1}/${coll.links.length}] ${link.title}`;
    try {
      const a = await extractArticle(page, link.url);
      log(`  ${label}  ${a.images.length}p`);
      const res = await downloadPages(a.images, pagesDir, {
        startAt: offset,
        pad: 3,
        force: !!opts.force,
        onProgress: makeProgress(link.title),
      });
      const failed = res.filter((r) => r?.failed);
      if (failed.length) log(`    WARNING ${failed.length} pages failed: ${failed.map((r) => r.file).join(', ')}`);
      sources.push({
        articleId: link.id,
        title: a.title,
        startPage: offset + 1,
        endPage: offset + a.images.length,
        pages: a.images.length,
      });
      allPages.push(...res);
      offset += a.images.length;
    } catch (e) {
      log(`  ${label}  SKIP: ${e.message}`);
      sources.push({ articleId: link.id, title: link.title, error: e.message });
    }
    await new Promise((r) => setTimeout(r, TUNING.articleDelay));
  }

  const book = {
    slug,
    title: coll.title,
    articleId: (url.match(/(\d{10,})/) || [])[1] || '',
    sourceUrl: url,
    collection: true,
    fetchedAt: new Date().toISOString(),
    totalPages: offset,
    pageCount: allPages.filter((p) => !p?.failed).length,
    sources,
    pages: allPages,
  };
  await writeJson(path.join(dir, 'book.json'), book);
  log(`  meta -> ${path.join(dir, 'book.json')}  (${book.pageCount} pages)`);

  if (!opts['no-pdf']) {
    const pdfFile = path.join(dir, `${slug}.pdf`);
    const r = await imagesToPdf(pagesDir, pdfFile);
    log(`  pdf  -> ${pdfFile} (${r.pages} pages)`);
  }
  return { dir, book };
}

async function cmdFetch(opts) {
  if (!opts.title && !opts.article && !opts.match && !opts.collection) {
    return log('Need --title, --article, --collection or --match. See: node src/cli.mjs --help');
  }
  const { browser, page } = await openBrowser({ headless: !opts.headed });
  try {
    if (opts.collection) {
      const target = opts.collection === true ? { title: opts.title } : { collectionId: opts.collection };
      await fetchCollection(page, target, opts);
      return;
    }
    if (opts.match) {
      const hits = await selectArticles(page, opts);
      if (!hits.length) return log(`No article matched /${opts.match}/`);
      log(`Matched ${hits.length} articles:`);
      hits.forEach((h) => log(`  - ${h.title}`));
      for (const h of hits) {
        try {
          await fetchOne(page, { articleId: h.id }, opts);
        } catch (e) {
          log(`  FAILED: ${h.title} -> ${e.message}`);
        }
        await new Promise((r) => setTimeout(r, TUNING.articleDelay));
      }
      return;
    }
    await fetchOne(page, { title: opts.title, articleId: opts.article }, opts);
  } finally {
    await browser.close();
  }
}

async function cmdPdf(opts) {
  const dir = opts._[1] ? path.resolve(opts._[1]) : null;
  if (!dir) return log('Usage: node src/cli.mjs pdf <book dir>');
  const name = path.basename(dir);
  const out = path.join(dir, `${name}.pdf`);
  const r = await imagesToPdf(path.join(dir, 'pages'), out);
  log(`PDF -> ${r.file} (${r.pages} pages)`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cmd = opts._[0];
  if (!cmd || opts.help || cmd === 'help') return log(HELP);
  if (cmd === 'catalog') return cmdCatalog(opts);
  if (cmd === 'list') return cmdList(opts);
  if (cmd === 'probe') return cmdProbe(opts);
  if (cmd === 'fetch') return cmdFetch(opts);
  if (cmd === 'pdf') return cmdPdf(opts);
  log(`Unknown command: ${cmd}\n${HELP}`);
  process.exitCode = 1;
}

main().catch((e) => {
  console.error(`\nERROR: ${e.message}`);
  process.exitCode = 1;
});
