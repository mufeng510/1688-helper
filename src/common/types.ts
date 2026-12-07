// 共享类型定义（SW / admin 页 / inject 脚本共用）
import type { DownloadImagesPayload } from '@/modules/downloadImages/pure';

// ---------- 商品监控（保留 Sku* 兼容名；增量扩展） ----------

export type ProductStatus = 'active' | 'paused';
export type SkuProductStatus = ProductStatus;

export interface SkuProduct {
  id: string;
  offerId: string;
  url: string;
  title: string;
  image?: string;
  company?: string;
  status: SkuProductStatus;
  /** 是否由连续失败自动暂停（用户手动暂停为 false） */
  autoPaused: boolean;
  pauseReason?: string;
  baselineEstablished: boolean;
  consecutiveFailures: number;
  lastError?: string;
  lastScanAt?: number;
  lastSuccessAt?: number;
  createdAt: number;
  updatedAt: number;
  /** 通知规则覆盖：不填=跟随全局；填了的字段覆盖全局（进入自定义时会快照全局当前值，见 notifyRules.ts） */
  skuNotify?: Partial<SkuNotifySettings>;
  /** 商品级监控范围；旧数据缺失时按全部监控 */
  monitoringScope?: {
    sku?: boolean;
    shippingTimeliness?: boolean;
    /** 默认 false：所有商品都提醒 shipping；可单独限制只对一件代发提醒 */
    onePieceDropshippingOnly?: boolean;
  };
}

/** 商品监控别名；DB store/message key 暂保留 sku* 兼容 */
export type Product = SkuProduct;
export type ProductStatusAlias = ProductStatus;

export interface SkuNotifySettings {
  added: boolean;
  removed: boolean;
  stockOut: boolean;
  stockRestored: boolean;
  lowStock: boolean;
  /** 低库存预警阈值（件）：从 > 阈值 跌破到 ≤ 阈值 时通知一次 */
  lowStockThreshold: number;
  specChanged: boolean;
  priceChanged: boolean;
  // ---- 商品级发货时效（增量；旧设置缺失时补默认）----
  /** 承诺发货时间变化总开关；历史照常记录，此 key 控制通知 */
  shippingTimeliness: boolean;
  shippingPromiseChanged: boolean;
  shippingPromiseAdded: boolean;
  shippingPromiseRemoved: boolean;
  shippingPromiseHoursChanged: boolean;
  shippingPromiseDaysChanged: boolean;
  shippingTimeHiddenChanged: boolean;
  shippingUnknownChanged: boolean;
  lateShipProtectionChanged: boolean;
  onePieceDropshippingChanged: boolean;
}

export type ProductNotifySettings = SkuNotifySettings;

export const DEFAULT_SKU_NOTIFY: SkuNotifySettings = {
  added: true,
  removed: true,
  stockOut: true,
  stockRestored: true,
  lowStock: true,
  lowStockThreshold: 5,
  specChanged: true,
  priceChanged: false,
  // shipping：默认记录；通知可配置；known↔unknown 可通知但不当 worsened
  shippingTimeliness: true,
  shippingPromiseChanged: true,
  shippingPromiseAdded: true,
  shippingPromiseRemoved: true,
  shippingPromiseHoursChanged: true,
  shippingPromiseDaysChanged: true,
  shippingTimeHiddenChanged: true,
  shippingUnknownChanged: true,
  lateShipProtectionChanged: true,
  onePieceDropshippingChanged: true,
};

export interface SkuEntry {
  skuId?: string;
  specId?: string;
  /** 归一化后的规格属性串（如 "颜色=强磁塑胶黑色"） */
  specAttrs: string;
  /** 商品规格维度名（如 颜色 / 颜色,尺码） */
  propNames?: string[];
  /** 展示名称（销售属性名拼接） */
  name: string;
  price?: number;
  /** 库存（件）；null 表示缺失 */
  stock: number | null;
  inStock: boolean;
}

