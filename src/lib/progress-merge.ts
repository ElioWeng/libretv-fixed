import type { HistoryEntry, ProgressEntry } from './db';

/**
 * 多设备进度同步的共享类型与合并规则（纯函数，客户端/服务端共用）：
 * - 全站共享一份进度（共享密码、最多 5 台设备，不分用户）
 * - 每条记录以时间戳定胜负：history 用 timestamp，progress 用 updatedAt
 * - 删除用墓碑（deleted: true + 时间戳），防止其他设备把已删记录同步回来
 */

export type SyncHistoryEntry = HistoryEntry & { deleted?: boolean };
export type SyncProgressEntry = ProgressEntry & { deleted?: boolean };

export interface ProgressSyncPayload {
  history: SyncHistoryEntry[];
  progress: SyncProgressEntry[];
  /** 全量清空的时间戳；早于它的记录视为已清空 */
  clearedAt: number;
}

export const MAX_SYNC_HISTORY = 150;
export const MAX_SYNC_PROGRESS = 600;

function num(v: unknown, max = Number.MAX_SAFE_INTEGER): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, max);
}

function str(v: unknown, maxLen: number): string {
  return typeof v === 'string' ? v.slice(0, maxLen) : '';
}

/** 校验/清洗一条 history 记录；不合法返回 null。未来时间戳钳到 now，防毒化合并 */
export function sanitizeSyncHistory(raw: unknown, now = Date.now()): SyncHistoryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const sourceKey = str(r.sourceKey, 100);
  const vodId = str(r.vodId, 500);
  const id = str(r.id, 620) || (sourceKey && vodId ? `${sourceKey}_${vodId}` : '');
  if (!id || !sourceKey || !vodId) return null;
  const ts = num(r.timestamp);
  if (!ts) return null;
  const entry: SyncHistoryEntry = {
    id,
    sourceKey,
    vodId,
    title: str(r.title, 300) || '未知视频',
    episodeIndex: Math.floor(num(r.episodeIndex, 100_000)),
    totalEpisodes: Math.floor(num(r.totalEpisodes, 100_000)),
    playbackPosition: num(r.playbackPosition, 7 * 24 * 3600),
    duration: num(r.duration, 7 * 24 * 3600),
    timestamp: Math.min(ts, now),
  };
  const sourceUrl = str(r.sourceUrl, 500);
  if (sourceUrl) entry.sourceUrl = sourceUrl;
  const pic = str(r.pic, 1000);
  if (pic) entry.pic = pic;
  if (r.deleted === true) entry.deleted = true;
  return entry;
}

export function sanitizeSyncProgress(raw: unknown, now = Date.now()): SyncProgressEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const key = str(r.key, 700);
  if (!key) return null;
  const updatedAt = num(r.updatedAt);
  if (!updatedAt) return null;
  const entry: SyncProgressEntry = {
    key,
    position: num(r.position, 7 * 24 * 3600),
    duration: num(r.duration, 7 * 24 * 3600),
    updatedAt: Math.min(updatedAt, now),
  };
  if (r.deleted === true) entry.deleted = true;
  return entry;
}

/**
 * 合并判定：remote 是否应覆盖 local。
 * - 本地没有 → 覆盖（新记录或墓碑，墓碑由调用方转成删除）
 * - remote 更新 → 覆盖；相同时间戳时墓碑优先（删除赢同刻写入）
 */
export function remoteWins(
  localTs: number | undefined,
  remoteTs: number,
  remoteDeleted = false,
  localDeleted = false
): boolean {
  if (localTs === undefined) return true;
  if (remoteTs !== localTs) return remoteTs > localTs;
  return remoteDeleted && !localDeleted;
}

/** 从一批记录里挑出需要淘汰的最旧 key（先淘汰墓碑，再淘汰最旧正常记录） */
export function pruneKeys<T extends { deleted?: boolean }>(
  entries: [string, T][],
  tsOf: (e: T) => number,
  cap: number
): string[] {
  if (entries.length <= cap) return [];
  const sorted = [...entries].sort((a, b) => {
    const da = a[1].deleted ? 0 : 1;
    const db = b[1].deleted ? 0 : 1;
    if (da !== db) return da - db;
    return tsOf(a[1]) - tsOf(b[1]);
  });
  return sorted.slice(0, entries.length - cap).map(([k]) => k);
}
