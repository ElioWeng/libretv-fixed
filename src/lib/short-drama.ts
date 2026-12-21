import { fetchUpstreamJson, getCache, setCache } from './fetch-utils';
import type { DoubanItem } from './types';

/**
 * 短剧专区数据源：厂长 + 如意两个短剧收录最大的源（2026-12-21 实测
 * 厂长短剧分类 33,848 部、如意 16,067 部）。站内搜索每源最多露出约
 * 100 条，不搜准剧名看不见库里内容，故专区直接逛分类最新列表。
 * 分类 id 为两源各自的「短剧」type_id，源换域名/改分类时需同步更新。
 */
const SHORT_DRAMA_SOURCES = [
  { key: 'changzhang', name: '厂长资源', url: 'https://api.changzhang.tv/api.php/provide/vod/', typeId: 5 },
  { key: 'ruyi', name: '如意资源', url: 'https://cj.rycjapi.com/api.php/provide/vod', typeId: 46 },
] as const;

interface CmsListItem {
  vod_id?: number | string;
  vod_name?: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_time?: string;
}

interface CmsListResponse {
  code?: number;
  total?: number;
  pagecount?: number;
  list?: CmsListItem[];
}

export interface ShortDramaPage {
  items: DoubanItem[];
  /** 两源合计短剧总数（展示用） */
  total: number;
  hasNext: boolean;
}

const CACHE_TTL_MS = 10 * 60 * 1000;

/** 合并两源同一页：按更新时间倒序、同名去重；单源失败不拖垮整页 */
export function mergeShortDramaLists(
  lists: { sourceKey: string; items: CmsListItem[] }[]
): DoubanItem[] {
  const seen = new Set<string>();
  const rows: { item: DoubanItem; time: string }[] = [];
  for (const { sourceKey, items } of lists) {
    for (const raw of items) {
      const title = (raw.vod_name ?? '').trim();
      if (!title || seen.has(title)) continue;
      seen.add(title);
      rows.push({
        time: raw.vod_time ?? '',
        item: {
          id: `${sourceKey}-${raw.vod_id ?? title}`,
          title,
          cover: raw.vod_pic ?? '',
          // remarks 多为「已完结/更新至N集」，作角标展示集数状态
          badge: raw.vod_remarks?.trim() || undefined,
          isTv: true,
        },
      });
    }
  }
  rows.sort((a, b) => b.time.localeCompare(a.time));
  return rows.map((r) => r.item);
}

export async function fetchShortDramaPage(page: number): Promise<ShortDramaPage> {
  const pg = Math.max(1, Math.floor(page) || 1);
  const cacheKey = `short-drama:${pg}`;
  const cached = getCache<ShortDramaPage>(cacheKey);
  if (cached) return cached;

  const results = await Promise.allSettled(
    SHORT_DRAMA_SOURCES.map(async (source) => {
      const url = `${source.url}?ac=videolist&t=${source.typeId}&pg=${pg}`;
      const data = await fetchUpstreamJson<CmsListResponse>(url, { timeoutMs: 10000 });
      if (data.code !== 1 || !Array.isArray(data.list)) throw new Error(`${source.name}返回异常`);
      return { source, data };
    })
  );

  const ok = results
    .filter((r): r is PromiseFulfilledResult<{ source: (typeof SHORT_DRAMA_SOURCES)[number]; data: CmsListResponse }> => r.status === 'fulfilled')
    .map((r) => r.value);
  if (ok.length === 0) throw new Error('短剧源暂时连不上');

  const result: ShortDramaPage = {
    items: mergeShortDramaLists(ok.map(({ source, data }) => ({ sourceKey: source.key, items: data.list ?? [] }))),
    total: ok.reduce((sum, { data }) => sum + (data.total ?? 0), 0),
    hasNext: ok.some(({ data }) => pg < (data.pagecount ?? 0)),
  };
  setCache(cacheKey, result, CACHE_TTL_MS);
  return result;
}
