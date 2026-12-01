// 1688 铺货资料下载：纯逻辑（高清 URL 归一化、详情图解析、去重、文件名、压缩判定）。
// 不依赖 chrome API / fetch，可单测。页面结构依据 docs/1688_PAGES.md §4、§8.3 实测：
//   - 主图：context.result.data.Root.fields.dataJson.images[].fullPathImageURI（原图；同对象的
//     size220x220ImageURI / size310x310ImageURI / searchImageURI / summImageURI 都是预览图，必须剔除）
//   - SKU 图：context.result.data.Root.fields.dataJson.skuModel.skuProps[].value[].imageUrl（原图）
//   - 详情图：context.result.data.description.fields.detailUrl → var offer_details={"content":"<img src=...>"}

/** 主图 / SKU 图体积上限：超过须压到 ≤ 该值（3 MiB）。详情图不压缩。 */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export type ImageCategory = 'main' | 'detail' | 'sku';

export const CATEGORY_LABEL: Record<ImageCategory, string> = {
  main: '主图',
  detail: '详情图',
  sku: 'SKU图',
};

/** 页面注入脚本返回的商品图片原始数据（只传小体积文本，不把整个 context 搬过消息通道） */
export interface DownloadImagesPayload {
  offerId?: string;
  /** 主图 URL（原图或预览图，统一由 toHighResUrl 高清化） */
  main?: string[];
  /** SKU 图 URL */
  sku?: string[];
  /** 详情描述接口的原始脚本文本（var offer_details={...}），SW 侧解析 */
  detailText?: string;
  detailError?: string;
  error?: string;
}

export interface DownloadItem {
  url: string;
  /** ZIP 内条目名，如 主图01.JPG / 详情图01.PNG / SKU图01.JPG（大写扩展名） */
  name: string;
  category: ImageCategory;
  /** 该类图片在商品中的顺序（从 1 开始） */
  index: number;
}

const ALLOWED_HOST_SUFFIX = 'alicdn.com';
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)(?:\?.*)?$/i;

/**
 * 归一化图片 URL 为高清原图：
 *  - 协议相对 //host/... 补 https；http 升 https
 *  - 页面常见相对路径 img/ibank/... 补 cbu01.alicdn.com
 *  - 去掉 alicdn 的尺寸/用途后缀（.220x220 / .310x310 / .search / .summ / _60x60q90 等）
 * 非法（非 alicdn 域名、非图片扩展名）返回 null。
 */
export const toHighResUrl = (raw: string): string | null => {
  const s = (raw ?? '').trim().replace(/&amp;/g, '&');
  if (!s) return null;
  let url: string;
  if (s.startsWith('//')) url = `https:${s}`;
  else if (/^https?:\/\//i.test(s)) url = s.replace(/^http:\/\//i, 'https://');
  else if (/^img\//i.test(s)) url = `https://cbu01.alicdn.com/${s}`;
  else return null;

  // 只剥已知的预览后缀（.220x220 / _60x60q90 / .search / .summ）；不用宽泛的 small/thumb 词，
  // 以免把合法原图名（如 product-small.jpg）改写到不存在的资源
  url = url.replace(/[._](?:search|summ|\d{1,4}x\d{1,4}(?:q\d{1,2})?)(?=\.(?:jpe?g|png|webp|gif)(?:$|\?))/i, '');

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== ALLOWED_HOST_SUFFIX && !host.endsWith(`.${ALLOWED_HOST_SUFFIX}`)) return null;
  if (!IMAGE_EXT_RE.test(parsed.pathname)) return null;
  return parsed.href;
};

/** 保序去重 */
export const dedupeUrls = (urls: string[]): string[] => [...new Set(urls)];

/** 取大写扩展名（ZIP 内命名用，如 .JPG / .PNG），缺省 .JPG */
export const extOf = (url: string): string => {
  const m = /(\.(?:jpe?g|png|webp|gif))(?:[?#].*)?$/i.exec(url);
  const ext = (m?.[1] ?? '.jpg').toUpperCase();
  return ext === '.JPEG' ? '.JPG' : ext;
};

/** 路径段清洗：offerId 只留数字，其余去掉路径分隔符与控制字符 */
export const safeSegment = (raw: string, fallback: string): string => {
  const s = (raw ?? '').replace(/[\\/\0-\x1f]/g, '').trim();
  return s || fallback;
};

/** 从详情接口脚本文本解析高清详情图 URL（可解析 var offer_details={...} 或直接 HTML） */
export const parseDetailImages = (text: string): string[] => {
  if (!text || typeof text !== 'string') return [];
  let html = text;
  const marker = 'offer_details';
  const eq = text.indexOf('=');
  if (text.includes(marker) && eq >= 0) {
    const start = text.indexOf('{', eq);
    if (start >= 0) {
      const raw = balancedJsonObject(text, start);
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { content?: unknown };
          if (typeof parsed.content === 'string') html = parsed.content;
        } catch {
          // 脚本不是合法 JSON（页面结构变化）→ 退回在原文里找 img，不伪造
        }
      }
    }
  }
  const out: string[] = [];
  const imgRe = /<img\b[^>]*>/gi;
  const attr = (tag: string, name: string): string | undefined => {
    const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag);
    return m?.[1];
  };
  for (const match of html.matchAll(imgRe)) {
    const tag = match[0] ?? '';
    // 详情图常见懒加载：先取真实地址属性，src 常是 1x1 占位图
    const raw = attr(tag, 'data-src') ?? attr(tag, 'data-lazy-src') ?? attr(tag, 'data-ks-lazyload') ?? attr(tag, 'src');
    if (!raw || /placeholder|loading|1x1|blank/i.test(raw)) continue;
    const url = toHighResUrl(raw);
    if (url) out.push(url);
  }
  return dedupeUrls(out);
};

