// runtime.onMessage 路由：admin 页与 popup 通过消息驱动 SW 执行需后台能力的操作。
// 纯 DB 读写（列表/详情）由 admin 直接访问 IndexedDB，减少 SW 往返与消息体积。
import { logger } from '@/common/log';
import { getSettings, setSettings } from '@/common/settings';
import { processTasks, ensureAlarms } from './scheduler';
import { testWebhook } from '@/common/notify';
import { enqueueSkuScan } from '@/modules/sku/actions';
import { runInBackgroundTab } from './tab-runner';
import {
  metaGet, metaSet, tasksGet, tasksPut, tasksList,
  collectProgressGet, collectProgressPut, giftBatchesList, giftItemsList, imageSearchGet,
} from '@/common/db';
import { cancelTask, pauseTask, resumeTask } from '@/common/tasks';
import { scanOverdueOrders } from '@/modules/claim/claim';
import { startGiftCollect } from '@/modules/collect/gift';
import { startImageCollect } from '@/modules/collect/image';
import { previewImport, executeImportRequest } from '@/modules/import1688/service';
import { checkConnection, Import1688Error } from '@/modules/import1688/client';
import { getImport1688Settings } from '@/modules/import1688/settings';
import { normalizeBaseUrl } from '@/modules/import1688/payload';
import { applyProgress, startDownloadImages } from '@/modules/downloadImages/service';
import type { CollectRegionOptions, MessageRequest, MessageResponse } from '@/common/types';

const log = logger('router');

const ok = <T>(data: T): MessageResponse<T> => ({ ok: true, data });
const fail = (error: string, code?: number): MessageResponse => ({ ok: false, error, ...(code !== undefined ? { code } : {}) });

// ---------- 商品智能搜集 ----------
const REGIONS_META_KEY = 'collect.regions';
const REGIONS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// keywords 必须 GBK（docs/1688_PAGES.md §8.1）；读取地区选项不需要 province 参数
const SEARCH_PAGE_URL = 'https://s.1688.com/selloffer/offer_search.htm?keywords=%C0%F1%C6%B7&beginPage=1';

interface RegionsInjected {
  ok: boolean;
  macros?: string[];
  provinces?: string[];
  risk?: string;
  error?: string;
}

/** 后台标签读一次原生地区选项，缓存 7 天（TTL 由 fetchedAt 判定） */
const fetchRegionOptions = async (): Promise<CollectRegionOptions> => {
  const cached = await metaGet<CollectRegionOptions>(REGIONS_META_KEY);
  if (cached && Date.now() - cached.fetchedAt < REGIONS_TTL_MS) return cached;
  const run = await runInBackgroundTab<RegionsInjected>({
    url: SEARCH_PAGE_URL,
    injectFile: 'pages/inject/collect-regions.js',
    timeoutMs: 45_000,
    settleMs: 3_000,
  });
  if (!run.ok) throw new Error(`地区选项读取失败（${run.error.kind}），请稍后重试`);
  const value = run.value;
  if (!value) throw new Error('地区选项读取失败（注入脚本无返回值，页面结构可能已变更）');
  if (value.risk === 'login') throw new Error('1688 登录失效，请先登录后再读取地区选项');
  if (value.risk === 'baxia') throw new Error('搜索页出现可见验证/拦截界面，请人工处理后重试');
  if (!value.ok || !value.macros?.length || !value.provinces?.length) {
    throw new Error(value.error ?? '未读到原生地区筛选控件（页面结构可能已变更）');
  }
  const fresh: CollectRegionOptions = { fetchedAt: Date.now(), macros: value.macros, provinces: value.provinces };
  await metaSet(REGIONS_META_KEY, fresh);
  await log.info('地区选项已读取并缓存', { macros: fresh.macros.length, provinces: fresh.provinces.length });
  return fresh;
};

