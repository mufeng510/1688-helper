// 注入 1688 商品详情页（MAIN world）：读取 window.context 中的主图/SKU 图 URL，
// 并抓取详情描述接口脚本文本，交给 SW 解析详情图。自包含 classic script，禁止 import。
// 页面结构实测见 docs/1688_PAGES.md §4 / §8.3：
//   images[].fullPathImageURI = 原图；size220x220/size310x310/search/summ = 预览图（一律不用）。
// 赋值到全局是明确副作用，防止 Rollup 把只有返回值的 IIFE 摇树掉。

interface DownloadImagesInjected {
  ok: boolean;
  offerId?: string;
  main?: string[];
  sku?: string[];
  detailText?: string;
  detailError?: string;
  error?: string;
}

(globalThis as unknown as { __downloadImagesPayload?: Promise<DownloadImagesInjected> }).__downloadImagesPayload =
  ((): Promise<DownloadImagesInjected> => (async (): Promise<DownloadImagesInjected> => {
  try {
    const w = window as unknown as { context?: Record<string, unknown> };
    const ctx = w.context;
    if (!ctx || typeof ctx !== 'object') {
      return { ok: false, error: '未能读取商品数据（window.context 缺失），请等页面加载完成或过完验证后重试' };
    }
    // 只按已知路径取值，不臆造字段；缺失即空数组，由 SW 侧判断是否可下载
    const pick = (obj: unknown, path: string[]): unknown => {
      let cur: unknown = obj;
      for (const key of path) {
        if (!cur || typeof cur !== 'object') return undefined;
        cur = (cur as Record<string, unknown>)[key];
      }
      return cur;
    };
    const strArray = (v: unknown): string[] =>
      (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && x.trim().length > 0);

    const root = pick(ctx, ['result', 'data', 'Root', 'fields', 'dataJson']);
    const offerDetail = pick(ctx, ['result', 'global', 'globalData', 'model', 'offerDetail']);

    const main: string[] = [];
    const collectImageObject = (v: unknown): void => {
      if (!v || typeof v !== 'object') return;
      const o = v as Record<string, unknown>;
      // 高清原图优先；相对路径 imageURI 由 SW 的 toHighResUrl 补全域名
      const full = o.fullPathImageURI ?? o.imageURI;
      if (typeof full === 'string' && full.trim()) main.push(full);
    };
    (Array.isArray(pick(root, ['images'])) ? pick(root, ['images']) as unknown[] : []).forEach(collectImageObject);
    (Array.isArray(pick(offerDetail, ['mainImageList'])) ? pick(offerDetail, ['mainImageList']) as unknown[] : []).forEach(collectImageObject);
    (Array.isArray(pick(offerDetail, ['imageList'])) ? pick(offerDetail, ['imageList']) as unknown[] : []).forEach(collectImageObject);

    const sku: string[] = [];
    const collectSkuProps = (v: unknown): void => {
      if (!Array.isArray(v)) return;
      for (const prop of v) {
        if (!prop || typeof prop !== 'object') continue;
        const values = (prop as Record<string, unknown>).value;
        if (!Array.isArray(values)) continue;
        for (const item of values) {
          if (!item || typeof item !== 'object') continue;
          const url = (item as Record<string, unknown>).imageUrl;
          if (typeof url === 'string' && url.trim()) sku.push(url);
        }
      }
    };
    collectSkuProps(pick(root, ['skuModel', 'skuProps']));
    collectSkuProps(pick(offerDetail, ['skuProps']));

    // offerId：优先 URL，其次 context
    const fromUrl = /offer\/(\d{6,15})\.html/.exec(location.href)?.[1];
    const fromCtx = pick(root, ['offerId']);
    const offerId = fromUrl ?? (typeof fromCtx === 'string' || typeof fromCtx === 'number' ? String(fromCtx) : undefined);

    let detailText: string | undefined;
    let detailError: string | undefined;
    const detailUrl = pick(pick(ctx, ['result', 'data', 'description']), ['fields', 'detailUrl']);
    if (typeof detailUrl === 'string' && /^https:\/\//i.test(detailUrl)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const resp = await fetch(detailUrl, { credentials: 'omit', signal: controller.signal });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const text = await resp.text();
        // 详情脚本通常几 KB；设上限防止异常大响应占满消息通道
        detailText = text.slice(0, 2 * 1024 * 1024);
      } catch (err) {
        detailError = `详情图读取失败：${err instanceof Error ? err.message : String(err)}`;
      } finally {
        clearTimeout(timer);
      }
    } else {
      detailError = '未找到详情描述接口（页面结构可能已变更）';
    }

    if (main.length === 0 && sku.length === 0 && !detailText) {
      return { ok: false, offerId, main, sku, detailError, error: '未读到任何图片数据（页面结构可能已变更）' };
    }
    return { ok: true, offerId, main: strArray(main), sku: strArray(sku), detailText, detailError };
  } catch (err) {
    return { ok: false, error: `铺货资料读取失败：${err instanceof Error ? err.message : String(err)}` };
  }
})())();
