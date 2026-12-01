// 1688 铺货资料下载编排（SW 侧）：把所有图片交给 offscreen 打包成 ZIP → SW 只下载一个 blob URL。
// 进度写 chrome.storage.session 供 popup 轮询；结束时桌面通知。
import { logger } from '@/common/log';
import { sendNotification } from '@/common/notify';
import {
  buildDownloadItems, countDroppedUrls, zipNameOf,
  type DownloadImagesPayload, type DownloadItem,
} from './pure';

const log = logger('downloadImages');

const PROGRESS_KEY = 'downloadImages.progress';
/** updatedAt 超过该值视为陈旧任务（如 SW 被回收），允许新任务抢占 */
const STALE_LOCK_MS = 60 * 1000;
const OFFSCREEN_URL = 'pages/offscreen/offscreen.html';

export interface DownloadProgress {
  status: 'running' | 'done' | 'failed';
  startedAt: number;
  updatedAt: number;
  offerId: string;
  zipName: string;
  total: number;
  done: number;
  ok: number;
  failed: number;
  compressed: number;
  errors: string[];
}

/** 同一事件循环内的原子闸门：阻止两个几乎同时到达的 start 消息双重启动 */
let jobStarting = false;

export const readProgress = async (): Promise<DownloadProgress | undefined> => {
  const stored = await chrome.storage.session.get(PROGRESS_KEY);
  return stored[PROGRESS_KEY] as DownloadProgress | undefined;
};

const writeProgress = async (progress: DownloadProgress): Promise<void> => {
  try {
    await chrome.storage.session.set({ [PROGRESS_KEY]: progress });
  } catch (err) {
    // 进度写入失败不能中断打包/下载本身
    console.warn('[1688helper] 铺货下载进度写入失败', err);
  }
};

/** offscreen 每处理完一张图就回报一次，SW 更新进度供 popup 轮询 */
export const applyProgress = async (done: number, total: number): Promise<void> => {
  const progress = await readProgress();
  if (!progress || progress.status !== 'running') return;
  progress.done = Math.min(done, total);
  progress.total = total;
  progress.updatedAt = Date.now();
  await writeProgress(progress);
};

interface ZipResult {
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

/** hasDocument() 仅 Chrome 150+；项目最低支持 120，统一用 getContexts（116+）判定 */
const hasOffscreenDocument = async (): Promise<boolean> => {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  return contexts.length > 0;
};

/** module script 是异步加载的：createDocument resolve 不等于监听器已注册，必须 ping 等到就绪 */
const pingOffscreen = async (): Promise<boolean> => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const pong = await chrome.runtime.sendMessage({ type: 'downloadImages.ping' }) as { ok?: boolean } | undefined;
      if (pong?.ok) return true;
    } catch {
      /* 监听器尚未注册时 sendMessage 会抛「Receiving end does not exist」 */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};

const ensureOffscreen = async (): Promise<void> => {
  if (!(await hasOffscreenDocument())) {
    await chrome.offscreen.createDocument({
      url: chrome.runtime.getURL(OFFSCREEN_URL),
      reasons: ['BLOBS'],
      justification: '把 1688 商品图片压缩并打成 ZIP 压缩包后下载',
    });
  }
  if (!(await pingOffscreen())) throw new Error('offscreen 打包文档未就绪（脚本可能加载失败），请重载扩展后重试');
};

const closeOffscreen = async (): Promise<void> => {
  try {
    // downloads.download resolve 只代表下载已开始；给下载管理器一点时间读完 blob 再回收
    await new Promise((r) => setTimeout(r, 1500));
    await chrome.runtime.sendMessage({ type: 'downloadImages.cleanup' });
    if (await hasOffscreenDocument()) await chrome.offscreen.closeDocument();
  } catch (err) {
    console.warn('[1688helper] 铺货下载 offscreen 清理失败', err);
  }
};

