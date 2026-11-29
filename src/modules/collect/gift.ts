// 礼品搜集编排：关键词搜索（后台标签）→ 候选去重 → 逐商品详情核验 → 合格入库 → 批次统计。
// 一切状态持久化到 collectProgress，每处理一个商品落盘一次；暂停/停止立即退出且保留检查点。
// 绝不伪造数据：读不到就是 null/未知，地区核验只用详情页发货地，列表地区不参与核验。

import {
  collectProgressDelete, collectProgressGet, collectProgressPut,
  giftBatchGet, giftBatchPut, giftItemPutMany, metaGet,
} from '@/common/db';
import { newId } from '@/common/id';
import { logger } from '@/common/log';
import { sendNotification } from '@/common/notify';
import { enqueue, tasksGet } from '@/common/tasks';
import { runInBackgroundTab } from '@/background/tab-runner';
import {
  isGiftQualified, isOnePieceMoq, parseFreight, parseMoq, parseMoney, regionMatches, totalCost,
} from './pure';
import type {
  CollectEndReason, CollectProgress, CollectRegionLevel, CollectRegionOptions, CollectStage,
  GiftBatch, GiftItem, Task, TaskStatus,
} from '@/common/types';

const log = logger('collect-gift');
const TARGET_COUNT = 20;
const REGIONS_META_KEY = 'collect.regions';
// docs/1688_PAGES.md §8.1：搜索表单 accept-charset=GBK，「礼品」= %C0%F1%C6%B7（UTF-8 会被读成乱码）
const KEYWORDS_GBK = '%C0%F1%C6%B7';

interface SearchOffer {
  offerId: string;
  title: string;
  image?: string;
  priceText?: string;
  qtyText?: string;
  area?: string;
  url: string;
}
interface SearchPayload {
  ok: boolean;
  offers?: SearchOffer[];
  risk?: 'login' | 'baxia' | 'empty';
  url?: string;
  error?: string;
}
interface DetailPayload {
  ok: boolean;
  offerId?: string;
  title?: string;
  scriptText?: string;
  shipLocationText?: string;
  addressRegion?: string;
  freightText?: string;
  onePiecePriceText?: string;
  pickup48hText?: string;
  risk?: 'login' | 'baxia' | 'empty';
  error?: string;
}

export interface GiftRunOutcome {
  outcome: 'done' | 'needs_human' | 'paused' | 'cancelled';
  reason?: string;
  batchId?: string;
}

const uniq = (ids: string[]): string[] => Array.from(new Set(ids));

/** 地区层级只来自原生控件缓存；未知输入按省名处理，由 regionMatches 实际核验（不匹配就不会产出合格品） */
export const resolveRegionLevel = async (region: string): Promise<CollectRegionLevel> => {
  if (/所有地区|全部地区/.test(region)) return 'all';
  const options = await metaGet<CollectRegionOptions>(REGIONS_META_KEY);
  if (options?.provinces.includes(region)) return 'province';
  if (options?.macros.includes(region)) return 'macro';
  return 'province';
};

// ---------- 详情页字段解析（脚本文本由 SW 解析，不使用列表数据） ----------
const keyPattern = (key: string): string => `(?:["'])?${key}(?:["'])?`;

/** 取 JSON 对象的原文（花括号配对，跳过字符串内的括号） */
const extractObject = (text: string, key: string): string | null => {
  const m = new RegExp(`${keyPattern(key)}\\s*:\\s*\\{`).exec(text);
  if (!m || m.index === undefined) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
};

const readNumber = (obj: string | null, key: string): string | undefined => {
  if (!obj) return undefined;
  const m = new RegExp(`${keyPattern(key)}\\s*:\\s*("?)(-?\\d+(?:\\.\\d+)?)\\1`).exec(obj);
  return m?.[2];
};

