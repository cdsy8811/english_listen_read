import { TUNING } from './config.mjs';

const ARTICLE_ID_RE = /\/article\/(\d{10,})/;

/** 标题归一化：全半角括号、空白、大小写都抹平，方便按标题模糊匹配 */
export function normTitle(s) {
  return (s || '')
    .replace(/[（）]/g, (c) => (c === '（' ? '(' : ')'))
    .replace(/[\s\u3000]+/g, '')
    .replace(/[·•]/g, '')
    .toLowerCase();
}

/** 书名 → 目录名：去掉「（新版）」「电子课本」「高清教材」这类装饰词 */
export function toSlug(title) {
  const s = (title || '')
    .replace(/[（(]新版[)）]/g, '')
    .replace(/高清电子课本|高清教材|电子课本|电子教材/g, '')
    .replace(/[\\/:*?"<>|\s\u3000]+/g, '')
    .replace(/^[-_·]+|[-_·]+$/g, '');
  return s || 'untitled';
}

const READ_CARDS = () => {
  const out = [];
  document.querySelectorAll('a[href*="/article/"]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    const m = href.match(/\/article\/(\d{10,})/);
    if (!m) return;
    const title = (a.innerText || a.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
    if (!title || title.length < 4 || /^\d+\s*评论$/.test(title)) return;
    let card = a;
    for (let i = 0; i < 5 && card && !/\d+\s*阅读/.test(card.innerText || ''); i++) {
      card = card.parentElement;
    }
    out.push({
      id: m[1],
      title,
      url: `https://www.toutiao.com/article/${m[1]}/`,
      cardText: (card?.innerText || '').replace(/\s+/g, ' ').trim(),
    });
  });
  return out;
};

function parseCard(cardText) {
  const read = cardText.match(/(\d+)\s*阅读/);
  const date = cardText.match(/(\d{4}年)?\d{1,2}月\d{1,2}日/);
  return {
    readCount: read ? Number(read[1]) : null,
    dateText: date ? date[0] : '',
  };
}

/**
 * 打开账号主页，一屏一屏往下滚，直到条目不再增长。
 * 注意：列表是懒加载 + 前端渲染，刚打开时 DOM 里只有 1 条，
 * 必须「滚动 → 等加载 → 再滚动」，直接 scrollTo 到底会漏数据。
 * 返回 [{ id, title, url, readCount, dateText }]
 */
export async function collectCatalog(page, userUrl, { maxScrolls = TUNING.maxScrolls, onProgress } = {}) {
  await page.goto(userUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('a[href*="/article/"]', { timeout: 30000 });
  await page.waitForTimeout(2000);

  const items = new Map();
  const take = async () => {
    for (const rec of await page.evaluate(READ_CARDS)) {
      if (!items.has(rec.id)) {
        const { readCount, dateText } = parseCard(rec.cardText);
        items.set(rec.id, { id: rec.id, title: rec.title, url: rec.url, readCount, dateText });
      }
    }
  };

  await take();
  let idle = 0;
  let lastHeight = 0;
  for (let i = 0; i < maxScrolls && idle < TUNING.scrollIdleLimit; i++) {
    const before = items.size;
    const height = await page.evaluate(() => {
      window.scrollBy(0, Math.round(window.innerHeight * 0.85));
      return document.documentElement.scrollHeight;
    });
    await page.waitForTimeout(TUNING.scrollWait);
    await take();
    const grew = items.size > before || height > lastHeight;
    lastHeight = Math.max(lastHeight, height);
    idle = grew ? 0 : idle + 1;
    onProgress?.({ scroll: i + 1, found: items.size });
  }
  return [...items.values()];
}

/** 在账号主页里按标题找一篇文章（找不到就滚到底） */
export async function findArticle(page, userUrl, needle, opts = {}) {
  const target = normTitle(needle);
  const all = await collectCatalog(page, userUrl, opts);
  const hit = all.find((x) => normTitle(x.title).includes(target));
  return { hit, all };
}

const EXTRACT_ARTICLE = () => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const nodes = document.querySelectorAll('img.syl-page-img');
  const imgs = nodes.length
    ? [...nodes]
    : [...(document.querySelector('.article-content, .syl-article-base, article')?.querySelectorAll('img') || [])];

  const seen = new Set();
  const images = [];
  for (const img of imgs) {
    const src = img.getAttribute('data-src') || img.getAttribute('src') || '';
    if (!/^https?:\/\//.test(src)) continue;
    const key = src.split('?')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    images.push({ url: src, path: key });
  }

  const h1 = document.querySelector('h1');
  const title = clean((h1 && h1.innerText) || document.title.replace(/\s*-\s*今日头条\s*$/, ''));
  const metaText = clean(document.querySelector('.article-meta')?.innerText || '');
  const bodyText = clean(
    document.querySelector('.article-content, .syl-article-base, article')?.innerText || '',
  ).slice(0, 400);
  return { title, metaText, bodyText, images };
};

/**
 * 打开一篇文章，取出标题与所有页面图（顺序即 DOM 顺序）。
 * 图片地址带签名与过期时间，必须拿到就立刻下载，不要缓存 URL。
 */
/**
 * 合集型文章：正文没有页面图，只有指向各单元文章的链接（如「四下电子课本」）。
 * 按正文里的链接顺序返回，顺序即单元顺序。
 */
const EXTRACT_LINKS = () => {
  const root =
    document.querySelector('.article-content, .syl-article-base, article') || document.body || document.documentElement;
  if (!root) return [];
  const seen = new Set();
  const out = [];
  for (const a of root.querySelectorAll('a[href*="/article/"]')) {
    const m = (a.getAttribute('href') || '').match(/\/article\/(\d{10,})/);
    if (!m || seen.has(m[1])) continue;
    const title = (a.innerText || '').replace(/\s+/g, ' ').trim();
    if (!title || title.length > 40) continue;
    seen.add(m[1]);
    out.push({ id: m[1], title, url: `https://www.toutiao.com/article/${m[1]}/` });
  }
  return out;
};

export async function extractCollection(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page
    .waitForFunction(() => document.body && document.body.innerText.length > 50, { timeout: 20000 })
    .catch(() => {});
  await page.waitForTimeout(2500);
  const title = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    const t = (h1 && h1.innerText) || document.title.replace(/\s*-\s*今日头条\s*$/, '');
    return (t || '').replace(/\s+/g, ' ').trim();
  });
  const links = await page.evaluate(EXTRACT_LINKS);
  if (!links.length) throw new Error(`合集文章里没有找到子文章链接：${url}`);
  return { title, sourceUrl: url, links };
}

export async function extractArticle(page, url) {

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // 音频 / 视频类文章没有页面图，等不到就直接往下走，别耗 30 秒
  await page
    .waitForSelector('img.syl-page-img, .article-content img, article img', { timeout: 8000 })
    .catch(() => {});
  await page.waitForTimeout(1200);
  const data = await page.evaluate(EXTRACT_ARTICLE);
  if (!data.images.length) {
    const kind = await page
      .evaluate(() => {
        const hasAudio = !!document.querySelector('audio, [class*="audio"]');
        const hasVideo = !!document.querySelector('video');
        return hasAudio ? 'audio' : hasVideo ? 'video' : 'unknown';
      })
      .catch(() => 'unknown');
    throw new Error(`没有页面图（${kind}）：${url}`);
  }
  const dateMatch = data.metaText.match(/(\d{4}-\d{2}-\d{2}[ \d:]*)/);
  const authorMatch = data.metaText.match(/·\s*(\S+)\s*$/);
  const idMatch = url.match(/(\d{10,})/);
  return {
    ...data,
    sourceUrl: url,
    articleId: idMatch ? idMatch[1] : '',
    publishedAt: dateMatch ? dateMatch[1].trim() : '',
    author: authorMatch ? authorMatch[1] : '',
  };
}
