// 注入 1688 关键词搜索页：提取当前结果卡原文，送给 SW 做去重/核验编排。
// 自包含 classic script，禁止 import。列表只做初筛：地区/档位数量均不当作最终核验依据。

interface GiftSearchOfferInjected {
  offerId: string;
  title: string;
  image?: string;
  priceText?: string;
  qtyText?: string;
  area?: string;
  url: string;
}

interface GiftSearchInjected {
  ok: boolean;
  offers?: GiftSearchOfferInjected[];
  risk?: 'login' | 'baxia' | 'empty';
  url?: string;
  error?: string;
}

((): GiftSearchInjected => {
  try {
    const href = location.href;
    const title = document.title || '';

    const isVisible = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    };
    const loginHint = /login/i.test(href) || (!!document.querySelector('input[name="fm-login-id"]') && /登录|login/i.test(title));
    const punishUrl = /punish/i.test(href) || /verify|captcha/i.test(new URL(href, window.location.href).pathname);
    const titleVerify = /验证码|安全验证|滑块验证/.test(title);
    const interceptVisible = Array.from(
      document.querySelectorAll('[class*="baxia"], [id*="baxia"], [class*="nc_wrapper"], [class*="captcha"], [class*="slide-view"], [class*="punish"]'),
    ).some(isVisible);
    if (loginHint) return { ok: false, risk: 'login', url: href };
    if (punishUrl || titleVerify || interceptVisible) return { ok: false, risk: 'baxia', url: href };

    const cells = Array.from(document.querySelectorAll('div[data-offer-grid-cell][data-offer-expose-id]'));
    const offers: GiftSearchOfferInjected[] = [];
    const seen = new Set<string>();
    for (const cell of cells) {
      const offerId = (cell.getAttribute('data-offer-expose-id') ?? '').trim();
      if (!/^\d+$/.test(offerId) || seen.has(offerId)) continue;
      seen.add(offerId);

      const a = cell.querySelector('a[class*="offerCard"]')
        ?? cell.querySelector('a[href*="detail.1688.com/offer"], a[href*="/offer/"]');
      const rawHref = a?.getAttribute('href') ?? '';
      let url = `https://detail.1688.com/offer/${offerId}.html`;
      if (rawHref) {
        try { url = new URL(rawHref, window.location.href).href; } catch { /* 保留默认详情地址 */ }
      }
      const img = a?.querySelector('img[class*="mainImg"]') ?? cell.querySelector('img[class*="mainImg"]');
      const image = img?.getAttribute('src') ?? img?.getAttribute('data-src') ?? img?.getAttribute('data-lazy-src') ?? undefined;

      // area@ 在卡片/链接的 data-aplus-report 里（列表初筛地区，绝不当详情核验结果）
      const report = `${cell.getAttribute('data-aplus-report') ?? ''} ${a?.getAttribute('data-aplus-report') ?? ''}`;
      const area = report.match(/area@([^;,]+)/)?.[1]?.trim();

      // hoverPriceItem 是「价格 + ≥N个」档位文案；档位数量不是 MOQ，原文保留给人工核对
      const tierTexts = Array.from(cell.querySelectorAll('div[class*="hoverPriceItem"]'))
        .map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      let priceText: string | undefined;
      let qtyText: string | undefined;
      for (const t of tierTexts) {
        if (!priceText && /[¥￥]?\d/.test(t)) priceText = t.slice(0, 40);
        if (!qtyText && /≥|起批|\d+\s*件|\d+\s*个/.test(t)) qtyText = t.slice(0, 40);
      }

      const cardTitle = (a?.textContent ?? '').replace(/\s+/g, ' ').trim() || a?.getAttribute('title') || '未知';
      offers.push({
        offerId,
        title: cardTitle.slice(0, 160),
        image,
        priceText,
        qtyText,
        area,
        url,
      });
    }

    if (offers.length === 0 && (document.body?.textContent ?? '').trim().length < 20) {
      return { ok: false, risk: 'empty', url: href, error: '搜索结果区尚未渲染（页面可能未加载完成）' };
    }
    return { ok: true, offers, url: href };
  } catch (err) {
    return { ok: false, error: `商品列表采集脚本异常：${err instanceof Error ? err.message : String(err)}` };
  }
})();
