import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearOfflineParts,
  createOfflineTarget,
  formatBytes,
  loadOfflineBlobUrl,
  offlinePartKey,
} from './offline-library';

/** 极简 Cache Storage 替身 */
function stubCaches(): Map<string, ArrayBuffer> {
  const store = new Map<string, ArrayBuffer>();
  const cache = {
    match: async (req: Request) => {
      const hit = store.get(req.url);
      return hit ? new Response(hit.slice(0)) : undefined;
    },
    put: async (req: Request, res: Response) => {
      store.set(req.url, await res.arrayBuffer());
    },
    keys: async () => [...store.keys()].map((u) => new Request(u)),
    delete: async (req: Request) => store.delete(req.url),
  };
  vi.stubGlobal('caches', { open: async () => cache });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('offline-library', () => {
  it('写入分块后可拼回完整字节（小写合并、close 刷尾块）', async () => {
    const store = stubCaches();
    const target = createOfflineTarget('task-1', 'a.mp4');
    await target.write(new Uint8Array([1, 2, 3]));
    await target.write(new Uint8Array([4, 5]));
    expect(target.parts()).toBe(0); // 未满 4MB 不落盘
    await target.close();
    expect(target.parts()).toBe(1);
    expect(target.bytes()).toBe(5);
    expect(new Uint8Array(store.get(offlinePartKey('task-1', 0))!)).toEqual(
      new Uint8Array([1, 2, 3, 4, 5])
    );
  });

  it('超过 4MB 自动切块，loadOfflineBlobUrl 拼出整集 Blob', async () => {
    stubCaches();
    const target = createOfflineTarget('task-2', 'b.mp4');
    const big = new Uint8Array(4 * 1024 * 1024 + 10).fill(7);
    await target.write(big);
    await target.write(new Uint8Array([9]));
    await target.close();
    expect(target.parts()).toBe(2);
    expect(target.bytes()).toBe(big.byteLength + 1);

    let captured: Blob | undefined;
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = (blob: Blob) => {
      captured = blob;
      return 'blob:offline-test';
    };
    const url = await loadOfflineBlobUrl('task-2', target.parts());
    URL.createObjectURL = originalCreate;
    expect(url).toBe('blob:offline-test');
    expect(captured?.size).toBe(big.byteLength + 1);
    expect(captured?.type).toBe('video/mp4');
  });

  it('分块缺失时明确抛错，不拼残缺文件', async () => {
    stubCaches();
    await expect(loadOfflineBlobUrl('task-x', 2)).rejects.toThrow(/已失效/);
    await expect(loadOfflineBlobUrl('task-x', 0)).rejects.toThrow(/不存在/);
  });

  it('clearOfflineParts 只清 MP4 分块，不动 TS 断点分片', async () => {
    const store = stubCaches();
    store.set(offlinePartKey('task-3', 0), new ArrayBuffer(4));
    store.set('https://dl.libretv.local/task-3/1', new ArrayBuffer(4));
    await clearOfflineParts('task-3');
    expect(store.has(offlinePartKey('task-3', 0))).toBe(false);
    expect(store.has('https://dl.libretv.local/task-3/1')).toBe(true);
  });

  it('formatBytes', () => {
    expect(formatBytes(0)).toBe('0 MB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50.0 MB');
    expect(formatBytes(500 * 1024 * 1024)).toBe('500 MB');
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.00 GB');
  });
});
