'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Header } from '@/components/header';
import { RecommendSection, RECOMMEND_TYPES, type RecommendType } from '@/components/douban-section';
import { requestShowDownloadManager } from '@/components/download-manager';
import { DetailModal } from '@/components/detail-modal';
import { AggregatedCard, aggregateResults } from '@/components/video-card';
import { useAppStore, resolveSource, isInDisabledSubscription, isSourceDisabled } from '@/lib/store';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceSearchOutcome } from '@/lib/types';
import { SearchHistoryDropdown, useSearchHistory } from '@/components/search-history';
import { cn, formatDisableTtl, validateSourceUrl } from '@/lib/utils';
import { useToast } from '@/components/toast';
import { EmptyState } from '@/components/states';
import { Icon } from '@/components/icon';
import { SiteFooter } from '@/components/site-footer';
import { ContinueWatching } from '@/components/continue-watching';

/**
 * 首页：搜索（URL ?s= 驱动，可后退/分享）+ 豆瓣推荐。
 * 搜索状态由 React Query 管理，失败源在结果区顶部以非阻塞方式展示。
 */
/** 搜索结果分批渲染的批大小：一次挂载上千张卡片会明显掉帧 */
const RESULT_PAGE_SIZE = 30; // iPhone 一次渲染 60 张卡易被系统回收重载，降到 30