/** 截取从 start 开始、括号平衡且忽略字符串内括号的最外层 JSON 对象 */
const balancedJsonObject = (text: string, start: number): string | null => {
  if (text[start] !== '{') return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
};

/** 由注入结果生成 ZIP 条目清单：类名+该类内顺序，如 主图01.JPG；同类 URL 保序去重 */
export const buildDownloadItems = (payload: DownloadImagesPayload): DownloadItem[] => {
  const groups: Array<[ImageCategory, string[]]> = [
    ['main', payload.main ?? []],
    ['detail', [...(payload.detailText ? parseDetailImages(payload.detailText) : [])]],
    ['sku', payload.sku ?? []],
  ];
  const items: DownloadItem[] = [];
  for (const [category, urls] of groups) {
    const normalized = dedupeUrls(urls.map(toHighResUrl).filter((u): u is string => u !== null));
    normalized.forEach((url, i) => {
      items.push({
        url,
        name: `${CATEGORY_LABEL[category]}${String(i + 1).padStart(2, '0')}${extOf(url)}`,
        category,
        index: i + 1,
      });
    });
  }
  return items;
};

/** ZIP 文件名：1688-<offerId>-铺货资料.zip */
export const zipNameOf = (payload: DownloadImagesPayload): string => {
  const offer = /^\d{6,15}$/.test((payload.offerId ?? '').trim()) ? payload.offerId!.trim() : 'unknown';
  return `1688-${safeSegment(offer, 'unknown')}-铺货资料.zip`;
};

/** 仅主图/SKU 图超过 3MiB 时需要压缩；详情图保持原图 */
export const needsCompression = (size: number, category: ImageCategory): boolean =>
  category !== 'detail' && size > MAX_IMAGE_BYTES;

export interface CompressionStep {
  /** 尺寸缩放比例（1 = 保持原始分辨率） */
  scale: number;
  /** JPEG 编码质量 */
  quality: number;
}

/** 压缩策略：先保分辨率降质量，质量到底仍超限再逐步降尺寸（尽量保高清） */
export const compressionSteps = (): CompressionStep[] => {
  const steps: CompressionStep[] = [];
  for (const quality of [0.92, 0.86, 0.8, 0.74, 0.68, 0.62, 0.55, 0.5]) steps.push({ scale: 1, quality });
  for (const scale of [0.85, 0.72, 0.6, 0.5, 0.42]) {
    for (const quality of [0.8, 0.7, 0.6, 0.5]) steps.push({ scale, quality });
  }
  return steps;
};

/** 统计被高清化规则丢弃的 URL 数（非 alicdn / 非图片），供上层告警，避免静默缺图 */
export const countDroppedUrls = (payload: DownloadImagesPayload): number =>
  [...(payload.main ?? []), ...(payload.sku ?? [])]
    .filter((u) => typeof u === 'string' && u.trim().length > 0 && toHighResUrl(u) === null).length;
