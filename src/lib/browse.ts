import { fetchUpstreamJson, getCache, setCache } from './fetch-utils';
import type { DoubanItem } from './types';

/**
 * 首页分类浏览（Ma 2026-12-21 定）：动漫/综艺/纪录片/短剧按厂长+如意
 * 两源分类字段聚合。type_id 为两源各自的分类 id（2026-12-21 实测），
 * 源改分类时需同步。短剧子标签：题材优先走厂长细分分类，
 * 无对应分类的（悬疑）回退综合列表按 vod_class/标题过滤，过滤空了
 * 再回退综合列表，绝不空屏报错。
 */
export type BrowseCategory = 'short' | 'anime' | 'variety' | 'doc';

const SOURCES = {
  changzhang: 'https://api.changzhang.tv/api.php/provide/vod/',
  ruyi: 'https://cj.rycjapi.com/api.php/provide/vod',
  // 金鹰短剧约 3.95 万部（2026-12-25 实测），父分类为空、子分类 40-46 有货（47 擦边不加）
  jinying: 'https://jinyingzy.com/api.php/provide/vod',
} as const;
type SourceKey = keyof typeof SOURCES;

const CATEGORY_TYPES: Record<BrowseCategory, { source: SourceKey; typeId: number }[]> = {
  short: [
    { source: 'changzhang', typeId: 5 },
    { source: 'ruyi', typeId: 46 },
    { source: 'jinying', typeId: 40 },
    { source: 'jinying', typeId: 41 },
    { source: 'jinying', typeId: 42 },
    { source: 'jinying', typeId: 43 },
    { source: 'jinying', typeId: 44 },
    { source: 'jinying', typeId: 45 },
    { source: 'jinying', typeId: 46 },
  ],
  anime: [
    { source: 'changzhang', typeId: 4 },
    { source: 'ruyi', typeId: 4 },
  ],
  variety: [
    { source: 'changzhang', typeId: 3 },
    { source: 'ruyi', typeId: 3 },
  ],
  doc: [
    { source: 'changzhang', typeId: 6 },
    { source: 'ruyi', typeId: 20 },
  ],
};

/** 短剧题材 -> 厂长细分分类 id；null 表示无对应分类，走综合过滤 */
const SHORT_GENRE_TYPES: Record<string, number | null> = {
  甜宠: 506, // 现代言情
  逆袭: 503, // 反转爽文
  古装: 502, // 古装仙侠
  都市: 501, // 都市脑洞
  悬疑: null,
  重生: 504, // 重生民国
};
export const SHORT_GENRES = Object.keys(SHORT_GENRE_TYPES);
export const SHORT_STATUSES = ['热门', '最新', '已完结', '连载中'] as const;

interface CmsItem {
  vod_id?: number | string;
  vod_name?: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_time?: string;
  vod_class?: string;
  vod_hits?: number;
}

export interface BrowsePage {
  items: DoubanItem[];
  total: number;
  hasNext: boolean;
}

function toItem(source: SourceKey, raw: CmsItem): DoubanItem | null {
  const title = (raw.vod_name ?? '').trim();
  if (!title) return null;
  return {
    id: `${source}-${raw.vod_id ?? title}`,
    title,
    cover: raw.vod_pic ?? '',
    badge: raw.vod_remarks?.trim() || undefined,
    isTv: true,
  };
}

/** 状态筛选：已完结看 remarks，连载中为更新至/第N集类，热门按 hits（无数据时保持原序） */
export function applyShortStatus<T extends { badge?: string }>(items: T[], status: string, hits: number[]): T[] {
  if (status === '已完结') return items.filter((i) => i.badge?.includes('完结'));
  if (status === '连载中') return items.filter((i) => i.badge && !i.badge.includes('完结'));
  if (status === '热门' && hits.some((h) => h > 0)) {
    return items.map((item, i) => ({ item, h: hits[i] ?? 0 })).sort((a, b) => b.h - a.h).map((r) => r.item);
  }
  return items;
}

export async function fetchBrowsePage(
  category: BrowseCategory,
  page: number,
  opts: { genre?: string; status?: string } = {}
): Promise<BrowsePage> {
  const pg = Math.max(1, Math.floor(page) || 1);
  const genre = category === 'short' && opts.genre && opts.genre in SHORT_GENRE_TYPES ? opts.genre : '';
  const status = category === 'short' && opts.status ? opts.status : '';
  const cacheKey = `browse:${category}:${genre}:${status}:${pg}`;
  const cached = getCache<BrowsePage>(cacheKey);
  if (cached) return cached;

  let targets = CATEGORY_TYPES[category];
  const genreType = genre ? SHORT_GENRE_TYPES[genre] : undefined;
  if (genre && genreType) {
    // 题材细分只有厂长有；如意仍给综合短剧垫底，避免列表太薄
    targets = [
      { source: 'changzhang', typeId: genreType },
      { source: 'ruyi', typeId: 46 },
    ];
  }

  const results = await Promise.allSettled(
    targets.map(async (t) => {
      const data = await fetchUpstreamJson<{ code?: number; total?: number; pagecount?: number; list?: CmsItem[] }>(
        `${SOURCES[t.source]}?ac=videolist&t=${t.typeId}&pg=${pg}`,
        { timeoutMs: 10000 }
      );
      if (data.code !== 1 || !Array.isArray(data.list)) throw new Error('browse source error');
      return { ...t, data };
    })
  );
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<{ source: SourceKey; typeId: number; data: { total?: number; pagecount?: number; list?: CmsItem[] } }>).value);
  if (ok.length === 0) throw new Error('分类源暂时连不上');

  const seen = new Set<string>();
  const rows: { item: DoubanItem; time: string; hits: number; cls: string }[] = [];
  for (const { source, data } of ok) {
    for (const raw of data.list ?? []) {
      const item = toItem(source, raw);
      if (!item || seen.has(item.title)) continue;
      seen.add(item.title);
      rows.push({ item, time: raw.vod_time ?? '', hits: raw.vod_hits ?? 0, cls: raw.vod_class ?? '' });
    }
  }
  rows.sort((a, b) => b.time.localeCompare(a.time));

  let filtered = rows;
  if (genre && !genreType) {
    const hit = rows.filter((r) => r.cls.includes(genre) || r.item.title.includes(genre));
    if (hit.length > 0) filtered = hit; // 过滤为空优雅回退综合列表
  }
  const items = applyShortStatus(filtered.map((r) => r.item), status, filtered.map((r) => r.hits));
  const result: BrowsePage = {
    items: items.length > 0 ? items : rows.map((r) => r.item),
    total: ok.reduce((sum, { data }) => sum + (data.total ?? 0), 0),
    hasNext: ok.some(({ data }) => pg < (data.pagecount ?? 0)),
  };
  setCache(cacheKey, result, 10 * 60 * 1000);
  return result;
}
