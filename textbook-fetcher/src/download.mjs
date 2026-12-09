import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { TUNING, UA } from './config.mjs';

export function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let off = 2;
  while (off + 9 < buf.length) {
    if (buf[off] !== 0xff) {
      off += 1;
      continue;
    }
    const marker = buf[off + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      off += 2;
      continue;
    }
    const len = buf.readUInt16BE(off + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
    off += 2 + len;
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchOne(url, { retries = TUNING.retries } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Referer: 'https://www.toutiao.com/',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        redirect: 'follow',
      });
      if (res.status === 403 || res.status === 401) {
        const err = new Error(`图片签名已失效（HTTP ${res.status}）`);
        err.code = 'EXPIRED';
        throw err;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const ok = buf.length > 4096 && ((buf[0] === 0xff && buf[1] === 0xd8) || buf.subarray(0, 4).toString('hex') === '89504e47');
      if (!ok) throw new Error(`返回的不是图片（${buf.length} 字节）`);
      return buf;
    } catch (e) {
      lastErr = e;
      if (e.code === 'EXPIRED') throw e;
      if (attempt < retries) await sleep(800 * attempt);
    }
  }
  throw lastErr;
}

/**
 * 并发下载所有页面图到 dir，文件名 001.jpg / 002.jpg ...
 * images: [{ url }]（顺序即页码）；startAt 用于把多个文章拼成一本时续编号
 */
export async function downloadPages(
  images,
  dir,
  { concurrency = TUNING.concurrency, force = false, onProgress, startAt = 0, pad: padOpt } = {},
) {
  await fs.mkdir(dir, { recursive: true });
  const width = String(startAt + images.length).length;
  const pad = padOpt || (width < 3 ? 3 : width);
  const results = new Array(images.length);
  let done = 0;
  let next = 0;

  const worker = async () => {
    while (next < images.length) {
      const i = next++;
      const index = startAt + i + 1;
      const file = `${String(index).padStart(pad, '0')}.jpg`;
      const full = path.join(dir, file);
      if (!force) {
        const st = await fs.stat(full).catch(() => null);
        if (st && st.size > 4096) {
          const buf = await fs.readFile(full);
          const dim = jpegSize(buf);
          results[i] = { index, file, bytes: st.size, ...dim, sha256: sha256(buf), skipped: true };
          onProgress?.(++done, images.length, file);
          continue;
        }
      }
      try {
        const buf = await fetchOne(images[i].url);
        await fs.writeFile(full, buf);
        results[i] = { index, file, bytes: buf.length, ...jpegSize(buf), sha256: sha256(buf) };
      } catch (e) {
        results[i] = { index, file, failed: true, error: e.message };
      }
      onProgress?.(++done, images.length, file);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, images.length) }, worker));
  return results;
}

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}
