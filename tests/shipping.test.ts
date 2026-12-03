import { describe, expect, it } from 'vitest';
import {
  compareOnePieceShippingPromise,
  isShippingPromiseKnown,
  normalizeOnePieceShippingPromise,
  parseConsignFromScript,
  parseMoqOneFromScript,
  parseOnePieceDropshipping,
  parseShippingServicesFromScript,
  shippingStatusOf,
} from '@/modules/sku/shipping';

const script = `window.context={"result":{"data":{"consign":{"fields":{"label":"分销组件","uiType":"od_consign"},"id":"consign","type":"od_consign"},"shippingServices":{"fields":{"deliveryLimitText":"承诺48小时发货","deliveryLimitTimeModel":{"limitTimeDesc":"承诺48小时发货","limitTimeDay":2,"expectSendHour":13,"attrs":{"offerUnit":"个","ptsOfferStepModels":[]}},"freightInfo":{"logisticsText":"承诺48小时发货","deliveryLimit":2,"location":"浙江省金华市"},"hideDeliveryTime":false,"isShowLogistics":false,"startAmount":1,"location":"浙江省金华市","buyerProtectionModel":[{"serviceCode":"ssbxsfh","serviceName":"晚发必赔","agreeDeliveryHours":48,"extendInfo":{"delivery_days":"2"},"ptsOfferStepModels":[{"selected":false,"selectedStartQuantity":1,"selectedPtsOfferTagModel":{"agreeDeliveryHours":48,"serviceCode":"ssbxsfh","serviceName":"48小时发货","selected":false}}]},{"serviceCode":"qtwlybt","serviceName":"7天无理由退货"}]}}}};`;

describe('parseShippingServicesFromScript', () => {
  it('从同一 script 提取 shippingServices；失败返回 null', () => {
    const ss = parseShippingServicesFromScript(script);
    expect(ss).not.toBeNull();
    expect((ss as { fields: { deliveryLimitText: string } }).fields.deliveryLimitText).toBe('承诺48小时发货');
    expect(parseShippingServicesFromScript('window.context={}')).toBeNull();
    expect(parseShippingServicesFromScript('"shippingServices":{broken')).toBeNull();
  });

  it('consign 与一件代发分开；MOQ=1 不等于一件代发', () => {
    const consign = parseConsignFromScript(script);
    expect(consign).toBeTruthy();
    expect(parseOnePieceDropshipping(script, { pageOnePieceText: false, consignBlock: false }, consign)).toBe(true);
    expect(parseMoqOneFromScript(script)).toBe(true);
    expect(parseOnePieceDropshipping('window.context={}', {}, null)).toBeNull(); // 未知不当 true
  });
});

describe('normalizeOnePieceShippingPromise', () => {
  it('raw + null；promiseHours/promiseDays/agreeDeliveryHours 分开；保障服务过滤', () => {
    const p = normalizeOnePieceShippingPromise({
      shippingServices: parseShippingServicesFromScript(script),
      consignRaw: parseConsignFromScript(script),
      signals: { pageOnePieceText: true, consignBlock: true, consignPlatforms: ['淘宝(菜鸟)'] },
      scriptText: script,
      capturedAt: 123,
    });
    expect(p.isOnePieceDropshipping).toBe(true);
    expect(p.moqOne).toBe(true);
    expect(p.promiseRawText).toBe('承诺48小时发货');
    expect(p.promiseHours).toBe(48);
    expect(p.promiseUnit).toBe('hour');
    expect(p.limitTimeDay).toBe(2); // 不覆盖 promiseHours；不混单位
    expect(p.freightDeliveryLimit).toBe(2);
    expect(p.limitTimeDay).not.toBe(p.promiseHours);
    expect(p.hideDeliveryTime).toBe(false);
    expect(p.isShowLogistics).toBe(false);
    expect(p.location).toBe('浙江省金华市');
    expect(p.lateShipProtection?.length).toBe(1); // 7天无理由退货不算晚发保障
    const prot = p.lateShipProtection![0]!;
    expect(prot.serviceCode).toBe('ssbxsfh');
    expect(prot.agreeDeliveryHours).toBe(48);
    expect(prot.deliveryDays).toBe('2');
    expect(prot.selectedStartQuantity).toBe(1);
    expect(p.capturedAt).toBe(123);
    expect(isShippingPromiseKnown(p)).toBe(true);
    expect(shippingStatusOf(p)).toBe('known');
  });

  it('缺 shippingServices / hideDeliveryTime / 不可解析 → unknown，不当 0', () => {
    const empty = normalizeOnePieceShippingPromise({ shippingServices: null, capturedAt: 1 });
    expect(empty.promiseRawText).toBeUndefined();
    expect(empty.promiseHours).toBeNull();
    expect(empty.promiseDays).toBeNull();
    expect(empty.isOnePieceDropshipping).toBeNull();
    expect(isShippingPromiseKnown(empty)).toBe(false);
    expect(shippingStatusOf(empty)).toBe('unknown');

    const hidden = normalizeOnePieceShippingPromise({
      shippingServices: { fields: { deliveryLimitText: '承诺24小时发货', hideDeliveryTime: true } },
      capturedAt: 1,
    });
    expect(hidden.hideDeliveryTime).toBe(true);
    expect(isShippingPromiseKnown(hidden)).toBe(false); // hidden → 未知
    expect(shippingStatusOf(hidden)).toBe('hidden');

    const vague = normalizeOnePieceShippingPromise({
      shippingServices: { fields: { deliveryLimitText: '尽快发货' } },
      capturedAt: 1,
    });
    expect(vague.promiseRawText).toBe('尽快发货');
    expect(vague.promiseHours).toBeNull(); // 不把尽快发货当 0/24
    expect(vague.promiseDays).toBeNull();
  });
});

