/**
 * 播放辅助纯逻辑：跳过片头、卡顿提示阈值、搜索源速度排序、续播集数。
 * 只做计算不碰 DOM/播放器，便于单测；UI 接入见 player-shell / video-card / detail-modal。
 */

/** 「+85秒跳过片头」固定快进秒数（常见片头长度） */
export const SKIP_INTRO_SECONDS = 85;

/** 连续 buffering 超过此时长（ms）弹出卡顿提示，给一键换源入口 */
export const STALL_PROMPT_MS = 8_000;

/** 起播后首帧（playing）超过此时长（ms）未到，视为首帧超时并提示换源 */
export const FIRST_FRAME_TIMEOUT_MS = 20_000;

/** 同一剧同一集会话内自动切源上限：防多个源轮流挂时无限循环跳转 */
export const MAX_AUTO_SWITCHES = 2;

/**
 * 跳过片头目标位置：当前 +85s，不超过时长末尾前 1s（避免直接触发 ended）。
 * 时长未知（直播/未就绪）时只做下限保护。
 */
export function skipIntroTarget(current: number, duration: number): number {
  const cur = Number.isFinite(current) && current > 0 ? current : 0;
  const target = cur + SKIP_INTRO_SECONDS;
  if (Number.isFinite(duration) && duration > 0) {
    return Math.max(cur, Math.min(target, Math.max(0, duration - 1)));
  }
  return target;
}

/** 卡顿是否已达到提示阈值 */
export function shouldPromptStall(waitingMs: number, thresholdMs = STALL_PROMPT_MS): boolean {
  return Number.isFinite(waitingMs) && waitingMs >= thresholdMs;
}

/**
 * 按源响应耗时排序（快源在前）：已知耗时的按 ms 升序，未知耗时的排后面；
 * 同速/同未知时按画质长边降序，再保持原顺序（稳定排序）。
 */
export function sortBySourceSpeed<T extends { sourceKey: string }>(
  items: T[],
  msBySource: Record<string, number | undefined>,
  qualityOf: (item: T) => number = () => 0
): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const msA = msBySource[a.item.sourceKey];
      const msB = msBySource[b.item.sourceKey];
      const knownA = typeof msA === 'number' && Number.isFinite(msA);
      const knownB = typeof msB === 'number' && Number.isFinite(msB);
      if (knownA !== knownB) return knownA ? -1 : 1;
      if (knownA && knownB && msA !== msB) return (msA as number) - (msB as number);
      const q = qualityOf(b.item) - qualityOf(a.item);
      if (q !== 0) return q;
      return a.index - b.index;
    })
    .map((e) => e.item);
}

/**
 * 续播集数：历史记录的集数夹到当前剧集范围内；
 * 无历史/集数非法返回 null（调用方不显示续播入口）。
 */
export function resumeEpisodeIndex(
  history: { episodeIndex: number; playbackPosition: number; duration: number } | null | undefined,
  totalEpisodes: number
): number | null {
  if (!history || totalEpisodes <= 0) return null;
  if (!Number.isFinite(history.episodeIndex) || history.episodeIndex < 0) return null;
  // 已看完（≥95%）不续播本集；若还有下一集则从下一集开始
  const finished =
    history.duration > 0 && history.playbackPosition >= history.duration * 0.95;
  const idx = finished ? history.episodeIndex + 1 : history.episodeIndex;
  if (idx >= totalEpisodes) return null;
  return Math.floor(idx);
}

/** 换源目标集数：尽量同集，目标源集数不足时夹到最后一集而不是回第 1 集 */
export function alignedEpisodeIndex(currentIndex: number, targetEpisodes: number): number {
  if (targetEpisodes <= 0) return 0;
  return Math.min(Math.max(0, Math.floor(currentIndex) || 0), targetEpisodes - 1);
}
