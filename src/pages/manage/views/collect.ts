// 商品智能搜集管理页：地区礼品搜集 / 图片找货（内部 Tab 切换，不使用子 hash）。
// 增量开发：只在本文件内实现视图与交互，复用现有 card / row / badge / btn / hint 样式。
import {
  giftBatchesList,
  giftItemsList,
  giftItemDelete,
  giftBatchDelete,
  imageSearchGet,
} from '@/common/db';
import { withDisplayRank } from '@/modules/collect/pure';
import type {
  CollectRegionOptions,
  GiftBatch,
  GiftItem,
  ImageSearchItem,
  XhsWaybillStatus,
} from '@/common/types';
import { esc, fmtTime, sendMessage, toast, confirmDanger } from './helpers';

type Tab = 'gift' | 'image';
type TaskState = 'idle' | 'running' | 'paused' | 'needs_human' | 'done' | 'stopped' | 'failed' | 'unknown';

const TARGET_GIFT = 20;
const TARGET_IMAGE = 100;
const POLL_MS = 2000;
const ALL_REGION = '所有地区';
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'bmp', 'webp'];

const END_REASON_LABEL: Record<string, string> = {
  target_reached: '达成目标',
  results_exhausted: '结果已穷尽',
  stopped: '已停止',
  error: '异常结束',
  needs_human: '需人工处理',
};

const STATE_BADGE: Record<TaskState, { label: string; cls: string }> = {
  idle: { label: '等待', cls: '' },
  running: { label: '执行中', cls: 'badge--accent' },
  paused: { label: '已暂停', cls: 'badge--warn' },
  needs_human: { label: '需人工', cls: 'badge--err' },
  done: { label: '完成', cls: 'badge--ok' },
  stopped: { label: '已停止', cls: '' },
  failed: { label: '失败', cls: 'badge--err' },
  unknown: { label: '未知状态', cls: '' },
};

const ACTIVE_STAGES = new Set(['created', 'searching', 'opening_detail', 'verifying', 'paging', 'saving']);

// ---------- 容错读取：后端状态结构未完全固定，逐层可选读取，不假设过深结构 ----------

type Bag = Record<string, unknown>;

const rec = (v: unknown): Bag =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Bag) : {};

const str = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  return s.length ? s : undefined;
};

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

const countOf = (v: unknown): number | undefined => {
  const n = num(v);
  if (n !== undefined) return n;
  return Array.isArray(v) ? v.length : undefined;
};

const pickStr = (bags: Bag[], keys: string[]): string | undefined => {
  for (const bag of bags) {
    for (const key of keys) {
      const s = str(bag[key]);
      if (s) return s;
    }
  }
  return undefined;
};

const pickCount = (bags: Bag[], keys: string[]): number | undefined => {
  for (const bag of bags) {
    for (const key of keys) {
      const n = countOf(bag[key]);
      if (n !== undefined) return n;
    }
  }
  return undefined;
};

interface StatusView {
  present: boolean;
  state: TaskState;
  taskId?: string;
  stage?: string;
  region?: string;
  batchId?: string;
  lastMessage?: string;
  error?: string;
  candidates?: number;
  verified?: number;
  qualified?: number;
  searched?: number;
  deduped?: number;
  valid?: number;
}

const emptyStatus = (): StatusView => ({ present: false, state: 'idle' });

