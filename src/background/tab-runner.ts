// 后台标签页运行器：创建 → 等待加载完成 → 注入采集脚本 → 返回结果 → 按状态关闭。
// 任何采集类任务共用；保证后台标签不抢焦点、采集完即回收。
import { logger } from '@/common/log';

const log = logger('tab-runner');

/** 浏览器刚启动时 alarm 可能早于任何窗口就绪。MV3 的 SW 没有「当前窗口」，
 *  chrome.tabs.create() 在此时会抛 "No current window"（回退到最后活动窗口，但启动时还没有）。
 *  先等一个可用窗口并显式传 windowId，避免把启动竞态误记为采集失败。 */
const WINDOW_WAIT_MS = 15_000;
const CREATE_RETRIES = 2;

const usableWindowId = async (): Promise<number | undefined> => {
  try {
    const wins = await chrome.windows.getAll();
    return (wins.find((w) => w.type === 'normal') ?? wins[0])?.id;
  } catch {
    return undefined;
  }
};

/** 等待任意浏览器窗口出现；已有窗口则立即返回。超时返回 undefined（调用方仍会尝试创建一次） */
const waitForWindow = async (): Promise<number | undefined> => {
  const existing = await usableWindowId();
  if (existing !== undefined) return existing;
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let listener: () => void;
    const finish = (id: number | undefined) => {
      if (timer !== undefined) clearTimeout(timer);
      chrome.windows.onCreated.removeListener(listener);
      resolve(id);
    };
    listener = () => {
      void usableWindowId().then((id) => {
        if (id !== undefined) finish(id);
      });
    };
    timer = setTimeout(() => finish(undefined), WINDOW_WAIT_MS);
    chrome.windows.onCreated.addListener(listener);
  });
};

/** SW 内创建后台标签的统一入口：等待窗口 + 显式 windowId + 有限重试。
 *  所有由 SW 主动发起的后台标签（SKU/理赔）都应走这里，避免启动期 "No current window"。 */
export const createBackgroundTab = async (url: string): Promise<chrome.tabs.Tab> => {
  const windowId = await waitForWindow();
  return createTab(url, windowId);
};

/** 显式指定 windowId；窗口刚出现时仍可能有短暂竞态（窗口被关闭/会话恢复），有限重试 */
const createTab = async (url: string, windowId: number | undefined): Promise<chrome.tabs.Tab> => {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= CREATE_RETRIES; attempt++) {
    try {
      return await chrome.tabs.create({
        url,
        active: false,
        ...(windowId === undefined ? {} : { windowId }),
      });
    } catch (err) {
      lastErr = err;
      if (attempt < CREATE_RETRIES) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
};

export interface TabRunRequest {
  url: string;
  /** 注入脚本路径（相对扩展根目录，如 pages/inject/sku-collector.js） */
  injectFile: string;
  timeoutMs?: number;
  /** 任务需要人工处理时保留标签页（用于风控/验证码） */
  keepTabOnOutcome?: (result: unknown) => boolean;
  /** 注入到全部 frame（含跨域 iframe；仅当脚本自身按 frame 分流时有意义） */
  allFrames?: boolean;
  /** complete 后等待页面 SPA 创建 iframe（毫秒）。订单列表是 JS 懒创建的跨域 iframe，立即注入会落空 */
  settleMs?: number;
  /** 注入世界；图片上传等需要页面 JS 上下文的场景用 MAIN */
  injectWorld?: 'ISOLATED' | 'MAIN';
}

export type TabRunFailure =
  | { kind: 'create_failed' }
  | { kind: 'load_timeout' }
  | { kind: 'frozen' }
  | { kind: 'inject_failed'; message: string }
  | { kind: 'script_error'; message: string };

export interface TabRunOk<T> {
  ok: true;
  value: T;
  tabId: number;
  /** 若为 true，标签页被保留（人工处理需要） */
  tabKept: boolean;
}

export type TabRunResult<T> = TabRunOk<T> | { ok: false; error: TabRunFailure; tabId?: number };

/** 轮询 chrome.tabs.get 的间隔：complete 事件可能丢失，也可能在监听器注册前就已发出 */
const COMPLETE_POLL_MS = 2_000;

const waitForCompleteInner = (tabId: number, timeoutMs: number): Promise<boolean> =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve(ok);
    };
    const check = () => {
      chrome.tabs
        .get(tabId)
        .then((t) => {
          if (t?.status === 'complete') finish(true);
        })
        .catch(() => finish(false)); // 标签已被关闭
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const listener = (updatedTabId: number, changeInfo: chrome.tabs.OnUpdatedInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') finish(true);
    };
    chrome.tabs.onUpdated.addListener(listener);
    const poll = setInterval(check, COMPLETE_POLL_MS);
    check();
  });

/** 等待标签 complete（供后台 SW 中其他流程复用）；超时返回 false */
export const waitForComplete = waitForCompleteInner;

/** 加载超时兜底探测：文档至少 interactive（DOM 已可注入）时仍可采集。
 *  1688 详情页偶有子资源久挂导致 load 事件迟迟不发；SKU/商品数据在内联脚本里，DOM 就绪即可读。 */
const documentReadyEnough = async (tabId: number): Promise<boolean> => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.status === 'complete') return true;
    const results = await chrome.scripting.executeScript({ target: { tabId }, func: () => document.readyState });
    const state = results?.[0]?.result;
    return state === 'interactive' || state === 'complete';
  } catch {
    return false;
  }
};

/** 关闭标签页（失败忽略：可能已被用户关闭） */
const closeTab = async (tabId: number): Promise<void> => {
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // ignore
  }
};

