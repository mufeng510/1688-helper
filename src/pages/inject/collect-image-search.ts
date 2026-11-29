// 注入 air.1688.com 以图搜图页：提取结果卡原文（相似度/排名/价格/运费等按原字段保留，SW 侧再解析）。
// 自包含 classic script，禁止 import。
// 翻页策略：每次注入都 window.scrollTo(底) 并等待列表加载，再提取；SW 连续两次卡片数不变即视为耗尽。
// 一件代发必须走原生控件：URL 缺 offerTags=1988226 时先点击「一件代发」并返回 pendingFilter，SW 等导航后重新注入。

interface ImageSearchOfferInjected {
  /** data-aplus-report 的 object_id@<offerId>（优先，可能与 renderKey 尾缀一致） */
  objectId?: string;
  renderKey?: string;
  dataIndex?: string;
  aplusReport?: string;
  image?: string;
  title?: string;
  priceText?: string;
  shippingFeeText?: string;
  qtyText?: string;
  url?: string;
}

interface ImageSearchInjected {
  ok: boolean;
  count?: number;
  onePieceDispatch?: boolean;
  url?: string;
  offers?: ImageSearchOfferInjected[];
  /** 已点击原生「一件代发」筛选、等待导航；本次不产出结果 */
  pendingFilter?: boolean;
  risk?: 'login' | 'baxia' | 'empty';
  error?: string;
}

// 赋值到全局是明确的副作用，防止 Vite/Rollup 把「只返回 Promise、没有外部可见效果」的 IIFE 当纯表达式摇树掉；
// 所有局部声明都在 async 函数内，不与主世界页面共享全局
(globalThis as unknown as { __collectImageSearchResult?: Promise<ImageSearchInjected> }).__collectImageSearchResult =
  ((): Promise<ImageSearchInjected> => (async (): Promise<ImageSearchInjected> => {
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

    const onePieceDispatch = /[?&]offerTags=1988226(?:&|$)/.test(href);
    if (!onePieceDispatch) {
      const options = Array.from(document.querySelectorAll('div[class*="bottomFilterOption"]')) as HTMLElement[];
      const target = options.find((e) => /^\s*一件代发\s*$/.test(e.textContent ?? ''))
        ?? options.find((e) => (e.textContent ?? '').includes('一件代发'));
      if (!target) {
        return { ok: false, url: href, onePieceDispatch: false, error: '未找到原生「一件代发」筛选控件，URL 缺少 offerTags=1988226' };
      }
      target.click();
      return { ok: true, url: href, onePieceDispatch: false, pendingFilter: true, count: 0, offers: [] };
    }

    // 无限滚动：滚到底 → 等列表请求/渲染 → 再滚一次，尽量把下一页 60 条带出来
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, 1200));
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, 800));

    const clean = (el: Element | null | undefined): string | undefined => {
      const t = (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      return t || undefined;
    };
    const cards = Array.from(document.querySelectorAll('div[data-tracker="offer"][class*="searchOfferWrapper"]'));
    const offers: ImageSearchOfferInjected[] = [];
    for (const card of cards) {
      const aplusReport = card.getAttribute('data-aplus-report') ?? '';
      const objectId = aplusReport.match(/object_id@(\d+)/)?.[1];
      const renderKey = card.getAttribute('data-renderkey') ?? '';
      const img = card.querySelector('img');
      const cardText = (card.textContent ?? '').replace(/\s+/g, ' ').trim();
      const hrefAttr = card.querySelector('a[href*="detail.1688.com/offer"], a[href*="/offer/"]')?.getAttribute('href') ?? '';
      let url: string | undefined;
      if (hrefAttr) {
        try { url = new URL(hrefAttr, window.location.href).href; } catch { /* 忽略异常链接 */ }
      }
      offers.push({
        objectId,
        renderKey,
        dataIndex: card.getAttribute('data-index') ?? '',
        aplusReport,
        image: img?.getAttribute('src') ?? img?.getAttribute('data-src') ?? img?.getAttribute('data-lazy-src') ?? undefined,
        title: clean(card.querySelector('[class*="title"], h3, h4'))?.slice(0, 160) ?? clean(card)?.slice(0, 160),
        priceText: aplusReport.match(/price@([\d.]+)/)?.[1] ?? clean(card.querySelector('[class*="price"]'))?.slice(0, 40),
        shippingFeeText: cardText.match(/包邮|运费\s*[¥￥]?\s*\d+(?:\.\d+)?/)?.[0],
        qtyText: cardText.match(/\d+\s*\+?\s*件|1件起批/)?.[0],
        url,
      });
    }

    if (cards.length === 0 && (document.body?.textContent ?? '').trim().length < 20) {
      return { ok: false, risk: 'empty', url: location.href, onePieceDispatch, error: '图搜结果区尚未渲染（页面可能未加载完成）' };
    }
    return { ok: true, count: cards.length, onePieceDispatch, url: location.href, offers };
  } catch (err) {
    return { ok: false, error: `图搜采集脚本异常：${err instanceof Error ? err.message : String(err)}` };
  }
})())();
