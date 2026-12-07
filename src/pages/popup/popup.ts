// Popup：识别当前 1688 商品详情页，展示基本信息，一键加入监控。
import { parseOfferUrl, addSkuProduct } from '@/modules/sku/products';
import { normalizeProductImageUrl } from '@/modules/sku/productImage';

const main = document.getElementById('main')!;
const openAdmin = document.getElementById('openAdmin')!;

openAdmin.addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('pages/manage/manage.html') });
  window.close();
});

// 注入 MAIN world 读取页面 window.context（隔离世界读不到页面 JS 变量）；
// 自包含，禁止 import。og:image 在详情页常缺失，主图以 context 为准。
const reader = (): { title: string; image?: string } => {
  const pick = (obj: unknown, path: string[]): unknown => {
    let cur: unknown = obj;
    for (const key of path) {
      if (!cur || typeof cur !== 'object') return undefined;
      cur = (cur as Record<string, unknown>)[key];
    }
    return cur;
  };
  const firstImage = (v: unknown): string | undefined => {
    if (!Array.isArray(v)) return undefined;
    for (const item of v) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const url = o.fullPathImageURI ?? o.imageURI;
      if (typeof url === 'string' && url.trim()) return url;
    }
    return undefined;
  };
  const ctx = (window as unknown as { context?: Record<string, unknown> }).context;
  const root = pick(ctx, ['result', 'data', 'Root', 'fields', 'dataJson']);
  const offerDetail = pick(ctx, ['result', 'global', 'globalData', 'model', 'offerDetail']);
  const image = firstImage(pick(root, ['images']))
    ?? firstImage(pick(offerDetail, ['mainImageList']))
    ?? firstImage(pick(offerDetail, ['imageList']))
    ?? document.querySelector('meta[property="og:image"]')?.getAttribute('content')
    ?? undefined;
  const title = (document.title || '').replace(/\s*-\s*阿里巴巴\s*$/, '').trim();
  return { title, image };
};

const render = (html: string) => { main.innerHTML = html; };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

// 按需注入：popup「📥 导入 1688」按钮点击时注入一次（不跟随页面加载自动注入，也不声明 content_scripts）；
// 脚本由 popup 注入后经 runtime message 触发预览确认卡；脚本自身有防重入 guard。
const injectImport = async (tabId: number): Promise<boolean> => {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['pages/inject/import-1688.js'] });
    return true;
  } catch {
    return false;
  }
};

interface DownloadPayload {
  ok: boolean;
  offerId?: string;
  main?: string[];
  sku?: string[];
  detailText?: string;
  detailError?: string;
  error?: string;
}

interface DownloadProgressView {
  status: 'running' | 'done' | 'failed';
  offerId: string;
  zipName: string;
  total: number;
  done: number;
  ok: number;
  failed: number;
  compressed: number;
  errors: string[];
}

/** 在商品页主世界注入自包含脚本，读取高清主图/SKU 图 URL 与详情脚本文本 */
const collectDownloadImages = async (tabId: number): Promise<DownloadPayload | null> => {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      files: ['pages/inject/download-images.js'],
    });
    const value = results[0]?.result as DownloadPayload | undefined;
    if (!value || value.ok !== true) throw new Error(value?.error ?? '注入脚本无返回');
    return value;
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : String(err));
  }
};

/** popup 存活期间轮询 SW 写入的进度；popup 关闭后 SW 继续下载，完成不再发桌面/Webhook 通知 */
const watchProgress = (status: HTMLElement, btn: HTMLButtonElement): void => {
  const timer = window.setInterval(() => {
    void (async () => {
      try {
        const stored = await chrome.storage.session.get('downloadImages.progress');
        const p = stored['downloadImages.progress'] as DownloadProgressView | undefined;
        if (!p) return;
        status.textContent = `打包中 ${p.done}/${p.total}（压缩 ${p.compressed}，失败 ${p.failed}）…`;
        if (p.status !== 'running') {
          window.clearInterval(timer);
          btn.disabled = false;
          status.textContent = p.status === 'done'
            ? `已保存压缩包 ${p.zipName}：收录 ${p.ok}/${p.total} 张，压缩 ${p.compressed} 张。详见下载目录。`
            : `打包结束：收录 ${p.ok}/${p.total}，失败 ${p.failed} 张${p.errors?.[0] ? `（${p.errors[0]}）` : ''}。`;
          if (p.status === 'done') status.className = 'status status--ok';
          else status.className = 'status status--err';
        }
      } catch {
        window.clearInterval(timer);
        btn.disabled = false;
      }
    })();
  }, 500);
};

