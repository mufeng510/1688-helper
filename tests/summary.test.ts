// SKU 变化通知正文（纯函数）：逐条明细、缺值兜底、同类条数上限。
import { describe, expect, it } from 'vitest';
import { summarizeChanges } from '@/modules/sku/summary';
import type { SkuChange, SkuChangeType } from '@/common/types';

const change = (
  type: SkuChangeType,
  before: Partial<SkuChange['before']> = {},
  after: Partial<SkuChange['after']> = {},
  skuName = '黑色',
): SkuChange => ({
  id: `chg_${type}`,
  productId: 'prd_1',
  offerId: '991485897552',
  productTitle: '测试商品',
  skuKey: 'sku:1001',
  skuName,
  type,
  before,
  after,
  detectedAt: Date.now(),
});

describe('summarizeChanges 逐条明细', () => {
  it('新增/删除/规格/价格变化都列出具体 SKU 与前后值', () => {
    const body = summarizeChanges([
      change('SKU_ADDED', {}, { specAttrs: '颜色=黑', price: 9.9, stock: 50 }),
      change('SKU_REMOVED', { specAttrs: '颜色=白' }),
      change('SPEC_CHANGED', { specAttrs: '颜色=黑' }, { specAttrs: '颜色=神秘黑' }),
      change('PRICE_CHANGED', { price: 9.9 }, { price: 12.9 }),
    ]);
    const lines = body.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('新增 SKU：黑色（规格：颜色=黑，价格：¥9.9，库存：50）');
    expect(lines[1]).toBe('删除 SKU：黑色（规格：颜色=白）');
    expect(lines[2]).toBe('规格变化：黑色，颜色=黑 → 颜色=神秘黑');
    expect(lines[3]).toBe('价格变化：黑色，¥9.9 → ¥12.9（仅记录）');
  });

  it('库存类变化仍保留原有明细格式', () => {
    const body = summarizeChanges([
      change('STOCK_OUT', { stock: 20 }, { stock: 0 }),
      change('STOCK_RESTORED', { stock: 0 }, { stock: 8 }),
      change('STOCK_LOW', { stock: 7 }, { stock: 3 }),
    ]);
    expect(body).toBe(
      [
        '库存归零：黑色，20 → 0',
        '恢复有货：黑色，0 → 8',
        '库存偏低：黑色，7 → 3',
      ].join('\n'),
    );
  });

  it('缺失字段显示「—」，不出现 undefined/null', () => {
    const body = summarizeChanges([
      change('SKU_ADDED'),
      change('STOCK_LOW', { stock: null }, { stock: undefined }),
    ]);
    expect(body).toContain('规格：—，价格：—，库存：—');
    expect(body).toContain('库存偏低：黑色，— → —');
    expect(body).not.toMatch(/undefined|null/);
  });

  it('同类变化超过 8 条时只列前 8 条并汇总剩余', () => {
    const many = Array.from({ length: 11 }, (_, i) =>
      change('SKU_ADDED', {}, { specAttrs: `颜色=规格${i}` }, `SKU${i}`),
    );
    const lines = summarizeChanges(many).split('\n');
    expect(lines).toHaveLength(9); // 8 条明细 + 1 条汇总
    expect(lines[7]).toBe('新增 SKU：SKU7（规格：颜色=规格7，价格：—，库存：—）');
    expect(lines[8]).toBe('…还有 3 个同类变化');
  });

  it('无变化时返回空字符串', () => {
    expect(summarizeChanges([])).toBe('');
  });
});