export interface LateShipProtection {
  serviceCode?: string;
  serviceName?: string;
  agreeDeliveryHours?: number | null;
  deliveryDays?: string | null;
  selectedStartQuantity?: number | null;
  selected?: boolean | null;
  raw?: unknown;
}

/** 商品页公开的一件代发/承诺发货时间；unknown=null；raw 保留原文 */
export interface OnePieceShippingPromise {
  // 一件代发判定（与发货时间分开）
  isOnePieceDropshipping: boolean | null;
  moqOne: boolean | null;
  consignPlatforms?: string[];

  // 承诺发货时间
  promiseRawText?: string;
  promiseSource?: 'delivery_limit' | 'late_ship_protection' | 'unknown';
  promiseHours?: number | null;
  promiseDays?: number | null;
  promiseUnit?: 'hour' | 'day' | 'unknown';
  promiseType?: 'stock' | 'presale' | 'custom' | 'unknown';
  hideDeliveryTime?: boolean | null;
  isShowLogistics?: boolean | null;
  limitTimeDesc?: string;
  limitTimeDay?: number | null;
  freightDeliveryLimit?: number | null;

  // 保障服务（与 promiseHours/promiseDays 分开）
  lateShipProtection?: LateShipProtection[];

  location?: string;

  // 证据
  sources?: Array<{ path: string; raw?: string; value?: unknown }>;
  sourcePath?: string;
  capturedAt: number;
}

export type ShippingStatus = 'known' | 'unknown' | 'hidden' | 'not_one_piece' | 'not_collected';

export interface SkuSnapshot {
  id: string;
  productId: string;
  offerId: string;
  scannedAt: number;
  /** 是否有效（完整）快照；无效快照保存用于审计但不参与比较 */
  valid: boolean;
  skus: SkuEntry[];
  error?: string;
  /** 商品级发货时效；旧快照缺失=unknown/not_collected */
  shipping?: OnePieceShippingPromise;
  shippingStatus?: ShippingStatus;
}

export type ProductSnapshot = SkuSnapshot;

export type SkuChangeType =
  | 'SKU_ADDED'
  | 'SKU_REMOVED'
  | 'SPEC_CHANGED'
  | 'STOCK_OUT'
  | 'STOCK_RESTORED'
  | 'STOCK_LOW'
  | 'PRICE_CHANGED';

export type ShippingChangeType =
  | 'ONE_PIECE_DROPSHIPPING_CHANGED'
  | 'ONE_PIECE_DROPSHIPPING_UNKNOWN_CHANGED'
  | 'SHIPPING_PROMISE_CHANGED'
  | 'SHIPPING_PROMISE_ADDED'
  | 'SHIPPING_PROMISE_REMOVED'
  | 'SHIPPING_PROMISE_HOURS_CHANGED'
  | 'SHIPPING_PROMISE_DAYS_CHANGED'
  | 'SHIPPING_TIME_HIDDEN_CHANGED'
  | 'LATE_SHIP_PROTECTION_CHANGED';

export type ProductChangeType = SkuChangeType | ShippingChangeType;

export interface SkuChange {
  id: string;
  productId: string;
  offerId: string;
  productTitle: string;
  skuKey: string;
  skuName: string;
  type: ProductChangeType;
  before?: Partial<SkuEntry>;
  after?: Partial<SkuEntry>;
  /** shipping before/after；不强制塞进 SkuEntry */
  shippingBefore?: OnePieceShippingPromise;
  shippingAfter?: OnePieceShippingPromise;
  detectedAt: number;
}

export type ProductChange = SkuChange;