const init = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url ?? '';
  const parsed = url ? parseOfferUrl(url) : null;
  if (!tab?.id || !parsed) {
    render(`<p class="hint">当前不是 1688 商品详情页。</p>
      <p class="hint">在商品详情页（detail.1688.com/offer/xxx.html）点击本扩展图标，即可一键添加商品监控。</p>`);
    return;
  }
  render(`<div class="card"><div class="hint">正在读取商品信息…</div></div>`);
  let info: { title: string; image?: string } = { title: parsed.offerId };
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: reader });
    const r = results[0]?.result;
    if (r) info = { title: r.title || parsed.offerId, image: r.image };
  } catch {
    /* 注入失败时仅用 offerId */
  }
  const thumb = normalizeProductImageUrl(info.image);
  render(`
    <div class="card">
      ${thumb ? `<img class="card__img" src="${esc(thumb)}" alt="" referrerpolicy="no-referrer" />` : ''}
      <div class="card__title">${esc(info.title)}</div>
      <div class="card__meta">商品 ID：${esc(parsed.offerId)}</div>
      <button id="addBtn" class="btn">添加商品监控</button>
      <button id="importBtn" class="btn btn--ghost">📥 导入 1688</button>
      <button id="downloadBtn" class="btn btn--ghost">下载铺货资料</button>
      <div id="status"></div>
    </div>`);
  // 用事件监听代替内联 onerror（MV3 扩展页 CSP 禁止内联事件处理器）
  document.querySelector<HTMLImageElement>('.card__img')?.addEventListener('error', (e) => {
    (e.currentTarget as HTMLImageElement).style.display = 'none';
  });
  const downloadBtn = document.getElementById('downloadBtn') as HTMLButtonElement;
  const addBtn = document.getElementById('addBtn') as HTMLButtonElement;
  const importBtn = document.getElementById('importBtn') as HTMLButtonElement;
  const status = document.getElementById('status')!;
  addBtn.addEventListener('click', () => {
    addBtn.disabled = true;
    void (async () => {
      try {
        const { product, created } = await addSkuProduct({ offerId: parsed.offerId, url: parsed.url, title: info.title, image: info.image });
        if (created) {
          await chrome.runtime.sendMessage({ type: 'sku.scanNow', productId: product.id });
        }
        status.textContent = created ? '已添加！首次扫描建立基准快照（不发通知），第二次扫描起比较 SKU + 发货时效变化。' : '该商品已在监控列表中，未重复添加。';
        status.className = 'status status--ok';
      } catch (err) {
        status.textContent = `添加失败：${err instanceof Error ? err.message : String(err)}`;
        status.className = 'status status--err';
        addBtn.disabled = false;
      }
    })();
  });

  importBtn.addEventListener('click', () => {
    importBtn.disabled = true;
    void (async () => {
      const injected = await injectImport(tab.id!);
      if (!injected) {
        importBtn.disabled = false;
        status.textContent = '无法注入导入脚本：请刷新页面后重试。';
        status.className = 'status status--err';
        return;
      }
      try {
        await chrome.tabs.sendMessage(tab.id!, { type: 'import1688.openFromPopup' });
        // 已打开导入确认卡，popup 关闭把注意力还给页面
        window.close();
      } catch {
        importBtn.disabled = false;
        status.textContent = '无法触发导入界面：扩展重载后旧页面中的脚本已失效，请刷新页面后重试。';
        status.className = 'status status--err';
      }
    })();
  });

  downloadBtn.addEventListener('click', () => {
    downloadBtn.disabled = true;
    void (async () => {
      status.textContent = '正在读取商品图片…';
      status.className = 'status';
      try {
        const payload = await collectDownloadImages(tab.id!);
        if (!payload) throw new Error('未取得商品图片数据');
        const resp = await chrome.runtime.sendMessage({ type: 'downloadImages.start', payload });
        if (!resp?.ok) throw new Error(resp?.error ?? '启动下载失败');
        const { total, zipName } = resp.data as { total?: number; zipName?: string };
        status.textContent = `正在打包 ${total ?? 0} 张图片为 ${zipName ?? '压缩包'}${payload.detailError ? '（详情图读取失败，主图/SKU 仍继续打包）' : ''}。`;
        status.className = 'status status--ok';
        watchProgress(status, downloadBtn);
      } catch (err) {
        downloadBtn.disabled = false;
        status.textContent = `下载失败：${err instanceof Error ? err.message : String(err)}`;
        status.className = 'status status--err';
      }
    })();
  });
};

void init();
