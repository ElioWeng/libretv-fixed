'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import type { DoubanItem } from '@/lib/types';
import {
  MOVIE_TAGS,
  TV_TAGS,
  normalizeDoubanCategories,
  type DoubanCategory,
} from '@/lib/douban-categories';
import { mergeRecommendationPages, nextRecommendationOffset, RECOMMEND_PAGE_SIZE } from '@/lib/recommendation-pages';
import { DoubanCard } from './video-card';
import { SmartImage } from './smart-image';

export type RecommendType = 'movie' | 'tv' | 'short' | 'anime' | 'variety' | 'doc';
export const RECOMMEND_TYPES: { type: RecommendType; label: string }[] = [
  { type: 'movie', label: '电影' },
  { type: 'tv', label: '剧集' },
  { type: 'short', label: '短剧' },
  { type: 'anime', label: '动漫' },
  { type: 'variety', label: '综艺' },
  { type: 'doc', label: '纪录片' },
];

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 首页推荐区：数据源由设置决定（豆瓣热门 / Bangumi 新番放送 / 影视热榜），二选一展示 */
export function RecommendSection({
  onPick,
  activeType,
  onTypeChange,
}: {
  onPick: (title: string) => void;
  activeType?: RecommendType;
  onTypeChange?: (t: RecommendType) => void;
}) {
  const doubanEnabled = useAppStore((s) => s.doubanEnabled);
  const recommendSource = useAppStore((s) => s.recommendSource);

  if (!doubanEnabled) return null;
  if (recommendSource === 'bangumi') return <BangumiView onPick={onPick} />;
  if (recommendSource === 'hot-list') return <HotListView onPick={onPick} />;
  return <DoubanView onPick={onPick} activeType={activeType} onTypeChange={onTypeChange} />;
}

/**
 * 豆瓣推荐：影视切换 + 标签筛选；设置里配置了自定义栏目时改为按栏目切换。
 * 首批 50 条，滚动接近列表末尾时获取下一批真实数据；分类之间隔离缓存。
 * 空页/完全重复页停止；下一页失败时保留现有卡片，用户可以重试。
 */