export interface InjectedSkuScanResult {
  ok: boolean;
  /** 风控/验证码/登录失效等页面级问题 */
  risk?: 'baxia' | 'login' | 'punish' | 'empty';
  /** 商品 offerId（从 URL 提取） */
  offerId?: string;
  url?: string;
  title?: string;
  image?: string;
  /** 含主图 URL 的内联脚本文本（解析在 SW 侧，见 productImage.ts） */
  imageScriptText?: string;
  priceRangeText?: string;
  soldText?: string;
  /** 内联 skuModel 所在脚本文本（优先数据源；同一脚本含 shippingServices/consign） */
  scriptText?: string;
  /** 一件代发信号；与 MOQ=1 / shipping promise 分开 */
  /** 详情页 DOM 中的发货承诺文案；只取承诺，不取预计；JSON 缺失时兜底 */
  promiseTextDom?: string;
  onePieceDropshippingSignals?: {
    pageOnePieceText?: boolean;
    pageOnePieceNotSupported?: boolean;
    consignBlock?: boolean;
    offerTags1988226?: boolean | null;
    consignPlatforms?: string[];
  };
  model?: {
    props: Array<{ fid?: number; prop: string; values: Array<{ name: string; imageUrl?: string }> }>;
    skuMap: Record<string, InjectedSkuMapEntry>;
  };
  error?: string;
}

export interface InjectedSkuMapEntry {
  specId?: string;
  skuId?: string | number;
  specAttrs?: string;
  price?: string | number;
  canBookCount?: string | number;
  discountPrice?: string | number;
  isPromotionSku?: boolean;
}

export interface ScanOutcome {
  productId: string;
  valid: boolean;
  snapshot?: SkuSnapshot;
  changes: SkuChange[];
  error?: string;
  risk?: 'baxia' | 'login' | 'punish' | 'empty';
  baselineJustEstablished?: boolean;
  autoPaused?: boolean;
}

// ---------- 理赔 ----------

export type ClaimApplyStatus =
  | 'pending_apply'      // 待申请
  | 'applying'           // 申请中
  | 'submitted'          // 已提交申请（平台是否受理未知/处理中）
  | 'failed'             // 申请失败（可重试）
  | 'needs_human'        // 需要人工处理
  | 'completed'          // 已完成终结（含平台拒绝后人工结论）
  | 'rejected';          // 理赔资格不满足（终态，不再重试）

export type ClaimResultStatus = 'unknown' | 'accepted' | 'processing' | 'rejected' | 'paid' | 'closed';

export interface ClaimOrder {
  id: string;
  orderId: string;
  goodsName?: string;
  goodsInfo?: string;
  seller?: string;
  orderAmount?: number;
  expectedClaimAmount?: number;
  discoveredAt: number;
  firstApplyAt?: number;
  lastApplyAt?: number;
  applyStatus: ClaimApplyStatus;
  resultStatus: ClaimResultStatus;
  retryCount: number;
  lastError?: string;
  batchId?: string;
  mode: 'simulation' | 'live';
  updatedAt: number;
}

export interface ClaimBatch {
  id: string;
  startedAt: number;
  finishedAt?: number;
  discovered: number;
  submitted: number;
  failed: number;
  needsHuman: number;
  mode: 'simulation' | 'live';
}

export type ClaimApplyResult =
  | { kind: 'submitted' }
  | { kind: 'retryable_error'; reason: string }
  | { kind: 'not_eligible'; reason: string }
  | { kind: 'needs_human'; reason: string; keepTab?: boolean }
  | { kind: 'unknown'; reason: string };

// ---------- 任务队列 ----------

export type TaskType = 'sku.scan' | 'claim.scan' | 'claim.apply' | 'notify.retry' | 'gift.collect' | 'image.search';

export type TaskStatus = 'pending' | 'running' | 'done' | 'failed' | 'needs_human' | 'cancelled' | 'paused';

export interface Task {
  id: string;
  type: TaskType;
  payload: Record<string, unknown>;
  status: TaskStatus;
  attempts: number;
  maxAttempts: number;
  runAfter: number;
  lockedUntil?: number;
  lockedBy?: string;
  lastError?: string;
  /** 去重键；同 pending 任务不重复入队 */
  dedupeKey?: string;
  createdAt: number;
  updatedAt: number;
}

// ---------- 日志 ----------

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: string;
  ts: number;
  level: LogLevel;
  module: string;
  message: string;
  detail?: string;
}

// ---------- 通知 ----------

export type NotifyChannel = 'desktop' | 'webhook';
export type NotifyStatus = 'sent' | 'failed' | 'skipped';

