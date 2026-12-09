import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { UA } from './config.mjs';

/**
 * 头条正文是前端渲染 + 图片走签名防盗链，纯 fetch 拿到的是一段反爬脚本。
 * 所以这里用真实 Chromium 打开页面，从 DOM 里取图片地址，再带 Referer 下载。
 */
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

export function resolveChrome() {
  // 1) 显式指定 2) 本机已装 Chrome/Edge 3) playwright 自带 chromium
  for (const p of CHROME_CANDIDATES) {
    if (p && fs.existsSync(p)) return p;
  }
  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch {
    /* playwright 未安装浏览器时这里会抛错，忽略 */
  }
  throw new Error(
    '找不到可用的 Chromium。请设置环境变量 CHROME_PATH 指向 chrome.exe，或执行 `npx playwright install chromium`。',
  );
}

export async function openBrowser({ headless = true } = {}) {
  const executablePath = resolveChrome();
  const browser = await chromium.launch({
    executablePath,
    headless,
    args: ['--disable-blink-features=AutomationControlled', '--lang=zh-CN'],
  });
  const context = await browser.newContext({
    userAgent: UA,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  // 去掉最明显的自动化特征
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  const page = await context.newPage();
  return { browser, context, page };
}
