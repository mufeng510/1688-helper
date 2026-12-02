// 一件代发 / 承诺发货时间解析与 diff（纯函数，可单测）。
// 原则：raw + null；不猜测；一件代发与 MOQ=1 分开；promiseHours/promiseDays/agreeDeliveryHours 分开；known↔unknown 不当 worsened。
import { extractBalancedObject } from './skuModel';
import type {
  LateShipProtection,
  OnePieceShippingPromise,
  ProductChangeType,
  ShippingChangeType,
  ShippingStatus,
} from '@/common/types';

const KNOWN_LATE_SHIP_CODES = new Set(['ssbxsfh', 'swtfh', 'yxwfbp', 'ybp', 'essxsfh']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
};

const strOrUndef = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s ? s : undefined;
};

const boolOrNull = (v: unknown): boolean | null =>
  v === true || v === false ? v : null;

/** 从内联 script 文本提取 shippingServices 对象；失败返回 null */
export const parseShippingServicesFromScript = (scriptText: string): Record<string, unknown> | null => {
  const marker = '"shippingServices":';
  const markerIdx = scriptText.indexOf(marker);
  if (markerIdx < 0) return null;
  const objStart = scriptText.indexOf('{', markerIdx + marker.length);
  if (objStart < 0) return null;
  const raw = extractBalancedObject(scriptText, objStart);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/** 从内联 script 文本提取 consign 组件；失败返回 null */
export const parseConsignFromScript = (scriptText: string): unknown | null => {
  const marker = '"consign":';
  const markerIdx = scriptText.indexOf(marker);
  if (markerIdx < 0) return null;
  const objStart = scriptText.indexOf('{', markerIdx + marker.length);
  if (objStart < 0) return null;
  const raw = extractBalancedObject(scriptText, objStart);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
};

/** MOQ=1 判定；只表示可买一件，不等于一件代发 */
export const parseMoqOneFromScript = (scriptText: string): boolean | null => {
  // shippingServices.startAmount
  const ss = parseShippingServicesFromScript(scriptText);
  const fields = ss && isRecord(ss.fields) ? ss.fields : null;
  if (fields) {
    const startAmount = numOrNull(fields.startAmount);
    if (startAmount !== null) return startAmount === 1;
  }
  // orderParamModel.orderParam.beginNum=1；兼容 orderParam.beginNum
  for (const marker of ['"orderParamModel":', '"orderParam":']) {
    const idx = scriptText.indexOf(marker);
    if (idx < 0) continue;
    const start = scriptText.indexOf('{', idx + marker.length);
    if (start < 0) continue;
    const raw = extractBalancedObject(scriptText, start);
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      const orderParam = isRecord(parsed) && isRecord(parsed.orderParam) ? parsed.orderParam : parsed;
      const beginNum = isRecord(orderParam) ? numOrNull(orderParam.beginNum) : null;
      if (beginNum !== null) return beginNum === 1;
    } catch {
      // continue
    }
  }
  return null;
};

export interface OnePieceSignals {
  pageOnePieceText?: boolean;
  pageOnePieceNotSupported?: boolean;
  consignBlock?: boolean;
  offerTags1988226?: boolean | null;
  consignPlatforms?: string[];
}

/** 一件代发判定；未知 null；不用 MOQ=1 代替；supportOnePieceRetail 语义待验证不单独用 */
export const parseOnePieceDropshipping = (
  scriptText: string,
  signals: OnePieceSignals = {},
  consignRaw?: unknown,
): boolean | null => {
  if (signals.pageOnePieceNotSupported === true) return false; // 明确“非一件代发/不支持一件代发”；不从“无信号”推断 false
  const hasPage = signals.pageOnePieceText === true;
  const hasConsign = signals.consignBlock === true || isRecord(consignRaw);
  const hasTag = signals.offerTags1988226 === true;
  if (hasPage || hasConsign || hasTag) return true;
  // 没有任何一件代发信号时不臆断 false；除非页面明确不支持（当前不解析该标记）
  return null;
};