/** UI 轮询：任务状态 + 检查点 + 当前批次/结果摘要（不返回完整参考图 data URL） */
const collectStatus = async (kind: 'gift' | 'image') => {
  const type = kind === 'gift' ? 'gift.collect' : 'image.search';
  const task = (await tasksList()).filter((t) => t.type === type).sort((a, b) => b.createdAt - a.createdAt)[0];
  const taskSummary = task
    ? {
        id: task.id, type: task.type, status: task.status, attempts: task.attempts,
        lastError: task.lastError, createdAt: task.createdAt, updatedAt: task.updatedAt,
      }
    : null;
  const progress = task ? (await collectProgressGet(task.id)) ?? null : null;
  if (kind === 'gift') {
    const batch = task ? (await giftBatchesList()).find((b) => b.taskId === task.id) ?? null : null;
    const items = batch ? await giftItemsList(batch.id) : [];
    return { kind, region: batch?.region, task: taskSummary, progress, batch, items, count: items.length };
  }
  const stored = await imageSearchGet();
  const result = stored ? { ...stored, imageDataUrl: undefined, hasImage: Boolean(stored.imageDataUrl) } : null;
  return { kind, task: taskSummary, progress, result, count: stored?.items.length ?? 0 };
};

const setProgressStopped = async (taskId: string, message: string): Promise<void> => {
  const progress = await collectProgressGet(taskId);
  if (!progress) return;
  await collectProgressPut({ ...progress, stage: 'stopped', lastMessage: message, checkpointAt: Date.now() });
};

