// 商品监控缩略图：从商品页内联 JSON 提取主图 URL，并统一规范化为可显示的 https 原图。
// 纯函数，不依赖 chrome API / DOM，可单测。
// 页面依据：docs/1688_PAGES.md §4、§8.3；主图在
//   context.result.data.Root.fields.dataJson.images[].fullPathImageURI
// 内联脚本里是 JSON 文本，字符串中的 / 常被转义为 \/，需按 JSON 解码后再取。
import { toHighResUrl } from '@/modules/downloadImages/pure';

/** 把页面给出的候选 URL 规范化；不是 alicdn 图片则返回 undefined（不显示碎图）。 */
export const normalizeProductImageUrl = (raw: string | undefined | null): string | undefined => {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  return toHighResUrl(raw) ?? undefined;
};

/** JSON 字符串解码；失败返回 undefined（不臆造 URL）。 */
const decodeJsonString = (raw: string): string | undefined => {
  try {
    const value = JSON.parse(`"${raw}"`) as unknown;
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
};

/** 从内联 JSON 脚本文本中提取第一张合法主图 URL（fullPathImageURI 优先，imageURI 兜底）。 */
export const extractMainImageFromScript = (scriptText: string | undefined | null): string | undefined => {
  if (!scriptText || typeof scriptText !== 'string') return undefined;
  for (const key of ['fullPathImageURI', 'imageURI']) {
    const re = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, 'g');
    for (const match of scriptText.matchAll(re)) {
      const raw = match[1];
      if (!raw) continue;
      const normalized = normalizeProductImageUrl(decodeJsonString(raw));
      if (normalized) return normalized;
    }
  }
  return undefined;
};

/** 按优先级取第一个合法 URL：og:image → 内联 JSON 主图 → DOM 图片。 */
export const pickProductImage = (candidates: Array<string | undefined | null>): string | undefined => {
  for (const raw of candidates) {
    const normalized = normalizeProductImageUrl(raw);
    if (normalized) return normalized;
  }
  return undefined;
};