const parseStatus = (raw: unknown): StatusView => {
  const root = rec(raw);
  const task = rec(root.task ?? root.taskInfo ?? root.current);
  const progress = rec(root.progress ?? root.checkpoint ?? root.data);
  // 后端 collect.status 把批次/结果摘要放在 root.batch / root.result，必须与 task/progress 一起参与读取，
  // 否则候选数/核验数/合格数/有效结果数会永远显示「—」。
  const batch = rec(root.batch);
  const result = rec(root.result);
  const bags = [root, task, progress, batch, result];

  const taskId = pickStr(bags, ['taskId', 'id']);
  const stage = pickStr(bags, ['stage']);
  const stateText = pickStr(bags, ['state', 'status', 'taskState', 'runState', 'phase'])?.toLowerCase();
  const error = pickStr(bags, ['error', 'errorMessage', 'lastError']);
  const lastMessage = pickStr(bags, ['lastMessage', 'message']);
  const region = pickStr(bags, ['region', 'searchRegion', 'addressRegion']);
  const batchId = pickStr(bags, ['batchId']);
  const paused = bags.some((b) => b.paused === true || b.isPaused === true || num(b.pausedAt) !== undefined);
  const needsHuman = bags.some((b) => b.needsHuman === true) || stateText === 'needs_human' || stage === 'needs_human';
  const failed = stateText === 'failed' || stateText === 'error' || stage === 'failed';

  let state: TaskState = 'unknown';
  if (!taskId && !stateText && !stage && !error && !lastMessage) state = 'idle';
  else if (needsHuman) state = 'needs_human';
  else if (paused || stateText === 'paused') state = 'paused';
  else if (failed) state = 'failed';
  else if (stateText === 'done' || stateText === 'completed' || stateText === 'finished' || stateText === 'success' || stage === 'done') state = 'done';
  else if (stateText === 'stopped' || stage === 'stopped') state = 'stopped';
  else if (stateText === 'running' || stateText === 'active' || stateText === 'working' || (stage !== undefined && ACTIVE_STAGES.has(stage))) state = 'running';

  return {
    present: state !== 'unknown',
    state,
    taskId,
    stage,
    region,
    batchId,
    lastMessage,
    error,
    candidates: pickCount(bags, ['candidateCount', 'candidates', 'scannedCount', 'scannedIds']),
    verified: pickCount(bags, ['verifiedCount', 'verified', 'verifiedIds']),
    qualified: pickCount(bags, ['qualifiedCount', 'qualified', 'qualifiedIds']),
    searched: pickCount(bags, ['searched', 'searchedCount', 'scanned', 'scannedCount', 'candidates', 'scannedIds', 'searchedIds']),
    deduped: pickCount(bags, ['deduped', 'dedupedCount', 'seenCount', 'seenIds']),
    valid: pickCount(bags, ['valid', 'validCount', 'collectedCount', 'resultCount', 'collected', 'count']),
  };
};

const isActiveState = (s: TaskState): boolean =>
  s === 'running' || s === 'paused' || s === 'needs_human';

const show = (n: number | undefined): string => (n === undefined ? '—' : String(n));
const money = (n: number | null | undefined, text?: string): string => {
  if (typeof n === 'number' && Number.isFinite(n)) return `¥${n.toFixed(2)}`;
  if (text && text.trim()) return esc(text.trim());
  return '未知';
};
const knownNum = (n: number | null | undefined): string =>
  typeof n === 'number' && Number.isFinite(n) ? String(n) : '未知';
const knownText = (s: string | null | undefined): string => (s && s.trim() ? esc(s.trim()) : '未知');
const endReason = (reason: string | undefined): string =>
  reason ? (END_REASON_LABEL[reason] ?? reason) : '未知';
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const fmtSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

const imageCell = (url?: string): string =>
  url
    ? `<img class="img-thumb" src="${esc(url)}" referrerpolicy="no-referrer" alt="商品图" />`
    : '<span class="hint">未知</span>';

const linkCell = (url: string): string =>
  url && url.trim()
    ? `<a href="${esc(url)}" target="_blank" rel="noreferrer">打开</a>`
    : '未知';

const giftItemRows = (items: GiftItem[]): string => items.map((it) => `<tr>
  <td>${imageCell(it.image)}</td>
  <td>${esc(it.title || '未知')}</td>
  <td>${money(it.unitPrice, it.unitPriceText)}</td>
  <td>${money(it.shippingFee, it.shippingFeeText)}</td>
  <td>${money(it.totalCost)}</td>
  <td>${knownText(it.shipRegion)}</td>
  <td>${knownNum(it.moq)}</td>
  <td>${linkCell(it.url)}</td>
</tr>`).join('');

const GIFT_ITEM_HEAD = '<thead><tr><th>主图</th><th>标题</th><th>单件价</th><th>运费</th><th>总成本</th><th>发货地区</th><th>起购量</th><th>链接</th></tr></thead>';

const similarityCell = (item: ImageSearchItem): string => {
  const raw = rec(item.similarityRaw);
  const fields = Object.keys(raw).filter((k) => typeof raw[k] === 'number' && Number.isFinite(raw[k]));
  if (typeof item.similarity === 'number' && Number.isFinite(item.similarity)) {
    return `${item.similarity}${fields.length ? ` · 平台字段 ${esc(fields.join('、'))}` : ''}`;
  }
  if (fields.length) return `未知（平台原始排序字段：${esc(fields.join('、'))}）`;
  return '未知';
};

const waybillCell = (status: XhsWaybillStatus | string | undefined): string => {
  if (status === 'supported') return '<span class="badge badge--ok">支持</span>';
  if (status === 'not_supported') return '<span class="badge badge--warn">不支持</span>';
  return '<span class="badge">未知</span>';
};