function DoubanView({
  onPick,
  activeType,
  onTypeChange,
}: {
  onPick: (title: string) => void;
  activeType?: RecommendType;
  onTypeChange?: (t: RecommendType) => void;
}) {
  const rawCategories = useAppStore((s) => s.doubanCategories);
  // 编辑中的空名称/空标签条目不会进入首页；填完即自动生效
  const categories = useMemo(() => normalizeDoubanCategories(rawCategories), [rawCategories]);
  const custom = categories.length > 0;
  const first = categories[0];
  const [activeId, setActiveId] = useState<string | null>(first?.id ?? null);
  const [innerType, setInnerType] = useState<RecommendType>(first?.type ?? 'movie');
  const type = custom ? innerType : activeType ?? innerType;
  const setType = (t: RecommendType) => {
    setInnerType(t);
    onTypeChange?.(t);
  };
  const [shortGenre, setShortGenre] = useState('');
  const [shortStatus, setShortStatus] = useState('最新');
  const [tag, setTag] = useState(first?.tag ?? '热门');
  const loadMoreRef = useRef<HTMLDivElement>(null);

  // 设置里增删/重排栏目后，保证当前选中项仍然有效（失效则回到第一个）
  useEffect(() => {
    if (!custom) {
      if (activeId !== null) setActiveId(null);
      return;
    }
    if (!categories.some((c) => c.id === activeId)) {
      const next = categories[0];
      setActiveId(next.id);
      setInnerType(next.type);
      setTag(next.tag);
    }
  }, [custom, categories, activeId]);

  const query = useInfiniteQuery({
    queryKey: ['douban-scroll', type, tag, RECOMMEND_PAGE_SIZE],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api.douban(type === 'movie' || type === 'tv' ? type : 'tv', tag, pageParam, RECOMMEND_PAGE_SIZE, signal),
    getNextPageParam: (last, pages, offset) => nextRecommendationOffset(last, pages, offset),
    retry: false,
    enabled: type === 'movie' || type === 'tv',
  });

  // 分类浏览：短剧/动漫/综艺/纪录片，厂长+如意聚合（Ma 2026-12-21 定）
  const browseCat = type === 'short' || type === 'anime' || type === 'variety' || type === 'doc' ? type : null;
  const shortQuery = useInfiniteQuery({
    queryKey: ['browse', browseCat, shortGenre, shortStatus],
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      api.browse(browseCat ?? 'short', pageParam, type === 'short' ? shortGenre || undefined : undefined, type === 'short' ? shortStatus : undefined, signal),
    getNextPageParam: (last, pages) => (last.hasNext ? pages.length + 1 : undefined),
    retry: false,
    enabled: browseCat !== null,
  });
  const shortItems = useMemo(() => {
    const seen = new Set<string>();
    return (shortQuery.data?.pages ?? []).flatMap((p) => p.items).filter((i) => {
      if (seen.has(i.title)) return false;
      seen.add(i.title);
      return true;
    });
  }, [shortQuery.data]);
  const shortTotal = shortQuery.data?.pages[0]?.total ?? 0;

  const tags = type === 'movie' ? MOVIE_TAGS : TV_TAGS;
  const items = useMemo(() => mergeRecommendationPages(query.data?.pages ?? []), [query.data]);
  const displayItems = browseCat ? shortItems : items;
  const activeQuery = browseCat ? shortQuery : query;
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = activeQuery;

  useEffect(() => {
    const target = loadMoreRef.current;
    if (!target || !hasNextPage || isFetching || isFetchNextPageError || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage({ cancelRefetch: false });
    }, { rootMargin: '600px 0px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasNextPage, isFetching, isFetchNextPageError, fetchNextPage, type, tag]);

  // 外部（顶栏标签/侧边栏）切分类时标签回到热门
  useEffect(() => {
    if (!custom && activeType) setTag('热门');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeType]);

  const selectCategory = (c: DoubanCategory) => {
    if (c.id === activeId) return;
    setActiveId(c.id);
    setType(c.type);
    setTag(c.tag);
  };

  return (
    <section aria-label="影视推荐" className="animate-glass-in glass-in-d4">
      {browseCat ? (
        <div className="mb-4 space-y-2">
          <p className="text-xs text-faint">
            {{ short: '短剧专区', anime: '动漫', variety: '综艺', doc: '纪录片' }[browseCat]} · 最新更新{shortTotal > 0 ? ` · 共约 ${shortTotal.toLocaleString()} 部` : ''}，点开即可播放
          </p>
          {type === 'short' && (
            <>
              <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-pan-x overscroll-x-contain">
                {['热门', '最新', '已完结', '连载中'].map((st) => (
                  <ChipButton key={st} active={shortStatus === st} onClick={() => setShortStatus(st)}>{st}</ChipButton>
                ))}
              </div>
              <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-pan-x overscroll-x-contain">
                <ChipButton active={shortGenre === ''} onClick={() => setShortGenre('')}>全部题材</ChipButton>
                {['甜宠', '逆袭', '古装', '都市', '悬疑', '重生'].map((g) => (
                  <ChipButton key={g} active={shortGenre === g} onClick={() => setShortGenre(g)}>{g}</ChipButton>
                ))}
              </div>
            </>
          )}
        </div>
      ) : custom ? (
        <div className="flex flex-wrap gap-1.5 mb-4">
          {categories.map((c) => (
            <button
              key={c.id}
              className={cn(
                'px-2.5 py-1 rounded-full text-xs transition-colors',
                c.id === activeId ? 'bg-accent text-on-accent' : 'bg-surface text-muted hover:text-content hover:bg-hover border border-line'
              )}
              onClick={() => selectCategory(c)}
            >
              {c.name}
            </button>
          ))}
        </div>
      ) : (
        <div className="flex gap-1.5 mb-4 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-pan-x overscroll-x-contain pb-0.5">
          {tags.map((t) => (
            <button
              key={t}
              className={cn(
                'px-2.5 py-1 rounded-full text-xs transition-colors whitespace-nowrap shrink-0',
                t === tag ? 'bg-accent text-on-accent' : 'bg-surface text-muted hover:text-content hover:bg-hover border border-line'
              )}
              onClick={() => setTag(t)}
            >
              {t}
            </button>
          ))}
        </div>
      )}

      {activeQuery.isError && displayItems.length === 0 ? (
        <div className="text-center text-sm text-faint py-8">
          <p>{browseCat ? '列表加载失败' : '推荐内容加载失败'}</p>
          <button className="btn-ghost btn-sm mt-2" onClick={() => void activeQuery.refetch()}>重试</button>
        </div>
      ) : activeQuery.isLoading ? (
        <GridSkeleton />
      ) : displayItems.length === 0 ? (
        <p className="text-center text-sm text-faint py-8">该分类暂无推荐内容</p>
      ) : (
        <>
          <HeroBanner item={displayItems[0]} onPlay={() => onPick(displayItems[0].title)} />
          <h2 className="text-lg font-bold text-content mt-6 mb-3">
            {browseCat
              ? { short: '短剧热播', anime: '动漫热播', variety: '综艺热播', doc: '纪录片精选' }[browseCat]
              : tag === '热门'
                ? '本周热播'
                : `${tag}精选`}
          </h2>
          <div data-recommendation-grid className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
            {displayItems.slice(1).map((item, i) => (
              <DoubanCard key={item.id} item={item} index={i} onClick={() => onPick(item.title)} />
            ))}
          </div>
        </>
      )}
      {displayItems.length > 0 && (
        <div ref={loadMoreRef} data-recommendation-more className="text-center text-sm text-muted py-6">
          {activeQuery.isFetchingNextPage ? (
            <p role="status">正在加载更多...</p>
          ) : activeQuery.isFetchNextPageError ? (
            <div role="status">
              <p>加载更多失败，已加载内容仍可浏览</p>
              <button className="btn-ghost btn-sm mt-2" onClick={() => void activeQuery.fetchNextPage({ cancelRefetch: false })}>重试加载更多</button>
            </div>
          ) : activeQuery.hasNextPage ? (
            <button className="btn-ghost btn-sm" onClick={() => void activeQuery.fetchNextPage({ cancelRefetch: false })}>加载更多</button>
          ) : (
            <p role="status">已显示全部 {displayItems.length} 部</p>
          )}
        </div>
      )}
    </section>
  );
}

/** Bangumi 每日放送：星期筛选，一次拉全量无分页 */
function BangumiView({ onPick }: { onPick: (title: string) => void }) {
  const [weekday, setWeekday] = useState<number | 'all'>('all');

  const query = useQuery({
    queryKey: ['bangumi-calendar'],
    queryFn: ({ signal }) => api.bangumiCalendar(signal),
  });

  let items: DoubanItem[] = [];
  if (query.data) {
    items = weekday === 'all'
      ? query.data.days.flatMap((d) => d.items)
      : (query.data.days.find((d) => d.weekday === weekday)?.items ?? []);
  }

  return (
    <section aria-label="新番放送推荐">
      <div className="flex flex-wrap gap-1.5 mb-4">
        <ChipButton active={weekday === 'all'} onClick={() => setWeekday('all')}>
          全部
        </ChipButton>
        {WEEKDAYS.map((name, i) => (
          <ChipButton key={name} active={weekday === i + 1} onClick={() => setWeekday(i + 1)}>
            {name}
          </ChipButton>
        ))}
      </div>

      {query.isError ? (
        <p className="text-center text-sm text-faint py-8">推荐内容加载失败，可稍后重试或在设置中关闭</p>
      ) : query.isLoading ? (
        <GridSkeleton />
      ) : (
        <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
          {items.map((item, i) => (
            <DoubanCard key={item.id} item={item} index={i} onClick={() => onPick(item.title)} />
          ))}
        </div>
      )}
    </section>
  );
}

const HOT_LISTS = [
  { id: 'douban_movie_weekly', label: '电影周榜' },
  { id: 'douban_tv_chinese', label: '国产剧周榜' },
  { id: 'douban_tv_global', label: '海外剧周榜' },
  { id: 'douban_show_chinese', label: '国内综艺' },
  { id: 'douban_show_global', label: '海外综艺' },
  { id: 'baidu_teleplay', label: '百度热播剧' },
];

/** 影视热榜（60s API）：豆瓣五个周榜 + 百度热播剧，chips 切换 */
function HotListView({ onPick }: { onPick: (title: string) => void }) {
  const [listId, setListId] = useState(HOT_LISTS[0].id);

  const query = useQuery({
    queryKey: ['hot-list', listId],
    queryFn: ({ signal }) => api.hotList(listId, signal),
  });

  const items = query.data?.items ?? [];

  return (
    <section aria-label="影视榜单推荐">
      <div className="flex flex-wrap gap-1.5 mb-4">
        {HOT_LISTS.map((l) => (
          <ChipButton key={l.id} active={listId === l.id} onClick={() => setListId(l.id)}>
            {l.label}
          </ChipButton>
        ))}
      </div>

      {query.isError ? (
        <p className="text-center text-sm text-faint py-8">推荐内容加载失败，可稍后重试或在设置中关闭</p>
      ) : query.isLoading ? (
        <GridSkeleton />
      ) : (
        <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
          {items.map((item, i) => (
            <DoubanCard key={item.id} item={item} index={i} onClick={() => onPick(item.title)} />
          ))}
        </div>
      )}
    </section>
  );
}

function GridSkeleton() {
  return (
    <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
      {Array.from({ length: 16 }).map((_, i) => (
        <div key={i}>
          <div className="aspect-[2/3] rounded-lg bg-chip animate-pulse" />
          <div className="h-3 mt-2 rounded bg-chip animate-pulse" />
        </div>
      ))}
    </div>
  );
}

function ChipButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      className={cn(
        'px-2.5 py-1 rounded-full text-xs transition-colors whitespace-nowrap shrink-0',
        active ? 'bg-accent text-on-accent' : 'bg-surface text-muted hover:text-content hover:bg-hover border border-line'
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/**
 * Hero 大横幅：当前分类热门第一部，大圆角海报 + 左下片名/徽章 + 右下白色胶囊播放键。
 * 徽章只用真实数据（评分/更新状态），不编造画质。
 */
function HeroBanner({ item, onPlay }: { item: DoubanItem; onPlay: () => void }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [item.cover]);
  return (
    <div className="relative h-44 sm:h-56 lg:h-64 rounded-2xl overflow-hidden bg-chip shadow-sm animate-glass-in">
      {item.cover && !imgFailed ? (
        <SmartImage
          url={item.cover}
          mode={imageProxyMode}
          customProxy={customImageProxy}
          alt={item.title}
          className="absolute inset-0 w-full h-full object-cover object-[50%_20%]"
          onExhausted={() => setImgFailed(true)}
        />
      ) : (
        <div className="absolute inset-0 bg-gradient-to-br from-accent/30 via-chip to-chip" aria-hidden />
      )}
      <div
        className="absolute inset-0"
        style={{ background: 'linear-gradient(90deg, rgba(10,16,32,0.72) 0%, rgba(10,16,32,0.35) 55%, transparent 100%), linear-gradient(0deg, rgba(10,16,32,0.55), transparent 55%)' }}
        aria-hidden
      />
      <div className="absolute left-4 bottom-4 sm:left-6 sm:bottom-6 max-w-[70%] text-white">
        <div className="flex flex-wrap gap-1.5 mb-2">
          {item.rating && (
            <span className="tag bg-white/20 text-white backdrop-blur-sm font-medium">★ {item.rating}</span>
          )}
          {item.badge && (
            <span className="tag bg-white/20 text-white backdrop-blur-sm font-medium">{item.badge}</span>
          )}
        </div>
        <h2 className="text-2xl sm:text-3xl font-bold leading-tight line-clamp-2 drop-shadow">{item.title}</h2>
      </div>
      <button
        type="button"
        onClick={onPlay}
        className="absolute right-4 bottom-4 sm:right-6 sm:bottom-6 inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-semibold text-[#172033] shadow hover:bg-white/90 active:scale-95 transition"
        aria-label={`开始播放 ${item.title}`}
      >
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
        开始播放
      </button>
    </div>
  );
}
