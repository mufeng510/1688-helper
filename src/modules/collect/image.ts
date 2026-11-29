// 以图搜图编排：MAIN world 上传参考图 → 等原生导航到 pc-image-search → 走原生「一件代发」筛选
// → 无限滚动采集并去重 → 逐商品进详情页补齐 48h揽收率/小红书面单/1件价格/发货地区 → 成功后一次性原子替换旧结果。
// 失败/暂停/停止绝不替换 result；每步写检查点可恢复；读不到一律 null/unknown 并记录原因，不当作不合格。

import {
  collectProgressDelete, collectProgressGet, collectProgressPut, imageSearchReplace,
} from '@/common/db';
import { newId, sha1Hex } from '@/common/id';
import { logger } from '@/common/log';
import { sendNotification } from '@/common/notify';
import { chromeStorageGet, chromeStorageSet } from '@/common/storage';
import { enqueue, tasksGet } from '@/common/tasks';
import { createBackgroundTab, injectIntoTab, runInBackgroundTab, waitForComplete } from '@/background/tab-runner';
import {
  offerIdFromRenderKey, parseFreight, parseMoney, parsePickup48h, parseSimilarity, withDisplayRank,
} from './pure';
import { extractDetailShipRegion } from './gift';
import type {
  CollectEndReason, CollectProgress, CollectStage, ImageSearchItem, ImageSearchResult,
  Task, TaskStatus, XhsWaybillStatus,
} from '@/common/types';

const log = logger('collect-image');
const UPLOAD_KEY = 'collect.temp.upload';
const TARGET_COUNT = 100;
const SEARCH_PAGE_URL = 'https://s.1688.com/selloffer/offer_search.htm?keywords=%C0%F1%C6%B7&beginPage=1';
const IMAGE_SEARCH_RE = /air\.1688\.com\/kapp\/1688-search\/pc-image-search/;
const ONE_PIECE_RE = /[?&]offerTags=1988226(?:&|$)/;

interface UploadInjected {
  ok: boolean;
  mode?: 'bridge' | 'upload';
  error?: string;
}
interface SearchOffer {
  objectId?: string;
  renderKey?: string;
  dataIndex?: string;
  aplusReport?: string;
  image?: string;
  title?: string;
  priceText?: string;
  shippingFeeText?: string;
  qtyText?: string;
  url?: string;
}
interface SearchPayload {
  ok: boolean;
  count?: number;
  onePieceDispatch?: boolean;
  url?: string;
  offers?: SearchOffer[];
  pendingFilter?: boolean;
  risk?: 'login' | 'baxia' | 'empty';
  error?: string;
}
interface DetailPayload {
  ok: boolean;
  risk?: 'login' | 'baxia' | 'empty';
  scriptText?: string;
  shipLocationText?: string;
  pickup48hText?: string;
  xhsWaybill?: XhsWaybillStatus;
  onePiecePriceText?: string;
  error?: string;
}

export interface ImageRunOutcome {
  outcome: 'done' | 'needs_human' | 'paused' | 'cancelled';
  reason?: string;
}

export interface ImageStartResult {
  enqueued: boolean;
  taskId?: string;
  reason?: string;
}

/** 入队并把参考图存入临时 storage（不写进任务 payload，避免大字段入队） */
export const startImageCollect = async (imageDataUrl: string): Promise<ImageStartResult> => {
  if (!/^data:image\/(png|jpe?g|bmp|webp);base64,/i.test(imageDataUrl)) {
    return { enqueued: false, reason: '参考图格式不支持（仅 jpg/jpeg/png/bmp/webp 的 data URL）' };
  }
  // chrome.storage.local 默认配额约 10MB（MV3），data URL 是 base64 膨胀后的文本，留足余量
  if (imageDataUrl.length > 6 * 1024 * 1024) return { enqueued: false, reason: '参考图过大（data URL 上限约 6MB）' };
  const task = await enqueue({
    type: 'image.search',
    payload: {},
    dedupeKey: `image.search:${await sha1Hex(imageDataUrl)}`,
  });
  if (!task) return { enqueued: false, reason: '相同参考图的搜索任务已在队列中' };
  await chromeStorageSet(UPLOAD_KEY, { dataUrl: imageDataUrl, savedAt: Date.now() });
  await collectProgressPut({
    taskId: task.id, kind: 'image', stage: 'created',
    seenIds: [], collected: [], verifiedIds: [], checkpointAt: Date.now(),
  });
  await log.info('图片搜索：任务已创建', { taskId: task.id });
  return { enqueued: true, taskId: task.id };
};