const parseLateShipProtection = (fields: Record<string, unknown>): LateShipProtection[] => {
  const lists: unknown[] = [];
  if (Array.isArray(fields.buyerProtectionModel)) lists.push(...fields.buyerProtectionModel);
  if (Array.isArray(fields.protectionInfos)) lists.push(...fields.protectionInfos);
  const out: LateShipProtection[] = [];
  for (const item of lists) {
    if (!isRecord(item)) continue;
    const serviceCode = strOrUndef(item.serviceCode) ?? strOrUndef(item.mainServiceCode);
    const serviceName = strOrUndef(item.serviceName) ?? strOrUndef(item.buyerDescription) ?? strOrUndef(item.packageBuyerDesc);
    const nameHay = `${serviceCode ?? ''} ${serviceName ?? ''}`;
    const isShippingService =
      KNOWN_LATE_SHIP_CODES.has(serviceCode ?? '') ||
      /晚发|发货|48小时|24小时|72小时|15天|晚揽/.test(nameHay);
    if (!isShippingService) continue;

    const extendInfo = isRecord(item.extendInfo) ? item.extendInfo : {};
    const pts = Array.isArray(item.ptsOfferStepModels) ? item.ptsOfferStepModels : [];
    const firstPts = pts.length > 0 && isRecord(pts[0]) ? pts[0] : null;
    const selectedTag = firstPts && isRecord(firstPts.selectedPtsOfferTagModel) ? firstPts.selectedPtsOfferTagModel : null;

    out.push({
      serviceCode,
      serviceName,
      agreeDeliveryHours: numOrNull(item.agreeDeliveryHours ?? selectedTag?.agreeDeliveryHours),
      deliveryDays: strOrUndef(extendInfo.delivery_days) ?? strOrUndef(selectedTag?.deliveryDays),
      selectedStartQuantity: numOrNull(firstPts?.selectedStartQuantity),
      selected: boolOrNull(firstPts?.selected) ?? boolOrNull(selectedTag?.selected) ?? boolOrNull(item.selected),
      raw: item,
    });
  }
  return out;
};

const isPromiseText = (text: string | undefined): text is string =>
  !!text && /(承诺|预计|小时|天|发货|送达|揽收|现货|预售|定制|延必赔)/.test(text);

const matchHours = (text: string): number | null => {
  // 只取发货承诺小时；不把“N小时送达/收货/到货”当发货时效
  if (/送达|收货|到货/.test(text)) return null;
  const m = text.match(/(\d+(?:\.\d+)?)\s*(?:小时|h|H)/);
  return m ? Number.parseFloat(m[1]!) : null;
};

const matchDays = (text: string): number | null => {
  // 只取“N天发货/N天发出/N天内发货/承诺N天”等发货天数；不把“预计X天送达”当发货承诺
  if (/送达|收货|到货/.test(text)) return null;
  const m = text.match(/(\d+(?:\.\d+)?)\s*天/);
  return m ? Number.parseFloat(m[1]!) : null;
};

const promiseTypeOf = (text: string): OnePieceShippingPromise['promiseType'] => {
  if (!text) return 'unknown';
  if (/预售|预订|定金/.test(text)) return 'presale';
  if (/定制|加工|找工厂/.test(text)) return 'custom';
  if (/现货|24小时|48小时|72小时|承诺/.test(text)) return 'stock';
  return 'unknown';
};

export interface NormalizeShippingInput {
  shippingServices?: Record<string, unknown> | null;
  deliveryEstimateRawText?: string;
  consignRaw?: unknown;
  signals?: OnePieceSignals;
  scriptText?: string;
  capturedAt?: number;
}

