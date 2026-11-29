// 注入商品详情页：只取字段原文/结构化脚本文本，交给 SW 解析与判定。
// 自包含 classic script，禁止 import。风控只认【可见】拦截界面（baxia 脚本/隐藏容器不算）。

interface GiftDetailInjected {
  ok: boolean;
  offerId?: string;
  url?: string;
  title?: string;
  /** 含 shippingServices / skuModel / orderParamModel 的内联脚本文本，SW 侧解析 beginNum/startAmount/skuInfoMap/location */
  scriptText?: string;
  /** DOM 发货地（如「浙江金华」），仅作脚本字段缺失时的兜底，绝不拿列表地区充当 */
  shipLocationText?: string;
  /** 默认收货地址地区（仅省/市，不保存完整地址） */
  addressRegion?: string;
  /** 运费文案（如「运费¥1.8起」/「包邮」） */
  freightText?: string;
  /** 详情页「1件价格」（如 ¥16.80） */
  onePiecePriceText?: string;
  /** 48h揽收率文案（如 100.00%），只取 48h，不取 24h */
  pickup48hText?: string;
  /** 有 img[alt="小红书"]=supported；区块在但无该图标=not_supported；区块读不到=unknown */
  xhsWaybill?: 'supported' | 'not_supported' | 'unknown';
  risk?: 'login' | 'baxia' | 'empty';
  error?: string;
}

((): GiftDetailInjected => {
  try {
    const href = location.href;
    const title = document.title || '';
    const offerId = href.match(/offer\/(\d+)\.html/)?.[1];

    const isVisible = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    };
    const loginHint = /login/i.test(href) || (!!document.querySelector('input[name="fm-login-id"], form[action*="login"]') && /登录|login/i.test(title));
    const punishUrl = /punish/i.test(href) || /verify|captcha/i.test(new URL(href, window.location.href).pathname);
    const titleVerify = /验证码|安全验证|滑块验证/.test(title);
    const interceptVisible = Array.from(
      document.querySelectorAll('[class*="baxia"], [id*="baxia"], [class*="nc_wrapper"], [class*="captcha"], [class*="slide-view"], [class*="punish"]'),
    ).some(isVisible);
    if (loginHint) return { ok: false, risk: 'login', offerId, url: href, title };
    if (punishUrl || titleVerify || interceptVisible) return { ok: false, risk: 'baxia', offerId, url: href, title };
    if (!document.body || (document.body.textContent ?? '').trim().length < 20) {
      return { ok: false, risk: 'empty', offerId, url: href, title, error: '详情页正文过短（页面可能未加载完成或已被拦截）' };
    }

    const text = (el: Element | null | undefined): string | undefined => {
      const t = (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      return t || undefined;
    };

    // 优先取包含关键结构的内联脚本（隔离世界可读脚本文本，不依赖脚本被执行）
    const markers = ['"shippingServices"', '"skuModel"', '"orderParamModel"', '"orderParam"', '"beginNum"'];
    let best: { text: string; score: number } | undefined;
    for (const s of Array.from(document.scripts)) {
      const t = s.textContent ?? '';
      if (!t.trim()) continue;
      const score = markers.reduce((n, m) => n + (t.includes(m) ? 1 : 0), 0);
      if (score > 0 && (!best || score > best.score)) best = { text: t, score };
    }

    const shipLocationText = text(document.querySelector('#shippingServices .cart-content .location'));
    const addressRegion = text(document.querySelector('#shippingServices .cart-content a.recieve-address, a.recieve-address'));
    const freightTexts = Array.from(document.querySelectorAll('.service-item.split-border, #shippingServices .service-item'))
      .map((e) => text(e))
      .filter((t): t is string => Boolean(t));
    // 只取「运费¥X起 / 包邮」这类发货运费文案；「退货包运费」是售后保障，不能当商品运费
    const freightText = freightTexts.find((t) => /^\s*运费/.test(t))
      ?? freightTexts.find((t) => /^\s*包邮\s*$/.test(t));
    const onePiecePriceText = text(document.querySelector('div.od-consign-content .od-consign-info .item-price.currency'));

    // 小红书密文代发：逐商品从「密文代发」区块的图标读取，不按标题/商家名推断，也不看图搜筛选集合
    let xhsWaybill: 'supported' | 'not_supported' | 'unknown' = 'unknown';
    const consignBlock = document.querySelector('ul.consign-header-list');
    if (consignBlock) {
      const alts = Array.from(consignBlock.querySelectorAll('img[alt]')).map((img) => (img.getAttribute('alt') ?? '').trim());
      xhsWaybill = alts.includes('小红书') ? 'supported' : 'not_supported';
    }

    let pickup48hText: string | undefined;
    for (const td of Array.from(document.querySelectorAll('td.item-title'))) {
      const label = (td.textContent ?? '').replace(/\s+/g, '').trim();
      if (!/48\s*h揽收率/i.test(label)) continue; // 明确排除 24h 揽收率
      let next: Element | null = td.nextElementSibling;
      while (next && next.tagName !== 'TD') next = next.nextElementSibling;
      const cellValue = next && (next.classList.contains('item-value') ? next : next.querySelector('.item-value'));
      const v = text(cellValue ?? next);
      if (v) { pickup48hText = v.slice(0, 40); break; }
    }

    const anyField = Boolean(best || shipLocationText || freightText || onePiecePriceText || pickup48hText || xhsWaybill !== 'unknown');
    return {
      ok: anyField,
      offerId,
      url: href,
      title: title.replace(/\s*-\s*阿里巴巴\s*$/, '').trim() || undefined,
      scriptText: best?.text,
      shipLocationText,
      addressRegion,
      freightText,
      onePiecePriceText,
      pickup48hText,
      xhsWaybill,
      error: anyField ? undefined : '详情页未读到任何可用字段（页面结构可能已变更）',
    };
  } catch (err) {
    return { ok: false, error: `详情采集脚本异常：${err instanceof Error ? err.message : String(err)}` };
  }
})();
