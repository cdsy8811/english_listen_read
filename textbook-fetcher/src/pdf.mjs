import fs from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

/**
 * 把 pages/*.jpg 合成一本 PDF（原图直嵌，不重新压缩）。
 * 页面尺寸按 A4 宽度等比缩放，方便在电脑/平板上翻着核对。
 */
export async function imagesToPdf(pagesDir, outFile, { pageWidth = 595 } = {}) {
  const files = (await fs.readdir(pagesDir))
    .filter((f) => /^\d+\.jpe?g$/i.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  if (!files.length) throw new Error(`目录里没有页面图：${pagesDir}`);

  const pdf = await PDFDocument.create();
  pdf.setTitle(path.basename(outFile, '.pdf'));
  pdf.setProducer('textbook-fetcher');
  pdf.setCreationDate(new Date());

  for (const f of files) {
    const bytes = await fs.readFile(path.join(pagesDir, f));
    const img = await pdf.embedJpg(bytes);
    const scale = pageWidth / img.width;
    const w = pageWidth;
    const h = img.height * scale;
    const page = pdf.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  }

  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await fs.writeFile(outFile, await pdf.save());
  return { file: outFile, pages: files.length };
}