/** 等待标签 URL 满足谓词（上传后的导航 / 原生筛选后的 offerTags） */
const waitForUrl = (tabId: number, predicate: (url: string) => boolean, timeoutMs: number): Promise<string | undefined> =>
  new Promise((resolve) => {
    void (async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.url && predicate(tab.url)) { resolve(tab.url); return; }
      } catch { /* 标签可能已关闭 */ }
      const timer = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(undefined);
      }, timeoutMs);
      const listener = (id: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => {
        if (id !== tabId) return;
        const url = change.url ?? tab?.url ?? '';
        if (url && predicate(url)) {
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve(url);
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
    })();
  });

const closeTab = async (tabId: number | undefined): Promise<void> => {
  if (tabId === undefined) return;
  try { await chrome.tabs.remove(tabId); } catch { /* 用户可能已关闭 */ }
};

const riskReason = (risk: string): string =>
  risk === 'login' ? '1688 登录失效，需人工重新登录' : '页面出现可见的验证/拦截界面，需人工处理';

/** 由 scheduler.executeTask 调用；paused/cancelled 时调度器不得覆盖任务状态 */
export const runImageCollect = async (task: Task): Promise<ImageRunOutcome> => {
  let progress = await collectProgressGet(task.id);
  if (!progress) {
    progress = { taskId: task.id, kind: 'image', stage: 'created', seenIds: [], collected: [], verifiedIds: [], checkpointAt: Date.now() };
    await collectProgressPut(progress);
  }
  let searchTabId: number | undefined;
  let tabKept = false; // 风控/登录时保留后台标签，供人工处理

  const save = async (patch: Partial<CollectProgress>, stage?: CollectStage, message?: string): Promise<CollectProgress> => {
    const next: CollectProgress = {
      ...progress!, ...patch,
      ...(stage ? { stage } : {}),
      ...(message === undefined ? {} : { lastMessage: message.slice(0, 160) }),
      checkpointAt: Date.now(),
    };
    if (stage && stage !== progress!.stage) {
      await log.info('图片搜索：阶段切换', { taskId: task.id, from: progress!.stage, to: stage });
    }
    await collectProgressPut(next);
    progress = next;
    return next;
  };
  const taskStatus = async (): Promise<TaskStatus | undefined> => {
    const fresh = await tasksGet(task.id);
    if (!fresh) return undefined;
    if (fresh.status === 'paused' || fresh.status === 'cancelled') return fresh.status;
    // 租约被新一轮接管：旧执行立即退出，避免两个实例并发写同一检查点
    if (fresh.status === 'running' && task.lockedBy && fresh.lockedBy !== task.lockedBy) return 'cancelled';
    return fresh.status;
  };
  const stopIfNeeded = async (): Promise<ImageRunOutcome | undefined> => {
    const status = await taskStatus();
    if (status !== 'paused' && status !== 'cancelled') return undefined;
    await save({}, 'stopped', status === 'paused' ? '用户暂停' : '用户停止');
    await closeTab(searchTabId);
    await log.info('图片搜索：中断并保留检查点（不替换旧结果）', { taskId: task.id, status, collected: (progress!.collected ?? []).length });
    return { outcome: status === 'paused' ? 'paused' : 'cancelled' };
  };
  const failWithRisk = async (reason: string, risk: string): Promise<ImageRunOutcome> => {
    tabKept = true;
    await sendNotification({
      type: 'exception.collect.risk', title: '1688 图片搜索需要人工处理',
      body: `${riskReason(risk)}；后台标签已保留，人工处理后可恢复任务（旧结果未替换）。`,
      dedupeKey: `collect-risk:image:${task.id}`, forceDesktop: true,
    });
    await save({}, 'needs_human', reason);
    await log.warn('图片搜索：需要人工处理', { taskId: task.id, reason });
    return { outcome: 'needs_human', reason };
  };
  const fail = async (reason: string): Promise<ImageRunOutcome> => {
    await save({}, 'needs_human', reason);
    await sendNotification({
      type: 'exception.collect.error', title: '1688 图片搜索失败', body: reason,
      dedupeKey: `collect-error:image:${task.id}`, forceDesktop: true,
    });
    await log.error('图片搜索：失败（不替换旧结果）', { taskId: task.id, reason });
    await closeTab(searchTabId);
    return { outcome: 'needs_human', reason };
  };

  try {
    const stoppedBeforeStart = await stopIfNeeded();
    if (stoppedBeforeStart) return stoppedBeforeStart;

    // ---- 上传参考图（或复用检查点中的图搜 URL） ----
    let tabUrl = progress.tabUrl;
    if (!tabUrl) {
      await save({}, 'searching', '正在上传参考图');
      const searchTab = await createBackgroundTab(SEARCH_PAGE_URL);
      searchTabId = searchTab.id ?? undefined;
      if (searchTabId === undefined) return await fail('后台标签创建失败（无可用标签 id）');
      const loaded = await waitForComplete(searchTabId, 45_000);
      if (!loaded) return await fail('搜索页加载超时，未能上传参考图');

      // 扩展 API 保证在 ISOLATED world 可用：先把 storage 里的 data URL 写入 DOM 桥
      const bridge = await injectIntoTab<UploadInjected>(searchTabId, {
        injectFile: 'pages/inject/collect-image-upload.js', world: 'ISOLATED', tag: 'upload-bridge',
      });
      const bridgeValue = bridge.ok ? bridge.value : undefined;
      if (!bridgeValue?.ok) return await fail(bridgeValue?.error ?? '上传准备失败（未能读取临时参考图）');

      // MAIN world 负责 File/DataTransfer 注入与点击「搜索图片」。
      // 点击后页面导航，脚本返回值可能丢失，这里不等待它，改以 URL 导航为成功信号。
      void injectIntoTab<UploadInjected>(searchTabId, {
        injectFile: 'pages/inject/collect-image-upload.js', world: 'MAIN', tag: 'upload-main',
      });
      tabUrl = await waitForUrl(searchTabId, (u) => IMAGE_SEARCH_RE.test(u), 45_000);
      if (!tabUrl) return await fail('上传后未导航到以图搜图页（上传可能失败或页面结构已变更）');
      await save({ tabUrl }, 'searching', '已进入以图搜图页');
      await log.info('图片搜索：已进入以图搜图页', { taskId: task.id });
    } else {
      // 恢复：复用上次已得到的图搜 URL，无需重新上传
      const tab = await createBackgroundTab(tabUrl);
      searchTabId = tab.id ?? undefined;
      if (searchTabId === undefined) return await fail('恢复任务时后台标签创建失败');
      const loaded = await waitForComplete(searchTabId, 45_000);
      if (!loaded) return await fail('恢复任务时图搜页加载超时');
      await log.info('图片搜索：从检查点恢复', { taskId: task.id });
    }
    // 上传/恢复后页面导航会替换脚本上下文，若被人工关闭则后续注入自然失败，不会产出伪数据
    const stoppedAfterUpload = await stopIfNeeded();
    if (stoppedAfterUpload) return stoppedAfterUpload;

    let onePieceDispatch = ONE_PIECE_RE.test(tabUrl);
    let lastCount: number | undefined;
    let unchangedRounds = 0;
    let endReason: CollectEndReason = 'results_exhausted';

    // ---- 循环滚页 + 提取（每次注入脚本内部先滚到底并等待加载） ----
    for (;;) {
      const stopped = await stopIfNeeded();
      if (stopped) return stopped;
      const injected = await injectIntoTab<SearchPayload>(searchTabId!, {
        injectFile: 'pages/inject/collect-image-search.js', tag: 'image-search',
      });
      if (!injected.ok) return await fail(`图搜页注入失败：${injected.message.slice(0, 120)}`);
      const result = injected.value;
      if (!result) return await fail('图搜页未返回采集结果（页面结构可能已变更）');
      if (result.risk === 'baxia' || result.risk === 'login') return await failWithRisk(riskReason(result.risk), result.risk);

      if (result.pendingFilter) {
        // 已点击原生「一件代发」，等待平台导航带上 offerTags=1988226
        const nextUrl = await waitForUrl(searchTabId!, (u) => ONE_PIECE_RE.test(u), 25_000);
        if (!nextUrl) return await fail('点击原生「一件代发」后 URL 未出现 offerTags=1988226，未开始采集');
        tabUrl = nextUrl;
        onePieceDispatch = true;
        await save({ tabUrl }, 'searching', '已启用原生一件代发筛选');
        continue;
      }
      if (!result.ok) return await fail(result.error ?? '图搜页采集失败');
      if (!result.onePieceDispatch || !ONE_PIECE_RE.test(result.url ?? tabUrl)) {
        return await fail('一件代发筛选未生效（URL 缺 offerTags=1988226），禁止保存结果');
      }
      onePieceDispatch = true;

      const seen = new Set(progress.seenIds ?? []);
      const collected = [...(progress.collected ?? [])];
      let added = 0;
      for (const [i, offer] of (result.offers ?? []).entries()) {
        const objectId = (offer.objectId ?? '').trim();
        const offerId = /^\d+$/.test(objectId) ? objectId : offerIdFromRenderKey(offer.renderKey);
        if (!offerId || seen.has(offerId)) continue;
        seen.add(offerId);
        const rawRank = Number.parseInt(offer.dataIndex ?? '', 10);
        const similarity = parseSimilarity(offer.aplusReport);
        const shippingFee = parseFreight(offer.shippingFeeText);
        const item: ImageSearchItem = {
          offerId,
          rank: Number.isFinite(rawRank) ? rawRank : i, // 平台原始排名，不按相似度伪造
          image: offer.image,
          title: offer.title?.trim() || '未知',
          similarity: similarity.value,
          ...(Object.keys(similarity.raw).length > 0 ? { similarityRaw: similarity.raw } : {}),
          price: parseMoney(offer.priceText),
          shippingFee,
          shippingFeeText: offer.shippingFeeText,
          // 列表城市仅供初筛；详情核验前一律 null，绝不把列表地区当详情结果
          shipRegion: null,
          pickup48h: null,
          xhsWaybill: 'unknown',
          url: offer.url ?? `https://detail.1688.com/offer/${offerId}.html`,
          onePiecePrice: null,
        };
        collected.push(item);
        added += 1;
      }
      if (added > 0) {
        // 单轮可能一次加载 60 条，累计后必须截到目标上限，不能为了凑数保存更多
        const trimmed = collected.slice(0, TARGET_COUNT);
        await save({ seenIds: [...seen], collected: trimmed }, 'paging', `已采集 ${trimmed.length} 件`);
        await log.info('图片搜索：采集卡片', { taskId: task.id, added, total: trimmed.length });
      }

      const count = result.count ?? 0;
      if (lastCount !== undefined && count <= lastCount && added === 0) unchangedRounds += 1;
      else unchangedRounds = 0;
      lastCount = count;
      const stoppedAfterRound = await stopIfNeeded();
      if (stoppedAfterRound) return stoppedAfterRound;
      if ((progress.collected ?? []).length >= TARGET_COUNT) { endReason = 'target_reached'; break; }
      if (unchangedRounds >= 2) break; // 连续两次数量不变 = 结果耗尽
    }

    // ---- 逐商品进详情页补齐（失败=未知，不淘汰商品，也不影响最终结果保存） ----
    const verified = new Set(progress.verifiedIds ?? []);
    for (const item of progress.collected ?? []) {
      const stopped = await stopIfNeeded();
      if (stopped) return stopped;
      if (verified.has(item.offerId)) continue;
      const detailRun = await runInBackgroundTab<DetailPayload>({
        url: `https://detail.1688.com/offer/${item.offerId}.html`,
        injectFile: 'pages/inject/collect-gift-detail.js',
        timeoutMs: 45_000,
        settleMs: 1_800,
        keepTabOnOutcome: (v: unknown) => {
          const r = v as DetailPayload | undefined;
          return r?.risk === 'baxia' || r?.risk === 'login';
        },
      });
      const stoppedAtDetail = await stopIfNeeded();
      if (stoppedAtDetail) return stoppedAtDetail;
      if (!detailRun.ok) {
        await log.warn('图片搜索：详情补齐失败，字段保持未知', { taskId: task.id, offerId: item.offerId, kind: detailRun.error.kind });
        continue; // 不记入 verifiedIds，恢复时重试
      }
      const detail = detailRun.value;
      if (!detail) {
        await log.warn('图片搜索：详情无返回值，字段保持未知', { taskId: task.id, offerId: item.offerId });
        continue;
      }
      if (detail.risk === 'baxia' || detail.risk === 'login') return await failWithRisk(riskReason(detail.risk), detail.risk);

      const missing: string[] = [];
      if (detail.pickup48hText) {
        item.pickup48hText = detail.pickup48hText.slice(0, 40);
        item.pickup48h = parsePickup48h(item.pickup48hText);
        if (item.pickup48h === null) missing.push('48h揽收率无法解析');
      } else missing.push('48h揽收率');
      item.xhsWaybill = detail.xhsWaybill ?? 'unknown';
      if (!detail.xhsWaybill) missing.push('小红书面单（区块不可读）');
      if (detail.onePiecePriceText) {
        const n = parseMoney(detail.onePiecePriceText);
        item.onePiecePrice = n;
        if (n === null) missing.push('1件价格无法解析');
      } else missing.push('1件价格');
      const shipRegion = extractDetailShipRegion(detail.scriptText, detail.shipLocationText);
      if (shipRegion) item.shipRegion = shipRegion;
      else missing.push('发货地区');
      if (missing.length > 0) {
        await log.warn('图片搜索：部分详情字段未知', { taskId: task.id, offerId: item.offerId, missing });
      }
      verified.add(item.offerId);
      await save({ verifiedIds: [...verified], collected: progress.collected }, 'verifying', `详情补齐 ${item.offerId}`);
    }

    const finalStopped = await stopIfNeeded();
    if (finalStopped) return finalStopped;

    // ---- 成功：排序仅用于展示次序，rank 保持平台原始值；一次性原子替换旧结果 ----
    const ordered = withDisplayRank(progress.collected ?? []).map(({ displayRank, ...rest }) => rest);
    const stored = await chromeStorageGet<{ dataUrl?: string }>(UPLOAD_KEY);
    const result: ImageSearchResult = {
      key: 'latest',
      taskId: task.id,
      startedAt: task.createdAt,
      finishedAt: Date.now(),
      ...(stored?.dataUrl ? { imageDataUrl: stored.dataUrl, imageSavedAt: Date.now() } : {}),
      onePieceDispatch,
      items: ordered,
      endReason,
    };
    await imageSearchReplace(result);
    await save({}, 'done', `完成：${ordered.length} 件`);
    await collectProgressDelete(task.id);
    await chrome.storage.local.remove(UPLOAD_KEY);
    if (!tabKept) await closeTab(searchTabId);
    await log.info('图片搜索：任务完成（已原子替换旧结果）', {
      taskId: task.id, count: ordered.length, endReason, onePieceDispatch,
    });
    await sendNotification({
      type: 'collect.image_done',
      title: '1688 图片搜索完成',
      body: `共 ${ordered.length} 件（${endReason === 'target_reached' ? '已达 100 件目标' : '结果已耗尽'}），已按相似度/价格/48h揽收率/小红书面单排序。`,
      dedupeKey: `collect-image-done:${task.id}`,
    });
    return { outcome: 'done' };
  } catch (err) {
    const reason = `图片搜索异常：${err instanceof Error ? err.message : String(err)}`;
    await log.error('图片搜索：未预期异常，保留检查点与旧结果', { taskId: task.id, reason });
    await save({}, 'needs_human', reason);
    await sendNotification({
      type: 'exception.collect.error', title: '1688 图片搜索异常', body: reason,
      dedupeKey: `collect-error:image:${task.id}`, forceDesktop: true,
    });
    if (!tabKept) await closeTab(searchTabId);
    return { outcome: 'needs_human', reason };
  }
};