/** 归一化 shippingServices + consign；未知 null；不把预估送达/揽收率混入 promise */
export const normalizeOnePieceShippingPromise = (
  input: NormalizeShippingInput,
): OnePieceShippingPromise => {
  const ss = input.shippingServices ?? null;
  const fields = ss && isRecord(ss.fields) ? ss.fields : {};
  const dlt = isRecord(fields.deliveryLimitTimeModel) ? fields.deliveryLimitTimeModel : {};
  const freightInfo = isRecord(fields.freightInfo) ? fields.freightInfo : {};

  // deliveryLimitText 可能是快递文案（如「常发韵达快递」），不是发货承诺；只认承诺/预估文案
  const candidates = [
    strOrUndef(fields.deliveryLimitText),
    strOrUndef(dlt.limitTimeDesc),
    strOrUndef(freightInfo.logisticsText),
  ].filter(isPromiseText);
  let promiseRawText: string | undefined = candidates[0];
  let promiseSource: OnePieceShippingPromise['promiseSource'] = promiseRawText ? 'delivery_limit' : 'unknown';

  const hideDeliveryTime = boolOrNull(fields.hideDeliveryTime);
  const expectTimeDesc = strOrUndef(dlt.expectTimeDesc) ?? input.deliveryEstimateRawText;

  // agreeDeliveryHours 来自保障服务，分开保存；但 hideDeliveryTime=true 且无明确承诺文案时，
  // 用「晚发必赔/严选晚发必赔」的 agreeDeliveryHours 作为可见承诺来源，并明确标注 promiseSource。
  const protections = parseLateShipProtection(fields);
  const hasCourierOnlyText = !promiseRawText && (
    strOrUndef(fields.deliveryLimitText) ?? strOrUndef(dlt.limitTimeDesc) ?? strOrUndef(freightInfo.logisticsText)
  ) !== undefined;
  if (!promiseRawText && (hideDeliveryTime === true || hasCourierOnlyText)) {
    const fromProtection = protections.find((p) =>
      p.agreeDeliveryHours !== null && p.agreeDeliveryHours !== undefined &&
      /晚发|发货|延必赔/.test(`${p.serviceName ?? ''} ${p.serviceCode ?? ''}`),
    );
    if (fromProtection?.agreeDeliveryHours != null) {
      promiseRawText = `${fromProtection.agreeDeliveryHours}小时发货（${fromProtection.serviceName ?? fromProtection.serviceCode}）`;
      promiseSource = 'late_ship_protection';
    }
  }

  const rawHours = promiseRawText ? matchHours(promiseRawText) : null;
  const rawDays = promiseRawText ? matchDays(promiseRawText) : null;
  const promiseHours =
    rawHours ??
    (promiseSource === 'late_ship_protection'
      ? (protections.find((p) => /晚发|发货|延必赔/.test(`${p.serviceName ?? ''} ${p.serviceCode ?? ''}`))?.agreeDeliveryHours ?? null)
      : null);

  const limitTimeDay = numOrNull(dlt.limitTimeDay);
  const freightDeliveryLimit = numOrNull(freightInfo.deliveryLimit);
  // promiseDays：raw N天；或无 promiseHours 时的明确 deliveryLimitTimeModel.limitTimeDay；不把保障/freight 混入
  const promiseDays =
    rawDays ??
    (promiseHours === null && limitTimeDay !== null ? limitTimeDay : null);

  const promiseUnit: OnePieceShippingPromise['promiseUnit'] =
    promiseHours !== null && promiseDays !== null ? 'unknown' :
    promiseHours !== null ? 'hour' :
    promiseDays !== null ? 'day' :
    'unknown';

  const isOnePieceDropshipping = parseOnePieceDropshipping(
    input.scriptText ?? '',
    input.signals ?? {},
    input.consignRaw,
  );

  const consignPlatforms = input.signals?.consignPlatforms ?? [];
  const moqOne = parseMoqOneFromScript(input.scriptText ?? '') ??
    (fields.startAmount !== undefined && numOrNull(fields.startAmount) !== null ? numOrNull(fields.startAmount) === 1 : null);

  return {
    isOnePieceDropshipping,
    moqOne,
    consignPlatforms,

    promiseRawText,
    promiseSource,
    promiseHours,
    promiseDays,
    promiseUnit,
    promiseType: promiseTypeOf(promiseRawText ?? ''),
    hideDeliveryTime,
    isShowLogistics: boolOrNull(fields.isShowLogistics),
    limitTimeDesc: strOrUndef(dlt.limitTimeDesc),
    limitTimeDay,
    freightDeliveryLimit,

    lateShipProtection: protections,

    deliveryEstimateRawText: expectTimeDesc,
    location:
      strOrUndef(fields.location) ??
      strOrUndef(freightInfo.location) ??
      undefined,

    sources: [
      ...(promiseRawText ? [{ path: 'shippingServices.fields.deliveryLimitText', raw: promiseRawText, value: promiseRawText }] : []),
      ...(dlt.limitTimeDesc ? [{ path: 'shippingServices.fields.deliveryLimitTimeModel.limitTimeDesc', raw: String(dlt.limitTimeDesc), value: dlt.limitTimeDesc }] : []),
      ...(freightInfo.logisticsText ? [{ path: 'shippingServices.fields.freightInfo.logisticsText', raw: String(freightInfo.logisticsText), value: freightInfo.logisticsText }] : []),
      ...(expectTimeDesc ? [{ path: 'shippingServices.fields.deliveryLimitTimeModel.expectTimeDesc', raw: expectTimeDesc, value: expectTimeDesc }] : []),
      ...(limitTimeDay !== null ? [{ path: 'shippingServices.fields.deliveryLimitTimeModel.limitTimeDay', value: limitTimeDay }] : []),
      ...(freightDeliveryLimit !== null ? [{ path: 'shippingServices.fields.freightInfo.deliveryLimit', value: freightDeliveryLimit }] : []),
    ],
    sourcePath: 'shippingServices.fields',
    capturedAt: input.capturedAt ?? Date.now(),
  };
};