describe('compareOnePieceShippingPromise', () => {
  const ctx = { productId: 'p', offerId: '1', productTitle: 't' };
  it('known→known raw/normalized 变化；不跨单位；不做 WORSENED', () => {
    const a = normalizeOnePieceShippingPromise({ shippingServices: { fields: { deliveryLimitText: '承诺24小时发货', hideDeliveryTime: false } }, capturedAt: 1 });
    const b = normalizeOnePieceShippingPromise({ shippingServices: { fields: { deliveryLimitText: '承诺48小时发货', hideDeliveryTime: false } }, capturedAt: 2 });
    const changes = compareOnePieceShippingPromise(a, b, ctx);
    expect(changes.some((c) => c.type === 'SHIPPING_PROMISE_CHANGED')).toBe(true);
    expect(changes.some((c) => c.type === 'SHIPPING_PROMISE_HOURS_CHANGED')).toBe(true);
    expect(changes.some((c) => (c.type as string) === 'SHIPPING_PROMISE_WORSENED')).toBe(false);
    expect(changes.some((c) => (c.type as string) === 'SHIPPING_PROMISE_IMPROVED')).toBe(false);
  });

  it('known↔unknown 记录并通知类型，不当 worsened；hideDeliveryTime 变化', () => {
    const a = normalizeOnePieceShippingPromise({ shippingServices: { fields: { deliveryLimitText: '承诺24小时发货', hideDeliveryTime: false } }, capturedAt: 1 });
    const unknown = normalizeOnePieceShippingPromise({ shippingServices: { fields: {} }, capturedAt: 2 });
    const removed = compareOnePieceShippingPromise(a, unknown, ctx);
    expect(removed.some((c) => c.type === 'SHIPPING_PROMISE_REMOVED')).toBe(true);
    expect(removed.some((c) => (c.type as string) === 'SHIPPING_PROMISE_WORSENED')).toBe(false);

    const added = compareOnePieceShippingPromise(unknown, a, ctx);
    expect(added.some((c) => c.type === 'SHIPPING_PROMISE_ADDED')).toBe(true);

    const hidden = normalizeOnePieceShippingPromise({ shippingServices: { fields: { deliveryLimitText: '承诺24小时发货', hideDeliveryTime: true } }, capturedAt: 3 });
    const hid = compareOnePieceShippingPromise(a, hidden, ctx);
    expect(hid.some((c) => c.type === 'SHIPPING_TIME_HIDDEN_CHANGED')).toBe(true);
    expect(hid.some((c) => c.type === 'SHIPPING_PROMISE_REMOVED')).toBe(true); // hidden → unknown
  });

  it('一件代发变化独立；unknown 不当 worsened', () => {
    const a = normalizeOnePieceShippingPromise({ shippingServices: { fields: { deliveryLimitText: '承诺24小时发货' } }, signals: { pageOnePieceText: true }, capturedAt: 1 });
    const b = normalizeOnePieceShippingPromise({ shippingServices: { fields: { deliveryLimitText: '承诺24小时发货' } }, signals: { pageOnePieceText: false }, capturedAt: 2 });
    const changes = compareOnePieceShippingPromise(a, b, ctx);
    expect(changes.some((c) => c.type === 'ONE_PIECE_DROPSHIPPING_UNKNOWN_CHANGED')).toBe(true); // true→null；不臆断 false
  });

  it('expectSendHour 只存不参与 diff；无 promise 时不当 0', () => {
    const a = normalizeOnePieceShippingPromise({ shippingServices: { fields: { deliveryLimitText: '承诺24小时发货', deliveryLimitTimeModel: { expectSendHour: 11 } } }, capturedAt: 1 });
    // expectSendHour 不进入 OnePieceShippingPromise 告警字段；不产生 shipping change
    expect('expectSendHour' in a).toBe(false);
  });
});