export interface InjectIntoTabRequest {
  injectFile: string;
  /** 注入到全部 frame（含跨域 iframe；仅当脚本自身按 frame 分流时有意义） */
  allFrames?: boolean;
  /** 诊断标签，便于日志关联（如 phaseA / phaseB） */
  tag?: string;
  /** 注入世界：本地图片上传需 MAIN world 才能构造 File/DataTransfer */
  world?: 'ISOLATED' | 'MAIN';
}

export interface InjectIntoTabOk<T> {
  ok: true;
  /** allFrames 时为「第一个有定义的 frame 返回值」 */
  value: T | undefined;
  /** 每个 frame 一条诊断（不含内容，仅可数事实） */
  frames: FrameDiagnostic[];
}
export type InjectIntoTabResult<T> = InjectIntoTabOk<T> | { ok: false; message: string };

export interface FrameDiagnostic {
  i: number;
  frameId?: number;
  type?: string;
  keys?: string[];
  ok?: unknown;
  risk?: unknown;
  frame?: unknown;
  error?: string;
  ordersLen?: number;
}

/** 向已存在的标签页注入脚本并返回结果（含每 frame 诊断日志）。不负责创建/关闭标签。 */
export const injectIntoTab = async <T>(tabId: number, req: InjectIntoTabRequest): Promise<InjectIntoTabResult<T>> => {
  try {
    const results = await chrome.scripting.executeScript({
      target: req.allFrames ? { tabId, allFrames: true } : { tabId },
      files: [req.injectFile],
      ...(req.world ? { world: req.world } : {}),
    });
    const frames: FrameDiagnostic[] = results.map((r, i) => {
      const v = (r as { result?: unknown } | undefined)?.result;
      const o = (v && typeof v === 'object' ? v : undefined) as Record<string, unknown> | undefined;
      return {
        i,
        frameId: (r as { frameId?: number } | undefined)?.frameId,
        type: v === null ? 'null' : typeof v,
        keys: o ? Object.keys(o).slice(0, 10) : [],
        ok: o?.ok,
        risk: o?.risk,
        frame: o?.frame,
        error: o?.error && typeof o.error === 'string' ? o.error.slice(0, 120) : undefined,
        ordersLen: Array.isArray(o?.orders) ? o.orders.length : undefined,
      };
    });
    await log.info('后台标签注入结果', { inject: req.tag ?? req.injectFile, allFrames: Boolean(req.allFrames), frames });
    // allFrames：非列表 frame 的返回值在跨进程序列化后为 null（而非 undefined）；find 须同时排除两者，
    // 否则会选中 null 并把「真实 CTMO 结果」视为缺失
    const first = (req.allFrames
      ? results.map((r) => r?.result as T | undefined | null).find((v) => v != null)
      : (results[0]?.result as T | undefined | null)) as T | undefined;
    return { ok: true, value: first, frames };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await log.warn('后台标签注入失败', { tabId, inject: req.tag ?? req.injectFile, message: message.slice(0, 200) });
    return { ok: false, message };
  }
};

export const runInBackgroundTab = async <T>(req: TabRunRequest): Promise<TabRunResult<T>> => {
  const timeoutMs = req.timeoutMs ?? 45_000;
  let tab: chrome.tabs.Tab | undefined;
  try {
    tab = await createBackgroundTab(req.url);
  } catch (err) {
    // 带上原始错误（如 "No current window"）与 URL，便于从管理页日志定位启动期竞态
    await log.error('后台标签创建失败', { url: req.url, error: String(err) });
    return { ok: false, error: { kind: 'create_failed' } };
  }
  const tabId = tab.id!;
  try {
    let loaded = await waitForComplete(tabId, timeoutMs);
    if (!loaded) {
      // 兜底：complete 事件可能丢失/被久挂子资源拖延；文档已可注入则继续
      loaded = await documentReadyEnough(tabId);
      if (loaded) await log.warn('后台标签未在超时内 complete，但文档已可注入，继续采集', { url: req.url, tabId, timeoutMs });
    }
    if (!loaded) {
      await log.warn('后台标签加载超时', { url: req.url, tabId, timeoutMs });
      await closeTab(tabId);
      return { ok: false, error: { kind: 'load_timeout' }, tabId };
    }
    // SPA 的 iframe（订单列表）在 complete 之后由页面 JS 懒创建，等待后再注入
    if (req.settleMs && req.settleMs > 0) {
      await new Promise((r) => setTimeout(r, req.settleMs));
    }
    const fresh = await chrome.tabs.get(tabId);
    if (fresh.discarded || fresh.frozen) {
      await closeTab(tabId);
      return { ok: false, error: { kind: 'frozen' }, tabId };
    }
    const injected = await injectIntoTab<T>(tabId, { injectFile: req.injectFile, allFrames: req.allFrames, tag: req.injectFile, world: req.injectWorld });
    if (!injected.ok) {
      await closeTab(tabId);
      return { ok: false, error: { kind: 'inject_failed', message: injected.message }, tabId };
    }
    const first = injected.value;
    const keep = req.keepTabOnOutcome ? req.keepTabOnOutcome(first) : false;
    if (!keep) {
      await closeTab(tabId);
      return { ok: true, value: first as T, tabId, tabKept: false };
    }
    return { ok: true, value: first as T, tabId, tabKept: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await log.error('后台标签采集失败', { url: req.url, tabId, message });
    await closeTab(tabId);
    return { ok: false, error: { kind: 'inject_failed', message }, tabId };
  }
};