/** shipping known：有 raw promise 且未 hide；unknown 不当 0 */
export const isShippingPromiseKnown = (p?: OnePieceShippingPromise | null): boolean =>
  !!p && typeof p.promiseRawText === 'string' && p.promiseRawText.trim() !== '' &&
  (p.hideDeliveryTime !== true || p.promiseSource === 'late_ship_protection');

export const shippingStatusOf = (p?: OnePieceShippingPromise | null): ShippingStatus => {
  if (!p) return 'not_collected';
  if (p.hideDeliveryTime === true && p.promiseSource !== 'late_ship_protection') return 'hidden';
  if (isShippingPromiseKnown(p)) return 'known';
  return 'unknown';
};

const sameProtection = (a?: LateShipProtection[], b?: LateShipProtection[]): boolean =>
  JSON.stringify(normalizeProtectionForCompare(a ?? [])) === JSON.stringify(normalizeProtectionForCompare(b ?? []));

const normalizeProtectionForCompare = (list: LateShipProtection[]): unknown[] =>
  list
    .map((p) => ({
      serviceCode: p.serviceCode ?? null,
      serviceName: p.serviceName ?? null,
      agreeDeliveryHours: p.agreeDeliveryHours ?? null,
      deliveryDays: p.deliveryDays ?? null,
      selectedStartQuantity: p.selectedStartQuantity ?? null,
      selected: p.selected ?? null,
    }))
    .sort((a, b) => `${a.serviceCode}${a.serviceName}`.localeCompare(`${b.serviceCode}${b.serviceName}`));

const eqNum = (a: number | null | undefined, b: number | null | undefined): boolean =>
  (a ?? null) === (b ?? null);

export interface ShippingDiffContext {
  productId: string;
  offerId: string;
  productTitle: string;
}

export interface ShippingDiffChange {
  id: string;
  productId: string;
  offerId: string;
  productTitle: string;
  skuKey: string;
  skuName: string;
  type: ShippingChangeType | ProductChangeType;
  shippingBefore?: OnePieceShippingPromise;
  shippingAfter?: OnePieceShippingPromise;
  detectedAt: number;
}

const SHIP_KEY = 'shipping';
const SHIP_NAME = '承诺发货时间';

