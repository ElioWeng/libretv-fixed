'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { upload } from '@vercel/blob/client';
import { Icon } from './icon';
import { useToast } from './toast';
import { db } from '@/lib/db';
import { createOfflineTarget, formatBytes } from '@/lib/offline-library';
import { spacePathnameForTitle, spaceStreamUrl, type SpaceItem } from '@/lib/space';

/** 云端空间内容变更事件（播放看完自动删除后通知列表刷新） */
export const SPACE_UPDATED_EVENT = 'libretv:space-updated';

interface SpaceListResponse {
  items: SpaceItem[];
  usedBytes: number;
  quotaBytes: number;
  ttlDays: number;
}

/**
 * 云端上传空间区块（挂在离线库抽屉顶部）：
 * - 奶龙下载压缩后上传到这里，Ma 在线播（看完自动删）或存到本机离线库断网看；
 * - Ma 也可自己从手机上传视频；
 * - 免费额度 1GB，顶部显示已用/总量，14 天自动过期。
 */
export function SpaceSection({
  active,
  onPlay,
}: {
  /** 抽屉是否打开（打开时才拉列表，省 Blob 操作额度） */
  active: boolean;
  onPlay: (item: SpaceItem) => void;
}) {
  const { toast } = useToast();
  const [items, setItems] = useState<SpaceItem[] | null>(null);
  const [usedBytes, setUsedBytes] = useState(0);
  const [quotaBytes, setQuotaBytes] = useState(0);
  const [error, setError] = useState('');
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/space', { cache: 'no-store' });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as SpaceListResponse;
      setItems(data.items);
      setUsedBytes(data.usedBytes);
      setQuotaBytes(data.quotaBytes);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取失败');
    }
  }, []);

  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);

  useEffect(() => {
    const onUpdated = () => void refresh();
    window.addEventListener(SPACE_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(SPACE_UPDATED_EVENT, onUpdated);
  }, [refresh]);

  const onUploadFile = async (file: File) => {
    const title = file.name.replace(/\.[a-zA-Z0-9]{2,5}$/, '');
    const ext = file.name.match(/\.([a-zA-Z0-9]{2,5})$/)?.[1]?.toLowerCase() || 'mp4';
    setUploadPct(0);
    try {
      await upload(spacePathnameForTitle(title, ext), file, {
        access: 'public',
        handleUploadUrl: '/api/space/upload',
        multipart: true,
        onUploadProgress: ({ percentage }) => setUploadPct(Math.round(percentage)),
      });
      toast(`《${title}》已上传到云端空间`, 'success');
      await refresh();
    } catch (err) {
      toast(`上传失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
    } finally {
      setUploadPct(null);
    }
  };

  const onDelete = async (item: SpaceItem) => {
    if (!window.confirm(`删除云端空间里的《${item.title}》？删了就没了。`)) return;
    try {
      const res = await fetch('/api/space', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: item.url }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast(`《${item.title}》已删除`, 'info');
      await refresh();
    } catch (err) {
      toast(`删除失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
    }
  };

  /** 把云端视频存到本机离线库（之后断网看，不再耗流量） */
  const onSaveOffline = async (item: SpaceItem) => {
    if (savingId) return;
    setSavingId(item.url);
    const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      const existing = (await db.downloads.toArray()).find(
        (t) => t.offline && t.title === item.title && t.status === 'completed'
      );
      if (existing) {
        toast(`《${item.title}》已在本机离线库里`, 'info');
        return;
      }
      const res = await fetch(spaceStreamUrl(item.url));
      if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`);
      const target = createOfflineTarget(id, `${item.title}.mp4`);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) await target.write(value);
      }
      await target.close();
      await db.downloads.put({
        id,
        url: item.url,
        title: item.title,
        format: 'MP4',
        status: 'completed',
        offline: true,
        savedToDisk: true,
        offlineParts: target.parts(),
        offlineBytes: target.bytes(),
        finished: 1,
        total: 1,
        errorNum: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      window.dispatchEvent(new CustomEvent('libretv:downloads-updated'));
      toast(`《${item.title}》已存到本机离线库，断网也能看`, 'success');
    } catch (err) {
      toast(`保存失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="card p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-content">云端空间</p>
        <button
          type="button"
          className="px-2.5 py-1 rounded bg-accent text-white text-xs font-medium disabled:opacity-50"
          disabled={uploadPct !== null}
          onClick={() => fileRef.current?.click()}
        >
          {uploadPct !== null ? `上传中 ${uploadPct}%` : '上传视频'}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="video/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void onUploadFile(file);
          }}
        />
      </div>
      <p className="text-xs text-faint">
        奶龙帮你下载的视频会放这里，在线看完自动删除，也可以存到本机离线库断网看。
        {quotaBytes > 0 ? ` 已用 ${formatBytes(usedBytes)} / ${formatBytes(quotaBytes)}，14 天自动过期。` : ''}
      </p>
      {error && <p className="text-xs text-danger">云端空间读取失败：{error}</p>}
      {items !== null && items.length === 0 && !error && (
        <p className="text-xs text-faint py-2">空间是空的。叫奶龙下载，或点「上传视频」自己传。</p>
      )}
      {items?.map((item) => (
        <div key={item.url} className="flex items-center gap-2 rounded-lg bg-chip/60 px-2.5 py-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm text-content truncate">{item.title}</p>
            <p className="text-xs text-faint">
              {formatBytes(item.size)} · {new Date(item.uploadedAt).toLocaleDateString('zh-CN')} 上传 · 看完自动删
            </p>
          </div>
          <button
            type="button"
            className="px-2.5 py-1 rounded bg-accent text-white text-xs font-medium shrink-0"
            onClick={() => onPlay(item)}
          >
            播放
          </button>
          <button
            type="button"
            className="px-2 py-1 rounded bg-chip hover:bg-hover text-xs text-content shrink-0 disabled:opacity-50"
            disabled={savingId !== null}
            onClick={() => void onSaveOffline(item)}
          >
            {savingId === item.url ? '保存中…' : '存离线库'}
          </button>
          <button
            type="button"
            aria-label="删除云端视频"
            className="p-1.5 rounded bg-chip hover:bg-hover text-content shrink-0"
            onClick={() => void onDelete(item)}
          >
            <Icon name="close" className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