describe('review fixes', () => {
  const ctx = { productId: 'p', offerId: '1', productTitle: 't' };

  it('M1: 显式非一件代发 → false；ONE_PIECE_DROPSHIPPING_CHANGED 可触发；无信号仍 null', () => {
    const a = normalizeOnePieceShippingPromise({ shippingServices: { fields: {} }, signals: { pageOnePieceText: true }, capturedAt: 1 });
    const b = normalizeOnePieceShippingPromise({ shippingServices: { fields: {} }, signals: { pageOnePieceNotSupported: true }, capturedAt: 2 });
    expect(a.isOnePieceDropshipping).toBe(true);
    expect(b.isOnePieceDropshipping).toBe(false);
    expect(compareOnePieceShippingPromise(a, b, ctx).some((c) => c.type === 'ONE_PIECE_DROPSHIPPING_CHANGED')).toBe(true);
    expect(normalizeOnePieceShippingPromise({ shippingServices: { fields: {} }, capturedAt: 1 }).isOnePieceDropshipping).toBeNull();
  });

  it('M2: startAmount 空/非数字 → moqOne=null，不当 false', () => {
    for (const startAmount of ['', 'abc', null]) {
      const p = normalizeOnePieceShippingPromise({ shippingServices: { fields: { startAmount } }, capturedAt: 1 });
      expect(p.moqOne).toBeNull();
    }
    expect(normalizeOnePieceShippingPromise({ shippingServices: { fields: {} }, capturedAt: 1 }).moqOne).toBeNull();
    expect(normalizeOnePieceShippingPromise({ shippingServices: { fields: { startAmount: '1' } }, capturedAt: 1 }).moqOne).toBe(true);
    expect(normalizeOnePieceShippingPromise({ shippingServices: { fields: { startAmount: '2' } }, capturedAt: 1 }).moqOne).toBe(false);
  });

  it('M3: 无承诺文案时从晚发保障兜底 48小时；送达文案不当发货承诺', () => {
    const p = normalizeOnePieceShippingPromise({
      shippingServices: { fields: { buyerProtectionModel: [{ serviceCode: 'ssbxsfh', serviceName: '晚发必赔', agreeDeliveryHours: 48, extendInfo: { delivery_days: '2' } }] } },
      capturedAt: 1,
    });
    // 用户确认：读不到 deliveryLimitText 时，用晚发保障的 agreeDeliveryHours 兜底，并标注来源
    expect(p.promiseRawText).toContain('48小时发货（晚发必赔）');
    expect(p.promiseSource).toBe('late_ship_protection');
    expect(p.promiseHours).toBe(48);
    expect(p.lateShipProtection?.[0]?.agreeDeliveryHours).toBe(48);
    expect(p.lateShipProtection?.[0]?.deliveryDays).toBe('2');
    expect(isShippingPromiseKnown(p)).toBe(true);

    const arrival = normalizeOnePieceShippingPromise({ shippingServices: { fields: { deliveryLimitText: '3小时送达' } }, capturedAt: 1 });
    expect(arrival.promiseHours).toBeNull(); // 送达≠发货承诺
  });

  it('真实日志场景：promiseRawText=null 但 limitTimeDay=2 + 晚发必赔 → 48小时发货', () => {
    const p = normalizeOnePieceShippingPromise({
      shippingServices: {
        fields: {
          deliveryLimitTimeModel: { limitTimeDay: 2 },
          freightInfo: { deliveryLimit: 2 },
          hideDeliveryTime: false,
          buyerProtectionModel: [{ serviceCode: 'ssbxsfh', serviceName: '晚发必赔', agreeDeliveryHours: 48 }],
        },
      },
      capturedAt: 1,
    });
    expect(p.promiseRawText).toBe('48小时发货（晚发必赔）');
    expect(p.promiseSource).toBe('late_ship_protection');
    expect(p.promiseHours).toBe(48);
    expect(p.promiseDays).toBeNull(); // 已归一为 48小时，不再并列显示 2天
    expect(shippingStatusOf(p)).toBe('known');
  });
});

