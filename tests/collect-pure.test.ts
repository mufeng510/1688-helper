import { describe, it, expect } from 'vitest';
import {
  parseMoney, parseFreight, parseMoq, isOnePieceMoq,
  totalCost, isGiftQualified, regionMatches,
  parseSimilarity, parsePickup48h, offerIdFromRenderKey,
  sortImageItems, withDisplayRank,
} from '../src/modules/collect/pure';
import type { ImageSearchItem } from '../src/common/types';

const item = (over: Partial<ImageSearchItem> & { offerId: string }): ImageSearchItem => ({
  rank: 0,
  title: 'x',
  similarity: null,
  price: null,
  shippingFee: null,
  shipRegion: null,
  pickup48h: null,
  xhsWaybill: 'unknown',
  url: 'https://detail.1688.com/offer/x.html',
  onePiecePrice: null,
  ...over,
});

describe('价格与运费解析', () => {
  it('解析常见价格文本', () => {
    expect(parseMoney('¥16.80')).toBe(16.8);
    expect(parseMoney('14')).toBe(14);
    expect(parseMoney('¥0.10 ~ ¥1.60')).toBe(0.1);
    expect(parseMoney('未知')).toBeNull();
    expect(parseMoney(null)).toBeNull();
  });

  it('无条件包邮为 0，条件包邮与运费未知不能当 0', () => {
    expect(parseFreight('包邮')).toBe(0);
    expect(parseFreight('运费¥1.8起')).toBe(1.8);
    expect(parseFreight('满10000包邮')).toBeNull();
    expect(parseFreight('')).toBeNull();
    expect(parseFreight(undefined)).toBeNull();
  });
});

describe('礼品合格判定（单件价 + 运费 严格 < 4）', () => {
  it('小于 4 合格', () => expect(isGiftQualified(1.5, 2.4)).toBe(true));
  it('等于 4 不合格', () => expect(isGiftQualified(1.5, 2.5)).toBe(false));
  it('大于 4 不合格', () => expect(isGiftQualified(3, 1.5)).toBe(false));
  it('总价用分计算避免浮点误差', () => expect(isGiftQualified(0.1, 0.2)).toBe(true));
  it('价格未知不合格', () => expect(isGiftQualified(null, 1)).toBe(false));
  it('运费未知不合格', () => expect(isGiftQualified(1, null)).toBe(false));
  it('总成本任一未知即为 null', () => {
    expect(totalCost(1, null)).toBeNull();
    expect(totalCost(null, 0)).toBeNull();
    expect(totalCost(1.5, 2.5)).toBe(4);
  });
});

describe('起购量', () => {
  it('beginNum 优先，其次 startAmount', () => {
    expect(parseMoq(1, 2)).toBe(1);
    expect(parseMoq(undefined, '3')).toBe(3);
    expect(parseMoq(undefined, undefined)).toBeNull();
  });
  it('只有明确为 1 才是一件起购', () => {
    expect(isOnePieceMoq(1)).toBe(true);
    expect(isOnePieceMoq(2)).toBe(false);
    expect(isOnePieceMoq(null)).toBe(false);
  });
});

describe('发货地区核验（按用户所选层级）', () => {
  it('所有地区不限制', () => expect(regionMatches(null, '所有地区', 'all')).toBe(true));
  it('省级匹配：详情页可达市级', () => expect(regionMatches('浙江省金华市', '浙江', 'province')).toBe(true));
  it('同省不同市在省级粒度下匹配', () => expect(regionMatches('浙江金华', '浙江', 'province')).toBe(true));
  it('不同省不匹配', () => expect(regionMatches('江苏苏州', '浙江', 'province')).toBe(false));
  it('发货地区无法识别时不匹配', () => expect(regionMatches(null, '浙江', 'province')).toBe(false));
  it('大区无法可靠对应，保守不匹配', () => expect(regionMatches('浙江金华', '华东区', 'macro')).toBe(false));
});

describe('图搜字段解析', () => {
  it('读取平台真实相似度并保留原始字段，不按排名伪造', () => {
    const sp = 'aitheta_min_score:0.11162211000919342;cosScore:0.9441889449954033;upSimScore:0.94418895';
    const r = parseSimilarity(sp);
    expect(r.value).toBeCloseTo(0.11162211000919342);
    expect(r.raw.cosScore).toBeCloseTo(0.9441889449954033);
    expect(parseSimilarity('').value).toBeNull();
  });
  it('48h 揽收率解析', () => {
    expect(parsePickup48h('100.00%')).toBe(100);
    expect(parsePickup48h('74.00%')).toBe(74);
    expect(parsePickup48h('未知')).toBeNull();
  });
  it('从 renderkey 提取 offerId', () => {
    expect(offerIdFromRenderKey('1_0_normal_b2b-22200837735327cbac_947031440378')).toBe('947031440378');
    expect(offerIdFromRenderKey('')).toBe('');
  });
});

