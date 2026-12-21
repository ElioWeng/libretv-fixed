'use client';

/**
 * 抖音式短视频流（Ma 2026-12-21 定）：竖屏全屏、上下滑切换、自动播放。
 * 内容为短剧/AI漫剧/搞笑分类最新列表，每条带前 5 集可切；
 * 想看全集点「看全集」跳回首页搜索进正常播放器。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Hls from 'hls.js';
import type { FeedCategory, FeedItem } from '@/lib/feed';
import { cn } from '@/lib/utils';

const CATS: { id: FeedCategory; label: string }[] = [
  { id: 'short', label: '短剧' },
  { id: 'ai', label: 'AI漫剧' },
  { id: 'funny', label: '搞笑' },
];

export default function FeedPage() {
  const [cat, setCat] = useState<FeedCategory>('short');
  const [items, setItems] = useState<FeedItem[]>([]);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(true);
  const pageRef = useRef(1);
  const hasNextRef = useRef(true);
  const loadingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (category: FeedCategory, pg: number, replace: boolean) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      const res = await fetch(`/api/feed?cat=${category}&pg=${pg}`);
      if (!res.ok) throw new Error(res.status === 401 ? '请先回首页登录' : '短视频加载失败');
      const data = (await res.json()) as { items: FeedItem[]; hasNext: boolean };
      hasNextRef.current = data.hasNext;
      pageRef.current = pg;
      setItems((prev) => {
        if (replace) return data.items;
        const seen = new Set(prev.map((i) => i.title));
        return [...prev, ...data.items.filter((i) => !seen.has(i.title))];
      });
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '短视频加载失败');
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    setItems([]);
    setActive(0);
    scrollRef.current?.scrollTo({ top: 0 });
    void load(cat, 1, true);
  }, [cat, load]);

  // 接近末尾预加载下一页
  useEffect(() => {
    if (items.length > 0 && active >= items.length - 5 && hasNextRef.current) {
      void load(cat, pageRef.current + 1, false);
    }
  }, [active, items.length, cat, load]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const idx = Math.round(el.scrollTop / el.clientHeight);
    if (idx !== active) setActive(idx);
  };

  return (
    <div className="fixed inset-0 bg-black text-white">
      <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto snap-y snap-mandatory" style={{ scrollbarWidth: 'none' }}>
        {items.map((item, i) => (
          <FeedSlide key={item.id} item={item} active={i === active} near={Math.abs(i - active) <= 1} muted={muted} onUnmute={() => setMuted(false)} />
        ))}
        {loading && items.length === 0 && (
          <div className="h-full snap-start flex items-center justify-center text-sm text-white/70">正在加载短视频…</div>
        )}
        {error && items.length === 0 && (
          <div className="h-full snap-start flex flex-col items-center justify-center gap-3 text-sm">
            <p>{error}</p>
            <button className="px-4 py-2 rounded-full bg-accent" onClick={() => void load(cat, 1, true)}>重试</button>
          </div>
        )}
      </div>

      {/* 顶栏：返回 + 分类 */}
      <div className="absolute top-0 inset-x-0 z-10 flex items-center gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 bg-gradient-to-b from-black/60 to-transparent">
        <Link href="/" aria-label="返回首页" className="text-2xl leading-none px-1">‹</Link>
        <div className="flex gap-4 mx-auto">
          {CATS.map((c) => (
            <button
              key={c.id}
              onClick={() => setCat(c.id)}
              className={cn('text-base pb-1 border-b-2 transition-colors', cat === c.id ? 'border-white font-semibold' : 'border-transparent text-white/60')}
            >
              {c.label}
            </button>
          ))}
        </div>
        <span className="w-6" />
      </div>
      {muted && items.length > 0 && (
        <button onClick={() => setMuted(false)} className="absolute top-20 right-4 z-10 px-3 py-1.5 rounded-full bg-black/50 text-xs">
          点我开声音
        </button>
      )}
    </div>
  );
}

function FeedSlide({ item, active, near, muted, onUnmute }: { item: FeedItem; active: boolean; near: boolean; muted: boolean; onUnmute: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ep, setEp] = useState(0);
  const [paused, setPaused] = useState(false);
  const [liked, setLiked] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = item.episodes[ep]?.url ?? '';

  // 挂载/切换集数时接 HLS（iOS 原生支持，其余走 hls.js）
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !near || !url) return;
    setFailed(false);
    let hls: Hls | null = null;
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
    } else if (Hls.isSupported()) {
      hls = new Hls({ maxBufferLength: 20 });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) setFailed(true); });
    } else {
      video.src = url;
    }
    return () => { hls?.destroy(); video.removeAttribute('src'); video.load(); };
  }, [url, near]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = muted;
    if (active) {
      void video.play().catch(() => { video.muted = true; void video.play().catch(() => undefined); });
      setPaused(false);
    } else {
      video.pause();
    }
  }, [active, muted, url]);

  const toggle = () => {
    const video = videoRef.current;
    if (!video) return;
    if (muted) onUnmute();
    if (video.paused) { void video.play().catch(() => undefined); setPaused(false); }
    else { video.pause(); setPaused(true); }
  };

  return (
    <section className="relative h-full snap-start snap-always overflow-hidden" onClick={toggle} onDoubleClick={() => setLiked(true)}>
      {near && (
        <video
          ref={videoRef}
          className="absolute inset-0 w-full h-full object-contain bg-black"
          playsInline
          loop
          muted={muted}
          poster={item.cover || undefined}
          onError={() => setFailed(true)}
        />
      )}
      {!near && item.cover && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.cover} alt="" className="absolute inset-0 w-full h-full object-contain bg-black" />
      )}
      {paused && active && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <span className="text-6xl text-white/80">▶</span>
        </div>
      )}
      {failed && active && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <p className="text-sm text-white/80 bg-black/50 px-4 py-2 rounded-full">这条播不了，上滑下一条</p>
        </div>
      )}

      {/* 右侧操作列 */}
      <div className="absolute right-3 bottom-28 z-10 flex flex-col items-center gap-5" onClick={(e) => e.stopPropagation()}>
        <button aria-label="喜欢" onClick={() => setLiked((v) => !v)} className={cn('text-3xl drop-shadow', liked ? 'text-red-500' : 'text-white')}>
          {liked ? '♥' : '♡'}
        </button>
        <Link href={`/?s=${encodeURIComponent(item.title)}`} className="flex flex-col items-center text-[11px] text-white/90">
          <span className="text-2xl">▦</span>看全集
        </Link>
      </div>

      {/* 底部标题 + 选集 */}
      <div className="absolute inset-x-0 bottom-0 z-10 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-10 bg-gradient-to-t from-black/70 to-transparent" onClick={(e) => e.stopPropagation()}>
        <p className="font-semibold text-[15px] leading-snug pr-14">{item.title}</p>
        {item.remarks && <p className="text-xs text-white/60 mt-1">{item.remarks}</p>}
        {item.episodes.length > 1 && (
          <div className="flex gap-1.5 mt-2.5 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
            {item.episodes.map((e, i) => (
              <button
                key={e.url}
                onClick={() => setEp(i)}
                className={cn('shrink-0 px-2.5 py-1 rounded-full text-xs', i === ep ? 'bg-accent text-white' : 'bg-white/15 text-white/85')}
              >
                {e.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