export interface NotificationLog {
  id: string;
  ts: number;
  channel: NotifyChannel;
  type: string;
  title: string;
  body: string;
  status: NotifyStatus;
  error?: string;
  dedupeKey?: string;
}

// ---------- 设置 ----------

export interface WebhookConfig {
  enabled: boolean;
  url: string;
  method: 'GET' | 'POST';
  /** 请求头（键值对，一行一个 "Key: Value"） */
  headers: string;
  /** body 模板；支持 {{title}} {{body}} {{text}} 占位符；为空则发送 {{text}} 纯文本 */
  bodyTemplate: string;
}

export interface AppSettings {
  schemaVersion: number;
  skuScanIntervalMinutes: number;
  claimScanIntervalMinutes: number;
  claimScanEnabled: boolean;
  claimMode: 'simulation' | 'live';
  webhook: WebhookConfig;
  desktopNotify: {
    enabled: boolean;
    skuChanges: boolean;
    claimBatch: boolean;
    exceptions: boolean;
  };
  /** SKU 通知规则：桌面+Webhook 共用；历史变化记录不受此影响 */
  skuNotify: SkuNotifySettings;
  logLevel: LogLevel;
}

export const DEFAULT_SETTINGS: AppSettings = {
  schemaVersion: 4,
  skuScanIntervalMinutes: 60,
  claimScanIntervalMinutes: 30,
  claimScanEnabled: true,
  claimMode: 'simulation',
  webhook: { enabled: false, url: '', method: 'POST', headers: '', bodyTemplate: '' },
  desktopNotify: { enabled: true, skuChanges: true, claimBatch: true, exceptions: true },
  skuNotify: { ...DEFAULT_SKU_NOTIFY },
  logLevel: 'info',
};

// ---------- 消息协议 ----------

export type MessageRequest =
  | { type: 'overview.checkLogin' }
  | { type: 'sku.scanNow'; productId: string }
  | { type: 'claim.scanNow' }
  | { type: 'tasks.runNow'; taskId: string }
  | { type: 'tasks.process' }
  | { type: 'settings.get' }
  | { type: 'settings.set'; patch: Partial<AppSettings> }
  | { type: 'settings.testWebhook' }
  | { type: 'import1688.preview' }
  | {
      type: 'import1688.execute';
      request: {
        offer_id: string;
        name: string;
        blocks: Array<{ title: string; content: string }>;
        images: Array<{ url: string; remark: string }>;
      };
    }
  | { type: 'import1688.testConnection'; baseUrl?: string }
  | { type: 'import1688.openProduct'; id: number }
  | { type: 'import1688.openSettings' }
  | { type: 'import1688.openDoc' }
  // ---- 商品智能搜集 ----
  | { type: 'collect.regions' }
  | { type: 'collect.gift.start'; region: string }
  | { type: 'collect.image.start'; imageDataUrl: string }
  | { type: 'collect.pause'; taskId: string }
  | { type: 'collect.resume'; taskId: string }
  | { type: 'collect.stop'; taskId: string }
  | { type: 'collect.status'; kind: 'gift' | 'image' }
  // ---- 铺货资料下载 ----
  | { type: 'downloadImages.start'; payload: DownloadImagesPayload }
  /** offscreen → SW：每处理完一张图回报进度 */
  | { type: 'downloadImages.progress'; done: number; total: number };

export type MessageResponse<T = unknown> =
  | { ok: true; data: T }
  /** code：HTTP 状态码（如 401/403），用于引导用户去设置页；缺省为非 HTTP 错误 */
  | { ok: false; error: string; code?: number };

// ---------- 商品智能搜集 ----------

/** 任务阶段（用于进度展示，存于 collectProgress.stage） */
export type CollectStage =
  | 'created'
  | 'searching'
  | 'opening_detail'
  | 'verifying'
  | 'paging'
  | 'saving'
  | 'done'
  | 'stopped'
  | 'failed'
  | 'needs_human';

export type CollectEndReason =
  | 'target_reached'
  | 'results_exhausted'
  | 'stopped'
  | 'error'
  | 'needs_human';