/** known→known + known↔unknown diff；不做 WORSENED；不跨单位比较；首次 baseline 由 monitor 控制 */
export const compareOnePieceShippingPromise = (
  prev: OnePieceShippingPromise | undefined | null,
  curr: OnePieceShippingPromise | undefined | null,
  ctx: ShippingDiffContext,
): ShippingDiffChange[] => {
  const changes: ShippingDiffChange[] = [];
  const now = Date.now();
  const mk = (type: ShippingChangeType, before?: OnePieceShippingPromise | null, after?: OnePieceShippingPromise | null, name = SHIP_NAME): ShippingDiffChange => ({
    id: `shipping-${type}-${now}-${Math.random().toString(36).slice(2, 8)}`,
    productId: ctx.productId,
    offerId: ctx.offerId,
    productTitle: ctx.productTitle,
    skuKey: SHIP_KEY,
    skuName: name,
    type,
    shippingBefore: before ?? undefined,
    shippingAfter: after ?? undefined,
    detectedAt: now,
  });

  // M7: prev==null/not_collected（旧快照/无 shipping）不当作观察到的 seller change；
  // 仅 unknown→known 产出 SHIPPING_PROMISE_ADDED；不额外发 hidden/protection/one-piece。
  if (prev == null) {
    return isShippingPromiseKnown(curr)
      ? [mk('SHIPPING_PROMISE_ADDED', undefined, curr ?? undefined)]
      : [];
  }

  // 一件代发状态变化（与 shipping promise 分开）
  const prevOne = prev?.isOnePieceDropshipping ?? null;
  const currOne = curr?.isOnePieceDropshipping ?? null;
  if (prevOne !== currOne) {
    changes.push(mk(
      prevOne === null || currOne === null ? 'ONE_PIECE_DROPSHIPPING_UNKNOWN_CHANGED' : 'ONE_PIECE_DROPSHIPPING_CHANGED',
      prev ?? undefined,
      curr ?? undefined,
      '一件代发',
    ));
  }

  const prevKnown = isShippingPromiseKnown(prev);
  const currKnown = isShippingPromiseKnown(curr);

  // known↔unknown：用户已确认记录并通知；不当 worsened
  if (!prevKnown && currKnown) changes.push(mk('SHIPPING_PROMISE_ADDED', prev ?? undefined, curr ?? undefined));
  if (prevKnown && !currKnown) changes.push(mk('SHIPPING_PROMISE_REMOVED', prev ?? undefined, curr ?? undefined));

  // known→known raw
  if (prevKnown && currKnown) {
    const pRaw = (prev?.promiseRawText ?? '').trim();
    const cRaw = (curr?.promiseRawText ?? '').trim();
    if (pRaw !== cRaw) changes.push(mk('SHIPPING_PROMISE_CHANGED', prev ?? undefined, curr ?? undefined));
    // normalized 同单位 known→known
    if (!eqNum(prev?.promiseHours ?? null, curr?.promiseHours ?? null) &&
        (prev?.promiseHours ?? null) !== null && (curr?.promiseHours ?? null) !== null) {
      changes.push(mk('SHIPPING_PROMISE_HOURS_CHANGED', prev ?? undefined, curr ?? undefined));
    }
    if (!eqNum(prev?.promiseDays ?? null, curr?.promiseDays ?? null) &&
        (prev?.promiseDays ?? null) !== null && (curr?.promiseDays ?? null) !== null) {
      changes.push(mk('SHIPPING_PROMISE_DAYS_CHANGED', prev ?? undefined, curr ?? undefined));
    }
  }

  // hideDeliveryTime 变化
  const prevHide = prev?.hideDeliveryTime ?? null;
  const currHide = curr?.hideDeliveryTime ?? null;
  if (prevHide !== currHide) changes.push(mk('SHIPPING_TIME_HIDDEN_CHANGED', prev ?? undefined, curr ?? undefined));

  // 发货保障变化
  if (!sameProtection(prev?.lateShipProtection, curr?.lateShipProtection)) {
    changes.push(mk('LATE_SHIP_PROTECTION_CHANGED', prev ?? undefined, curr ?? undefined, '晚发保障'));
  }

  return changes;
};
