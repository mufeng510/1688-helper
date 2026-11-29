// SKU 变化通知正文汇总（纯函数）：逐条列出每个 SKU 的具体变化，供桌面/Webhook 共用。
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
  ].join('\n');
};
