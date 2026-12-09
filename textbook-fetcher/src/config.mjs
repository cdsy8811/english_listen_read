import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 工具根目录（textbook-fetcher/） */
export const ROOT = path.resolve(here, '..');

/** 默认目标账号：知语课堂（电子课本合集） */
export const DEFAULT_USER_URL =
  'https://www.toutiao.com/c/user/token/MS4wLjABAAAAlJpcbmXZarcJj7VUCy-YZSYz7DuordKKh725NgE21tE/';

export const PATHS = {
  data: path.join(ROOT, 'data'),
  catalog: path.join(ROOT, 'data', 'catalog.json'),
  books: path.join(ROOT, 'data', 'books'),
};

/** 抓取节流参数，改这里即可，不要散落在代码里 */
export const TUNING = {
  /** 目录页最多滚动次数，防止死循环 */
  maxScrolls: 200,
  /** 连续多少次滚动没有新条目就认为到底了 */
  scrollIdleLimit: 4,
  /** 每次滚动后等待时间（ms） */
  scrollWait: 1100,
  /** 图片并发下载数 */
  concurrency: 6,
  /** 单张图重试次数 */
  retries: 3,
  /** 抓完一本书后歇一下，别把对方打疼 */
  articleDelay: 3000,
};

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