const readString = (obj: string | null, key: string): string | undefined => {
  if (!obj) return undefined;
  const m = new RegExp(`${keyPattern(key)}\\s*:\\s*"([^"]+)"`).exec(obj);
  return m?.[1];
};

/** 枚举文本中所有花括号配对的对象（用于 skuInfoMap 的多 SKU） */
const enumerateObjects = (text: string | null): string[] => {
  if (!text) return [];
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('{', i);
    if (start < 0) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = start;
    for (; end < text.length; end += 1) {
      const ch = text[end]!;
      if (inString) {
        if (escaped) { escaped = false; continue; }
        if (ch === '\\') { escaped = true; continue; }
        if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    out.push(text.slice(start, end + 1));
    i = end + 1;
  }
  return out;
};

interface ParsedDetail {
  shipRegion: string | null;
  moq: number | null;
  unitPrice: number | null;
  unitPriceText?: string;
  shippingFee: number | null;
  shippingFeeText?: string;
}

const parseDetail = (d: DetailPayload): ParsedDetail => {
  const scriptText = d.scriptText ?? '';
  const shipping = extractObject(scriptText, 'shippingServices');
  const orderParamModel = extractObject(scriptText, 'orderParamModel');
  const orderParam = extractObject(scriptText, 'orderParam') ?? orderParamModel;
  const skuModel = extractObject(scriptText, 'skuModel');
  const skuMap = skuModel ? extractObject(skuModel, 'skuInfoMap') : null;

  // 发货地区只取详情结构化数据 / 详情 DOM；绝不把列表 area@ 当作核验结果
  const shipRegion = readString(shipping, 'location') ?? d.shipLocationText ?? null;
  const moq = parseMoq(readNumber(orderParam, 'beginNum'), readNumber(shipping, 'startAmount') ?? readNumber(orderParamModel, 'startAmount'));

  let unitPrice: number | null = null;
  let unitPriceText: string | undefined;
  if (d.onePiecePriceText) {
    const n = parseMoney(d.onePiecePriceText); // 页面「1件价格」优先
    if (n !== null) { unitPrice = n; unitPriceText = d.onePiecePriceText; }
  }
  if (unitPrice === null) {
    // 取「一件购买适用」的 SKU：priceAmount 是数量，绝不能当价格用。
    // 在所有 priceAmount=1（或缺失）的 SKU 中取最低有效价，才是真实的单件可购最低价。
    const candidates: Array<{ price: number; raw: string }> = [];
    for (const sku of enumerateObjects(skuMap)) {
      const amount = readNumber(sku, 'priceAmount');
      if (amount !== undefined && Number(amount) !== 1) continue;
      for (const key of ['discountPrice', 'price']) {
        const raw = readNumber(sku, key);
        if (raw === undefined) continue;
        const n = parseMoney(raw);
        if (n !== null) candidates.push({ price: n, raw });
      }
    }
    candidates.sort((a, b) => a.price - b.price);
    if (candidates[0]) { unitPrice = candidates[0].price; unitPriceText = candidates[0].raw; }
  }

  const shippingFeeText = d.freightText?.slice(0, 80);
  const shippingFee = parseFreight(shippingFeeText);
  return { shipRegion, moq, unitPrice, unitPriceText, shippingFee, shippingFeeText };
};

/** 图片搜索详情补齐复用：仅从详情脚本/DOM 读发货地 */
export const extractDetailShipRegion = (scriptText: string | undefined, domText: string | undefined): string | null => {
  const shipping = scriptText ? extractObject(scriptText, 'shippingServices') : null;
  return readString(shipping, 'location') ?? domText ?? null;
};

// ---------- 任务入口 ----------

export interface GiftStartResult {
  enqueued: boolean;
  taskId?: string;
  batchId?: string;
  reason?: string;
}

/** 入队并写好初始批次/检查点；调度器随后调用 runGiftCollect */
export const startGiftCollect = async (region: string): Promise<GiftStartResult> => {
  const regionLevel = await resolveRegionLevel(region);
  const batchId = newId('giftbatch');
  const task = await enqueue({
    type: 'gift.collect',
    payload: { region, regionLevel, batchId },
    // 同一天同地区不重复排队；完成后可再次启动新批次
    dedupeKey: `gift.collect:${region}:${new Date().toISOString().slice(0, 10)}`,
  });
  if (!task) return { enqueued: false, reason: '该地区今天已有礼品搜集任务在队列中' };
  const now = Date.now();
  await giftBatchPut({
    id: batchId,
    taskId: task.id,
    startedAt: now,
    region,
    regionLevel,
    candidateCount: 0,
    verifiedCount: 0,
    qualifiedCount: 0,
    endReason: 'error', // 占位：任务结束时覆盖为真实 endReason
  });
  await collectProgressPut({
    taskId: task.id, kind: 'gift', stage: 'created', batchId,
    candidates: [], scannedIds: [], verifiedIds: [], qualifiedIds: [], checkpointAt: now,
  });
  if (regionLevel === 'macro') {
    await log.warn('礼品搜集：大区层级无法与详情页省名可靠对应，按保守规则将不匹配任何商品', { taskId: task.id, region });
  }
  await log.info('礼品搜集：任务已创建', { taskId: task.id, batchId, region, regionLevel });
  return { enqueued: true, taskId: task.id, batchId };
};

const riskReason = (risk: string): string =>
  risk === 'login' ? '1688 登录失效，需人工重新登录' : '页面出现可见的验证/拦截界面，需人工处理';

const notifyRisk = async (taskId: string, risk: string, offerId?: string): Promise<void> => {
  await sendNotification({
    type: 'exception.collect.risk',
    title: '1688 礼品搜集需要人工处理',
    body: `${riskReason(risk)}${offerId ? `（商品 ${offerId}）` : ''}；后台标签已保留，人工处理后可恢复任务。`,
    dedupeKey: `collect-risk:gift:${taskId}:${offerId ?? 'search'}`,
    forceDesktop: true,
  });
};

/** 由 scheduler.executeTask 调用。返回 outcome 供调度器决定任务状态；paused/cancelled 时调度器不得覆盖状态。 */
export const runGiftCollect = async (task: Task): Promise<GiftRunOutcome> => {
  const region = String(task.payload['region'] ?? '所有地区');
  const regionLevel = (task.payload['regionLevel'] as CollectRegionLevel | undefined) ?? await resolveRegionLevel(region);
  let batchId = String(task.payload['batchId'] ?? '');
  let progress = await collectProgressGet(task.id);
  if (!progress) {
    if (!batchId) batchId = newId('giftbatch');
    progress = {
      taskId: task.id, kind: 'gift', stage: 'created', batchId,
      candidates: [], scannedIds: [], verifiedIds: [], qualifiedIds: [], checkpointAt: Date.now(),
    };
    await collectProgressPut(progress);
  }
  if (!batchId) batchId = progress.batchId ?? newId('giftbatch');
  const activeBatchId = batchId;

  const save = async (patch: Partial<CollectProgress>, stage?: CollectStage, message?: string): Promise<CollectProgress> => {
    const next: CollectProgress = {
      ...progress!,
      ...patch,
      ...(stage ? { stage } : {}),
      ...(message === undefined ? {} : { lastMessage: message.slice(0, 160) }),
      checkpointAt: Date.now(),
    };
    if (stage && stage !== progress!.stage) {
      await log.info('礼品搜集：阶段切换', { taskId: task.id, from: progress!.stage, to: stage });
    }
    await collectProgressPut(next);
    progress = next;
    return next;
  };
  const updateBatch = async (patch: Partial<GiftBatch>): Promise<void> => {
    const batch = await giftBatchGet(activeBatchId);
    if (batch) await giftBatchPut({ ...batch, ...patch });
  };
  const taskStatus = async (): Promise<TaskStatus | undefined> => {
    const fresh = await tasksGet(task.id);
    if (!fresh) return undefined;
    if (fresh.status === 'paused' || fresh.status === 'cancelled') return fresh.status;
    // 租约被新一轮接管（如恢复后又手动重跑）：旧执行立即退出，避免两个实例并发写同一检查点
    if (fresh.status === 'running' && task.lockedBy && fresh.lockedBy !== task.lockedBy) return 'cancelled';
    return fresh.status;
  };
  const stopIfNeeded = async (): Promise<GiftRunOutcome | undefined> => {
    const status = await taskStatus();
    if (status !== 'paused' && status !== 'cancelled') return undefined;
    await updateBatch({ endReason: 'stopped', finishedAt: Date.now() });
    await save({}, 'stopped', status === 'paused' ? '用户暂停' : '用户停止');
    await log.info('礼品搜集：中断并保留检查点', {
      taskId: task.id, status, verified: (progress!.verifiedIds ?? []).length, qualified: (progress!.qualifiedIds ?? []).length,
    });
    return { outcome: status === 'paused' ? 'paused' : 'cancelled', batchId: activeBatchId };
  };
  const failWithRisk = async (reason: string, risk: string, offerId?: string): Promise<GiftRunOutcome> => {
    await notifyRisk(task.id, risk, offerId);
    await save({}, 'needs_human', reason);
    await log.warn('礼品搜集：需要人工处理', { taskId: task.id, offerId, reason });
    return { outcome: 'needs_human', reason, batchId: activeBatchId };
  };

  try {
    const stoppedBeforeStart = await stopIfNeeded();
    if (stoppedBeforeStart) return stoppedBeforeStart;

    // ---- 搜索候选 ----
    await save({}, 'searching', '正在读取搜索结果');
    await log.info('礼品搜集：开始搜索候选', { taskId: task.id, region, regionLevel });
    const searchUrl = `https://s.1688.com/selloffer/offer_search.htm?keywords=${KEYWORDS_GBK}&beginPage=1&quantityBegin=1${regionLevel === 'all' ? '' : `&province=${encodeURIComponent(region)}`}`;
    const searchRun = await runInBackgroundTab<SearchPayload>({
      url: searchUrl,
      injectFile: 'pages/inject/collect-gift-search.js',
      timeoutMs: 45_000,
      settleMs: 3_000,
      keepTabOnOutcome: (v: unknown) => {
        const r = v as SearchPayload | undefined;
        return r?.risk === 'baxia' || r?.risk === 'login';
      },
    });
    const stoppedAfterSearch = await stopIfNeeded();
    if (stoppedAfterSearch) return stoppedAfterSearch;
    if (!searchRun.ok) {
      const reason = `搜索页采集失败（${searchRun.error.kind}）`;
      await log.error('礼品搜集：搜索失败', { taskId: task.id, reason });
      await sendNotification({
        type: 'exception.collect.error', title: '1688 礼品搜集失败', body: reason,
        dedupeKey: `collect-error:gift:${task.id}`, forceDesktop: true,
      });
      await save({}, 'needs_human', reason);
      return { outcome: 'needs_human', reason, batchId: activeBatchId };
    }
    const search = searchRun.value;
    if (!search) {
      const reason = '搜索页未返回采集结果（注入脚本无返回值，页面结构可能已变更）';
      await save({}, 'needs_human', reason);
      return { outcome: 'needs_human', reason, batchId: activeBatchId };
    }
    if (search.risk === 'baxia' || search.risk === 'login') return await failWithRisk(riskReason(search.risk), search.risk);
    if (!search.ok) {
      const reason = search.error ?? '搜索页采集失败';
      await save({}, 'needs_human', reason);
      return { outcome: 'needs_human', reason, batchId: activeBatchId };
    }

    const offerMap = new Map<string, SearchOffer>();
    const addOffers = (offers: SearchOffer[] | undefined): number => {
      let added = 0;
      for (const offer of offers ?? []) {
        if (!/^\d+$/.test(offer.offerId) || offerMap.has(offer.offerId)) continue;
        offerMap.set(offer.offerId, offer);
        added += 1;
      }
      return added;
    };
    addOffers(search.offers);
    const candidates = Array.from(offerMap.keys());
    let page = 1;
    const MAX_PAGES = 8; // 防御性上限：避免平台结果异常时无限翻页
    await save({ candidates }, 'verifying', `找到 ${candidates.length} 个候选`);
    await updateBatch({ candidateCount: candidates.length });
    await log.info('礼品搜集：候选已读取', { taskId: task.id, count: candidates.length });

    // ---- 逐个详情核验；不足 20 个合格时按 beginPage 继续翻原生搜索结果 ----
    for (let idx = 0; idx < candidates.length || page < MAX_PAGES; ) {
      const stopped = await stopIfNeeded();
      if (stopped) return stopped;
      if ((progress!.qualifiedIds ?? []).length >= TARGET_COUNT) break;
      if (idx >= candidates.length) {
        page += 1;
        await save({}, 'searching', `读取搜索结果第 ${page} 页`);
        const nextRun = await runInBackgroundTab<SearchPayload>({
          url: `https://s.1688.com/selloffer/offer_search.htm?keywords=${KEYWORDS_GBK}&beginPage=${page}&quantityBegin=1${regionLevel === 'all' ? '' : `&province=${encodeURIComponent(region)}`}`,
          injectFile: 'pages/inject/collect-gift-search.js',
          timeoutMs: 45_000,
          settleMs: 3_000,
          keepTabOnOutcome: (v: unknown) => {
            const r = v as SearchPayload | undefined;
            return r?.risk === 'baxia' || r?.risk === 'login';
          },
        });
        const stoppedAtPage = await stopIfNeeded();
        if (stoppedAtPage) return stoppedAtPage;
        if (!nextRun.ok || !nextRun.value?.ok) break; // 翻页失败：按结果耗尽处理，不伪造商品
        if (nextRun.value.risk === 'baxia' || nextRun.value.risk === 'login') {
          return await failWithRisk(riskReason(nextRun.value.risk), nextRun.value.risk!);
        }
        const before = candidates.length;
        addOffers(nextRun.value.offers);
        for (const id of Array.from(offerMap.keys()).slice(before)) candidates.push(id);
        if (candidates.length === before) break; // 没有新商品 = 结果已耗尽
        await save({ candidates }, 'verifying', `累计 ${candidates.length} 个候选`);
        await updateBatch({ candidateCount: candidates.length });
        continue;
      }
      const offerId = candidates[idx++]!;
      if ((progress!.verifiedIds ?? []).includes(offerId)) continue; // 恢复：跳过已核验

      await save({ scannedIds: uniq([...(progress!.scannedIds ?? []), offerId]) }, 'opening_detail', `打开详情 ${offerId}`);
      const detailRun = await runInBackgroundTab<DetailPayload>({
        url: `https://detail.1688.com/offer/${offerId}.html`,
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
        // 单个商品失败不终止批次；不记入 verifiedIds，恢复时可重试
        await log.warn('礼品搜集：详情读取失败', { taskId: task.id, offerId, kind: detailRun.error.kind });
        continue;
      }
      const detail = detailRun.value;
      if (!detail) {
        await log.warn('礼品搜集：详情无返回值', { taskId: task.id, offerId });
        continue;
      }
      if (detail.risk === 'baxia' || detail.risk === 'login') {
        return await failWithRisk(riskReason(detail.risk), detail.risk, offerId);
      }

      // 默认收货地址仅记录省/市地区（不写完整地址），供人工核对运费口径
      if (detail.addressRegion?.trim()) {
        const batch = await giftBatchGet(activeBatchId);
        if (batch && !batch.addressRegion) {
          await updateBatch({ addressRegion: detail.addressRegion.trim().slice(0, 40) });
        }
      }
      const parsed = parseDetail(detail);
      const regionOk = regionMatches(parsed.shipRegion, region, regionLevel);
      const moqOk = isOnePieceMoq(parsed.moq);
      const priceOk = isGiftQualified(parsed.unitPrice, parsed.shippingFee);
      const qualified = regionOk && moqOk && priceOk;
      const verifiedIds = uniq([...(progress!.verifiedIds ?? []), offerId]);
      await save({ verifiedIds }, 'verifying', `核验 ${offerId}${qualified ? '合格' : '不合格'}`);
      await updateBatch({ verifiedCount: verifiedIds.length });

      if (qualified) {
        const fromList = offerMap.get(offerId);
        const item: GiftItem = {
          id: newId('gift'),
          batchId: activeBatchId,
          offerId,
          title: detail.title?.trim() || fromList?.title || '未知',
          image: fromList?.image,
          unitPrice: parsed.unitPrice,
          unitPriceText: parsed.unitPriceText,
          shippingFee: parsed.shippingFee,
          shippingFeeText: parsed.shippingFeeText,
          totalCost: totalCost(parsed.unitPrice, parsed.shippingFee),
          shipRegion: parsed.shipRegion,
          moq: parsed.moq,
          url: `https://detail.1688.com/offer/${offerId}.html`,
          searchRegion: region,
          collectedAt: Date.now(),
        };
        await giftItemPutMany([item]);
        const qualifiedIds = uniq([...(progress!.qualifiedIds ?? []), offerId]);
        await save({ qualifiedIds }, 'saving', `保存合格商品 ${offerId}`);
        await updateBatch({ qualifiedCount: qualifiedIds.length });
        await log.info('礼品搜集：保存合格商品', {
          taskId: task.id, offerId, unitPrice: parsed.unitPrice, shippingFee: parsed.shippingFee,
          total: item.totalCost,
        });
      }
      await log.info('礼品搜集：核验完成', {
        taskId: task.id, offerId, qualified, regionOk, moqOk, priceOk, shipRegionKnown: parsed.shipRegion !== null,
      });
    }

    const finalStopped = await stopIfNeeded();
    if (finalStopped) return finalStopped;

    const qualifiedCount = (progress!.qualifiedIds ?? []).length;
    const verifiedCount = (progress!.verifiedIds ?? []).length;
    const endReason: CollectEndReason = qualifiedCount >= TARGET_COUNT ? 'target_reached' : 'results_exhausted';
    await updateBatch({ candidateCount: candidates.length, verifiedCount, qualifiedCount, endReason, finishedAt: Date.now() });
    await save({}, 'done', `完成：${qualifiedCount} 件合格`);
    await collectProgressDelete(task.id);
    await log.info('礼品搜集：任务完成', { taskId: task.id, batchId: activeBatchId, endReason, verifiedCount, qualifiedCount });
    await sendNotification({
      type: 'collect.gift_done',
      title: '1688 礼品搜集完成',
      body: `地区：${region}\n候选 ${candidates.length} 件，核验 ${verifiedCount} 件，合格 ${qualifiedCount} 件（${endReason === 'target_reached' ? '已达 20 件目标' : '候选已耗尽'}）`,
      dedupeKey: `collect-gift-done:${task.id}`,
    });
    return { outcome: 'done', batchId: activeBatchId };
  } catch (err) {
    const reason = `礼品搜集异常：${err instanceof Error ? err.message : String(err)}`;
    await log.error('礼品搜集：未预期异常，保留检查点', { taskId: task.id, reason });
    await save({}, 'needs_human', reason);
    await sendNotification({
      type: 'exception.collect.error', title: '1688 礼品搜集异常', body: reason,
      dedupeKey: `collect-error:gift:${task.id}`, forceDesktop: true,
    });
    return { outcome: 'needs_human', reason, batchId: activeBatchId };
  }
};
