'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  db,
  removeHistoryAndProgress,
  saveProgress,
  upsertHistory,
  MAX_HISTORY,
} from '@/lib/db';
import { buildContinueWatching, type ContinueWatchingItem } from '@/lib/continue-watching';
import { pullAndMergeProgress, pushDeleteHistory, pushHistoryEntry } from '@/lib/progress-sync';
import { buildWatchUrl, formatTime } from '@/lib/utils';
import { resolveSource, useAppStore } from '@/lib/store';
import { SmartImage } from './smart-image';
import { Icon } from './icon';
import { useToast } from './toast';

/**
 * 首页「继续观看」：读本地观看历史，横向滑动卡片置顶。
 * useLiveQuery 订阅 Dexie：从播放器返回、进度写入、移除后自动刷新。
 * 无记录时整区不渲染，不占位。
 */
export function ContinueWatching() {
  // 打开首页先拉其他设备的进度合并，useLiveQuery 会随 Dexie 变化自动刷新
  useEffect(() => { void pullAndMergeProgress(); }, []);
  const history = useLiveQuery(
    () => db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray(),
    []
  );
  if (!history || history.length === 0) return null;
  const items = buildContinueWatching(history);
  if (items.length === 0) return null;

  return (
    <section aria-label="继续观看" className="mb-8 animate-glass-in glass-in-d3">
      <h2 className="text-lg font-bold text-content mb-3">继续观看</h2>
      <div className="flex gap-3 overflow-x-auto pb-1 -mx-4 px-4 scrollbar-none snap-x">
        {items.map((item, i) => (
          <ContinueCard key={item.entry.id} item={item} index={i} />
        ))}
      </div>
    </section>
  );
}

function ContinueCard({ item, index }: { item: ContinueWatchingItem; index: number }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const { toast } = useToast();
  const [imgFailed, setImgFailed] = useState(false);
  const { entry, resumeIndex, resumePosition, percent } = item;
  const source = resolveSource({ customAPIs, envSources }, entry.sourceKey);

  const href = buildWatchUrl({
    sourceKey: entry.sourceKey,
    vodId: entry.vodId,
    index: resumeIndex,
    title: entry.title,
    sourceUrl: source?.url ?? entry.sourceUrl,
    detail: source?.detail,
    position: resumePosition > 10 ? resumePosition : undefined,
  });

  const remove = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void (async () => {
      const prefix = `${entry.sourceKey}_${entry.vodId}_`;
      const keys = await db.progress.filter((p) => p.key.startsWith(prefix)).primaryKeys();
      await removeHistoryAndProgress(entry.sourceKey, entry.vodId);
      pushDeleteHistory(entry.sourceKey, entry.vodId, keys as string[]);
    })().then(() => {
      toast('已从继续观看移除', 'info', {
        action: {
          label: '撤销',
          onClick: () => {
            void upsertHistory({ ...entry, timestamp: Date.now() }).then(() => {
              pushHistoryEntry({ ...entry, timestamp: Date.now() });
              return saveProgress(
                entry.sourceKey,
                entry.vodId,
                entry.episodeIndex,
                entry.playbackPosition,
                entry.duration
              );
            });
          },
        },
      });
    });
  };

  return (
    <div
      className="relative shrink-0 w-40 sm:w-44 snap-start animate-glass-in"
      style={{ '--glass-in-delay': `${320 + Math.min(index, 8) * 70}ms` } as CSSProperties}
    >
      <Link
        href={href}
        onClick={() => {
          // 点击即同步时间戳，回来时仍排在最前
          upsertHistory({ ...entry, timestamp: Date.now() }).catch(() => {});
        }}
        className="glass-card block overflow-hidden rounded-xl active:scale-[0.98] transition-transform"
        aria-label={`继续观看 ${entry.title} 第 ${resumeIndex + 1} 集`}
      >
        <div className="relative h-24 bg-chip">
          {entry.pic && !imgFailed ? (
            <SmartImage
              url={entry.pic}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt=""
              className="w-full h-full object-cover"
              onExhausted={() => setImgFailed(true)}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-faint">
              <svg className="w-8 h-8" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
                <path d="M8 5.5v13l11-6.5z" />
              </svg>
            </div>
          )}
          {/* 底部进度条：只在有真实总时长时画 */}
          {percent !== null && (
            <div className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
              <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
            </div>
          )}
        </div>
        <div className="p-2.5">
          <div className="text-sm font-medium text-content truncate">{entry.title}</div>
          <div className="text-xs text-faint mt-0.5">
            第 {resumeIndex + 1} 集
            {resumePosition > 10 ? ` · ${formatTime(resumePosition)}` : ''}
          </div>
        </div>
      </Link>
      {/* 移除叉号：32px 热区，玻璃底保证在封面上可辨 */}
      <button
        type="button"
        onClick={remove}
        aria-label={`移除 ${entry.title}`}
        title="移除"
        className="glass absolute right-1.5 top-1.5 w-8 h-8 rounded-full flex items-center justify-center text-content/80 hover:text-danger active:scale-95 transition"
      >
        <Icon name="close" className="w-4 h-4" />
      </button>
    </div>
  );
}
