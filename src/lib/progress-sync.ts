'use client';

import { db, progressKeyOf, type HistoryEntry, type ProgressEntry } from './db';
import {
  remoteWins,
  type ProgressSyncPayload,
  type SyncHistoryEntry,
  type SyncProgressEntry,
} from './progress-merge';

/**
 * 多设备进度同步（客户端）：本地 Dexie 仍是离线兜底，服务端 Redis 是共享副本。
 * - pullAndMerge：拉服务端全量，按时间戳与本地合并（新者胜、墓碑删本地），
 *   再把本地更新/服务端没有的记录推回去（首次启用即把本机历史带上云）
 * - push*：播放中节流上报、暂停/切集/退出即时上报（keepalive，关页不丢）
 * - 删除先记本地墓碑（localStorage）再推服务端：离线删除也不会被下次拉取复活
 * 全部静默失败：同步挂了只影响跨设备，不打扰播放。
 */

const TOMBSTONE_KEY = 'libretv-progress-tombstones';
const PULL_MIN_INTERVAL_MS = 30_000;
let lastPullAt = 0;
let pullInFlight: Promise<void> | null = null;

interface Tombstones {
  history: Record<string, number>;
  progress: Record<string, number>;
}

function loadTombstones(): Tombstones {
  try {
    const raw = localStorage.getItem(TOMBSTONE_KEY);
    if (!raw) return { history: {}, progress: {} };
    const parsed = JSON.parse(raw) as Partial<Tombstones>;
    return { history: parsed.history ?? {}, progress: parsed.progress ?? {} };
  } catch {
    return { history: {}, progress: {} };
  }
}

function saveTombstones(t: Tombstones): void {
  try {
    // 只留最近 200 条、90 天内，防无限增长
    const prune = (m: Record<string, number>) =>
      Object.fromEntries(
        Object.entries(m)
          .filter(([, ts]) => Date.now() - ts < 90 * 24 * 3600_000)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 200)
      );
    localStorage.setItem(
      TOMBSTONE_KEY,
      JSON.stringify({ history: prune(t.history), progress: prune(t.progress) })
    );
  } catch {
    /* 忽略 */
  }
}

async function apiCall(method: string, body?: unknown): Promise<Response | null> {
  try {
    return await fetch('/api/progress', {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      keepalive: method !== 'GET',
      cache: 'no-store',
    });
  } catch {
    return null;
  }
}

export function pushProgressEntries(
  history: SyncHistoryEntry[],
  progress: SyncProgressEntry[]
): void {
  if (history.length === 0 && progress.length === 0) return;
  void apiCall('POST', { history, progress });
}

export function pushHistoryEntry(entry: HistoryEntry): void {
  // 重新写入即撤销本地墓碑（撤销删除/重新观看）
  const t = loadTombstones();
  if (t.history[entry.id]) {
    delete t.history[entry.id];
    saveTombstones(t);
  }
  pushProgressEntries([{ ...entry }], []);
}

export function pushEpisodeProgress(
  sourceKey: string,
  vodId: string,
  episodeIndex: number,
  position: number,
  duration: number
): void {
  if (!duration || position < 1) return;
  pushProgressEntries([], [
    {
      key: progressKeyOf(sourceKey, vodId, episodeIndex),
      position,
      duration,
      updatedAt: Date.now(),
    },
  ]);
}

/** 删除一条继续观看（历史+该剧全部集进度）：本地墓碑 + 服务端墓碑 */
export function pushDeleteHistory(sourceKey: string, vodId: string, progressKeys: string[] = []): void {
  const id = `${sourceKey}_${vodId}`;
  const t = loadTombstones();
  t.history[id] = Date.now();
  for (const k of progressKeys) t.progress[k] = Date.now();
  saveTombstones(t);
  void apiCall('DELETE', { historyIds: [id], progressKeys });
}

export function pushDeleteEpisodeProgress(sourceKey: string, vodId: string, episodeIndex: number): void {
  const key = progressKeyOf(sourceKey, vodId, episodeIndex);
  const t = loadTombstones();
  t.progress[key] = Date.now();
  saveTombstones(t);
  void apiCall('DELETE', { progressKeys: [key] });
}

export function pushClearAllProgress(): void {
  void apiCall('DELETE', { clearAll: true });
}

/**
 * 拉取并合并。30 秒内重复调用直接跳过（首页/详情/播放页都会触发）。
 * force=true 时忽略节流（仍复用进行中的请求）。
 */
export function pullAndMergeProgress(force = false): Promise<void> {
  if (pullInFlight) return pullInFlight;
  if (!force && Date.now() - lastPullAt < PULL_MIN_INTERVAL_MS) return Promise.resolve();
  lastPullAt = Date.now();
  pullInFlight = (async () => {
    try {
      const res = await apiCall('GET');
      if (!res || !res.ok) return;
      const data = (await res.json()) as ProgressSyncPayload & { ok?: boolean };
      if (!data.ok) return;
      await mergeRemote(data);
    } catch {
      /* 静默降级本地 */
    } finally {
      pullInFlight = null;
    }
  })();
  return pullInFlight;
}