const runAll = async (
  items: DownloadItem[], payload: DownloadImagesPayload, progress: DownloadProgress, warnings: string[],
): Promise<void> => {
  let offscreenReady = false;
  try {
    await ensureOffscreen();
    offscreenReady = true;
    const zipName = zipNameOf(payload);
    let result: ZipResult | undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        result = await chrome.runtime.sendMessage({ type: 'downloadImages.makeZip', items, zipName }) as ZipResult | undefined;
      } catch (err) {
        result = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      // 有明确结果（成功或业务失败）就停止；undefined 表示消息没送达，稍后重试
      if (result && (result.ok || result.error)) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    if (!result?.ok) throw new Error(result?.error ?? '打包失败（offscreen 无返回，已重试 3 次）');
    if (!result.url) throw new Error('打包成功但未返回 blob URL');
    await chrome.downloads.download({ url: result.url, filename: zipName, conflictAction: 'uniquify' });

    progress.done = progress.total;
    progress.ok = result.okCount ?? 0;
    progress.failed = result.failed ?? 0;
    progress.compressed = result.compressed ?? 0;
    progress.errors.push(...(result.errors ?? []));
  } catch (err) {
    progress.failed = progress.total;
    progress.errors.push(`打包失败：${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
  } finally {
    if (offscreenReady) await closeOffscreen();
  }

  progress.errors.unshift(...warnings.slice(0, 4));
  if (progress.errors.length > 8) progress.errors.length = 8;
  progress.status = progress.ok > 0 ? 'done' : 'failed';
  progress.updatedAt = Date.now();
  await writeProgress(progress);

  const errorText = progress.errors.length ? ` 原因：${progress.errors[0]}` : '';
  const summary = `商品 ${progress.offerId} 铺货资料压缩包 ${progress.zipName}：收录 ${progress.ok}/${progress.total} 张，压缩 ${progress.compressed} 张，失败 ${progress.failed} 张。${warnings.length ? `注意：${warnings.join('；')}` : ''}${errorText}`;
  await log.info('铺货资料下载结束', {
    offerId: progress.offerId, total: progress.total, ok: progress.ok,
    failed: progress.failed, compressed: progress.compressed, warnings, errors: progress.errors,
  });
  try {
    await sendNotification({
      type: 'collect.images.done',
      title: progress.status === 'done' && warnings.length === 0 ? '铺货资料压缩包下载完成' : '铺货资料压缩包部分失败',
      body: summary,
      dedupeKey: `download-images:${progress.offerId}:${progress.startedAt}`,
      forceDesktop: true,
    });
  } catch (err) {
    // 通知失败不影响已完成的下载
    console.warn('[1688helper] 铺货下载通知失败', err);
  }
};

/** 启动打包下载：立即返回图片总数与压缩包名，后台逐张处理 */
export const startDownloadImages = async (payload: DownloadImagesPayload): Promise<{ total: number; zipName: string }> => {
  if (jobStarting) throw new Error('已有下载任务正在启动，请稍后再试');
  jobStarting = true;
  try {
    const items = buildDownloadItems(payload);
    if (items.length === 0) throw new Error('未解析到可下载的图片（主图/详情图/SKU 图均为空）');
    const existing = await readProgress();
    if (existing?.status === 'running' && Date.now() - existing.updatedAt < STALE_LOCK_MS) {
      throw new Error('已有一批铺货资料正在打包，请等待完成后再试');
    }
    const warnings: string[] = [];
    const dropped = countDroppedUrls(payload);
    if (dropped > 0) warnings.push(`${dropped} 张图片因域名或格式不合法被跳过`);
    if (payload.detailError) warnings.push(payload.detailError.slice(0, 120));

    const offerId = /^1688-(\d+)-/.exec(zipNameOf(payload))?.[1] ?? 'unknown';
    const zipName = zipNameOf(payload);
    const progress: DownloadProgress = {
      status: 'running', startedAt: Date.now(), updatedAt: Date.now(), offerId, zipName,
      total: items.length, done: 0, ok: 0, failed: 0, compressed: 0, errors: [],
    };
    await writeProgress(progress);
    await log.info('铺货资料打包开始', { offerId, total: items.length, warnings });
    void runAll(items, payload, progress, warnings).catch((err) => {
      progress.status = 'failed';
      progress.errors.push(`任务异常：${err instanceof Error ? err.message : String(err)}`.slice(0, 200));
      void writeProgress(progress);
      void log.error('铺货资料下载任务异常', String(err));
    });
    return { total: items.length, zipName };
  } finally {
    jobStarting = false;
  }
};