describe('hideDeliveryTime + 晚发保障', () => {
  it('deliveryLimitText=常发韵达快递 + hideDeliveryTime=true → 从优选晚发必赔恢复 48小时发货', () => {
    const p = normalizeOnePieceShippingPromise({
      shippingServices: {
        fields: {
          deliveryLimitText: '常发韵达快递',
          deliveryLimitTimeModel: { limitTimeDesc: '常发韵达快递', limitTimeDay: 2, expectTimeDesc: '预计6小时发货，今天18:00前揽收', expectSendHour: 6 },
          freightInfo: { logisticsText: '常发韵达快递', deliveryLimit: 2 },
          hideDeliveryTime: true,
          isShowLogistics: true,
          buyerProtectionModel: [{ serviceCode: 'yxwfbp', serviceName: '严选晚发必赔', agreeDeliveryHours: 48, extendInfo: { delivery_days: '2' } }],
        },
      },
      capturedAt: 1,
    });
    expect(p.promiseRawText).toContain('48小时发货');
    expect(p.promiseSource).toBe('late_ship_protection');
    expect(p.promiseHours).toBe(48);
    expect(isShippingPromiseKnown(p)).toBe(true);
    expect(shippingStatusOf(p)).toBe('known');
  });

  it('明确承诺文案优先于保障；常发快递文案不当承诺', () => {
    const p = normalizeOnePieceShippingPromise({
      shippingServices: { fields: { deliveryLimitText: '承诺48小时发货·常发圆通快递', hideDeliveryTime: false } },
      capturedAt: 1,
    });
    expect(p.promiseRawText).toBe('承诺48小时发货·常发圆通快递');
    expect(p.promiseSource).toBe('delivery_limit');
    expect(p.promiseHours).toBe(48);
  });
});

describe('详情页 DOM 文案兜底', () => {
  it('DOM「承诺48小时发货」可用；DOM「预计4小时发货」不当承诺', () => {
    const byDom = normalizeOnePieceShippingPromise({ shippingServices: { fields: {} }, promiseTextDom: '承诺48小时发货·常发圆通快递', capturedAt: 1 });
    expect(byDom.promiseRawText).toBe('承诺48小时发货·常发圆通快递');
    expect(byDom.promiseHours).toBe(48);
    expect(byDom.promiseSource).toBe('delivery_limit');

    const estimate = normalizeOnePieceShippingPromise({ shippingServices: { fields: {} }, promiseTextDom: '预计4小时发货', capturedAt: 1 });
    // 注入脚本本应只传承诺文案；这里模拟误传，归一化仍不把纯预计当 hours
    expect(estimate.promiseHours).toBeNull();
  });
});

describe('预计送达不当承诺', () => {
  it('deliveryLimitText/limitTimeDesc/logisticsText 里的「12月5日(周六)送达」不当 promiseRawText', () => {
    for (const field of ['deliveryLimitText', 'limitTimeDesc', 'logisticsText']) {
      const fields: Record<string, unknown> = field === 'limitTimeDesc'
        ? { deliveryLimitTimeModel: { limitTimeDesc: '12月5日(周六)送达' } }
        : field === 'logisticsText'
          ? { freightInfo: { logisticsText: '12月5日(周六)送达' } }
          : { deliveryLimitText: '12月5日(周六)送达' };
      const p = normalizeOnePieceShippingPromise({ shippingServices: { fields }, capturedAt: 1 });
      expect(p.promiseRawText).not.toBe('12月5日(周六)送达');
      expect(p.promiseHours).toBeNull();
      expect(p.promiseDays).toBeNull();
    }
  });
});