async function mergeRemote(data: ProgressSyncPayload): Promise<void> {
  const tomb = loadTombstones();
  const [localHistory, localProgress] = await Promise.all([
    db.history.toArray(),
    db.progress.toArray(),
  ]);
  const localHistoryById = new Map(localHistory.map((e) => [e.id, e]));
  const localProgressByKey = new Map(localProgress.map((e) => [e.key, e]));
  const remoteHistoryById = new Map(data.history.map((e) => [e.id, e]));
  const remoteProgressByKey = new Map(data.progress.map((e) => [e.key, e]));

  const historyPuts: HistoryEntry[] = [];
  const historyDeletes: string[] = [];
  const progressPuts: ProgressEntry[] = [];
  const progressDeletes: string[] = [];
  const pushHistory: SyncHistoryEntry[] = [];
  const pushProgress: SyncProgressEntry[] = [];
  const deleteHistoryIds: string[] = [];
  const deleteProgressKeys: string[] = [];

  for (const remote of data.history) {
    const local = localHistoryById.get(remote.id);
    const localTombTs = tomb.history[remote.id];
    if (!remote.deleted && localTombTs && localTombTs >= remote.timestamp) {
      // 本机已删但删除还没推上服务端：不复活，补推删除
      deleteHistoryIds.push(remote.id);
      continue;
    }
    if (remote.deleted || remote.timestamp <= data.clearedAt) {
      if (local && remoteWins(local.timestamp, Math.max(remote.timestamp, data.clearedAt), true)) {
        historyDeletes.push(remote.id);
      }
      continue;
    }
    if (remoteWins(local?.timestamp, remote.timestamp)) {
      const entry = { ...remote };
      delete entry.deleted;
      historyPuts.push(entry);
      if (localTombTs) delete tomb.history[remote.id];
    }
  }
  for (const remote of data.progress) {
    const local = localProgressByKey.get(remote.key);
    const localTombTs = tomb.progress[remote.key];
    if (!remote.deleted && localTombTs && localTombTs >= remote.updatedAt) {
      deleteProgressKeys.push(remote.key);
      continue;
    }
    if (remote.deleted || remote.updatedAt <= data.clearedAt) {
      if (local && remoteWins(local.updatedAt, Math.max(remote.updatedAt, data.clearedAt), true)) {
        progressDeletes.push(remote.key);
      }
      continue;
    }
    if (remoteWins(local?.updatedAt, remote.updatedAt)) {
      const entry = { ...remote };
      delete entry.deleted;
      progressPuts.push(entry);
      if (localTombTs) delete tomb.progress[remote.key];
    }
  }

  // 全量清空后本机残留的旧记录（服务端可能已淘汰墓碑）：按 clearedAt 清
  if (data.clearedAt > 0) {
    for (const local of localHistory) {
      if (local.timestamp <= data.clearedAt && !remoteHistoryById.has(local.id)) {
        historyDeletes.push(local.id);
      }
    }
    for (const local of localProgress) {
      if (local.updatedAt <= data.clearedAt && !remoteProgressByKey.has(local.key)) {
        progressDeletes.push(local.key);
      }
    }
  }

  // 本地更新/服务端没有的推回去（首次启用把本机历史带上云）
  for (const local of localHistory) {
    if (historyDeletes.includes(local.id)) continue;
    const remote = remoteHistoryById.get(local.id);
    if (local.timestamp <= data.clearedAt) continue;
    if (!remote || local.timestamp > remote.timestamp) pushHistory.push({ ...local });
  }
  for (const local of localProgress) {
    if (progressDeletes.includes(local.key)) continue;
    const remote = remoteProgressByKey.get(local.key);
    if (local.updatedAt <= data.clearedAt) continue;
    if (!remote || local.updatedAt > remote.updatedAt) pushProgress.push({ ...local });
  }

  await Promise.all([
    historyPuts.length ? db.history.bulkPut(historyPuts) : Promise.resolve(),
    historyDeletes.length ? db.history.bulkDelete([...new Set(historyDeletes)]) : Promise.resolve(),
    progressPuts.length ? db.progress.bulkPut(progressPuts) : Promise.resolve(),
    progressDeletes.length ? db.progress.bulkDelete([...new Set(progressDeletes)]) : Promise.resolve(),
  ]);
  saveTombstones(tomb);

  if (deleteHistoryIds.length || deleteProgressKeys.length) {
    void apiCall('DELETE', { historyIds: deleteHistoryIds, progressKeys: deleteProgressKeys });
  }
  // 推回上限与服务端一致，取最新一批
  pushProgressEntries(
    pushHistory.sort((a, b) => b.timestamp - a.timestamp).slice(0, 150),
    pushProgress.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 600)
  );
}
