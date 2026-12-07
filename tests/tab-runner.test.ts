// 后台标签创建：浏览器启动期无窗口的竞态（MV3 SW 无 current window → "No current window"）。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runInBackgroundTab } from '@/background/tab-runner';
import { getDB } from '@/common/db';

const REQ = { url: 'https://detail.1688.com/offer/1.html', injectFile: 'pages/inject/sku-collector.js' };

/** 触发 waitForComplete 监听的 complete 事件（SW 侧 tabId 由 tabs.create 桩固定为 1） */
const fireComplete = () => {
  const calls = vi.mocked(chrome.tabs.onUpdated.addListener).mock.calls;
  const listener = calls.at(-1)?.[0] as ((id: number, info: chrome.tabs.OnUpdatedInfo) => void) | undefined;
  listener?.(1, { status: 'complete' });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(chrome.windows.getAll).mockResolvedValue([{ id: 7, type: 'normal' }] as never);
  vi.mocked(chrome.tabs.create).mockResolvedValue({ id: 1 } as never);
  vi.mocked(chrome.tabs.get).mockResolvedValue({ id: 1 } as never);
  vi.mocked(chrome.tabs.remove).mockResolvedValue(undefined);
});

describe('runInBackgroundTab 启动期窗口竞态', () => {
  it('已有窗口时显式带 windowId 创建（不依赖 SW 的 current window）', async () => {
    const p = runInBackgroundTab(REQ);
    await vi.waitFor(() => expect(chrome.tabs.onUpdated.addListener).toHaveBeenCalled());
    fireComplete();
    const r = await p;
    expect(r.ok).toBe(true);
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: REQ.url, active: false, windowId: 7 });
  });

  it('启动时无窗口：等待 onCreated 后再创建，不误报 create_failed', async () => {
    vi.mocked(chrome.windows.getAll)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValue([{ id: 9, type: 'normal' }] as never);
    const p = runInBackgroundTab(REQ);
    await vi.waitFor(() => expect(chrome.windows.onCreated.addListener).toHaveBeenCalled());
    const onCreated = vi.mocked(chrome.windows.onCreated.addListener).mock.calls.at(-1)?.[0] as () => void;
    onCreated();
    await vi.waitFor(() => expect(chrome.tabs.onUpdated.addListener).toHaveBeenCalled());
    fireComplete();
    const r = await p;
    expect(r.ok).toBe(true);
    expect(chrome.tabs.create).toHaveBeenCalledWith(expect.objectContaining({ windowId: 9 }));
    expect(chrome.windows.onCreated.removeListener).toHaveBeenCalled();
  });

  it('create 首次抛 "No current window" 时重试成功', async () => {
    vi.mocked(chrome.tabs.create)
      .mockRejectedValueOnce(new Error('No current window'))
      .mockResolvedValue({ id: 1 } as never);
    const p = runInBackgroundTab(REQ);
    await vi.waitFor(() => expect(chrome.tabs.onUpdated.addListener).toHaveBeenCalled());
    fireComplete();
    const r = await p;
    expect(r.ok).toBe(true);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2);
  });

  it('始终失败才返回 create_failed，并把原始错误写入日志', async () => {
    vi.mocked(chrome.tabs.create).mockRejectedValue(new Error('No current window'));
    const r = await runInBackgroundTab(REQ);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('create_failed');
    const logs = await (await getDB()).getAll('logs');
    const failed = logs.find((l) => l.message === '后台标签创建失败');
    expect(failed?.detail).toContain('No current window');
    expect(failed?.detail).toContain(REQ.url);
  });
});

describe('runInBackgroundTab 失败时回收标签', () => {
  it('加载超时：返回 load_timeout 并关闭标签（不再遗留后台标签）', async () => {
    const r = await runInBackgroundTab({ ...REQ, timeoutMs: 20 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('load_timeout');
    expect(chrome.tabs.remove).toHaveBeenCalledWith(1);
  });

  it('加载超时但文档已 interactive：继续注入采集，不判失败', async () => {
    vi.mocked(chrome.scripting.executeScript)
      .mockImplementationOnce(async () => [{ result: 'interactive' }] as never)
      .mockImplementationOnce(async () => [{ result: { ok: true } }] as never);
    const r = await runInBackgroundTab({ ...REQ, timeoutMs: 20 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toEqual({ ok: true });
  });

  it('注入失败：返回 inject_failed 并关闭标签', async () => {
    const p = runInBackgroundTab(REQ);
    await vi.waitFor(() => expect(chrome.tabs.onUpdated.addListener).toHaveBeenCalled());
    fireComplete();
    vi.mocked(chrome.scripting.executeScript).mockRejectedValueOnce(new Error('Cannot access contents of the page'));
    const r = await p;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('inject_failed');
    expect(chrome.tabs.remove).toHaveBeenCalledWith(1);
  });
});
