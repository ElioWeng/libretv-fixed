import type { SaveTarget } from './download-saver';

/**
 * 站内离线库：整集转封装后的 MP4 分块存入 Cache Storage（与下载断点同一桶
 * `libretv-dl-v1`，key 前缀 `<taskId>/mp4/` 与 TS 分片 `<taskId>/<序号>` 区分），
 * 播放时把分块 Blob 拼成一个 objectURL 交给原生 <video>——断网也能播，
 * 不依赖 hls.js/MSE，iPhone Safari 原生解码。
 *
 * 为什么分块存而不是一整块：Cache Storage 单条 Response 存整集（可达 GB 级）
 * 在 Safari 上容易撞单条上限/内存峰值；4MB 一块边转封装边落盘，
 * 播放拼 Blob 时各块多为磁盘背书引用，不必整集进 JS 堆。
 */

const DL_CACHE_NAME = 'libretv-dl-v1';
const DL_CHUNK_ORIGIN = 'https://dl.libretv.local';
/** MP4 分块大小：太小则条目数爆炸，太大则内存峰值高，4MB 折中 */
const PART_BYTES = 4 * 1024 * 1024;

export function offlinePartKey(taskId: string, index: number): string {
  return `${DL_CHUNK_ORIGIN}/${encodeURIComponent(taskId)}/mp4/${index}`;
}

export interface OfflineTarget extends SaveTarget {
  kind: 'offline';
  /** 已落盘分块数（close 后为总数，写入离线库元数据） */
  parts(): number;
  /** 已落盘总字节 */
  bytes(): number;
}

/**
 * 离线库保存目标：实现 SaveTarget 接口，runDownloadJob 的转封装输出直接落盘。
 * write() 攒满 4MB 才 put 一块，避免 transmuxer 的小片写把 Cache Storage 刷爆条目。
 */
export function createOfflineTarget(taskId: string, filename: string): OfflineTarget {
  let buffer: Uint8Array[] = [];
  let buffered = 0;
  let partIndex = 0;
  let totalBytes = 0;
  let done = false;

  const flushPart = async () => {
    if (buffered === 0) return;
    const merged = new Uint8Array(buffered);
    let offset = 0;
    for (const chunk of buffer) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    buffer = [];
    buffered = 0;
    const cache = await caches.open(DL_CACHE_NAME);
    try {
      await cache.put(
        new Request(offlinePartKey(taskId, partIndex)),
        new Response(merged.buffer as ArrayBuffer, { headers: { 'Content-Type': 'video/mp4' } })
      );
    } catch (err) {
      throw new Error(
        `离线库写入失败（浏览器存储空间可能不足）：${err instanceof Error ? err.message : String(err)}`
      );
    }
    partIndex += 1;
  };

  return {
    kind: 'offline',
    filename,
    async write(data) {
      if (done) return;
      // 拷贝一份：transmuxer 可能复用底层 buffer，攒着引用会被后续写覆盖
      buffer.push(data.slice());
      buffered += data.byteLength;
      totalBytes += data.byteLength;
      if (buffered >= PART_BYTES) await flushPart();
    },
    async close() {
      if (done) return;
      done = true;
      await flushPart();
    },
    async abort() {
      done = true;
      buffer = [];
      buffered = 0;
      // 已落盘分块由调用方 clearDownloadChunks(includeOffline) 统一清，
      // 这里不清——暂停/失败后重试要能复用 TS 分片断点，MP4 块重试时整体重写
    },
    savedUrl: () => null,
    parts: () => partIndex,
    bytes: () => totalBytes,
  };
}

/** 清掉某任务的离线 MP4 分块（重试重写前 / 删除任务时），不动 TS 断点分片 */
export async function clearOfflineParts(taskId: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(DL_CACHE_NAME);
    const keys = await cache.keys();
    const prefix = `${DL_CHUNK_ORIGIN}/${encodeURIComponent(taskId)}/mp4/`;
    await Promise.all(keys.filter((r) => r.url.startsWith(prefix)).map((r) => cache.delete(r)));
  } catch { /* 忽略 */ }
}

/**
 * 把离线分块拼成可播放的 Blob objectURL。任一块缺失（存储被系统回收）
 * 直接抛错，由 UI 提示重新下载——拼出残缺文件只会播到一半卡死，更难排查。
 */
export async function loadOfflineBlobUrl(taskId: string, parts: number): Promise<string> {
  if (typeof caches === 'undefined') throw new Error('当前环境不支持离线存储');
  if (!parts || parts <= 0) throw new Error('离线内容不存在，请重新下载');
  const cache = await caches.open(DL_CACHE_NAME);
  const blobs: Blob[] = [];
  for (let i = 0; i < parts; i++) {
    const resp = await cache.match(new Request(offlinePartKey(taskId, i)));
    if (!resp) throw new Error('离线内容已失效（可能被系统清理），请重新下载');
    blobs.push(await resp.blob());
  }
  return URL.createObjectURL(new Blob(blobs, { type: 'video/mp4' }));
}

/** 请求持久化存储，降低离线内容被系统回收的概率（不支持/被拒都静默） */
export async function requestPersistentStorage(): Promise<void> {
  try {
    await navigator.storage?.persist?.();
  } catch { /* 忽略 */ }
}

export interface StorageEstimateInfo {
  usage: number;
  quota: number;
}

export async function estimateStorage(): Promise<StorageEstimateInfo | null> {
  try {
    const est = await navigator.storage?.estimate?.();
    if (!est || typeof est.usage !== 'number' || typeof est.quota !== 'number') return null;
    return { usage: est.usage, quota: est.quota };
  } catch {
    return null;
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / 1024 / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}
