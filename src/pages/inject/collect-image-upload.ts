// 以图搜图上传脚本（自包含 classic script，禁止 import）。
// 两次注入同一文件：
//   1) ISOLATED world：读取 chrome.storage.local['collect.temp.upload']，把 data URL 写入 DOM 桥（扩展 API 只在隔离世界保证可用）；
//   2) MAIN world：从 chrome.storage.local（若该世界可见）或 DOM 桥取 data URL，构造 File/DataTransfer 赋给原生 input 并派发 change，
//      等 div.copy-image-container 出现「搜索图片」按钮后点击。
// 点击后页面导航，返回值可能丢失——SW 以「后台标签 URL 变成 pc-image-search」为成功信号，不依赖本脚本返回值。

interface ImageUploadInjected {
  ok: boolean;
  mode?: 'bridge' | 'upload';
  error?: string;
}

// 外层 IIFE 把所有局部声明关在函数作用域内（classic script 与主世界页面共享全局，避免名称冲突）。
// 赋值到 globalThis 是明确的副作用，防止 Vite/Rollup 把该 IIFE 当纯表达式摇树掉；
// 同时赋值表达式是脚本最后一个语句，automation 注入时可拿到 Promise 形式的返回结果。
(globalThis as unknown as { __collectImageUploadResult?: Promise<ImageUploadInjected> }).__collectImageUploadResult = (() => {
  const UPLOAD_KEY = 'collect.temp.upload';
  const BRIDGE_ID = '__collect_upload_payload';

  interface WaitOptions {
    timeoutMs: number;
    intervalMs?: number;
  }

  const waitFor = <T>(probe: () => T | undefined, opts: WaitOptions): Promise<T | undefined> =>
    new Promise((resolve) => {
      const started = Date.now();
      const tick = (): void => {
        const found = probe();
        if (found !== undefined) { resolve(found); return; }
        if (Date.now() - started >= opts.timeoutMs) { resolve(undefined); return; }
        setTimeout(tick, opts.intervalMs ?? 200);
      };
      tick();
    });

  const readStorage = async (): Promise<string | undefined> => {
    if (typeof chrome === 'undefined' || !chrome?.storage?.local?.get) return undefined;
    const raw = await new Promise<Record<string, unknown>>((resolve) => {
      try {
        chrome.storage.local.get(UPLOAD_KEY, (result) => resolve(result ?? {}));
      } catch {
        resolve({});
      }
    });
    const value = raw[UPLOAD_KEY] as { dataUrl?: string } | undefined;
    return typeof value?.dataUrl === 'string' && value.dataUrl.startsWith('data:image/') ? value.dataUrl : undefined;
  };

  const readBridge = (): string | undefined => {
    const el = document.getElementById(BRIDGE_ID);
    if (!el?.textContent) return undefined;
    try {
      const parsed = JSON.parse(el.textContent) as { dataUrl?: string };
      return typeof parsed.dataUrl === 'string' && parsed.dataUrl.startsWith('data:image/') ? parsed.dataUrl : undefined;
    } catch {
      return undefined;
    }
  };

  return (async (): Promise<ImageUploadInjected> => {
    try {
      // chrome.runtime.id 只在扩展的隔离世界存在；MAIN 世界的页面对象即便有 chrome 也没有 runtime.id
      const inExtensionWorld = typeof chrome !== 'undefined' && typeof chrome?.runtime?.id === 'string';
      const dataUrl = await readStorage() ?? readBridge();

      if (inExtensionWorld) {
        if (!dataUrl) return { ok: false, mode: 'bridge', error: '未找到临时参考图（collect.temp.upload）' };
        document.getElementById(BRIDGE_ID)?.remove();
        const bridge = document.createElement('script');
        bridge.type = 'application/json'; // 不作为代码执行
        bridge.id = BRIDGE_ID;
        bridge.textContent = JSON.stringify({ dataUrl });
        document.documentElement.appendChild(bridge);
        return { ok: true, mode: 'bridge' };
      }

      if (!dataUrl) return { ok: false, mode: 'upload', error: '未找到临时参考图（collect.temp.upload 或 DOM 桥）' };
      const input = await waitFor<HTMLInputElement>(
        () => document.querySelector<HTMLInputElement>('input.image-file-reader-wrapper') ?? undefined,
        { timeoutMs: 15_000 },
      );
      if (!input) return { ok: false, mode: 'upload', error: '未找到以图搜图上传控件 input.image-file-reader-wrapper' };

      const resp = await fetch(dataUrl);
      if (!resp.ok) return { ok: false, mode: 'upload', error: `参考图读取失败（HTTP ${resp.status}）` };
      const blob = await resp.blob();
      // 保留用户上传的真实格式：platform 的 accept 白名单按扩展名+MIME 校验，不能一律伪装成 png
      const mime = dataUrl.match(/^data:(image\/[a-z]+);base64,/i)?.[1]?.toLowerCase() ?? blob.type ?? 'image/png';
      const ext = mime === 'image/jpeg' ? 'jpg' : mime.replace('image/', '') || 'png';
      const file = new File([blob], `reference.${ext}`, { type: mime });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));

      const button = await waitFor<HTMLElement>(() => {
        const container = document.querySelector('div.copy-image-container');
        if (!container) return undefined;
        const all = Array.from(container.querySelectorAll('*')) as HTMLElement[];
        // 平台「搜索图片」实测是普通 div（无 role），按叶子文本精确命中，避免误点提示文案
        const hit = all.find((el) => el.children.length <= 2 && /^\s*搜索图片\s*$/.test(el.textContent ?? ''))
          ?? all.find((el) => /搜索图片/.test(el.textContent ?? ''));
        return hit ?? undefined;
      }, { timeoutMs: 20_000, intervalMs: 250 });
      if (!button) return { ok: false, mode: 'upload', error: '上传后未出现「搜索图片」按钮（上传可能失败或页面结构已变更）' };
      button.click();
      return { ok: true, mode: 'upload' };
    } catch (err) {
      return { ok: false, error: `图片上传脚本异常：${err instanceof Error ? err.message : String(err)}` };
    }
  })();
})();
