// 商品智能搜集纯逻辑：筛选、地区匹配、排序、字段解析。
// 不依赖 DOM / Chrome API，便于单测；所有「未知」一律用 null 表示，绝不按 0 处理。

import type { ImageSearchItem, XhsWaybillStatus } from '@/common/types';

/** 解析页面价格文本（如 "¥16.80" / "14" / "¥0.10"）；失败返回 null */
export const parseMoney = (text: string | null | undefined): number | null => {
  if (text === null || text === undefined) return null;
  const m = String(text).replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number.parseFloat(m[0]);
  return Number.isFinite(n) ? n : null;
};

/** 解析运费文案。仅无条件「包邮」算 0；「满N包邮」是条件包邮，按未知处理 */
export const parseFreight = (text: string | null | undefined): number | null => {
  if (text === null || text === undefined) return null;
  const t = String(text).trim();
  if (!t) return null;
  if (/包邮/.test(t) && !/满|满额|满\d/.test(t)) return 0;
  const m = t.match(/运费\s*[¥￥]?\s*(\d+(?:\.\d+)?)/);
  if (m) {
    const n = Number.parseFloat(m[1]!);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

/** 起购量：优先 beginNum，其次 startAmount；都拿不到就是未知 */
export const parseMoq = (beginNum: unknown, startAmount: unknown): number | null => {
  for (const v of [beginNum, startAmount]) {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseInt(v, 10) : Number.NaN;
    if (Number.isFinite(n) && n >= 1) return n;
  }
  return null;
};

/** 一件起购判定：只有明确为 1 才符合；未知/大于 1 都不符合 */
export const isOnePieceMoq = (moq: number | null): boolean => moq === 1;

const toCents = (n: number): number => Math.round(n * 100);

/** 总成本：任一字段未知则为 null（不得把未知运费当 0） */
export const totalCost = (unitPrice: number | null, shippingFee: number | null): number | null => {
  if (unitPrice === null || shippingFee === null) return null;
  return (toCents(unitPrice) + toCents(shippingFee)) / 100;
};

/** 礼品合格判定：单件有效价 + 运费 严格小于 4 元（等于 4 也不合格） */
export const isGiftQualified = (unitPrice: number | null, shippingFee: number | null): boolean => {
  if (unitPrice === null || shippingFee === null) return false;
  return toCents(unitPrice) + toCents(shippingFee) < 400;
};

const normalizeRegion = (s: string): string =>
  String(s ?? '')
    .replace(/省|市|自治区|地区|特别行政区|壮族|回族|维吾尔|自治/g, '')
    .replace(/\s+/g, '')
    .trim();

/** 发货地区核验：按用户在原生控件中实际选择的层级核对。
 * - 「所有地区」不做地区限制（返回 true）
 * - 省级：详情页地区包含该省名即匹配（如「浙江省金华市」 vs 「浙江」）
 * - 未知/无法识别的发货地区一律不匹配
 * 注意：原生地区控件只有省级/大区级，没有市级入口，因此不提供城市级匹配。 */
export const regionMatches = (actualRegion: string | null | undefined, selectedRegion: string, selectedLevel: 'all' | 'macro' | 'province'): boolean => {
  if (selectedLevel === 'all') return true;
  if (!actualRegion || !selectedRegion) return false;
  if (selectedLevel === 'macro') return false; // 大区无法与详情页省级地区可靠对应，保守不匹配
  return normalizeRegion(actualRegion).includes(normalizeRegion(selectedRegion));
};

/** 从图搜卡片 sp_expo_data 中读取平台真实相似度数值，保留原始字段作为证据 */
export const parseSimilarity = (spExpoData: string | null | undefined): { value: number | null; raw: Record<string, number> } => {
  const raw: Record<string, number> = {};
  if (!spExpoData) return { value: null, raw };
  for (const key of ['aitheta_min_score', 'normalizationScore', 'cosScore', 'upSimScore'] as const) {
    const m = spExpoData.match(new RegExp(`${key}:([0-9.]+)`));
    if (m) {
      const n = Number.parseFloat(m[1]!);
      if (Number.isFinite(n)) raw[key] = n;
    }
  }
  // 主读数：平台归一化相似度（与 aitheta_min_score 同值），不自行计算、不按排名伪造
  const value = raw.normalizationScore ?? raw.aitheta_min_score ?? null;
  return { value, raw };
};

/** 从 renderkey（如 1_0_normal_b2b-xxx_947031440378）末尾提取 offerId */
export const offerIdFromRenderKey = (renderKey: string | null | undefined): string => {
  const parts = String(renderKey ?? '').split('_');
  const last = parts[parts.length - 1] ?? '';
  return /^\d+$/.test(last) ? last : '';
};

/** 解析 48 小时揽收率文案（如 "100.00%" → 100）；读不到或含义不明返回 null */
export const parsePickup48h = (text: string | null | undefined): number | null => {
  if (!text) return null;
  const m = String(text).match(/(\d+(?:\.\d+)?)\s*%/);
  if (!m) return null;
  const n = Number.parseFloat(m[1]!);
  return Number.isFinite(n) ? n : null;
};

const XHS_RANK: Record<XhsWaybillStatus, number> = {
  supported: 0,
  not_supported: 1,
  unknown: 2,
};

/** 四级严格比较：相似度↓ → 价格↑ → 48h揽收率↓ → 小红书面单(支持>不支持>未知)；
 * 各级「未知」排在已知之后；完全相同则按平台原始 rank 升序保持稳定。 */
export const compareImageItems = (a: ImageSearchItem, b: ImageSearchItem): number => {
  // 相似度：越大越靠前，未知靠后
  const aSimKnown = a.similarity !== null ? 0 : 1;
  const bSimKnown = b.similarity !== null ? 0 : 1;
  if (aSimKnown !== bSimKnown) return aSimKnown - bSimKnown;
  if (a.similarity !== null && b.similarity !== null && a.similarity !== b.similarity) {
    return b.similarity - a.similarity;
  }
  // 价格：越低越靠前，未知靠后
  const aPriceKnown = a.price !== null ? 0 : 1;
  const bPriceKnown = b.price !== null ? 0 : 1;
  if (aPriceKnown !== bPriceKnown) return aPriceKnown - bPriceKnown;
  if (a.price !== null && b.price !== null && a.price !== b.price) return a.price - b.price;
  // 48h 揽收率：越高越靠前，未知靠后
  const aPickKnown = a.pickup48h !== null ? 0 : 1;
  const bPickKnown = b.pickup48h !== null ? 0 : 1;
  if (aPickKnown !== bPickKnown) return aPickKnown - bPickKnown;
  if (a.pickup48h !== null && b.pickup48h !== null && a.pickup48h !== b.pickup48h) {
    return b.pickup48h - a.pickup48h;
  }
  // 小红书面单：支持 > 不支持 > 未知
  const ax = XHS_RANK[a.xhsWaybill];
  const bx = XHS_RANK[b.xhsWaybill];
  if (ax !== bx) return ax - bx;
  // 稳定：平台原始顺序在前
  return a.rank - b.rank;
};

/** 排序后 rank 仍是平台原始排名；展示名次由数组下标（+1）给出 */
export const sortImageItems = (items: ImageSearchItem[]): ImageSearchItem[] => [...items].sort(compareImageItems);

export const withDisplayRank = (items: ImageSearchItem[]): Array<ImageSearchItem & { displayRank: number }> =>
  sortImageItems(items).map((item, i) => ({ ...item, displayRank: i + 1 }));
