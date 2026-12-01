// 商品通知规则：全局配置 + 每商品覆盖 → 有效规则（纯函数，SW / 管理页 / 测试共用）。
import type { AppSettings, ProductChangeType, SkuNotifySettings, SkuProduct } from '@/common/types';
import { DEFAULT_SKU_NOTIFY } from '@/common/types';

/** 商品级覆盖（进入自定义时由全局快照写入，之后每字段都是显式值） */
export type SkuNotifyOverride = Partial<SkuNotifySettings>;

/** 全局 + 商品覆盖 → 有效规则；旧设置缺 shipping key 时补默认 */
export const effectiveSkuNotify = (
  product: Pick<SkuProduct, 'skuNotify'>,
  settings: Pick<AppSettings, 'skuNotify'>,
): SkuNotifySettings => ({
  ...DEFAULT_SKU_NOTIFY,
  ...(settings.skuNotify ?? {}),
  ...(product.skuNotify ?? {}),
});

export const isSkuNotifyCustomized = (product: Pick<SkuProduct, 'skuNotify'>): boolean =>
  !!product.skuNotify && Object.keys(product.skuNotify).length > 0;

export const CHANGE_NOTIFY_KEY: Record<ProductChangeType, keyof SkuNotifySettings> = {
  SKU_ADDED: 'added',
  SKU_REMOVED: 'removed',
  SPEC_CHANGED: 'specChanged',
  STOCK_OUT: 'stockOut',
  STOCK_RESTORED: 'stockRestored',
  STOCK_LOW: 'lowStock',
  PRICE_CHANGED: 'priceChanged',
  // shipping
  ONE_PIECE_DROPSHIPPING_CHANGED: 'onePieceDropshippingChanged',
  ONE_PIECE_DROPSHIPPING_UNKNOWN_CHANGED: 'shippingUnknownChanged',
  SHIPPING_PROMISE_CHANGED: 'shippingPromiseChanged',
  SHIPPING_PROMISE_ADDED: 'shippingPromiseAdded',
  SHIPPING_PROMISE_REMOVED: 'shippingPromiseRemoved',
  SHIPPING_PROMISE_HOURS_CHANGED: 'shippingPromiseHoursChanged',
  SHIPPING_PROMISE_DAYS_CHANGED: 'shippingPromiseDaysChanged',
  SHIPPING_TIME_HIDDEN_CHANGED: 'shippingTimeHiddenChanged',
  LATE_SHIP_PROTECTION_CHANGED: 'lateShipProtectionChanged',
};

const SHIPPING_NOTIFY_KEYS = new Set<keyof SkuNotifySettings>([
  'shippingPromiseChanged',
  'shippingPromiseAdded',
  'shippingPromiseRemoved',
  'shippingPromiseHoursChanged',
  'shippingPromiseDaysChanged',
  'shippingTimeHiddenChanged',
  'shippingUnknownChanged',
  'lateShipProtectionChanged',
  'onePieceDropshippingChanged',
]);

/** 按规则过滤出需要通知的变化；不修改输入；shipping 受 master shippingTimeliness 控制 */
export const filterNotifiableChanges = <T extends { type: ProductChangeType }>(
  changes: T[],
  rules: SkuNotifySettings,
): T[] =>
  changes.filter((c) => {
    const key = CHANGE_NOTIFY_KEY[c.type];
    if (!key) return false;
    if (rules[key] !== true) return false;
    if (SHIPPING_NOTIFY_KEYS.has(key) && rules.shippingTimeliness !== true) return false;
    return true;
  });