/** 用户在地区选择器中实际选择的层级；只采用原生控件提供的层级 */
export type CollectRegionLevel = 'all' | 'macro' | 'province';

export interface GiftBatch {
  id: string;
  taskId: string;
  startedAt: number;
  finishedAt?: number;
  /** 用户选择的地区完整名称（「所有地区」/大区/省份） */
  region: string;
  regionLevel: CollectRegionLevel;
  /** 默认收货地址地区（仅省/市，避免保存完整个人地址） */
  addressRegion?: string;
  candidateCount: number;
  verifiedCount: number;
  qualifiedCount: number;
  endReason: CollectEndReason;
}

export interface GiftItem {
  id: string;
  batchId: string;
  offerId: string;
  title: string;
  image?: string;
  /** 一件购买实际适用价格；无法确认时为 null */
  unitPrice: number | null;
  /** 页面「1件价格」或 skuInfoMap 的原始文本，便于核对 */
  unitPriceText?: string;
  /** 按默认收货地址计算的运费；未知为 null（绝不按 0 处理） */
  shippingFee: number | null;
  shippingFeeText?: string;
  /** unitPrice + shippingFee；任一未知则 null */
  totalCost: number | null;
  /** 详情页实际发货地区（可达市级） */
  shipRegion: string | null;
  /** 实际最小起购量；未知为 null */
  moq: number | null;
  url: string;
  searchRegion: string;
  collectedAt: number;
}

/** 小红书面单逐商品状态 */
export type XhsWaybillStatus = 'supported' | 'not_supported' | 'unknown';

export interface ImageSearchItem {
  offerId: string;
  /** 平台原始结果顺序（data-index），也是稳定排序的最后依据 */
  rank: number;
  image?: string;
  title: string;
  /** 平台提供的相似度数值；无数值为 null，不自行计算 */
  similarity: number | null;
  /** 相似度原始字段与数值（保留证据，如 aitheta_min_score / cosScore） */
  similarityRaw?: Record<string, number>;
  /** 列表可读取的价格；未知为 null */
  price: number | null;
  /** 运费；未知为 null，绝不当 0 */
  shippingFee: number | null;
  shippingFeeText?: string;
  /** 发货地区（列表城市仅初筛，详情核验后覆盖） */
  shipRegion: string | null;
  /** 48 小时揽收率（百分数数值，如 100 表示 100%）；未知为 null */
  pickup48h: number | null;
  pickup48hText?: string;
  xhsWaybill: XhsWaybillStatus;
  url: string;
  /** 详情页「1件价格」；未知为 null */
  onePiecePrice: number | null;
}

/** 图片搜索只保留最近一次完整结果（single record, key='latest'） */
export interface ImageSearchResult {
  key: 'latest';
  taskId: string;
  startedAt: number;
  finishedAt?: number;
  /** 上传的参考图（data URL），按保存时间清理，避免长期占用 */
  imageDataUrl?: string;
  imageSavedAt?: number;
  /** 一件代发筛选已通过（offerTags=1988226） */
  onePieceDispatch: boolean;
  items: ImageSearchItem[];
  endReason: CollectEndReason;
}

/** 可恢复的搜集任务检查点：每处理一个商品就落盘，重启后从检查点续跑 */
export interface CollectProgress {
  taskId: string;
  kind: 'gift' | 'image';
  stage: CollectStage;
  batchId?: string;
  /** 礼品搜集：候选 offerId 列表与已处理集合 */
  candidates?: string[];
  scannedIds?: string[];
  verifiedIds?: string[];
  qualifiedIds?: string[];
  /** 图片搜索：去重集合与已采集结果 */
  seenIds?: string[];
  collected?: ImageSearchItem[];
  /** 后台标签 URL（图片搜索上传后得到的 imageId 页面） */
  tabUrl?: string;
  lastMessage?: string;
  checkpointAt: number;
}

/** 原生地区控件读出的选项（不硬编码，来自 1688 搜索页） */
export interface CollectRegionOptions {
  fetchedAt: number;
  macros: string[];
  provinces: string[];
}
