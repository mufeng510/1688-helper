// SKU 监控核心编排（SW 侧）：打开后台标签 → 采集 → 校验 → 快照/比较 → 通知。
import {
  skuChangesList,
  skuChangesPutMany,
  notifiedChangeHas,
  notifiedChangeMark,
  skuProductsGet,
  skuProductsPut,
  skuSnapshotLatestValid,
  skuSnapshotPut,
} from '@/common/db';
import { newId } from '@/common/id';
import { logger } from '@/common/log';
import { sendNotification } from '@/common/notify';
import { runInBackgroundTab } from '@/background/tab-runner';
import type { InjectedSkuScanResult, ScanOutcome, SkuChange, SkuProduct, SkuSnapshot } from '@/common/types';
import { compareSnapshots, CHANGE_TYPE_LABEL } from './compare';
import { validateScan } from './completeness';
import { normalizeSkuModel, parseSkuModelFromScript, type NormalizedSku } from './skuModel';
import { getSettings } from '@/common/settings';
import { effectiveSkuNotify, filterNotifiableChanges } from './notifyRules';
import { summarizeChanges } from './summary';
import { compareOnePieceShippingPromise, normalizeOnePieceShippingPromise, parseConsignFromScript, parseShippingServicesFromScript, shippingStatusOf } from './shipping';
import { extractMainImageFromScript, pickProductImage } from './productImage';

const log = logger('sku.monitor');
export const MAX_CONSECUTIVE_FAILURES = 3;

const INJECT_FILE = 'pages/inject/sku-collector.js';
/** 1688 详情页重（广告/统计脚本多），后台标签实测 load 10–25s；45s 太紧，给足余量 */
export const SKU_SCAN_TIMEOUT_MS = 90_000;

const shippingKeyPart = (s: SkuChange['shippingBefore'] | SkuChange['shippingAfter']): string =>
  JSON.stringify(s ? {
    raw: s.promiseRawText ?? null,
    hours: s.promiseHours ?? null,
    days: s.promiseDays ?? null,
    hideDeliveryTime: s.hideDeliveryTime ?? null,
    isOnePieceDropshipping: s.isOnePieceDropshipping ?? null,
    moqOne: s.moqOne ?? null,
    lateShipProtection: s.lateShipProtection ?? null,
    hidden: s.hideDeliveryTime === true ? 'hidden' : s.promiseRawText ? 'known' : 'unknown',
  } : null);

const changeDedupeKey = (c: SkuChange): string =>
  [
    c.productId,
    c.skuKey,
    c.type,
    JSON.stringify(c.shippingBefore?.promiseRawText ?? c.before?.stock ?? c.before?.price ?? c.before?.name ?? ''),
    JSON.stringify(c.shippingAfter?.promiseRawText ?? c.after?.stock ?? c.after?.price ?? c.after?.name ?? ''),
    shippingKeyPart(c.shippingBefore),
    shippingKeyPart(c.shippingAfter),
  ].join('|');

const shippingChangesFor = (
  prevValid: SkuSnapshot | undefined,
  shipping: SkuSnapshot['shipping'],
  product: SkuProduct,
  productTitle: string,
): SkuChange[] => {
  if (!prevValid) return [];
  const prevShipping = prevValid.shipping;
  const onePieceOnly = product.monitoringScope?.onePieceDropshippingOnly === true;
  const shippingEnabled = product.monitoringScope?.shippingTimeliness !== false;
  const prevOne = prevShipping?.isOnePieceDropshipping ?? null;
  const currOne = shipping?.isOnePieceDropshipping ?? null;
  // onePieceOnly 不丢 one-piece 转换；不把 unknown 当 worsened
  if (!shippingEnabled || (onePieceOnly && prevOne !== true && currOne !== true)) return [];
  return compareOnePieceShippingPromise(prevShipping, shipping, {
    productId: product.id,
    offerId: product.offerId,
    productTitle,
  }).map((c) => ({ ...c, id: newId('chg'), type: c.type }));
};

const notifyProductChanges = async (
  changes: SkuChange[],
  product: SkuProduct,
  productTitle: string,
  notifyRules: ReturnType<typeof effectiveSkuNotify>,
  productId: string,
  now: number,
): Promise<void> => {
  const notifiable = filterNotifiableChanges(changes, notifyRules);
  const notifiedFresh: SkuChange[] = [];
  for (const c of notifiable) {
    const key = changeDedupeKey(c);
    if (await notifiedChangeHas(key)) continue;
    notifiedFresh.push(c);
  }
  if (notifiedFresh.length > 0) {
    const body = [`商品：${productTitle}`, '', summarizeChanges(notifiedFresh)].join('\n');
    await sendNotification({
      type: 'sku.changed',
      title: '1688 商品变化',
      body,
      dedupeKey: `sku-changes:${productId}:${now}`,
    });
    // mark after attempting notification; sendNotification swallows channel errors, but not before notify intent
    for (const c of notifiedFresh) await notifiedChangeMark(changeDedupeKey(c));
  }
};