describe('四级严格排序（未知排后 + 稳定）', () => {
  it('相似度优先，低相似度即使价格低也不能越过', () => {
    const a = item({ offerId: 'a', rank: 1, similarity: 0.5, price: 99 });
    const b = item({ offerId: 'b', rank: 0, similarity: 0.9, price: 1 });
    expect(sortImageItems([a, b])[0]!.offerId).toBe('b');
  });
  it('相似度相同时价格低者优先', () => {
    const a = item({ offerId: 'a', rank: 0, similarity: 0.8, price: 10 });
    const b = item({ offerId: 'b', rank: 1, similarity: 0.8, price: 5 });
    expect(sortImageItems([a, b])[0]!.offerId).toBe('b');
  });
  it('价格相同时 48h 揽收率高者优先', () => {
    const a = item({ offerId: 'a', rank: 0, similarity: 0.8, price: 5, pickup48h: 90 });
    const b = item({ offerId: 'b', rank: 1, similarity: 0.8, price: 5, pickup48h: 100 });
    expect(sortImageItems([a, b])[0]!.offerId).toBe('b');
  });
  it('前三级相同时小红书支持优先，不支持保留且排在支持之后', () => {
    const a = item({ offerId: 'a', rank: 0, similarity: 0.8, price: 5, pickup48h: 90, xhsWaybill: 'not_supported' });
    const b = item({ offerId: 'b', rank: 1, similarity: 0.8, price: 5, pickup48h: 90, xhsWaybill: 'supported' });
    expect(sortImageItems([a, b]).map((x) => x.offerId)).toEqual(['b', 'a']);
  });
  it('未知值排在对应维度已知值之后', () => {
    const knownSim = item({ offerId: 'sim', rank: 9, similarity: 0.1, price: 999 });
    const unkSim = item({ offerId: 'nosim', rank: 0, similarity: null, price: 0 });
    expect(sortImageItems([unkSim, knownSim])[0]!.offerId).toBe('sim');

    const knownPrice = item({ offerId: 'price', rank: 9, similarity: 0.5, price: 100 });
    const unkPrice = item({ offerId: 'noprice', rank: 0, similarity: 0.5, price: null });
    expect(sortImageItems([unkPrice, knownPrice])[0]!.offerId).toBe('price');

    const knownPick = item({ offerId: 'pick', rank: 9, similarity: 0.5, price: 5, pickup48h: 10 });
    const unkPick = item({ offerId: 'nopick', rank: 0, similarity: 0.5, price: 5, pickup48h: null });
    expect(sortImageItems([unkPick, knownPick])[0]!.offerId).toBe('pick');
  });
  it('小红书未知排在明确不支持之后', () => {
    const no = item({ offerId: 'no', rank: 0, similarity: 0.5, price: 5, pickup48h: 90, xhsWaybill: 'not_supported' });
    const unk = item({ offerId: 'unk', rank: 1, similarity: 0.5, price: 5, pickup48h: 90, xhsWaybill: 'unknown' });
    expect(sortImageItems([unk, no]).map((x) => x.offerId)).toEqual(['no', 'unk']);
  });
  it('全部条件相同时保持平台原始顺序', () => {
    const a = item({ offerId: 'a', rank: 0, similarity: 0.5, price: 5, pickup48h: 90, xhsWaybill: 'supported' });
    const b = item({ offerId: 'b', rank: 1, similarity: 0.5, price: 5, pickup48h: 90, xhsWaybill: 'supported' });
    expect(sortImageItems([b, a]).map((x) => x.offerId)).toEqual(['a', 'b']);
  });
  it('展示名次从 1 开始，rank 仍保留平台原始值', () => {
    const a = item({ offerId: 'a', rank: 7, similarity: 0.9 });
    const b = item({ offerId: 'b', rank: 3, similarity: 0.1 });
    const ranked = withDisplayRank([a, b]);
    expect(ranked[0]!.displayRank).toBe(1);
    expect(ranked[0]!.rank).toBe(7);
  });
});
