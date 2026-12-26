import { redisPipeline } from './online';
import {
  MAX_SYNC_HISTORY,
  MAX_SYNC_PROGRESS,
  pruneKeys,
  remoteWins,
  sanitizeSyncHistory,
  sanitizeSyncProgress,
  type ProgressSyncPayload,
  type SyncHistoryEntry,
  type SyncProgressEntry,
} from './progress-merge';

/**
 * 多设备进度同步（服务端）：全站共享一份，存 Upstash Redis 两个 Hash。
 * - progress:history   field=id        value=JSON SyncHistoryEntry（含墓碑）
 * - progress:episodes  field=progressKey value=JSON SyncProgressEntry（含墓碑）
 * - progress:clear-ts  全量清空时间戳
 * Redis 未配置/不可用时静默降级（返回 null/false），不影响本地播放。
 */

const HISTORY_KEY = 'progress:history';
const EPISODES_KEY = 'progress:episodes';
const CLEAR_TS_KEY = 'progress:clear-ts';

function parseHash<T>(flat: unknown, sanitize: (raw: unknown) => T | null): [string, T][] {
  const out: [string, T][] = [];
  if (!Array.isArray(flat)) return out;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    try {
      const entry = sanitize(JSON.parse(String(flat[i + 1])));
      if (entry) out.push([String(flat[i]), entry]);
    } catch {
      /* 坏数据跳过 */
    }
  }
  return out;
}

export async function getProgressSync(): Promise<ProgressSyncPayload | null> {
  const results = await redisPipeline([
    ['HGETALL', HISTORY_KEY],
    ['HGETALL', EPISODES_KEY],
    ['GET', CLEAR_TS_KEY],
  ]);
  if (!results) return null;
  const now = Date.now();
  return {
    history: parseHash(results[0], (r) => sanitizeSyncHistory(r, now)).map(([, e]) => e),
    progress: parseHash(results[1], (r) => sanitizeSyncProgress(r, now)).map(([, e]) => e),
    clearedAt: Number(results[2]) || 0,
  };
}

async function upsertHash<T extends { deleted?: boolean }>(
  redisKey: string,
  entries: T[],
  fieldOf: (e: T) => string,
  tsOf: (e: T) => number,
  sanitize: (raw: unknown) => T | null,
  cap: number,
  clearedAt: number
): Promise<boolean> {
  const fresh = entries.filter((e) => e.deleted || tsOf(e) > clearedAt);
  if (fresh.length === 0) return true;
  const fields = fresh.map(fieldOf);
  const existingRes = await redisPipeline([['HMGET', redisKey, ...fields]]);
  if (!existingRes) return false;
  const existingFlat = Array.isArray(existingRes[0]) ? (existingRes[0] as unknown[]) : [];
  const writes: (string | number)[] = [];
  fresh.forEach((entry, i) => {
    let existing: T | null = null;
    const raw = existingFlat[i];
    if (typeof raw === 'string' && raw) {
      try {
        existing = sanitize(JSON.parse(raw));
      } catch {
        existing = null;
      }
    }
    if (remoteWins(existing ? tsOf(existing) : undefined, tsOf(entry), entry.deleted, existing?.deleted)) {
      writes.push(fieldOf(entry), JSON.stringify(entry));
    }
  });
  const commands: (string | number)[][] = [];
  if (writes.length > 0) commands.push(['HSET', redisKey, ...writes]);
  commands.push(['HLEN', redisKey]);
  const results = await redisPipeline(commands);
  if (!results) return false;
  const len = Number(results[results.length - 1]);
  if (Number.isFinite(len) && len > cap) {
    // 超限才全量读一次淘汰（先墓碑后最旧），平时零额外成本
    const allRes = await redisPipeline([['HGETALL', redisKey]]);
    if (allRes) {
      const all = parseHash(allRes[0], sanitize);
      const drop = pruneKeys(all, tsOf, cap);
      if (drop.length > 0) await redisPipeline([['HDEL', redisKey, ...drop]]);
    }
  }
  return true;
}

export async function putProgressSync(
  historyRaw: unknown[],
  progressRaw: unknown[]
): Promise<boolean> {
  const now = Date.now();
  const history = historyRaw
    .slice(0, MAX_SYNC_HISTORY)
    .map((r) => sanitizeSyncHistory(r, now))
    .filter((e): e is SyncHistoryEntry => e !== null);
  const progress = progressRaw
    .slice(0, MAX_SYNC_PROGRESS)
    .map((r) => sanitizeSyncProgress(r, now))
    .filter((e): e is SyncProgressEntry => e !== null);
  const clearRes = await redisPipeline([['GET', CLEAR_TS_KEY]]);
  if (!clearRes) return false;
  const clearedAt = Number(clearRes[0]) || 0;
  const [a, b] = await Promise.all([
    upsertHash(HISTORY_KEY, history, (e) => e.id, (e) => e.timestamp, (r) => sanitizeSyncHistory(r, now), MAX_SYNC_HISTORY, clearedAt),
    upsertHash(EPISODES_KEY, progress, (e) => e.key, (e) => e.updatedAt, (r) => sanitizeSyncProgress(r, now), MAX_SYNC_PROGRESS, clearedAt),
  ]);
  return a && b;
}

/** 删除：写墓碑（带时间戳），其他设备拉取时据此删本地 */
export async function deleteProgressSync(
  historyIds: string[],
  progressKeys: string[],
  clearAll: boolean,
  now = Date.now()
): Promise<boolean> {
  if (clearAll) {
    const current = await getProgressSync();
    if (!current) return false;
    const history: SyncHistoryEntry[] = current.history.map((e) => ({ ...e, deleted: true, timestamp: now }));
    const progress: SyncProgressEntry[] = current.progress.map((e) => ({ ...e, deleted: true, updatedAt: now }));
    const ok = await putProgressSync(history, progress);
    if (!ok) return false;
    const res = await redisPipeline([['SET', CLEAR_TS_KEY, now]]);
    return res !== null;
  }
  const history: SyncHistoryEntry[] = historyIds.slice(0, MAX_SYNC_HISTORY).map((id) => {
    const sep = id.lastIndexOf('_');
    return {
      id,
      sourceKey: sep > 0 ? id.slice(0, sep) : id,
      vodId: sep > 0 ? id.slice(sep + 1) : id,
      title: '',
      episodeIndex: 0,
      totalEpisodes: 0,
      playbackPosition: 0,
      duration: 0,
      timestamp: now,
      deleted: true,
    };
  });
  const progress: SyncProgressEntry[] = progressKeys.slice(0, MAX_SYNC_PROGRESS).map((key) => ({
    key,
    position: 0,
    duration: 0,
    updatedAt: now,
    deleted: true,
  }));
  // 墓碑的 sourceKey/vodId 拆分只为过 sanitize，客户端按 id 匹配删除，不用这两个字段
  return putProgressSync(history, progress);
}
