import { fetchUpstreamJson, getCache, setCache } from './fetch-utils';

/**
 * 抖音式短视频流数据源（Ma 2026-12-21 定）：只用播放地址直出 m3u8 的源
 * （厂长是分享页地址，进不了流）。分类：短剧 / AI漫剧 / 搞笑。
 */
export type FeedCategory = 'short' | 'ai' | 'funny';

const FEED_SOURCES: Record<FeedCategory, { key: string; url: string; typeId: number }[]> = {
  short: [
    { key: 'ruyi', url: 'https://cj.rycjapi.com/api.php/provide/vod', typeId: 46 },
    { key: 'hongniu', url: 'https://hongniuzy2.com/api.php/provide/vod/from/hnm3u8', typeId: 30 },
  ],
  ai: [
    { key: 'hongniu', url: 'https://hongniuzy2.com/api.php/provide/vod/from/hnm3u8', typeId: 51 },
    { key: 'youzhi', url: 'https://api.yzzy-api.com/inc/apijson.php', typeId: 117 },
  ],
  funny: [{ key: 'youzhi', url: 'https://api.yzzy-api.com/inc/apijson.php', typeId: 78 }],
};

export interface FeedItem {
  id: string;
  title: string;
  cover: string;
  remarks?: string;
  episodes: { name: string; url: string }[];
}

interface CmsItem {
  vod_id?: number | string;
  vod_name?: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_play_url?: string;
}

/** 解析 CMS 播放串：组$$$组，集#集，名$地址；只留 m3u8，最多 5 集进流 */
export function parseEpisodes(playUrl: string | undefined): { name: string; url: string }[] {
  if (!playUrl) return [];
  const eps: { name: string; url: string }[] = [];
  for (const group of playUrl.split('$$$')) {
    for (const part of group.split('#')) {
      const idx = part.indexOf('$');
      if (idx < 0) continue;
      const name = part.slice(0, idx).trim();
      const url = part.slice(idx + 1).trim();
      if (/\.m3u8(\?|$)/i.test(url)) eps.push({ name: name || `第${eps.length + 1}集`, url });
      if (eps.length >= 5) return eps;
    }
    if (eps.length > 0) break;
  }
  return eps;
}

export async function fetchFeedPage(category: FeedCategory, page: number): Promise<{ items: FeedItem[]; hasNext: boolean }> {
  const pg = Math.max(1, Math.floor(page) || 1);
  const cacheKey = `feed:${category}:${pg}`;
  const cached = getCache<{ items: FeedItem[]; hasNext: boolean }>(cacheKey);
  if (cached) return cached;

  const sources = FEED_SOURCES[category];
  const results = await Promise.allSettled(
    sources.map(async (source) => {
      const data = await fetchUpstreamJson<{ code?: number; pagecount?: number; list?: CmsItem[] }>(
        `${source.url}?ac=videolist&t=${source.typeId}&pg=${pg}`,
        { timeoutMs: 10000 }
      );
      if (data.code !== 1 || !Array.isArray(data.list)) throw new Error('feed source error');
      return { source, data };
    })
  );
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<{ source: (typeof sources)[number]; data: { pagecount?: number; list?: CmsItem[] } }>).value);
  if (ok.length === 0) throw new Error('短视频源暂时连不上');

  const seen = new Set<string>();
  const items: FeedItem[] = [];
  // 两源交错，避免前半屏全是同一源
  const lists = ok.map(({ source, data }) => (data.list ?? []).map((raw) => ({ source, raw })));
  for (let i = 0; items.length < 40; i++) {
    let added = false;
    for (const list of lists) {
      const entry = list[i];
      if (!entry) continue;
      added = true;
      const title = (entry.raw.vod_name ?? '').trim();
      if (!title || seen.has(title)) continue;
      const episodes = parseEpisodes(entry.raw.vod_play_url);
      if (episodes.length === 0) continue;
      seen.add(title);
      items.push({
        id: `${entry.source.key}-${entry.raw.vod_id ?? title}`,
        title,
        cover: entry.raw.vod_pic ?? '',
        remarks: entry.raw.vod_remarks?.trim() || undefined,
        episodes,
      });
    }
    if (!added) break;
  }
  const result = { items, hasNext: ok.some(({ data }) => pg < (data.pagecount ?? 0)) };
  setCache(cacheKey, result, 10 * 60 * 1000);
  return result;
}
