// 商品变化通知正文汇总（纯函数）：SKU 逐条 + 商品级 shipping；供桌面/Webhook 共用。
// 2026-11-23：新增/删除/规格/价格变化也从「只给条数」改为列出 SKU 名称与前后值。
import type { SkuChange } from '@/common/types';

/** 同类变化最多逐条列出多少，避免通知过长；超出部分汇总成一行 */
const MAX_PER_TYPE = 8;

const nameOf = (c: SkuChange): string => c.skuName || '未命名 SKU';
const attr = (c: SkuChange, side: 'before' | 'after'): string => c[side]?.specAttrs || '—';
const stock = (c: SkuChange, side: 'before' | 'after'): string => {
  const v = c[side]?.stock;
  return v === undefined || v === null ? '—' : String(v);
};
const price = (c: SkuChange, side: 'before' | 'after'): string => {
  const v = c[side]?.price;
  return v === undefined || v === null ? '—' : `¥${v}`;
};

const shipText = (c: SkuChange, side: 'shippingBefore' | 'shippingAfter'): string => {
  const s = c[side];
  if (!s) return '—';
  return s.promiseRawText?.trim() || (s.hideDeliveryTime === true ? '未展示' : '未知');
};
const shipNum = (c: SkuChange, side: 'shippingBefore' | 'shippingAfter', key: 'promiseHours' | 'promiseDays'): string => {
  const v = c[side]?.[key];
  return v === undefined || v === null ? '—' : String(v);
};

const shipBool = (v: boolean | null | undefined): string => v === true ? '是' : v === false ? '否' : '未知';
const boolText = (v: boolean | null | undefined): string => v === true ? '未展示' : v === false ? '展示' : '未知';
const protectionText = (s: { lateShipProtection?: Array<{ serviceName?: string; serviceCode?: string; agreeDeliveryHours?: number | null }> } | undefined): string => {
  const list = s?.lateShipProtection ?? [];
  if (list.length === 0) return '—';
  return list.map((p) => p.serviceName ?? p.serviceCode ?? '未知').join(', ');
};

const linesFor = (list: SkuChange[], fmt: (c: SkuChange) => string): string[] => {
  const lines = list.slice(0, MAX_PER_TYPE).map(fmt);
  if (list.length > MAX_PER_TYPE) lines.push(`…还有 ${list.length - MAX_PER_TYPE} 个同类变化`);
  return lines;
};

export const summarizeChanges = (changes: SkuChange[]): string => {
  const of = (t: SkuChange['type']) => changes.filter((c) => c.type === t);
  return [
    ...linesFor(of('SKU_ADDED'), (c) => `新增 SKU：${nameOf(c)}（规格：${attr(c, 'after')}，价格：${price(c, 'after')}，库存：${stock(c, 'after')}）`),
    ...linesFor(of('SKU_REMOVED'), (c) => `删除 SKU：${nameOf(c)}（规格：${attr(c, 'before')}）`),
    ...linesFor(of('SPEC_CHANGED'), (c) => `规格变化：${nameOf(c)}，${attr(c, 'before')} → ${attr(c, 'after')}`),
    ...linesFor(of('STOCK_OUT'), (c) => `库存归零：${nameOf(c)}，${stock(c, 'before')} → 0`),
    ...linesFor(of('STOCK_RESTORED'), (c) => `恢复有货：${nameOf(c)}，0 → ${stock(c, 'after')}`),
    ...linesFor(of('STOCK_LOW'), (c) => `库存偏低：${nameOf(c)}，${stock(c, 'before')} → ${stock(c, 'after')}`),
    ...linesFor(of('PRICE_CHANGED'), (c) => `价格变化：${nameOf(c)}，${price(c, 'before')} → ${price(c, 'after')}（仅记录）`),
    // 商品级 shipping
    ...linesFor(of('ONE_PIECE_DROPSHIPPING_CHANGED'), (c) => `一件代发变化：${shipBool(c.shippingBefore?.isOnePieceDropshipping)} → ${shipBool(c.shippingAfter?.isOnePieceDropshipping)}`),
    ...linesFor(of('ONE_PIECE_DROPSHIPPING_UNKNOWN_CHANGED'), (c) => `一件代发未知变化：${shipBool(c.shippingBefore?.isOnePieceDropshipping)} → ${shipBool(c.shippingAfter?.isOnePieceDropshipping)}`),
    ...linesFor(of('SHIPPING_PROMISE_CHANGED'), (c) => `承诺发货时间变化：${shipText(c, 'shippingBefore')} → ${shipText(c, 'shippingAfter')}`),
    ...linesFor(of('SHIPPING_PROMISE_ADDED'), (c) => `承诺发货时间可见：${shipText(c, 'shippingAfter')}`),
    ...linesFor(of('SHIPPING_PROMISE_REMOVED'), (c) => `承诺发货时间不可见/未知：${shipText(c, 'shippingBefore')} → ${shipText(c, 'shippingAfter')}`),
    ...linesFor(of('SHIPPING_PROMISE_HOURS_CHANGED'), (c) => `承诺发货小时变化：${shipNum(c, 'shippingBefore', 'promiseHours')} → ${shipNum(c, 'shippingAfter', 'promiseHours')}`),
    ...linesFor(of('SHIPPING_PROMISE_DAYS_CHANGED'), (c) => `承诺发货天数变化：${shipNum(c, 'shippingBefore', 'promiseDays')} → ${shipNum(c, 'shippingAfter', 'promiseDays')}`),
    ...linesFor(of('SHIPPING_TIME_HIDDEN_CHANGED'), (c) => `发货时间展示变化：${boolText(c.shippingBefore?.hideDeliveryTime)} → ${boolText(c.shippingAfter?.hideDeliveryTime)}`),
    ...linesFor(of('LATE_SHIP_PROTECTION_CHANGED'), (c) => `晚发保障变化：${protectionText(c.shippingBefore)} → ${protectionText(c.shippingAfter)}`),
  ].join('\n');
};
