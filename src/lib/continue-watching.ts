import type { HistoryEntry } from './db';
import { resumeEpisodeIndex } from './playback-assist';

/**
 * 首页「继续观看」数据组装（纯函数，便于单测）：
 * - 按最近观看排序，同剧跨源去重（同名只留最近一条）
 * - 已看完整部（最后一集 ≥95%）的不再展示
 * - 进度条比例只在有真实总时长时给出，没有就不编造
 */
export interface ContinueWatchingItem {
  entry: HistoryEntry;
  /** 续播集下标（本集看完则为下一集） */
  resumeIndex: number;
  /** 续播秒数（切到下一集时为 0） */
  resumePosition: number;
  /** 0-100；无总时长或已切下一集时为 null（不画进度条） */
  percent: number | null;
}

export const CONTINUE_WATCHING_LIMIT = 12;

function titleKey(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, '');
}

export function buildContinueWatching(
  entries: HistoryEntry[],
  limit: number = CONTINUE_WATCHING_LIMIT
): ContinueWatchingItem[] {
  const sorted = [...entries].sort((a, b) => b.timestamp - a.timestamp);
  const seen = new Set<string>();
  const items: ContinueWatchingItem[] = [];
  for (const entry of sorted) {
    if (items.length >= limit) break;
    const key = titleKey(entry.title) || entry.id;
    if (seen.has(key)) continue;
    // 总集数未知（0）时按「至少还有当前集」处理，避免误判看完
    const total = entry.totalEpisodes > 0 ? entry.totalEpisodes : entry.episodeIndex + 1;
    const resumeIndex = resumeEpisodeIndex(entry, total);
    if (resumeIndex === null) continue; // 整部看完
    seen.add(key);
    const sameEpisode = resumeIndex === entry.episodeIndex;
    const resumePosition = sameEpisode ? Math.max(0, entry.playbackPosition || 0) : 0;
    const percent =
      sameEpisode && entry.duration > 0 && resumePosition > 0
        ? Math.min(100, Math.max(0, (resumePosition / entry.duration) * 100))
        : null;
    items.push({ entry, resumeIndex, resumePosition, percent });
  }
  return items;
}
