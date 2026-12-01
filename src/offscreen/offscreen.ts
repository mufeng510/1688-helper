// Offscreen 文档：SW 没有 URL.createObjectURL，且 chrome.downloads 的 url 参数对超长 data URL 有截断风险。
// 这里负责取字节、必要时用 DOM canvas 压缩、打成一个 ZIP，再把 blob URL 交回 SW 下载。
// 同时规避页面 CSP：这是扩展自己的文档，不是 1688 页面。
import {
  compressionSteps, MAX_IMAGE_BYTES, needsCompression,
  type DownloadItem,
} from '@/modules/downloadImages/pure';
import { buildZip, type ZipEntry } from '@/modules/downloadImages/zip';

interface MakeZipRequest {
  type: 'downloadImages.makeZip';
  items: DownloadItem[];
  zipName: string;
}

interface MakeZipResponse {
  ok: boolean;
  url?: string;
  zipName?: string;
  bytes?: number;
  total?: number;
  okCount?: number;
  failed?: number;
  compressed?: number;
  errors?: string[];
  error?: string;
}

const createdUrls = new Set<string>();

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas.toBlob 返回空'))), type, quality);
  });

export interface CompressedOutput {
  blob: Blob;
  type: string;
}

// PNG 无有损质量参数，只能靠「先原样重编码、再逐步降尺寸」；放不下的最后退回 JPEG 保尺寸
const PNG_SCALES = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.42, 0.35, 0.28, 0.22, 0.16];

/** 保格式优先：PNG 先试 PNG（原样/降尺寸），仍超限再退回 JPEG；JPEG 源按「保分辨率降质量→降尺寸」 */
const compress = async (blob: Blob): Promise<CompressedOutput | null> => {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return null;
  }
  const isPng = blob.type === 'image/png';
  const draw = (scale: number): HTMLCanvasElement => {
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d 上下文不可用');
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas;
  };
  try {
    if (isPng) {
      for (const scale of PNG_SCALES) {
        const canvas = draw(scale);
        const out = await toBlob(canvas, 'image/png', 1);
        if (out.size <= MAX_IMAGE_BYTES) return { blob: out, type: 'image/png' };
      }
    }
    for (const step of compressionSteps()) {
      const canvas = draw(step.scale);
      const out = await toBlob(canvas, 'image/jpeg', step.quality);
      if (out.size <= MAX_IMAGE_BYTES) return { blob: out, type: 'image/jpeg' };
    }
  } finally {
    bitmap.close();
  }
  return null;
};

const reportProgress = (done: number, total: number): void => {
  void chrome.runtime.sendMessage({ type: 'downloadImages.progress', done, total }).catch(() => {
    /* SW 可能正忙，进度丢失不影响打包 */
  });
};

const makeZip = async (req: MakeZipRequest): Promise<MakeZipResponse> => {
  const entries: ZipEntry[] = [];
  const errors: string[] = [];
  let compressed = 0;
  const total = req.items.length;

  for (const [i, item] of req.items.entries()) {
    try {
      const resp = await fetch(item.url, { credentials: 'omit' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      let blob = await resp.blob();
      if (blob.size === 0) throw new Error('图片内容为空');
      let name = item.name;
      if (needsCompression(blob.size, item.category)) {
        const out = await compress(blob);
        if (!out || out.blob.size > MAX_IMAGE_BYTES) throw new Error('压缩后仍超过 3M，已跳过该图');
        blob = out.blob;
        compressed += 1;
        // 压缩输出格式与条目名扩展名同步，避免名实不符（PNG 保留 .PNG；退回 JPEG 改 .JPG）
        name = name.replace(/\.[^.]+$/, out.type === 'image/png' ? '.PNG' : '.JPG');
      }
      entries.push({ name, data: new Uint8Array(await blob.arrayBuffer()) });
    } catch (err) {
      if (errors.length < 8) {
        errors.push(`${item.name}：${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
      }
    }
    reportProgress(i + 1, total);
  }

  if (entries.length === 0) throw new Error(`所有图片均处理失败：${errors[0] ?? '未知原因'}`);
  const bytes = buildZip(entries);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  createdUrls.add(url);
  return {
    ok: true, url, zipName: req.zipName, bytes: bytes.length,
    total, okCount: entries.length, failed: total - entries.length, compressed, errors,
  };
};

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: MakeZipResponse) => void) => {
  const m = msg as { type?: string; items?: DownloadItem[]; zipName?: string };
  // 就绪探测：SW 必须等本文档的 module script 执行完、监听器注册后再发打包任务
  if (m?.type === 'downloadImages.ping') {
    sendResponse({ ok: true });
    return false;
  }
  if (m?.type === 'downloadImages.makeZip') {
    void makeZip({
      type: 'downloadImages.makeZip',
      items: Array.isArray(m.items) ? m.items : [],
      zipName: typeof m.zipName === 'string' ? m.zipName : '1688-unknown-铺货资料.zip',
    }).then(sendResponse, (err: unknown) => {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
    return true; // 异步 sendResponse
  }
  if (m?.type === 'downloadImages.cleanup') {
    for (const url of createdUrls) URL.revokeObjectURL(url);
    createdUrls.clear();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