export const scanSkuProduct = async (productId: string): Promise<ScanOutcome> => {
  const product = await skuProductsGet(productId);
  if (!product) return { productId, valid: false, changes: [], error: '商品不存在' };
  if (product.status === 'paused') {
    return { productId, valid: false, changes: [], error: `商品已暂停监控（${product.pauseReason ?? '用户暂停'}）` };
  }

  const tabResult = await runInBackgroundTab<InjectedSkuScanResult>({ url: product.url, injectFile: INJECT_FILE, timeoutMs: SKU_SCAN_TIMEOUT_MS });
  const now = Date.now();

  const fail = async (reason: string, risk?: ScanOutcome['risk']): Promise<ScanOutcome> => {
    // 重新读取，避免覆盖用户在扫描期间的手动暂停
    const current = (await skuProductsGet(product.id)) ?? product;
    const consecutiveFailures = current.consecutiveFailures + 1;
    const alreadyPaused = current.status === 'paused';
    const autoPause = !alreadyPaused && consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
    const next: SkuProduct = {
      ...current,
      consecutiveFailures,
      lastError: reason,
      lastScanAt: now,
      status: alreadyPaused || autoPause ? 'paused' : 'active',
      autoPaused: alreadyPaused ? current.autoPaused : autoPause ? true : current.autoPaused,
      pauseReason: alreadyPaused
        ? current.pauseReason
        : autoPause
          ? `连续扫描失败 ${consecutiveFailures} 次，已自动暂停`
          : current.pauseReason,
      updatedAt: now,
    };
    await skuProductsPut(next);
    await skuSnapshotPut({
      id: newId('snap'),
      productId: product.id,
      offerId: product.offerId,
      scannedAt: now,
      valid: false,
      skus: [],
      error: reason,
    });
    await log.warn('商品扫描失败', { productId, title: product.title, reason, consecutiveFailures, autoPause });
    if (autoPause) {
      await sendNotification({
        type: 'exception.sku.auto_paused',
        title: '1688 SKU 监控已自动暂停',
        body: `商品「${product.title}」连续扫描失败 ${consecutiveFailures} 次，已自动暂停监控。\n原因：${reason}`,
        dedupeKey: `auto-pause:${product.id}`,
        forceDesktop: true,
      });
    }
    if (risk === 'login') {
      await sendNotification({
        type: 'exception.login',
        title: '1688 登录状态失效',
        body: '采集时发现 1688 登录已失效，请重新登录后恢复任务。',
        dedupeKey: 'login-expired',
        forceDesktop: true,
      });
    }
    return { productId, valid: false, changes: [], error: reason, risk, autoPaused: autoPause };
  };

  if (!tabResult.ok) {
    const err = tabResult.error;
    const reason =
      err.kind === 'load_timeout' ? '后台标签加载超时' :
      err.kind === 'frozen' ? '后台标签被 Chrome 冻结或丢弃' :
      err.kind === 'create_failed' ? '后台标签创建失败' :
      `采集失败：${err.message}`;
    return fail(reason);
  }

  const injected = tabResult.value;
  if (!injected || !injected.ok) {
    if (injected?.risk === 'login') return fail('登录状态失效', 'login');
    if (injected?.risk === 'baxia' || injected?.risk === 'punish') return fail('页面疑似风控/验证码拦截', injected.risk);
    return fail(injected?.error ?? '采集脚本未返回有效数据');
  }

  const parsed = injected.scriptText ? parseSkuModelFromScript(injected.scriptText) : null;
  const skus: NormalizedSku[] = parsed ? normalizeSkuModel(parsed) : [];

  // 商品级发货时效：与 SKU 完整性独立；缺失=unknown，不 invalidate SKU，不覆盖 known shipping baseline
  const shippingServices = injected.scriptText ? parseShippingServicesFromScript(injected.scriptText) : null;
  const consignRaw = injected.scriptText ? parseConsignFromScript(injected.scriptText) : null;
  const shipping = normalizeOnePieceShippingPromise({
    shippingServices,
    promiseTextDom: injected.promiseTextDom,
    consignRaw,
    signals: injected.onePieceDropshippingSignals ?? {},
    scriptText: injected.scriptText ?? '',
    capturedAt: now,
  });
  const shippingStatus = shippingStatusOf(shipping);
  await log.info('商品 shipping 解析', {
    productId: product.id,
    offerId: product.offerId,
    promiseRawText: shipping.promiseRawText ?? null,
    promiseHours: shipping.promiseHours ?? null,
    promiseDays: shipping.promiseDays ?? null,
    promiseSource: shipping.promiseSource ?? 'unknown',
    shippingStatus,
  });

  const prevValid = await skuSnapshotLatestValid(product.id);
  const completeness = validateScan(skus, {
    injected,
    prevValidSkuCount: prevValid?.skus.length,
  });

  // SKU 独立：SKU invalid 时 shipping 仍可比较/通知；monitoringScope.sku=false 关闭 SKU diff
  const skuEnabled = product.monitoringScope?.sku !== false;

  if (!completeness.valid && skuEnabled) {
    const reason = completeness.reason ?? '扫描数据不完整';
    // shipping 独立于 SKU 完整性；不覆盖 known shipping baseline（fail 写 invalid snapshot 不含 shipping）
    const shippingChanges = product.baselineEstablished ? shippingChangesFor(prevValid, shipping, product, product.title) : [];
    if (shippingChanges.length > 0) {
      await skuChangesPutMany(shippingChanges);
      const settings = await getSettings();
      const notifyRules = effectiveSkuNotify(product, settings);
      await notifyProductChanges(shippingChanges, product, product.title, notifyRules, product.id, now);
    }
    const outcome = await fail(reason);
    return { ...outcome, changes: shippingChanges };
  }

  const snapshot: SkuSnapshot = {
    id: newId('snap'),
    productId: product.id,
    offerId: product.offerId,
    scannedAt: now,
    valid: !skuEnabled || completeness.valid,
    skus: skus.map((s) => ({
      skuId: s.skuId,
      specId: s.specId,
      specAttrs: s.specAttrs,
      propNames: s.propNames ?? [],
      name: s.name,
      price: s.price,
      stock: s.stock,
      inStock: s.inStock,
    })),
    shipping,
    shippingStatus,
  };
  await skuSnapshotPut(snapshot);

  const fresh = (await skuProductsGet(product.id)) ?? product;
  const baseProduct: SkuProduct = {
    ...fresh,
    consecutiveFailures: 0,
    lastError: undefined,
    lastScanAt: now,
    lastSuccessAt: now,
    title: injected.title || fresh.title,
    // 每次有效扫描回填/修正缩略图：og:image → 内联 JSON 主图 → DOM；无合法图则保留旧值
    image: pickProductImage([injected.image, extractMainImageFromScript(injected.imageScriptText ?? injected.scriptText)]) ?? fresh.image,
    updatedAt: now,
  };

  // 第一次有效扫描：仅建立基准，不通知
  if (!product.baselineEstablished) {
    await skuProductsPut({ ...baseProduct, baselineEstablished: true });
    await log.info('商品基准快照已建立', { productId: product.id, title: product.title, skuCount: skus.length });
    return { productId, valid: true, snapshot, changes: [], baselineJustEstablished: true };
  }

  // 有效通知规则 = 全局设置（migrate 补齐默认）⊕ 商品覆盖（effectiveSkuNotify）
  const settings = await getSettings();
  const notifyRules = effectiveSkuNotify(product, settings);

  const changes: SkuChange[] = [];
  if (prevValid) {
   if (skuEnabled) {
    const prevSkus: NormalizedSku[] = prevValid.skus.map((s) => ({
      skuId: s.skuId,
      specId: s.specId,
      specAttrs: s.specAttrs,
      propNames: s.propNames ?? [],
      name: s.name,
      price: s.price,
      stock: s.stock,
      inStock: s.inStock,
    }));
    const compared = compareSnapshots(prevSkus, skus, {
      productId: product.id,
      offerId: product.offerId,
      productTitle: baseProduct.title,
      lowStockThreshold: notifyRules.lowStockThreshold,
    });
    changes.push(...compared.changes);
    await log.info('商品扫描完成', { productId: product.id, skus: skus.length, matchedBy: compared.matchedBy, changes: changes.length });
   }
    // shipping diff：独立于 SKU；known→known + known↔unknown；不做 WORSENED
    changes.push(...shippingChangesFor(prevValid, shipping, product, baseProduct.title));
    await skuChangesPutMany(changes);
  }

  await skuProductsPut(baseProduct);

  // 通知：按有效规则过滤（静音类型照常记录历史，不发桌面/Webhook），逐条去重后按商品汇总一条
  await notifyProductChanges(changes, product, baseProduct.title, notifyRules, product.id, now);

  return { productId, valid: true, snapshot, changes };
};

export const listRecentChangesForProduct = (productId: string, limit = 50) => skuChangesList(productId, limit);
export { CHANGE_TYPE_LABEL };