export default function HomePage() {
  return (
    <Suspense>
      <HomeContent />
    </Suspense>
  );
}

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { toast } = useToast();
  const urlQuery = searchParams.get('s') || '';
  // 精确订阅所需字段（对齐 live 页的做法）：搜索流式期间逐源写健康度、
  // 打开设置抽屉/历史面板等无关 store 变化，都不应触发首页整树重渲染
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const [input, setInput] = useState(urlQuery);
  const [detailItem, setDetailItem] = useState<SearchResultItem | null>(null);
  /** 流式搜索中已结算的源（data 就绪前用于增量渲染） */
  const [streamedOutcomes, setStreamedOutcomes] = useState<SourceSearchOutcome[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const [recommendType, setRecommendType] = useState<RecommendType>('movie');
  const focusSearch = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => inputRef.current?.focus(), 250);
  };
  const pickType = (t: RecommendType) => {
    setRecommendType(t);
    if (urlQuery) router.push('/', { scroll: false });
  };

  // URL 驱动搜索：?s= 变化时回填输入框
  useEffect(() => {
    if (urlQuery) setInput(urlQuery);
  }, [urlQuery]);

  // 源名回显：失败/停用提示里显示友好名称而非裸 key
  const sourceName = (key: string) =>
    customAPIs.find((a) => a.key === key)?.name ??
    envSources.find((a) => a.key === key)?.name ??
    key;

  /**
   * 本次搜索「配置层面」实际参与的源：去重复、校验 URL、排除停用订阅。
   * 刻意不按 sourceHealth 过滤——健康度会在流式搜索中被 onSource 实时改写，
   * 若把它放进 queryKey / 分母，会出现 5/4 的进度、结果区被 NoSourceGuide 顶掉，
   * 甚至触发 React Query 在搜索中途 refetch。健康度只在 queryFn 发起时取一次快照。
   */
  const querySources = useMemo(() => {
    const seen = new Set<string>();
    return selectedKeys
      .map((key) => resolveSource({ customAPIs, envSources }, key))
      .filter((s): s is NonNullable<typeof s> => {
        if (!s || !validateSourceUrl(s.url) || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
      })
      // 所属订阅被整体停用的源同样跳过（无损：各源勾选状态保留，重新启用即恢复）
      .filter((s) => !isInDisabledSubscription({ subscriptions }, s.key));
  }, [customAPIs, envSources, selectedKeys, subscriptions]);
  // 源地址 / 订阅启停 / 勾选集合变化时缓存必须失效；健康度变化不进 key。
  const querySourceSignature = useMemo(
    () => querySources.map((s) => `${s.key}:${s.url}`).join('|'),
    [querySources]
  );
  const disabledSources = useMemo(
    () => selectedKeys.filter((key) => isSourceDisabled({ sourceHealth }, key)),
    [selectedKeys, sourceHealth]
  );
  // 来自已关闭订阅的源：勾选状态还在，但本次搜索用不到，必须明确告知
  const offSubscriptionSources = useMemo(
    () =>
      selectedKeys.filter(
        (key) => !isSourceDisabled({ sourceHealth }, key) && isInDisabledSubscription({ subscriptions }, key)
      ),
    [selectedKeys, sourceHealth, subscriptions]
  );

  const searchQuery = useQuery({
    queryKey: ['search', urlQuery, querySourceSignature, yellowFilter],
    // 与 runSearch 的截断规则保持一致：顶栏搜索 / 手动构造长链接不会绕过上限
    queryFn: ({ signal }) => {
      setStreamedOutcomes([]);
      // 健康度取「请求发起时」的快照：后续 onSource 改写不会改 queryKey，
      // 也不会让分母/空状态在搜索半途缩水。
      const sources = querySources.filter(
        (s) => !isSourceDisabled({ sourceHealth: useAppStore.getState().sourceHealth }, s.key)
      );
      if (sources.length === 0) return { list: [], failures: [] };
      return api.search(urlQuery.slice(0, 100), sources, yellowFilter, {
        signal,
        // 逐源结算即更新：结果边搜边渲染，同时滚动健康度
        onSource: (outcome) => {
          setStreamedOutcomes((prev) => [...prev, outcome]);
          for (const ev of useAppStore.getState().recordSourceHealth([outcome])) {
            toast(
              ev.permanent
                ? `「${sourceName(ev.key)}」多次失败，已停止参与搜索，可在设置中恢复`
                : `「${sourceName(ev.key)}」连续超时/失败，已停用 ${formatDisableTtl(ev.ttlMs ?? 0)}`,
              'warning'
            );
          }
        },
      });
    },
    enabled: Boolean(urlQuery) && querySources.length > 0,
    // 5 分钟内从播放页返回时直接使用缓存，不重新搜索（服务端另有 60s 结果缓存兜底）
    staleTime: 300_000,
  });

  // 最近搜索改为搜索框下拉（聚焦展开、按输入过滤），不再常驻首屏
  const searchHistory = useSearchHistory(input);

  const runSearch = (q: string) => {
    const query = q.trim().slice(0, 100);
    if (!query) {
      toast('请输入搜索内容', 'info');
      inputRef.current?.focus();
      return;
    }
    if (querySources.length === 0) {
      toast('请先在设置中添加并勾选点播源', 'warning');
      return;
    }
    router.push(`/?s=${encodeURIComponent(query)}`, { scroll: false });
    searchHistory.record(query);
  };

  const pickHistory = (text: string) => {
    setInput(text);
    searchHistory.close();
    runSearch(text);
  };

  const isSearching = Boolean(urlQuery) && searchQuery.isFetching && !searchQuery.data;
  // 聚合数据未就绪时，用已结算源的结果增量渲染（健康源不再等坏源超时）
  const streamedList = useMemo(
    () => streamedOutcomes.flatMap((o) => o.list),
    [streamedOutcomes]
  );
  const list = useMemo(
    () => searchQuery.data?.list ?? (isSearching ? streamedList : []),
    [searchQuery.data, isSearching, streamedList]
  );
  const failures =
    searchQuery.data?.failures ??
    streamedOutcomes
      .filter((o) => !o.ok)
      .map((o) => ({ sourceKey: o.sourceKey, error: o.error || '请求失败', timedOut: o.timedOut }));
  // 跨源同名聚合：同名影片合并为一张卡片，展开后可选择具体来源
  const groups = useMemo(() => aggregateResults(list), [list]);
  // 各源本次搜索耗时：卡片展开列表按速度排序（快源在前），流式结算时逐源记录
  const sourceMs = useMemo(() => {
    const map: Record<string, number> = {};
    for (const o of streamedOutcomes) {
      if (o.ok && typeof o.ms === 'number') map[o.sourceKey] = o.ms;
    }
    return map;
  }, [streamedOutcomes]);

  // 分批渲染：新一次搜索（groups 变化）时重置回首批
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  const visibleGroups = useMemo(() => groups.slice(0, visibleCount), [groups, visibleCount]);
  useEffect(() => setVisibleCount(RESULT_PAGE_SIZE), [groups]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header bottomNav onSearchFocus={focusSearch} />

      <div className="flex flex-1 w-full max-w-[1440px] mx-auto">
        {/* 桌面左侧边栏（参考视频）：发现 + 分类 + 我的收藏 */}
        <aside className="hidden lg:flex w-52 shrink-0 flex-col gap-1 px-4 py-6 sticky top-14 self-start h-[calc(100vh-3.5rem)]">
          <button
            type="button"
            onClick={() => pickType('movie')}
            className={cn(
              'flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm text-left transition-colors',
              !urlQuery && recommendType === 'movie'
                ? 'bg-accent/10 text-accent font-semibold'
                : 'text-muted hover:bg-hover hover:text-content'
            )}
          >
            <Icon name="home" className="w-5 h-5" />
            发现首页
          </button>
          <div className="px-3 pt-4 pb-1 text-xs text-faint">分类</div>
          {RECOMMEND_TYPES.map(({ type, label }) => (
            <button
              key={type}
              type="button"
              onClick={() => pickType(type)}
              aria-pressed={!urlQuery && recommendType === type}
              className={cn(
                'flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm text-left transition-colors',
                !urlQuery && recommendType === type
                  ? 'bg-accent/10 text-accent font-semibold'
                  : 'text-muted hover:bg-hover hover:text-content'
              )}
            >
              <Icon name="bolt" className="w-5 h-5" />
              {label}
            </button>
          ))}
          <div className="px-3 pt-4 pb-1 text-xs text-faint">我的</div>
          <button
            type="button"
            onClick={requestShowDownloadManager}
            className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm text-left text-muted hover:bg-hover hover:text-content transition-colors"
          >
            <Icon name="star" className="w-5 h-5" />
            我的收藏
          </button>
        </aside>

        <main key={`${recommendType}-${urlQuery}`} className="relative flex-1 min-w-0 px-4 py-4 pb-24 lg:pb-8 animate-page-in">
          <h1 className="sr-only">LibreTV</h1>
          {/* 顶部行：分类标签（选中加粗+蓝下划线）+ 右侧搜索胶囊 */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 mb-5">
            <nav
              aria-label="分类"
              className="flex items-center gap-4 sm:gap-5 overflow-x-auto max-w-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-pan-x overscroll-x-contain"
            >
              {RECOMMEND_TYPES.map(({ type, label }) => {
                const active = !urlQuery && recommendType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => pickType(type)}
                    aria-pressed={active}
                    className={cn(
                      'relative shrink-0 whitespace-nowrap pb-1.5 text-base transition-colors',
                      active ? 'font-bold text-content' : 'text-muted hover:text-content'
                    )}
                  >
                    {label}
                    {active && (
                      <span className="tab-underline absolute inset-x-0 -bottom-0.5 h-[3px] rounded-full bg-accent" aria-hidden />
                    )}
                  </button>
                );
              })}
            </nav>

            <div ref={searchHistory.containerRef} className="relative z-30 w-full sm:w-80 sm:ml-auto">
              <form
                className="w-full"
                onSubmit={(e) => {
                  e.preventDefault();
                  runSearch(input);
                }}
              >
                <div
                  className={cn(
                    'search-capsule flex items-center min-h-11 pl-4 pr-1.5 border',
                    'transition-[border-color,border-radius,box-shadow] duration-200',
                    searchHistory.visible
                      ? 'rounded-t-3xl rounded-b-none border-accent border-b-line'
                      : 'rounded-full border-line focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25'
                  )}
                >
                  <Icon name="search" className="w-[18px] h-[18px] shrink-0 text-faint" />
                  <input
                    ref={inputRef}
                    className="flex-1 min-w-0 px-2 bg-transparent text-sm text-content placeholder:text-faint focus:outline-none"
                    placeholder="搜索影片..."
                    value={input}
                    maxLength={100}
                    onChange={(e) => {
                      setInput(e.target.value);
                      searchHistory.resetActive();
                    }}
                    onFocus={searchHistory.onFocus}
                    onKeyDown={(e) => searchHistory.onKeyDown(e, pickHistory)}
                    role="combobox"
                    aria-label="搜索影片"
                    aria-expanded={searchHistory.visible}
                    aria-controls="home-search-history"
                    aria-autocomplete="list"
                    aria-activedescendant={
                      searchHistory.visible && searchHistory.activeIndex >= 0
                        ? `home-search-history-${searchHistory.activeIndex}`
                        : undefined
                    }
                  />
                  {input && (
                    <button
                      type="button"
                      className="shrink-0 p-1.5 rounded-full text-faint hover:text-content hover:bg-hover transition-colors"
                      onClick={() => {
                        setInput('');
                        searchHistory.resetActive();
                        inputRef.current?.focus();
                      }}
                      aria-label="清空"
                    >
                      <Icon name="close" className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="submit"
                    className="shrink-0 rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-on-accent transition hover:bg-accent-hover active:scale-95"
                  >
                    搜索
                  </button>
                </div>
              </form>
              {searchHistory.visible && (
                <SearchHistoryDropdown
                  id="home-search-history"
                  matches={searchHistory.matches}
                  activeIndex={searchHistory.activeIndex}
                  onPick={pickHistory}
                  onRemove={searchHistory.remove}
                  onClearAll={searchHistory.clearAll}
                />
              )}
            </div>
          </div>

        {/* 搜索结果 */}
        {urlQuery && (
          <section aria-label="搜索结果" className="mb-10">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm text-muted">
                “<span className="text-content">{urlQuery}</span>” 的搜索结果
                {isSearching ? (
                  <span className="text-faint">
                    （已就绪 {streamedOutcomes.length}/{querySources.length} 个源…）
                  </span>
                ) : (
                  searchQuery.data && (
                    <span className="text-faint">
                      （{groups.length} 部影片 · {list.length} 条结果{failures.length > 0 && `，${failures.length} 个源失败`}）
                    </span>
                  )
                )}
              </h2>
            </div>

            {failures.length > 0 && (
              <div className="mb-3 text-xs bg-chip rounded-lg px-3 py-2 flex flex-wrap gap-x-3 gap-y-1">
                <span className="text-faint">{isSearching ? '以下源暂时无响应：' : '部分点播源请求失败：'}</span>
                {failures.map((f) => (
                  <span key={f.sourceKey} className={f.timedOut ? 'text-warning' : 'text-faint'}>
                    {f.timedOut ? '⏱' : '✗'} {sourceName(f.sourceKey)}
                    {f.timedOut ? ' 超时' : ''}
                  </span>
                ))}
              </div>
            )}

            {disabledSources.length > 0 && (
              <div className="mb-3 text-xs text-faint bg-chip rounded-lg px-3 py-2">
                {disabledSources.length} 个源因连续超时/失败已暂停参与搜索（5 分钟后自动恢复）：
                {disabledSources.map((key) => sourceName(key)).join('、')}
              </div>
            )}

            {offSubscriptionSources.length > 0 && (
              <div className="mb-3 text-xs text-faint bg-chip rounded-lg px-3 py-2">
                {offSubscriptionSources.length} 个源所属的订阅已停用，未参与本次搜索（在设置 → 数据源订阅中可重新启用）：
                {offSubscriptionSources.map((key) => sourceName(key)).join('、')}
              </div>
            )}

            {querySources.length === 0 ? (
              <NoSourceGuide hasSources={customAPIs.length > 0 || envSources.length > 0} />
            ) : list.length > 0 ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-start">
                  {visibleGroups.map((group) => (
                    <AggregatedCard
                      key={group.key}
                      group={group}
                      sources={querySources}
                      sourceMs={sourceMs}
                      onOpen={(item) => setDetailItem(item)}
                    />
                  ))}
                </div>
                {groups.length > visibleCount && (
                  <div className="flex justify-center mt-4">
                    <button
                      className="btn-ghost btn-sm"
                      onClick={() => setVisibleCount((v) => v + RESULT_PAGE_SIZE)}
                    >
                      加载更多（还有 {groups.length - visibleCount} 部）
                    </button>
                  </div>
                )}
              </>
            ) : isSearching ? (
              <ResultsSkeleton />
            ) : (
              <EmptyState
                icon="search"
                title="没有找到匹配的结果"
                description="请尝试其他关键词或更换点播源"
                className="!py-16"
              />
            )}
          </section>
        )}

        {/* 继续观看（有搜索时隐藏；无观看记录时组件自身不渲染） */}
        {!urlQuery && <ContinueWatching />}

        {/* 首页推荐（有搜索时隐藏） */}
        {!urlQuery && (
          <RecommendSection
            activeType={recommendType}
            onTypeChange={setRecommendType}
            onPick={(title) => {
              setInput(title);
              runSearch(title);
            }}
          />
        )}
        </main>
      </div>

      <div className="pb-20 lg:pb-0">
        <SiteFooter />
      </div>

      <DetailModal item={detailItem} onClose={() => setDetailItem(null)} />
    </div>
  );
}

function ResultsSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {Array.from({ length: 6 }).map((_, i) => (
        // 结构对齐真实结果卡（左侧缩略图 + 右侧文字块），避免占位与真实卡片形状不符
        <div key={i} className="card flex h-28 overflow-hidden">
          <div className="w-[105px] sm:w-[120px] shrink-0 bg-chip animate-pulse" />
          <div className="flex-1 p-2.5 space-y-2">
            <div className="h-4 w-3/4 rounded bg-chip animate-pulse" />
            <div className="h-3 w-1/2 rounded bg-chip animate-pulse" />
            <div className="h-3 w-full rounded bg-chip animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 无点播源 / 未勾选点播源时的引导（替代旧版首屏静默空白） */
function NoSourceGuide({ hasSources = false }: { hasSources?: boolean }) {
  return (
    <div className="border border-dashed border-line rounded-xl p-10 text-center max-w-lg mx-auto">
      <h3 className="text-content font-medium mb-2">{hasSources ? '尚未勾选点播源' : '先添加一个点播源'}</h3>
      <p className="text-sm text-muted leading-relaxed">
        {hasSources ? (
          <>点击右上角「设置」，勾选要参与搜索的点播源后重新搜索。</>
        ) : (
          <>
            LibreTV 不内置任何采集站。点击右上角「设置 → 添加 API」，填入一个
            Apple CMS 采集站地址（如 <code className="text-accent text-xs">https://example.com/api.php/provide/vod</code>），
            勾选后即可开始搜索。
          </>
        )}
      </p>
    </div>
  );
}