const checkLogin = async (): Promise<{ loggedIn: boolean; checkedAt: number }> => {
  // 用后台标签访问买家工作台：根据是否跳转到登录页判断登录状态
  let loggedIn = false;
  let tab: chrome.tabs.Tab | undefined;
  try {
    tab = await chrome.tabs.create({ url: 'https://work.1688.com/home/buyer.htm', active: false });
    loggedIn = await new Promise<boolean>((resolve) => {
      const done = (value: boolean): void => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(value);
      };
      const timer = setTimeout(() => done(false), 20000);
      const listener = (tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo, updatedTab: chrome.tabs.Tab) => {
        if (tabId !== tab?.id) return;
        // changeInfo.url 只在 URL 变化的那次事件里有值；complete 事件通常只有 status。
        // 统一以「本次事件能看到的最新 URL」为准：changeInfo.url → updatedTab.url。
        const url = changeInfo.url ?? updatedTab?.url ?? '';
        if (/login/i.test(url)) {
          done(false);
          return;
        }
        if (changeInfo.status === 'complete') {
          // complete 时 changeInfo.url 往往为空，必须读标签页当前真实地址
          if (url) {
            done(url.includes('work.1688.com'));
            return;
          }
          chrome.tabs.get(tabId).then(
            (t) => done(!!t?.url && t.url.includes('work.1688.com')),
            () => done(false),
          );
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
    });
  } catch {
    loggedIn = false;
  } finally {
    if (tab?.id !== undefined) {
      try { await chrome.tabs.remove(tab.id); } catch { /* ignore */ }
    }
  }
  const result = { loggedIn, checkedAt: Date.now() };
  await metaSet('lastLoginStatus', result);
  return result;
};

export const handleMessage = async (msg: MessageRequest, sender?: chrome.runtime.MessageSender): Promise<MessageResponse> => {
  try {
    switch (msg.type) {
      case 'overview.checkLogin':
        return ok(await checkLogin());
      case 'sku.scanNow':
        await enqueueSkuScan(msg.productId);
        await ensureAlarms();
        await processTasks();
        return ok({ enqueued: true });
      case 'claim.scanNow':
        await scanOverdueOrders();
        await processTasks();
        return ok({ done: true });
      case 'tasks.runNow': {
        const task = await tasksGet(msg.taskId);
        if (task && (task.status === 'pending' || task.status === 'failed' || task.status === 'cancelled')) {
          await tasksPut({ ...task, status: 'pending', runAfter: Date.now(), attempts: task.status === 'pending' ? task.attempts : 0, lockedBy: undefined, lockedUntil: undefined, updatedAt: Date.now() });
          await processTasks();
          return ok({ enqueued: true });
        }
        return fail('任务不存在或当前状态不可执行');
      }
      case 'tasks.process':
        await ensureAlarms();
        await processTasks();
        return ok({ done: true });
      // ---- 商品智能搜集 ----
      case 'collect.regions':
        return ok(await fetchRegionOptions());
      case 'collect.gift.start': {
        const region = String(msg.region ?? '').trim();
        if (!region) return fail('请先选择地区');
        const started = await startGiftCollect(region);
        if (!started.enqueued) return fail(started.reason ?? '礼品搜集任务入队失败');
        await ensureAlarms();
        await processTasks();
        return ok(started);
      }
      case 'collect.image.start': {
        if (typeof msg.imageDataUrl !== 'string' || !msg.imageDataUrl.trim()) return fail('请先提供参考图片');
        const started = await startImageCollect(msg.imageDataUrl);
        if (!started.enqueued) return fail(started.reason ?? '图片搜索任务入队失败');
        await ensureAlarms();
        await processTasks();
        return ok(started);
      }
      case 'collect.pause': {
        const changed = await pauseTask(msg.taskId);
        if (!changed) return fail('任务不存在或当前状态不可暂停');
        await setProgressStopped(msg.taskId, '用户暂停');
        await log.info('搜集任务已暂停', { taskId: msg.taskId });
        return ok({ taskId: msg.taskId, paused: true });
      }
      case 'collect.resume': {
        const changed = await resumeTask(msg.taskId);
        if (!changed) return fail('任务不存在或不是暂停状态');
        const progress = await collectProgressGet(msg.taskId);
        if (progress) {
          await collectProgressPut({ ...progress, lastMessage: '用户恢复', checkpointAt: Date.now() });
        }
        await log.info('搜集任务已恢复', { taskId: msg.taskId });
        await ensureAlarms();
        await processTasks();
        return ok({ taskId: msg.taskId, resumed: true });
      }
      case 'collect.stop': {
        const changed = await cancelTask(msg.taskId);
        if (!changed) return fail('任务不存在或当前状态不可停止');
        await setProgressStopped(msg.taskId, '用户停止');
        await log.info('搜集任务已停止', { taskId: msg.taskId });
        return ok({ taskId: msg.taskId, stopped: true });
      }
      case 'collect.status':
        return ok(await collectStatus(msg.kind));
      case 'settings.get':
        return ok(await getSettings());
      case 'settings.set':
        return ok(await setSettings(msg.patch));
      case 'import1688.preview': {
        const tabId = sender?.tab?.id;
        if (tabId === undefined) return fail('无法从当前上下文获取标签页（仅 content script 可调用）');
        try {
          return ok(await previewImport(tabId));
        } catch (err) {
          if (err instanceof Import1688Error) {
            // SW 侧留一条诊断日志（管理页 → 日志可见）：网络请求由后台发出，页面 DevTools 看不到
            await log.warn('1688 导入：预览失败', { code: err.code, status: err.status, message: err.message });
            return fail(err.message, err.status);
          }
          throw err;
        }
      }
      case 'import1688.execute': {
        try {
          return ok(await executeImportRequest(msg.request));
        } catch (err) {
          if (err instanceof Import1688Error) {
            await log.warn('1688 导入：提交失败', { code: err.code, status: err.status, message: err.message });
            return fail(err.message, err.status);
          }
          throw err;
        }
      }
      case 'import1688.testConnection': {
        // 鉴权探测：只探 /api/health 无法判断 Token 是否有效，连同 Token 一起验证
        const saved = await getImport1688Settings();
        return ok(await checkConnection(msg.baseUrl ?? saved.baseUrl, saved.token));
      }
      case 'import1688.openProduct': {
        const id = Number(msg.id);
        if (!Number.isInteger(id) || id <= 0) return fail('商品 id 非法');
        const { baseUrl } = await getImport1688Settings();
        await chrome.tabs.create({ url: `${normalizeBaseUrl(baseUrl)}/products/${id}` });
        return ok({ opened: true });
      }
      case 'import1688.openSettings': {
        await chrome.tabs.create({ url: chrome.runtime.getURL('pages/manage/manage.html#settings') });
        return ok({ opened: true });
      }
      case 'import1688.openDoc': {
        await chrome.tabs.create({ url: 'https://github.com/mufeng510/xhs-workstation/blob/main/docs/import-1688.md' });
        return ok({ opened: true });
      }
      case 'downloadImages.progress':
        await applyProgress(msg.done, msg.total);
        return ok({ applied: true });
      case 'downloadImages.start': {
        if (!msg.payload || typeof msg.payload !== 'object') return fail('铺货资料数据非法');
        try {
          return ok(await startDownloadImages(msg.payload));
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await log.warn('铺货资料下载启动失败', message);
          return fail(message);
        }
      }
      case 'settings.testWebhook':
        return ok(await testWebhook());
      default:
        return fail(`未实现的消息类型：${(msg as { type: string }).type}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await log.error('消息处理失败', { type: (msg as { type: string }).type, message });
    return fail(message);
  }
};