const pickupCell = (item: ImageSearchItem): string => {
  if (typeof item.pickup48h === 'number' && Number.isFinite(item.pickup48h)) return `${item.pickup48h}%`;
  if (item.pickup48hText && item.pickup48hText.trim()) return esc(item.pickup48hText.trim());
  return '未知';
};

export const renderCollect = async (container: HTMLElement): Promise<void> => {
  let currentTab: Tab = 'gift';
  let epoch = 0;
  let timer: number | null = null;
  let regions: CollectRegionOptions | undefined;
  let historyRegion = '';
  let giftStatus = emptyStatus();
  let imageStatus = emptyStatus();
  const expandedBatches = new Set<string>();
  const historyItems = new Map<string, GiftItem[]>();
  let uploadedImage: { name: string; size: number; dataUrl: string } | undefined;

  const slot = (id: string): HTMLElement | null => container.querySelector(`#${id}`);
  const live = (e: number, tab: Tab): boolean => e === epoch && currentTab === tab && container.isConnected;

  const stopPolling = (): void => {
    if (timer !== null) { window.clearInterval(timer); timer = null; }
  };
  const syncPolling = (s: StatusView): void => {
    if (isActiveState(s.state)) {
      if (timer === null) {
        timer = window.setInterval(() => {
          if (!container.isConnected) { stopPolling(); return; }
          void refresh(currentTab);
        }, POLL_MS);
      }
    } else {
      stopPolling();
    }
  };

  // ---------- 静态骨架（内部 Tab，动态内容只更新 slot，避免重建文件输入/展开状态） ----------
  container.innerHTML = `
    <h1 class="page-title">商品智能搜集</h1>
    <div class="page-sub">按地区搜集赠品候选商品（合格目标 20），或用本地图片找同款（有效结果目标 100）。未知数据一律显示「未知 / —」，不做 0 兜底。</div>
    <div class="collect-tabs" role="tablist" aria-label="商品智能搜集功能">
      <button class="collect-tab active" type="button" role="tab" aria-selected="true" data-tab="gift">地区礼品搜集</button>
      <button class="collect-tab" type="button" role="tab" aria-selected="false" data-tab="image">图片找货</button>
    </div>
    <div data-panel="gift" role="tabpanel">
      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <strong>搜集任务</strong>
          <span class="spacer"></span>
          <button class="btn btn--primary" data-act="gift-start">开始搜集</button>
          <button class="btn" data-act="gift-pause">暂停</button>
          <button class="btn" data-act="gift-resume">继续</button>
          <button class="btn btn--danger" data-act="gift-stop">停止</button>
        </div>
        <div class="row" style="margin-bottom:10px">
          <label class="field" style="max-width:320px;margin:0;flex:1"><span>搜集地区（来自 1688 原生地区控件）</span>
            <select id="giftRegionSelect"><option value="${ALL_REGION}">${ALL_REGION}</option></select>
          </label>
        </div>
        <div id="giftRegionSlot"><p class="hint">正在读取地区选项…</p></div>
        <div id="giftStatusSlot"><p class="hint">正在读取任务状态…</p></div>
      </div>
      <div class="card">
        <div class="row" style="margin-bottom:10px"><strong>当前批次结果</strong><span class="spacer"></span><span class="hint">目标 ${TARGET_GIFT} 件合格商品</span></div>
        <div id="giftCurrentSlot"><p class="hint">暂无批次结果。</p></div>
      </div>
      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <strong>历史批次</strong>
          <span class="spacer"></span>
          <label class="field" style="max-width:220px;margin:0"><span>按地区筛选</span>
            <select id="historyRegionFilter"><option value="">全部地区</option></select>
          </label>
          <button class="btn btn--small" data-act="history-refresh">刷新</button>
        </div>
        <div id="giftHistorySlot"><p class="hint">暂无历史批次。</p></div>
      </div>
    </div>
    <div data-panel="image" role="tabpanel" hidden>
      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <strong>参考图片</strong>
          <span class="spacer"></span>
          <label class="btn" style="position:relative;overflow:hidden">选择本地图片
            <input id="imageFileInput" type="file" accept=".jpg,.jpeg,.png,.bmp,.webp" style="position:absolute;left:-9999px;width:1px;height:1px" />
          </label>
        </div>
        <p class="hint" style="margin:0 0 8px">仅支持 jpg / jpeg / png / bmp / webp；图片过大会增加上传耗时，建议使用压缩后的图片。</p>
        <div id="imageFileSlot"><p class="hint">尚未选择图片。</p></div>
        <div class="row collect-actions">
          <button class="btn btn--primary" data-act="image-start">开始搜索</button>
          <button class="btn" data-act="image-pause">暂停</button>
          <button class="btn" data-act="image-resume">继续</button>
          <button class="btn btn--danger" data-act="image-stop">停止</button>
        </div>
        <div id="imageStatusSlot" style="margin-top:12px"><p class="hint">正在读取任务状态…</p></div>
      </div>
      <div class="card">
        <div class="row" style="margin-bottom:10px"><strong>搜索结果</strong><span class="spacer"></span><span class="hint">目标 ${TARGET_IMAGE} 条有效结果</span></div>
        <div id="imageResultSlot"><p class="hint">暂无完整结果。</p></div>
      </div>
    </div>`;

  const giftPanel = container.querySelector<HTMLElement>('[data-panel="gift"]')!;
  const imagePanel = container.querySelector<HTMLElement>('[data-panel="image"]')!;

  // ---------- 地区选项 ----------
  const regionOptions = (): string => {
    const macros = regions?.macros ?? [];
    const provinces = regions?.provinces ?? [];
    return `${macros.length ? `<optgroup label="大区">${macros.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}</optgroup>` : ''}
      ${provinces.length ? `<optgroup label="省份">${provinces.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}</optgroup>` : ''}`;
  };

  const fillRegionSelects = (): void => {
    if (!regions) return;
    const select = container.querySelector<HTMLSelectElement>('#giftRegionSelect');
    if (select) {
      select.innerHTML = `<option value="${ALL_REGION}">${ALL_REGION}</option>${regionOptions()}`;
      select.value = ALL_REGION;
    }
    const filter = container.querySelector<HTMLSelectElement>('#historyRegionFilter');
    if (filter) {
      const opts = [...(regions.macros ?? []), ...(regions.provinces ?? [])]
        .map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
      filter.innerHTML = `<option value="">全部地区</option>${opts}`;
      filter.value = historyRegion;
    }
  };

  const loadRegions = async (): Promise<void> => {
    const e = epoch;
    const regionSlot = slot('giftRegionSlot');
    if (regionSlot) regionSlot.innerHTML = '<p class="hint">正在读取地区选项…</p>';
    try {
      const data = await sendMessage<CollectRegionOptions>({ type: 'collect.regions' });
      if (!live(e, 'gift')) return;
      regions = data;
      fillRegionSelects();
      if (regionSlot) {
        regionSlot.innerHTML = `<p class="hint">地区选项读取成功，获取于 ${esc(fmtTime(data.fetchedAt))}；仅提供原生控件实际提供的层级。</p>`;
      }
    } catch (err) {
      if (!live(e, 'gift')) return;
      if (regionSlot) {
        regionSlot.innerHTML = `<div class="warn-box">地区选项读取失败：${esc(errorText(err))}
          <button class="btn btn--small" data-act="regions-retry" style="margin-left:8px">重试</button></div>`;
      }
    }
  };

  // ---------- 地区礼品搜集 ----------
  const renderGiftStatus = (s: StatusView, statusError?: string): void => {
    const el = slot('giftStatusSlot');
    if (!el) return;
    const badge = STATE_BADGE[s.state] ?? STATE_BADGE.idle!;
    const alert = s.state === 'needs_human' || s.state === 'failed' || !!statusError
      ? `<div class="warn-box collect-alert">${s.error || statusError
        ? esc(s.error ?? statusError ?? '')
        : '任务需要人工处理或已失败，请检查后台标签页与 1688 登录状态。'}</div>`
      : '';
    el.innerHTML = `
      ${statusError ? `<div class="warn-box">状态查询失败：${esc(statusError)}</div>` : ''}
      <div class="row" style="margin-bottom:10px">
        <span class="badge ${badge.cls}">${badge.label}</span>
        <span class="hint">任务 <span class="mono">${s.taskId ? esc(s.taskId) : '—'}</span></span>
        <span class="spacer"></span>
        <span class="hint">目标 ${TARGET_GIFT} 件合格商品</span>
      </div>
      <div class="collect-grid">
        <div class="collect-cell"><span class="collect-k">当前地区</span><span class="collect-v">${s.region ? esc(s.region) : '—'}</span></div>
        <div class="collect-cell"><span class="collect-k">已搜索候选数</span><span class="collect-v">${show(s.candidates)} / ${TARGET_GIFT}</span></div>
        <div class="collect-cell"><span class="collect-k">已核验数</span><span class="collect-v">${show(s.verified)}</span></div>
        <div class="collect-cell"><span class="collect-k">合格数</span><span class="collect-v">${show(s.qualified)}</span></div>
        <div class="collect-cell"><span class="collect-k">当前阶段</span><span class="collect-v">${s.stage ? esc(s.stage) : '—'}</span></div>
      </div>
      <div class="hint" style="margin-top:8px">最近消息：${s.lastMessage ? esc(s.lastMessage) : '—'}</div>
      ${alert}`;
  };

  const syncGiftButtons = (s: StatusView): void => {
    const set = (act: string, disabled: boolean): void => {
      const btn = giftPanel.querySelector<HTMLButtonElement>(`[data-act="${act}"]`);
      if (btn) btn.disabled = disabled;
    };
    const busy = isActiveState(s.state);
    set('gift-start', busy || !regions);
    set('gift-pause', s.state !== 'running' || !s.taskId);
    set('gift-resume', s.state !== 'paused' || !s.taskId);
    set('gift-stop', !busy || !s.taskId);
  };

  const renderGiftCurrent = async (batchId: string | undefined): Promise<void> => {
    const el = slot('giftCurrentSlot');
    if (!el) return;
    if (!batchId) { el.innerHTML = '<p class="hint">暂无批次结果。</p>'; return; }
    try {
      const items = await giftItemsList(batchId);
      el.innerHTML = items.length
        ? `<p class="hint">批次 <span class="mono">${esc(batchId)}</span> · 共 ${items.length} 件</p>
           <div class="collect-table-wrap"><table>${GIFT_ITEM_HEAD}<tbody>${giftItemRows(items)}</tbody></table></div>`
        : '<p class="hint">该批次暂无商品。</p>';
    } catch (err) {
      el.innerHTML = `<div class="warn-box">批次结果读取失败：${esc(errorText(err))}</div>`;
    }
  };

  const renderGiftHistory = async (): Promise<void> => {
    const e = epoch;
    const el = slot('giftHistorySlot');
    if (!el) return;
    try {
      const batches = await giftBatchesList(historyRegion || undefined, 50);
      if (!live(e, 'gift')) return;
      if (!batches.length) { el.innerHTML = '<p class="hint">暂无历史批次（当前筛选条件下）。</p>'; return; }
      let html = '';
      for (const b of batches) {
        const expanded = expandedBatches.has(b.id);
        let detail = '';
        if (expanded) {
          let items = historyItems.get(b.id);
          if (!items) {
            try { items = await giftItemsList(b.id); historyItems.set(b.id, items); }
            catch (err) { items = []; historyItems.set(b.id, []); detail = `<div class="warn-box">商品读取失败：${esc(errorText(err))}</div>`; }
          }
          if (!live(e, 'gift')) return;
          detail += items && items.length
            ? `<div class="collect-table-wrap"><table>${GIFT_ITEM_HEAD}<tbody>
                ${items.map((it) => `<tr>
                  <td>${imageCell(it.image)}</td>
                  <td>${esc(it.title || '未知')}</td>
                  <td>${money(it.unitPrice, it.unitPriceText)}</td>
                  <td>${money(it.shippingFee, it.shippingFeeText)}</td>
                  <td>${money(it.totalCost)}</td>
                  <td>${knownText(it.shipRegion)}</td>
                  <td>${knownNum(it.moq)}</td>
                  <td><div class="row">${linkCell(it.url)}<button class="btn btn--small btn--danger" data-act="item-delete" data-id="${esc(it.id)}" data-batch="${esc(b.id)}" data-title="${esc(it.title || '该商品')}">删除</button></div></td>
                </tr>`).join('')}
              </tbody></table></div>`
            : '<p class="hint">该批次暂无商品。</p>';
        }
        html += `<div class="collect-batch">
          <div class="row">
            <strong>${esc(b.region || '未知地区')}</strong>
            <span class="badge ${b.endReason === 'error' || b.endReason === 'needs_human' ? 'badge--err' : ''}">${esc(endReason(b.endReason))}</span>
            <span class="spacer"></span>
            <button class="btn btn--small" data-act="batch-toggle" data-id="${esc(b.id)}">${expanded ? '收起商品' : '展开商品'}</button>
            <button class="btn btn--small btn--danger" data-act="batch-delete" data-id="${esc(b.id)}" data-task="${esc(b.taskId || '')}">删除整批</button>
          </div>
          <div class="hint">开始 ${esc(fmtTime(b.startedAt))} · 结束 ${esc(fmtTime(b.finishedAt))} · 候选 ${esc(show(b.candidateCount))} · 核验 ${esc(show(b.verifiedCount))} · 合格 ${esc(show(b.qualifiedCount))} · 任务 <span class="mono">${esc(b.taskId || '—')}</span></div>
          ${detail}
        </div>`;
      }
      el.innerHTML = html;
    } catch (err) {
      el.innerHTML = `<div class="warn-box">历史批次读取失败：${esc(errorText(err))}</div>`;
    }
  };

  // ---------- 图片找货 ----------
  const renderImageFile = (error?: string): void => {
    const el = slot('imageFileSlot');
    if (!el) return;
    if (error) { el.innerHTML = `<div class="warn-box">${esc(error)}</div>`; return; }
    if (!uploadedImage) { el.innerHTML = '<p class="hint">尚未选择图片。</p>'; return; }
    el.innerHTML = `<div class="row collect-file-info">
      <img class="img-thumb collect-preview" src="${esc(uploadedImage.dataUrl)}" alt="参考图预览" />
      <div><div>${esc(uploadedImage.name)}</div><div class="hint">${esc(fmtSize(uploadedImage.size))} · 已就绪</div></div>
      <span class="spacer"></span>
      <button class="btn btn--small" data-act="image-clear">移除</button>
    </div>`;
  };

  const renderImageStatus = (s: StatusView, statusError?: string): void => {
    const el = slot('imageStatusSlot');
    if (!el) return;
    const badge = STATE_BADGE[s.state] ?? STATE_BADGE.idle!;
    const alert = s.state === 'needs_human' || s.state === 'failed'
      ? `<div class="warn-box collect-alert">${s.error ? esc(s.error) : '任务需要人工处理或已失败，请检查后台标签页与 1688 登录状态。'}</div>`
      : '';
    el.innerHTML = `
      ${statusError ? `<div class="warn-box">状态查询失败：${esc(statusError)}</div>` : ''}
      <div class="row" style="margin-bottom:10px">
        <span class="badge ${badge.cls}">${badge.label}</span>
        <span class="hint">任务 <span class="mono">${s.taskId ? esc(s.taskId) : '—'}</span></span>
        <span class="spacer"></span>
        <span class="hint">目标 ${TARGET_IMAGE} 条有效结果</span>
      </div>
      <div class="collect-grid">
        <div class="collect-cell"><span class="collect-k">已搜索数</span><span class="collect-v">${show(s.searched)} / ${TARGET_IMAGE}</span></div>
        <div class="collect-cell"><span class="collect-k">已去重数</span><span class="collect-v">${show(s.deduped)}</span></div>
        <div class="collect-cell"><span class="collect-k">当前有效结果数</span><span class="collect-v">${show(s.valid)}</span></div>
        <div class="collect-cell"><span class="collect-k">当前阶段</span><span class="collect-v">${s.stage ? esc(s.stage) : '—'}</span></div>
      </div>
      <div class="hint" style="margin-top:8px">最近消息：${s.lastMessage ? esc(s.lastMessage) : '—'}</div>
      ${alert}`;
  };

  const syncImageButtons = (s: StatusView): void => {
    const set = (act: string, disabled: boolean): void => {
      const btn = imagePanel.querySelector<HTMLButtonElement>(`[data-act="${act}"]`);
      if (btn) btn.disabled = disabled;
    };
    const busy = isActiveState(s.state);
    set('image-start', busy || !uploadedImage);
    set('image-pause', s.state !== 'running' || !s.taskId);
    set('image-resume', s.state !== 'paused' || !s.taskId);
    set('image-stop', !busy || !s.taskId);
  };

  const renderImageResults = async (running: boolean): Promise<void> => {
    const e = epoch;
    const el = slot('imageResultSlot');
    if (!el) return;
    try {
      const result = await imageSearchGet();
      if (!live(e, 'image')) return;
      if (!result || !result.items.length) {
        el.innerHTML = running
          ? '<p class="hint">搜索进行中，暂无上一次完整结果；完成后自动显示。</p>'
          : '<p class="hint">暂无完整结果。</p>';
        return;
      }
      const ranked = withDisplayRank(result.items);
      el.innerHTML = `
        ${running ? '<div class="info-box">搜索进行中，以下为上一次完整结果；实时进度见上方。</div>' : ''}
        <p class="hint">开始 ${esc(fmtTime(result.startedAt))} · 结束 ${esc(fmtTime(result.finishedAt))} · 结束原因 ${esc(endReason(result.endReason))} · 一件代发 ${result.onePieceDispatch ? '已通过' : '未通过 / 未知'}</p>
        <div class="collect-table-wrap"><table>
          <thead><tr><th>名次</th><th>主图</th><th>商品名</th><th>图片相似度</th><th>价格</th><th>运费</th><th>发货地区</th><th>48h揽收率</th><th>小红书面单</th><th>商品链接</th></tr></thead>
          <tbody>${ranked.map((it) => `<tr>
            <td><span class="collect-rank">${it.displayRank}</span></td>
            <td>${imageCell(it.image)}</td>
            <td>${esc(it.title || '未知')}</td>
            <td>${similarityCell(it)}</td>
            <td>${money(it.price)}</td>
            <td>${money(it.shippingFee, it.shippingFeeText)}</td>
            <td>${knownText(it.shipRegion)}</td>
            <td>${pickupCell(it)}</td>
            <td>${waybillCell(it.xhsWaybill)}</td>
            <td>${linkCell(it.url)}</td>
          </tr>`).join('')}</tbody>
        </table></div>`;
    } catch (err) {
      el.innerHTML = `<div class="warn-box">结果读取失败：${esc(errorText(err))}</div>`;
    }
  };

  // ---------- 统一刷新 / 轮询 ----------
  const refreshing: Record<Tab, boolean> = { gift: false, image: false };
  const refresh = async (tab: Tab): Promise<void> => {
    if (refreshing[tab]) return;
    refreshing[tab] = true;
    try {
      const e = epoch;
      if (tab === 'gift') {
        let status = emptyStatus();
        let statusError: string | undefined;
        try { status = parseStatus(await sendMessage<unknown>({ type: 'collect.status', kind: 'gift' })); }
        catch (err) { statusError = errorText(err); }
        if (!live(e, 'gift')) return;
        giftStatus = status;
        renderGiftStatus(status, statusError);
        syncGiftButtons(status);
        let batchId = status.batchId;
        if (!batchId) {
          try { batchId = (await giftBatchesList(undefined, 1))[0]?.id; }
          catch { batchId = undefined; }
        }
        if (!live(e, 'gift')) return;
        await renderGiftCurrent(batchId);
        await renderGiftHistory();
        if (!live(e, 'gift')) return;
        syncPolling(status);
      } else {
        let status = emptyStatus();
        let statusError: string | undefined;
        try { status = parseStatus(await sendMessage<unknown>({ type: 'collect.status', kind: 'image' })); }
        catch (err) { statusError = errorText(err); }
        if (!live(e, 'image')) return;
        imageStatus = status;
        renderImageStatus(status, statusError);
        syncImageButtons(status);
        await renderImageResults(isActiveState(status.state));
        if (!live(e, 'image')) return;
        syncPolling(status);
      }
    } finally {
      refreshing[tab] = false;
    }
  };

  const switchTab = (tab: Tab): void => {
    if (tab === currentTab) return;
    stopPolling();
    epoch += 1;
    currentTab = tab;
    container.querySelectorAll<HTMLButtonElement>('.collect-tab').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    giftPanel.hidden = tab !== 'gift';
    imagePanel.hidden = tab !== 'image';
    void refresh(tab);
  };

  // ---------- 事件绑定（全部 addEventListener，不使用内联 on*） ----------
  container.querySelectorAll<HTMLButtonElement>('.collect-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab: Tab = btn.dataset.tab === 'image' ? 'image' : 'gift';
      switchTab(tab);
    });
  });

  giftPanel.addEventListener('click', (event) => {
    const btn = (event.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'gift-start') {
      const regionSelect = container.querySelector<HTMLSelectElement>('#giftRegionSelect');
      const region = regionSelect?.value || ALL_REGION;
      btn.disabled = true;
      void (async () => {
        try {
          const data = rec(await sendMessage<unknown>({ type: 'collect.gift.start', region }));
          toast(`已开始搜集：${region}${str(data.taskId) ? `（${str(data.taskId)}）` : ''}`);
        } catch (err) { toast(`启动失败：${errorText(err)}`); }
        void refresh('gift');
      })();
    } else if (act === 'gift-pause' || act === 'gift-resume' || act === 'gift-stop') {
      const taskId = giftStatus.taskId;
      if (!taskId) { toast('暂无可操作的任务'); return; }
      const type = act === 'gift-pause' ? 'collect.pause' : act === 'gift-resume' ? 'collect.resume' : 'collect.stop';
      btn.disabled = true;
      void (async () => {
        try { await sendMessage({ type, taskId }); toast(act === 'gift-pause' ? '已暂停' : act === 'gift-resume' ? '已继续' : '已停止'); }
        catch (err) { toast(`操作失败：${errorText(err)}`); }
        void refresh('gift');
      })();
    } else if (act === 'regions-retry') {
      void loadRegions();
    } else if (act === 'history-refresh') {
      void renderGiftHistory();
    } else if (act === 'batch-toggle') {
      const id = btn.dataset.id;
      if (!id) return;
      if (expandedBatches.has(id)) expandedBatches.delete(id);
      else expandedBatches.add(id);
      void renderGiftHistory();
    } else if (act === 'item-delete') {
      const id = btn.dataset.id;
      const batch = btn.dataset.batch;
      if (!id || !batch) return;
      const title = btn.dataset.title || '该商品';
      if (!confirmDanger(`删除商品「${title}」？该商品快照将被永久删除，不可恢复。`)) return;
      void (async () => {
        try {
          await giftItemDelete(id);
          const items = historyItems.get(batch)?.filter((it) => it.id !== id);
          if (items) historyItems.set(batch, items);
          toast('已删除商品');
          void refresh('gift');
        } catch (err) { toast(`删除失败：${errorText(err)}`); }
      })();
    } else if (act === 'batch-delete') {
      const id = btn.dataset.id;
      if (!id) return;
      const taskId = btn.dataset.task || undefined;
      if (!confirmDanger('删除整个批次及其全部商品快照（如关联检查点也会一并删除）？此操作不可恢复。')) return;
      void (async () => {
        try {
          await giftBatchDelete(id, taskId);
          expandedBatches.delete(id);
          historyItems.delete(id);
          toast('已删除整批');
          void refresh('gift');
        } catch (err) { toast(`删除失败：${errorText(err)}`); }
      })();
    }
  });

  container.querySelector('#historyRegionFilter')?.addEventListener('change', (event) => {
    historyRegion = (event.target as HTMLSelectElement).value || '';
    void renderGiftHistory();
  });

  imagePanel.addEventListener('click', (event) => {
    const btn = (event.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'image-start') {
      if (!uploadedImage) { toast('请先选择本地图片'); return; }
      btn.disabled = true;
      void (async () => {
        try {
          const data = rec(await sendMessage<unknown>({ type: 'collect.image.start', imageDataUrl: uploadedImage!.dataUrl }));
          toast(`已开始图片搜索${str(data.taskId) ? `（${str(data.taskId)}）` : ''}`);
        } catch (err) { toast(`启动失败：${errorText(err)}`); }
        void refresh('image');
      })();
    } else if (act === 'image-pause' || act === 'image-resume' || act === 'image-stop') {
      const taskId = imageStatus.taskId;
      if (!taskId) { toast('暂无可操作的任务'); return; }
      const type = act === 'image-pause' ? 'collect.pause' : act === 'image-resume' ? 'collect.resume' : 'collect.stop';
      btn.disabled = true;
      void (async () => {
        try { await sendMessage({ type, taskId }); toast(act === 'image-pause' ? '已暂停' : act === 'image-resume' ? '已继续' : '已停止'); }
        catch (err) { toast(`操作失败：${errorText(err)}`); }
        void refresh('image');
      })();
    } else if (act === 'image-clear') {
      uploadedImage = undefined;
      const input = container.querySelector<HTMLInputElement>('#imageFileInput');
      if (input) input.value = '';
      renderImageFile();
      syncImageButtons(imageStatus);
    }
  });

  container.querySelector<HTMLInputElement>('#imageFileInput')?.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) { uploadedImage = undefined; renderImageFile(); syncImageButtons(imageStatus); return; }
    const ext = (file.name.split('.').pop() ?? '').toLowerCase();
    const mimeOk = !file.type || /^image\/(jpe?g|png|bmp|webp)$/.test(file.type);
    if (!IMAGE_EXTS.includes(ext) || !mimeOk) {
      uploadedImage = undefined;
      input.value = '';
      renderImageFile('图片格式不符合要求：仅支持 jpg / jpeg / png / bmp / webp，请调整后重新选择。');
      syncImageButtons(imageStatus);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      uploadedImage = { name: file.name, size: file.size, dataUrl: String(reader.result ?? '') };
      renderImageFile();
      syncImageButtons(imageStatus);
    };
    reader.onerror = () => {
      uploadedImage = undefined;
      renderImageFile('图片读取失败，请重新选择。');
      syncImageButtons(imageStatus);
    };
    reader.readAsDataURL(file);
  });

  // ---------- 首次加载 ----------
  await loadRegions();
  await refresh('gift');
};
