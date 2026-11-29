// 注入 1688 关键词搜索页：读取原生地区筛选控件的选项（大区级 + 省级）。
// 自包含 classic script，禁止 import；解析/缓存由 SW（router）负责。
// 真实页面事实见 docs/1688_PAGES.md §8.1：只有这一层，没有市级联动，不得自行硬编码省市数据。

interface CollectRegionsInjected {
  ok: boolean;
  macros?: string[];
  provinces?: string[];
  risk?: 'login' | 'baxia' | 'empty';
  url?: string;
  error?: string;
}

((): CollectRegionsInjected => {
  try {
    const href = location.href;
    const title = document.title || '';

    // 风控只认【可见】的拦截界面；1688 页面常驻 baxia 脚本/隐藏容器，不能据此判定。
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

    const clean = (el: Element): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const macros = Array.from(document.querySelectorAll('div[class*="areaAll"] > span')).map(clean).filter(Boolean);
    const provinces = Array.from(document.querySelectorAll('div[class*="provinceList"] > div')).map(clean).filter(Boolean);

    if (macros.length === 0 && provinces.length === 0) {
      const bodyLen = (document.body?.textContent ?? '').trim().length;
      if (bodyLen < 20) {
        return { ok: false, risk: 'empty', url: href, error: '地区控件尚未渲染（页面可能未加载完成）' };
      }
      return {
        ok: false,
        url: href,
        error: '未找到原生地区控件（div[class*="areaAll"] / div[class*="provinceList"]），页面结构可能已变更',
      };
    }
    return { ok: true, macros, provinces, url: href };
  } catch (err) {
    return { ok: false, error: `地区采集脚本异常：${err instanceof Error ? err.message : String(err)}` };
  }
})();
