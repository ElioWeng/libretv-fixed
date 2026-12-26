'use client';

import { useEffect, useRef, useState } from 'react';
import Artplayer from 'artplayer';
import Hls, { type HlsConfig } from 'hls.js';

import { PlaybackRecovery, describeHlsError } from '@/lib/playback-recovery';
import { FIRST_FRAME_TIMEOUT_MS, STALL_PROMPT_MS, skipIntroTarget } from '@/lib/playback-assist';
import { createHlsLoader } from '@/lib/hls-loader';
import {
  getVideoPrefetcher,
  getNextEpisodePrefetcher,
} from '@/lib/video-prefetcher';
import { attachVolumeBoost, type VolumeBoostHandle } from '@/lib/volume-boost';
import { attachVideoEnhance, type VideoEnhanceHandle } from '@/lib/video-enhance';
import { CONTROL_SHOW_CLASS, syncMiniProgressBar } from '@/lib/mini-progress-bar';
import { loadCacheSettings } from '@/lib/video-cache';
import { formatTime } from '@/lib/utils';
import { prefersTouchPointer } from '@/lib/touch-pointer';
import {
  classifySwipe,
  doubleTapSeekTarget,
  isDoubleTap,
  isEdgeStart,
  LONG_PRESS_MS,
  LONG_PRESS_RATE,
  movedBeyondCancel,
  swipeDeltaSeconds,
  swipeTarget,
  tapZone,
  type SwipeDirection,
} from '@/lib/player-gestures';
import {
  findActiveSegment,
  findCrossedEnding,
  resolveSegments,
  SEGMENT_COLORS,
  SEGMENT_LABELS,
  type ResolvedSegment,
  type SkipMark,
  type SkipSegment,
} from '@/lib/skip-marks';
import {
  ART_DEFAULT_CONTROL_HIDE_MS,
  DESKTOP_CONTROL_HIDE_MS,
  TOUCH_CONTROL_HIDE_MS,
} from '@/lib/control-hide';

/** 片段时间统一保留 1 位小数：与面板展示保持一致，避免浮点尾巴 */
const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * 播放器外壳：ArtPlayer + hls.js（旧版 player.js 的 React 化）。
 * 保留：广告分片过滤、自动连播回调、进度回调、快捷键、移动端长按倍速、错误恢复。
 * 移除：DOM 手工操作、watch.html 跳转链、localStorage 状态总线。
 *
 * 关键设计：ArtPlayer 实例只在挂载时创建一次，换集（url 变化）只「切换 HLS 源」
 * 而不销毁重建。否则在「网页全屏（页面全屏）」下整实例重建会丢失全屏上下文、
 * 重建 <video> 元素，触发「黑屏有声」的渲染竞态。
 */

/** 暴露给播放页的读取接口：「记录当前」需要比 5s 节流进度回调更精确的位置 */
export interface PlayerSkipApi {
  getCurrentTime(): number;
  getDuration(): number;
  /** 跳转到指定位置（「试跳」/标记片段起点用） */
  seek(seconds: number): void;
  /** 暂停播放：记录标记前先定格，避免点击到读取之间视频继续走 */
  pause(): void;
  /** 当前是否处于暂停状态 */
  isPaused(): boolean;
}

interface PlayerShellProps {
  url: string;
  title: string;
  adFilter: boolean;
  autoplayNext: boolean;
  /** 当前剧的跳过片段标记（父级按归一化剧名查好后传入，换集/换源不变） */
  skipMark?: SkipMark;
  /**
   * 自动跳过标记的片段：片头/中段跳到片段末尾，片尾（连续播放越过起点）结束本集。
   * 是否连播下一集仍由 autoplayNext 决定。
   */
  autoSkipSegments: boolean;
  /**
   * 音量放大（Web Audio 增益链）：默认 false。
   * 关闭时完全不接入音频链路；播放中改开关由 setBoost 走「直通/增益」切换。
   */
  volumeBoost: boolean;
  /**
   * 4K增强（本地 WebGL 锐化+色彩，非真 4K）：默认 false。
   * 控制栏按钮与设置页共用同一开关（store 持久化记住偏好）。
   */
  videoEnhance: boolean;
  /** 控制栏「4K增强」按钮切换时回调父级写回设置 */
  onToggleVideoEnhance?: (enabled: boolean) => void;
  /**
   * 底部细进度条（默认 true）：控制栏收起后是否在画面底边常驻一条 3px 进度线。
   * 关闭后收起即完全隐藏。类名同步见 lib/mini-progress-bar.ts。
   */
  miniProgressBar?: boolean;
  /** 中段两步态的起点：由页面层持有，面板与快捷键共用同一份状态 */
  pendingStart: number | null;
  /** 更新中段起点；null 表示取消或已消费 */
  onPendingStart: (start: number | null) => void;
  /** 播放器创建/销毁时回调，供播放页读取精确播放位置 */
  onPlayerApi?: (api: PlayerSkipApi | null) => void;
  /** 快捷键（Shift+I/O/S/E）记录片段时回调，由父级做校验与写入 */
  onRecordSegment?: (segment: SkipSegment) => void;
  /** 剧集标识 `${source}:${vodId}:${episodeIndex}`（片段缓存按集淘汰的分组键） */
  episodeKey?: string;
  /** 下一集 m3u8 地址：当前集预取完成后预热下一集前 7 分钟 */
  nextUrl?: string;
  nextEpisodeKey?: string;
  /** 进度恢复：优先 URL position，其次查询该回调（返回 0 表示无记录） */
  getRestorePosition?: () => number | Promise<number>;
  onTimeUpdate?: (position: number, duration: number) => void;
  onEnded?: () => void;
  onPause?: (position: number, duration: number) => void;
  /**
   * 实测画质（视频宽高，像素）。必须带 width：定档按长边，
   * 宽银幕 1920×800 只报 height=800 会被误标 720P。
   * 单码率 m3u8 / 直链的分辨率只能等解码后才知道，播放一次后回写缓存，
   * 下次搜索同一部剧就能直接显示画质，不必再探测。
   */
  onQuality?: (height: number, width?: number) => void;
  /**
   * 请求换源：mode=auto 时父级自动切到下一个可用源（同集续播，有次数上限防循环），
   * mode=manual 时父级打开换源面板。position 为当前播放秒数，换源后从此续播。
   */
  onRequestSwitchSource?: (reason: string, position: number, mode: 'auto' | 'manual') => void;
  /** 控制条上的上一集 / 下一集：不在播放器里也能切集，省得回到页面按钮 */
  onPrevEpisode?: () => void;
  onNextEpisode?: () => void;
  hasPrevEpisode?: boolean;
  hasNextEpisode?: boolean;
}

export function PlayerShell({
  url,
  title,
  adFilter,
  autoplayNext,
  skipMark,
  autoSkipSegments,
  volumeBoost,
  videoEnhance,
  onToggleVideoEnhance,
  miniProgressBar = true,
  pendingStart,
  onPendingStart,
  onPlayerApi,
  onRecordSegment,
  episodeKey,
  nextUrl,
  nextEpisodeKey,
  getRestorePosition,
  onTimeUpdate,
  onEnded,
  onPause,
  onQuality,
  onRequestSwitchSource,
  onPrevEpisode,
  onNextEpisode,
  hasPrevEpisode,
  hasNextEpisode,
}: PlayerShellProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const artRef = useRef<any>(null);
  const hlsRef = useRef<Hls | null>(null);
  const volumeBoostRef = useRef<VolumeBoostHandle | null>(null);
  const videoEnhanceRef = useRef<VideoEnhanceHandle | null>(null);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  // 手势进行中的持续提示（长按倍速/横滑预览）：松手即清，不走 hint 的定时淡出
  const [gesturePreview, setGesturePreview] = useState('');
  // 卡顿/首帧超时提示条：给一键换源入口，而不是只转圈
  const [stallPrompt, setStallPrompt] = useState('');
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstFrameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stallSnoozeUntilRef = useRef(0);
  // 起播前的品牌占位图（沿用旧版 nomedia 素材），实际开始播放后隐藏
  const [showPoster, setShowPoster] = useState(true);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 始终持有最新 props/回调，避免重建播放器
  const propsRef = useRef({
    url, title, adFilter, autoplayNext, skipMark, autoSkipSegments, volumeBoost, videoEnhance, onToggleVideoEnhance, miniProgressBar,
    pendingStart, onPendingStart, onPlayerApi, onRecordSegment,
    episodeKey, nextUrl, nextEpisodeKey,
    getRestorePosition, onTimeUpdate, onEnded, onPause, onQuality, onRequestSwitchSource,
    onPrevEpisode, onNextEpisode, hasPrevEpisode, hasNextEpisode,
  });
  propsRef.current = {
    url, title, adFilter, autoplayNext, skipMark, autoSkipSegments, volumeBoost, videoEnhance, onToggleVideoEnhance, miniProgressBar,
    pendingStart, onPendingStart, onPlayerApi, onRecordSegment,
    episodeKey, nextUrl, nextEpisodeKey,
    getRestorePosition, onTimeUpdate, onEnded, onPause, onQuality, onRequestSwitchSource,
    onPrevEpisode, onNextEpisode, hasPrevEpisode, hasNextEpisode,
  };

  /** 上报实测画质：多次上报取大值由调用方决定，这里只管把拿到的宽高传出去 */
  const reportQuality = (height: number, width?: number) => {
    if (height > 0) propsRef.current.onQuality?.(height, width && width > 0 ? width : undefined);
  };

  // 跨集共享、每次换集重置的播放链路状态
  // 媒体健康度：音频轨可播不代表视频轨正常（「黑屏但有声」的假死态）。
  // 仅当有分片真正进入 MSE buffer 后才视为恢复，错误遮罩才能被清除。
  const mediaHealthyRef = useRef(true);
  const playbackStartedRef = useRef(false);
  // 起播阶段的 video 元素级错误允许自愈重试一次（重建 hls/MSE）
  const videoErrorRetryUsedRef = useRef(false);
  // 进度恢复每集只执行一次（MANIFEST_PARSED 可能因代理回退再次触发）
  const restoredRef = useRef(false);
  // 同集内重建播放链路（广告过滤开关）时用当前播放头覆盖 DB/URL 里的旧进度，
  // 避免切开关就跳回 ?position= 或 5s 节流前的位置。
  const restoreOverrideRef = useRef<number | null>(null);
  // 某些 HLS 源在 MANIFEST_PARSED 时 duration 仍未就绪，延迟到媒体元数据可用后恢复
  const restoreCleanupRef = useRef<(() => void) | null>(null);
  // timeupdate 续跑预取的游标：必须按集清零，否则会沿用上一集的时间戳推迟首次续跑
  const lastPrefetchEnsureRef = useRef(0);
  // setupHls 可能改走代理形式，video:error 重试要用最近一次的地址
  const currentMediaUrlRef = useRef(url);
  // 本集的恢复策略实例：跨直连/代理两级重建共享计数
  const recoveryRef = useRef<PlaybackRecovery | null>(null);
  // 自然播完标记，卸载时不回写进度（避免覆盖「已看完」记录）
  const endedRef = useRef(false);
  // 跳过片段：每集已处理的片段（按 type:start 去重），换集时重置（见 loadEpisode）
  const handledSegmentsRef = useRef<Set<string>>(new Set());
  // 被「撤销」过的片段：本集不再自动跳（否则撤回到片段内会被立刻再跳走），但仍保留提示按钮
  const suppressedAutoRef = useRef<Set<string>>(new Set());
  // 上一次 timeupdate 的位置：用于区分「连续播放越过片尾」与「拖动进度条」
  const lastSampleRef = useRef(0);
  // 跳过按钮提示；用 ref 比较，避免 timeupdate 每 250ms 触发重渲染
  const [skipPrompt, setSkipPrompt] = useState<ResolvedSegment | null>(null);
  // 通用「跳过片头」按钮（Ma 2026-12-25）：未标记片头的剧，开头 170 秒内右下角显示，点一下 +85 秒
  const [showIntroSkip, setShowIntroSkip] = useState(false);
  const showIntroSkipRef = useRef(false);
  const skipPromptRef = useRef<ResolvedSegment | null>(null);
  // 刚跳过的片段：给一个撤销窗口，误标导致跳掉正片时不必手动拖回去
  const [undoSkip, setUndoSkip] = useState<{ from: number; segment: ResolvedSegment } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 拖动进度条预览：目标时间气泡 + 画面小图（隐藏的第二个 video seek 抓帧，
  // 抓不到就只显示时间，优雅降级不报错）
  const [seekPreview, setSeekPreview] = useState<{ left: number; bottom: number; time: number } | null>(null);
  const [seekFrameReady, setSeekFrameReady] = useState(false);
  const seekCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewHlsRef = useRef<Hls | null>(null);
  const previewUrlRef = useRef('');
  const previewPendingRef = useRef<number | null>(null);
  const previewLastSeekRef = useRef(0);

  /** 销毁预览抓帧引擎（换集/卸载时） */
  const destroySeekPreviewEngine = () => {
    previewHlsRef.current?.destroy();
    previewHlsRef.current = null;
    const v = previewVideoRef.current;
    if (v) {
      v.removeAttribute('src');
      v.load();
    }
    previewVideoRef.current = null;
    previewUrlRef.current = '';
    previewPendingRef.current = null;
    setSeekFrameReady(false);
  };

  /** 把预览 video 当前帧画到气泡 canvas（cover 裁切）；失败静默（只显示时间） */
  const drawSeekFrame = () => {
    const v = previewVideoRef.current;
    const canvas = seekCanvasRef.current;
    if (!v || !canvas || v.videoWidth === 0) return;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const cw = canvas.width;
      const ch = canvas.height;
      const scale = Math.max(cw / v.videoWidth, ch / v.videoHeight);
      const w = v.videoWidth * scale;
      const h = v.videoHeight * scale;
      ctx.drawImage(v, (cw - w) / 2, (ch - h) / 2, w, h);
      setSeekFrameReady(true);
    } catch {
      /* 跨源等异常：保持只显示时间 */
    }
  };

  /**
   * 请求预览帧：懒创建隐藏 video（HLS 用独立低码率 hls 实例，mp4/原生 HLS 直连），
   * seek 节流 250ms，seeking 中只记最新目标，seeked 后补跳。
   */
  const requestSeekFrame = (target: number) => {
    const mediaUrl = currentMediaUrlRef.current || propsRef.current.url;
    if (!mediaUrl || !Number.isFinite(target)) return;
    if (!previewVideoRef.current || previewUrlRef.current !== mediaUrl) {
      destroySeekPreviewEngine();
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.setAttribute('aria-hidden', 'true');
      previewVideoRef.current = v;
      previewUrlRef.current = mediaUrl;
      v.addEventListener('seeked', () => {
        drawSeekFrame();
        const pending = previewPendingRef.current;
        previewPendingRef.current = null;
        if (pending !== null && Math.abs(pending - v.currentTime) > 1) {
          previewLastSeekRef.current = Date.now();
          try { v.currentTime = pending; } catch { /* 忽略 */ }
        }
      });
      const isHls = /\.m3u8(\?|$)/i.test(mediaUrl) || mediaUrl.includes('/api/proxy');
      if (isHls && Hls.isSupported()) {
        const hls = new Hls({
          maxBufferLength: 8,
          maxMaxBufferLength: 16,
          startLevel: 0,
          capLevelToPlayerSize: false,
        });
        previewHlsRef.current = hls;
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          // 预览只要最低码率，省流量也快
          try { hls.currentLevel = 0; } catch { /* 忽略 */ }
        });
        hls.loadSource(mediaUrl);
        hls.attachMedia(v);
      } else {
        // mp4 直链 / iOS 原生 HLS
        v.src = mediaUrl;
      }
    }
    const v = previewVideoRef.current;
    if (!v) return;
    const now = Date.now();
    if (v.seeking || now - previewLastSeekRef.current < 250) {
      previewPendingRef.current = target;
      return;
    }
    previewLastSeekRef.current = now;
    try {
      v.currentTime = target;
      // iOS 原生 HLS 暂停态 seek 可能不渲染帧：静音短暂播放再暂停触发出帧
      if (v.paused) void v.play().then(() => { v.pause(); drawSeekFrame(); }).catch(() => {});
    } catch {
      /* 忽略，降级只显示时间 */
    }
  };

  /**
   * iPhone Safari 无元素全屏，原生全屏走 video.webkitEnterFullscreen（系统播放器），
   * canvas 增强不在其中。增强开启时全屏改走网页全屏；桌面/Android 元素全屏
   * 包含 canvas，不拦截。
   */
  const prefersWebFullscreen = (): boolean => {
    if (!propsRef.current.videoEnhance) return false;
    const video = artRef.current?.video as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | undefined;
    return !document.fullscreenEnabled && typeof video?.webkitEnterFullscreen === 'function';
  };

  const showHint = (text: string) => {
    setHint(text);
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => setHint(''), 2500);
  };

  const clearStallTimers = () => {
    if (stallTimerRef.current) clearTimeout(stallTimerRef.current);
    if (firstFrameTimerRef.current) clearTimeout(firstFrameTimerRef.current);
    stallTimerRef.current = null;
    firstFrameTimerRef.current = null;
  };

  /** 起播计时：首帧超时未 playing 就提示换源（每集 loadEpisode 时重启） */
  const armFirstFrameTimer = () => {
    if (firstFrameTimerRef.current) clearTimeout(firstFrameTimerRef.current);
    firstFrameTimerRef.current = setTimeout(() => {
      if (!playbackStartedRef.current && !endedRef.current) {
        setStallPrompt('加载超时，当前源可能不可用');
      }
    }, FIRST_FRAME_TIMEOUT_MS);
  };

  /** 请求换源（带当前秒数续播）；无父级回调时退回错误遮罩 */
  const requestSwitch = (reason: string, mode: 'auto' | 'manual') => {
    setStallPrompt('');
    const pos = artRef.current?.currentTime;
    propsRef.current.onRequestSwitchSource?.(
      reason,
      typeof pos === 'number' && Number.isFinite(pos) ? pos : 0,
      mode
    );
  };

  // 片段缓存开启时调大 hls.js 自身缓冲，缓冲之外的空窗由预取器补齐
  const buildHlsConfig = (): Partial<HlsConfig> => {
    const p = propsRef.current;
    const cacheSettings = loadCacheSettings();
    const cacheEnabled = cacheSettings.enabled && !!p.episodeKey;
    return {
      debug: false,
      enableWorker: true,
      backBufferLength: 90,
      maxBufferLength: cacheEnabled ? 120 : 30,
      maxMaxBufferLength: cacheEnabled ? 600 : 60,
      maxBufferSize: (cacheEnabled ? 90 : 30) * 1000 * 1000,
      maxBufferHole: 0.5,
      fragLoadingMaxRetry: 6,
      fragLoadingRetryDelay: 1000,
      manifestLoadingMaxRetry: 3,
      manifestLoadingRetryDelay: 1000,
      startLevel: -1,
      abrEwmaDefaultEstimate: 500_000,
      appendErrorMaxRetry: 5,
      // 组合 loader：广告过滤（blockAd 随设置）+ 片段缓存命中（cacheEnabled）
      loader: createHlsLoader(Hls, { blockAd: p.adFilter }) as unknown as HlsConfig['loader'],
    };
  };

  // 当前集预取（episodeKey 缺省 = 关闭，见 ensure 内部 settings.enabled 判断）
  const ensurePrefetch = (mediaUrl: string, currentTime: number, horizonSeconds?: number) => {
    const p = propsRef.current;
    if (!p.episodeKey) return;
    getVideoPrefetcher().ensure({
      m3u8Url: mediaUrl,
      currentTime,
      episodeKey: p.episodeKey,
      horizonSeconds,
      onProgress: (stats) => {
        // 当前集预取完成且存在下一集：用独立预取器预热下一集前 7 分钟
        if (stats.state === 'done' && p.nextUrl && p.nextEpisodeKey) {
          getNextEpisodePrefetcher().ensure({
            m3u8Url: p.nextUrl,
            currentTime: 0,
            episodeKey: p.nextEpisodeKey,
            horizonSeconds: 420,
          });
        }
      },
    });
  };

  /** 切换提示状态；值相同直接返回，避免 timeupdate 高频 setState */
  const updateSkipPrompt = (next: ResolvedSegment | null) => {
    const prev = skipPromptRef.current;
    const same =
      prev === next ||
      (prev !== null &&
        next !== null &&
        prev.type === next.type &&
        prev.start === next.start &&
        prev.end === next.end);
    if (same) return;
    skipPromptRef.current = next;
    setSkipPrompt(next);
  };

  /** 片段去重键：按类型 + 起点，同一集内每段只处理一次 */
  const segmentKey = (s: ResolvedSegment) => `${s.type}:${s.start}`;

  /** 进度条区间可视化：在进度条轨道叠加半透明色带（颜色与面板图例共用 SEGMENT_COLORS） */
  const renderSkipMarks = () => {
    const art = artRef.current;
    const progress = art?.template.$progress;
    if (!progress) return;
    progress.querySelectorAll('[data-skip-segment]').forEach((el: Element) => el.remove());
    const duration = art.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const segments = resolveSegments(propsRef.current.skipMark, duration);
    for (const seg of segments) {
      const el = document.createElement('div');
      el.dataset.skipSegment = '1';
      el.title = `跳过${SEGMENT_LABELS[seg.type]}`;
      const left = (seg.start / duration) * 100;
      const width = Math.max(0.4, ((seg.end - seg.start) / duration) * 100);
      el.style.cssText = `position:absolute;left:${left}%;width:${width}%;top:0;bottom:0;background:${SEGMENT_COLORS[seg.type]};pointer-events:none;`;
      progress.appendChild(el);
    }
  };

  /**
   * 跳到片段末尾并续跑预取；同步 lastSampleRef，避免下一拍被误判为「连续越过片尾」。
   * 返回是否成功：媒体未就绪导致赋值失败时返回 false，调用方不置已处理标记，
   * 下一次 timeupdate 会重新判定（保证「可重试」）。
   */
  const skipTo = (seconds: number): boolean => {
    const art = artRef.current;
    if (!art || !Number.isFinite(seconds) || seconds < 0) return false;
    try {
      art.currentTime = seconds;
    } catch {
      return false;
    }
    lastSampleRef.current = seconds;
    ensurePrefetch(currentMediaUrlRef.current, seconds);
    return true;
  };

  /** 记录一次跳过（跳转前的位置）：给 12s 撤销窗口，误标导致跳掉正片时不用手动拖回去 */
  const rememberSkip = (from: number, segment: ResolvedSegment) => {
    setUndoSkip({ from, segment });
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    undoTimerRef.current = setTimeout(() => setUndoSkip(null), 12_000);
  };

  const undoLastSkip = () => {
    const last = undoSkip;
    if (!last) return;
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    // 撤销后把片段从「已处理」移除（按钮会重新出现），同时本集不再自动跳它：
    // 否则回到片段内会被下一次 timeupdate 立刻再跳走，形成"撤销→又被跳过"的死循环
    handledSegmentsRef.current.delete(segmentKey(last.segment));
    suppressedAutoRef.current.add(segmentKey(last.segment));
    skipTo(last.from);
    setUndoSkip(null);
    showHint('已撤回跳过');
  };

  /**
   * 跳过片尾：与自然播完共用 onEnded 链路（清进度 + 依 autoplayNext 连播下一集）。
   * endedRef 置 true 同时阻止 video:ended 重复回调，也避免卸载时把片尾进度回写。
   */
  const finishBySkip = (ending?: ResolvedSegment) => {
    const art = artRef.current;
    if (ending) handledSegmentsRef.current.add(segmentKey(ending));
    endedRef.current = true;
    updateSkipPrompt(null);
    setUndoSkip(null);
    try {
      art?.pause();
    } catch {
      /* 忽略 */
    }
    showHint('已跳过片尾');
    propsRef.current.onEnded?.();
  };

  /** mp4/webm 等直链交给原生 video，不经过 hls.js（直播播放器已有同样分支） */
  const isNativeMediaUrl = (url: string): boolean =>
    /\.(mp4|m4v|mov|webm|ogv|ogg)(?:[?#]|$)/i.test(url.split(/[?#]/, 1)[0]);

  /** 进度恢复监听：HLS 与原生直链共用，重建链路时只挂一份 */
  const attachRestoreListeners = (video: HTMLVideoElement, mediaUrl: string): (() => void) => {
    restoreCleanupRef.current?.();
    restoreCleanupRef.current = null;
    let restoreInFlight = false;
    const restoreAndStart = async () => {
      if (restoredRef.current || restoreInFlight) return;

      // MANIFEST_PARSED 早于 loadedmetadata 的 HLS 源很常见；没有有效时长时
      // 先不消费 restoredRef，等 loadedmetadata/durationchange 后再重试。
      const duration = artRef.current?.duration || video.duration || 0;
      if (!Number.isFinite(duration) || duration <= 0) return;

      restoreInFlight = true;
      try {
        // 同集重建（广告过滤开关）时用当前播放头，不用 DB/URL 里的旧位置
        const override = restoreOverrideRef.current;
        const saved = override ?? (await propsRef.current.getRestorePosition?.()) ?? 0;
        if (override !== null) restoreOverrideRef.current = null;
        const currentDuration = artRef.current?.duration || video.duration || duration;
        let prefetchAnchor = video.currentTime;
        if (saved > 10 && Number.isFinite(currentDuration) && saved < currentDuration - 2) {
          if (artRef.current) artRef.current.currentTime = saved;
          prefetchAnchor = saved;
          showHint(`已从 ${formatTime(saved)} 继续播放`);
        }
        restoredRef.current = true;
        restoreCleanupRef.current?.();
        restoreCleanupRef.current = null;
        if (!isNativeMediaUrl(mediaUrl)) ensurePrefetch(mediaUrl, prefetchAnchor);
        video.play().catch(() => {});
      } catch {
        // IndexedDB 读取失败时不阻塞播放，后续事件仍可再次尝试恢复。
      } finally {
        restoreInFlight = false;
      }
    };

    const restoreEvents = ['loadedmetadata', 'durationchange', 'canplay'] as const;
    const onRestoreEvent = () => { void restoreAndStart(); };
    restoreEvents.forEach((event) => video.addEventListener(event, onRestoreEvent));
    restoreCleanupRef.current = () => {
      restoreEvents.forEach((event) => video.removeEventListener(event, onRestoreEvent));
    };
    return () => { void restoreAndStart(); };
  };

  /**
   * 初始化/切换播放链路。HLS 走 hls.js；mp4/webm 直链走原生 video。
   * allowProxyFallback：直连致命网络错误（CORS/防盗链/分片被拒）时，
   * 自动改走同源 cookie 鉴权的 /api/proxy 重试一次。
   * 注意：不销毁 ArtPlayer，只重建播放链路，从而保留网页全屏等播放器状态。
   */
  const setupHls = (video: HTMLVideoElement, mediaUrl: string, allowProxyFallback: boolean) => {
    restoreCleanupRef.current?.();
    restoreCleanupRef.current = null;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    currentMediaUrlRef.current = mediaUrl;
    const triggerRestore = attachRestoreListeners(video, mediaUrl);

    if (isNativeMediaUrl(mediaUrl)) {
      video.src = mediaUrl;
      video.load();
      video.play().catch(() => {});
      return;
    }

    const hls = new Hls(buildHlsConfig());
    hlsRef.current = hls;
    hls.loadSource(mediaUrl);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      recoveryRef.current?.markHealthy();
      // master playlist 的档位宽高：多码率源在这里就能拿到上限，按长边选最高档整对上报
      const levels = hls.levels.filter(
        (level) => typeof level.height === 'number' && level.height > 0
      );
      if (levels.length > 0) {
        const best = levels.reduce((a, b) =>
          Math.max(b.width || 0, b.height) > Math.max(a.width || 0, a.height) ? b : a
        );
        reportQuality(best.height, best.width);
      }
      // 进度恢复复用媒体事件那套：duration 未就绪时不消费标记，挂事件重试
      triggerRestore();
    });
    // 播放链路恢复（FRAG_LOADED / MANIFEST_PARSED）：静默窗外清零连续失败计数
    hls.on(Hls.Events.FRAG_LOADED, () => recoveryRef.current?.markHealthy());
    // 单码率源在 MANIFEST 阶段拿不到 height（清单尚未解析），这里补一次。
    // 注意 data.level 是档位下标，分辨率在 levelInfo 上
    hls.on(Hls.Events.LEVEL_LOADED, (_evt, data) => {
      const height = data.levelInfo?.height;
      if (typeof height === 'number') reportQuality(height, data.levelInfo?.width);
    });
    // 分片真正进入 MSE buffer 才算媒体恢复：此时视频轨可渲染，错误态可解除
    hls.on(Hls.Events.FRAG_BUFFERED, () => {
      mediaHealthyRef.current = true;
    });

    hls.on(Hls.Events.ERROR, (_evt, data) => {
      if (!data.fatal) return;
      const recovery = recoveryRef.current;
      if (!recovery) return;
      const decision = recovery.onFatal(data.type, data.details);
      switch (decision.action) {
        case 'ignore':
          break;
        case 'retry': {
          // 前两次重试保留直连；达到退避阈值或清单级错误时升级为代理形式
          // （同源 cookie 鉴权，规避 CORS/防盗链/分片被拒）
          if (
            allowProxyFallback &&
            !mediaUrl.startsWith('/api/proxy') &&
            (decision.attempt >= 2 || data.details === 'manifestLoadError')
          ) {
            showHint('直连失败，改用代理重试...');
            setupHls(video, `/api/proxy?url=${encodeURIComponent(mediaUrl)}`, false);
            return;
          }
          showHint(`${decision.reason}（第 ${decision.attempt} 次）...`);
          recovery.schedule(decision.delayMs, () => hls.startLoad());
          break;
        }
        case 'recover-media': {
          showHint(`${decision.reason}（第 ${decision.attempt} 次）...`);
          if (decision.swapAudio) hls.swapAudioCodec?.();
          hls.recoverMediaError();
          break;
        }
        case 'switch-source': {
          // 覆盖播放开始后的场景：起播失败走 setError 遮罩；
          // 播放中失败走回调弹换源面板（父级未提供回调时同样 setError）
          const message = `${describeHlsError(data.type, data.details)}：${decision.reason}`;
          showHint(`${message}，正在自动换源...`);
          if (!playbackStartedRef.current) {
            setError(`视频加载失败，${message}`);
          }
          // 自动切到下一个可用源（父级有次数上限，超限改弹手动面板）
          requestSwitch(decision.reason, 'auto');
          break;
        }
      }
    });
  };

  /** 换集：重置每集状态并切换到新 HLS 源（不重建 ArtPlayer）。 */
  const loadEpisode = (targetUrl: string, restorePosition?: number) => {
    if (!targetUrl) return;
    // 未传覆盖值即清掉上一次的临时位置，避免跨集误用
    restoreOverrideRef.current = typeof restorePosition === 'number' && Number.isFinite(restorePosition)
      ? restorePosition
      : null;
    mediaHealthyRef.current = true;
    playbackStartedRef.current = false;
    videoErrorRetryUsedRef.current = false;
    restoredRef.current = false;
    lastPrefetchEnsureRef.current = 0;
    // 跳过片段按集重置：上一集已处理过不意味新一集也处理过
    handledSegmentsRef.current.clear();
    suppressedAutoRef.current.clear();
    lastSampleRef.current = 0;
    endedRef.current = false;
    updateSkipPrompt(null);
    setUndoSkip(null);
    recoveryRef.current = new PlaybackRecovery();
    clearStallTimers();
    setStallPrompt('');
    stallSnoozeUntilRef.current = 0;
    armFirstFrameTimer();
    // 换集时清掉上一集的预取窗口，避免带宽被旧集占用
    getVideoPrefetcher().stop();
    setError('');
    setShowPoster(true);
    const art = artRef.current;
    if (!art) return;
    setupHls(art.video, targetUrl, true);
  };

  // —— 创建播放器（仅一次，挂载即创建） ——
  useEffect(() => {
    if (!containerRef.current || !propsRef.current.url) return;
    const initialUrl = propsRef.current.url;
    // ArtPlayer 默认 3 秒才隐藏控制栏；桌面失去鼠标悬停后缩短为 0.8 秒。
    // 触屏没有 hover，自动隐藏会让按钮来不及点（issue #937）：改为常驻，
    // 由「点按视频 toggle」收起。CONTROL_HIDE_TIME 是 static，创建后修改立即生效。
    const touchPointer = prefersTouchPointer();
    Artplayer.CONTROL_HIDE_TIME = touchPointer ? TOUCH_CONTROL_HIDE_MS : DESKTOP_CONTROL_HIDE_MS;

    // 初始化每集状态
    mediaHealthyRef.current = true;
    playbackStartedRef.current = false;
    videoErrorRetryUsedRef.current = false;
    restoredRef.current = false;
    recoveryRef.current = new PlaybackRecovery();
    endedRef.current = false;
    handledSegmentsRef.current.clear();
    suppressedAutoRef.current.clear();
    lastSampleRef.current = 0;

    let lastSave = 0;

    const art = new Artplayer({
      container: containerRef.current,
      url: initialUrl,
      type: 'm3u8',
      volume: 0.8,
      autoplay: true,
      pip: true,
      autoMini: true,
      screenshot: true,
      setting: true,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      fullscreenWeb: true,
      // 恒传 true，不跟设置项走：库的 miniProgressBar 插件只在构造时注册、运行时不可换，
      // 而它正是「控制栏显示时摘掉 art-mini-progress-bar」的唯一维护者。设置项只负责
      // 「关掉时不保留类名」（见下方 control 监听 + 开关变化的 useEffect）。
      // 若这里按设置传 false，播放中把开关拨回「开」就没人再管这个类名，只能手动挂类，
      // 而挂上去就会常驻——同组 CSS 会连带关掉底部渐变遮罩与进度圆点（实测过）。
      miniProgressBar: true,
      mutex: true,
      backdrop: true,
      playsInline: true,
      airplay: true,
      hotkey: false,
      // 关掉库自带手势（横滑实时 seek、双击任意处暂停）：移动端手势统一走
      // 下方自研层（双击分区/长按2倍速/横滑松手跳转/边缘安全区），避免双份冲突
      gesture: false,
      fastForward: false,
      theme: '#2563eb',
      lang: navigator.language.toLowerCase().startsWith('zh') ? 'zh-cn' : 'en',
      moreVideoAttr: { crossOrigin: 'anonymous', playsInline: true },
      // 上/下集放在播放键右侧：换集是看剧最高频的动作，不该让用户滚回页面下方找按钮
      controls: [
        {
          name: 'prev-episode',
          index: 11,
          position: 'left',
          html: '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"><path fill="currentColor" d="M6 6h2v12H6V6zm3.5 6l8.5 6V6l-8.5 6z"/></svg>',
          tooltip: '上一集 (Alt+←)',
          click: () => {
            if (propsRef.current.hasPrevEpisode) propsRef.current.onPrevEpisode?.();
          },
        },
        {
          name: 'next-episode',
          index: 12,
          position: 'left',
          html: '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"><path fill="currentColor" d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>',
          tooltip: '下一集 (Alt+→)',
          click: () => {
            if (propsRef.current.hasNextEpisode) propsRef.current.onNextEpisode?.();
          },
        },
        {
          // +85秒跳过片头：一键快进常见片头长度，不超过时长末尾
          name: 'skip-intro',
          index: 0,
          position: 'right',
          html: '<span style="font-size:12px;font-weight:600;padding:0 2px;">+85秒</span>',
          tooltip: '跳过片头（快进85秒）',
          click: () => {
            const art = artRef.current;
            if (!art) return;
            const target = skipIntroTarget(art.currentTime, art.duration);
            if (skipTo(target)) showHint('已跳过片头（+85秒）');
          },
        },
        {
          // 4K增强：本地锐化+色彩（非真 4K，源最高 1080P），每个视频可随时开关，
          // 偏好存设置。开启态高亮由下方 useEffect 同步样式。
          name: 'video-enhance',
          index: 1,
          position: 'right',
          html: '<span style="font-size:12px;font-weight:600;letter-spacing:0.02em;padding:0 2px;">4K增强</span>',
          tooltip: '4K增强（本地锐化，非真4K）',
          click: () => {
            const next = !propsRef.current.videoEnhance;
            propsRef.current.onToggleVideoEnhance?.(next);
            showHint(next ? '4K增强已开启（网页全屏有效）' : '4K增强已关闭');
          },
        },
      ],
      customType: {
        m3u8: (video: HTMLVideoElement, mediaUrl: string) => {
          setupHls(video, mediaUrl, true);
        },
      },
    });
    artRef.current = art;
    armFirstFrameTimer();

    // 音量放大：起播后（src 已就绪）才挂 Web Audio 增益图，避免空 src / CORS 误判。
    // 默认关闭（设置项 volumeBoost）：不接入时完全不碰音频链路。
    // 纯附加：不改动 ArtPlayer 的 volume/滑块/快捷键；失败时原样播放。
    art.on('video:playing', () => {
      if (!propsRef.current.volumeBoost) return;
      if (!volumeBoostRef.current) {
        volumeBoostRef.current = attachVolumeBoost(art.video);
      }
    });

    // 底部细进度条：库插件先按 control 事件挂/摘类，我们紧随其后把类名收敛到
    // 「设置开启 且 控制栏已收起」这一个目标态。本监听注册在构造之后，同一次事件里
    // 跑在插件处理器后面，所以关闭态下刚挂上的类会立刻被摘掉，收起后什么都不留。
    art.on('control', (show: boolean) => {
      syncMiniProgressBar(art.template?.$player?.classList, {
        enabled: propsRef.current.miniProgressBar,
        controlsShown: show,
      });
    });

    // 进度条区间可视化：初始渲染一次，换集 duration 变化时重绘
    renderSkipMarks();
    art.on('video:durationchange', renderSkipMarks);
    // 全屏切换 / 播放器尺寸变化会重建控件，色带随之被清掉，这里补一次重绘
    art.on('fullscreen', renderSkipMarks);
    art.on('fullscreenWeb', renderSkipMarks);
    art.on('resize', renderSkipMarks);

    /**
     * 倍速跨集保持（issue #955）。
     *
     * 换源会让媒体元素重新走一遍 load 算法，而该算法只动一个播放属性：
     * `playbackRate = defaultPlaybackRate`。所以只要让 defaultPlaybackRate 始终
     * 等于用户选的倍速，这次「归位」就变成空操作——而且一次覆盖全部重载路径：
     * 换集、直连失败转代理、video:error 重建，以及 hls.js 内部
     * recoverMediaError 的 detach/attach（那条路径不经过 setupHls，只在
     * loadEpisode 里补写 playbackRate 是够不着的）。
     *
     * 判断依据：归位时新值必然等于 defaultPlaybackRate，跳过即可。必须跳过——
     * 归位确实会派发 ratechange，无差别同步会把默认值自己写成 1，机制当场失效。
     */
    art.on('video:ratechange', () => {
      const video = art.video;
      if (video && video.playbackRate !== video.defaultPlaybackRate) {
        video.defaultPlaybackRate = video.playbackRate;
      }
    });

    // 播放页「记录当前」需要精确时间：不能依赖 5s 节流的 onTimeUpdate
    propsRef.current.onPlayerApi?.({
      getCurrentTime: () => {
        const current = artRef.current?.currentTime;
        return typeof current === 'number' && Number.isFinite(current) ? current : 0;
      },
      getDuration: () => {
        const duration = artRef.current?.duration;
        return typeof duration === 'number' && Number.isFinite(duration) ? duration : 0;
      },
      seek: (seconds) => {
        if (!Number.isFinite(seconds) || seconds < 0) return;
        try {
          artRef.current.currentTime = seconds;
        } catch {
          /* 忽略 */
        }
      },
      pause: () => {
        try {
          artRef.current?.pause();
        } catch {
          /* 忽略 */
        }
      },
      isPaused: () => artRef.current?.video?.paused ?? true,
    });

    /**
     * 读解码后的真实分辨率。
     * 单码率 m3u8 / mp4 直链的清单里没有画质字段，服务端无论如何探测不到，
     * 只有 video 元素的 videoHeight 是真的——这是「播放一次即记住画质」链路的唯一数据源。
     * loadedmetadata 在部分浏览器上 videoHeight 仍为 0，因此 resize / canplay / playing
     * 各补一次机会，不能只赌单一事件时机。
     */
    const reportVideoHeight = () => {
      const height = art.video?.videoHeight;
      const width = art.video?.videoWidth;
      if (typeof height === 'number' && height > 0) reportQuality(height, width);
    };
    art.on('video:loadedmetadata', reportVideoHeight);
    art.on('video:canplay', reportVideoHeight);
    // resize 不在 ArtPlayer 的视频事件转发表里，直接挂原生事件
    art.video?.addEventListener('resize', reportVideoHeight);

    art.on('video:loadedmetadata', () => {
      // ArtPlayer 运行时支持 title 选项（类型定义未覆盖），用于界面标题展示
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (art as any).title = propsRef.current.title;
      } catch { /* 忽略 */ }
    });

    art.on('video:playing', () => {
      playbackStartedRef.current = true;
      if (firstFrameTimerRef.current) clearTimeout(firstFrameTimerRef.current);
      if (stallTimerRef.current) clearTimeout(stallTimerRef.current);
      setStallPrompt('');
      setShowPoster(false);
      // 仅在媒体真正恢复（有分片进入 buffer）后清错误遮罩：
      // 否则「视频轨挂了、音频轨先播出来」时会清掉遮罩，留下黑屏假死态
      if (mediaHealthyRef.current) setError('');
      reportVideoHeight();
    });
    art.on('video:error', () => {
      mediaHealthyRef.current = false;
      // 起播阶段的 video 元素级错误（MSE/解码偶发失败）：重建一次播放链路自愈，
      // 而不是直接钉死错误遮罩——重建后视频轨重新 append，黑屏有声即可解除
      if (!playbackStartedRef.current && !videoErrorRetryUsedRef.current) {
        videoErrorRetryUsedRef.current = true;
        showHint('播放异常，正在重试...');
        setupHls(art.video, currentMediaUrlRef.current, true);
        return;
      }
      setError('视频播放失败，请尝试其他视频源');
    });
    art.on('video:timeupdate', () => {
      const now = Date.now();
      if (now - lastSave > 5000) {
        lastSave = now;
        propsRef.current.onTimeUpdate?.(art.currentTime, art.duration);
      }
      // 每 30s 续跑一次前向预取窗口（ensure 幂等，窗口未覆盖足够余量才会重建）
      if (now - lastPrefetchEnsureRef.current > 30_000) {
        lastPrefetchEnsureRef.current = now;
        // 用 currentMediaUrlRef（代理回退后的实际地址）：否则预取的 key 与
        // loader 读取的 key 不一致，缓存永不命中且直连 fetch 白耗流量
        ensurePrefetch(currentMediaUrlRef.current, art.currentTime);
      }

      // —— 跳过片段判定 ——
      const p = propsRef.current;
      const current = art.currentTime;
      const duration = art.duration;
      const previous = lastSampleRef.current;
      lastSampleRef.current = current;
      const segments = resolveSegments(p.skipMark, duration);

      // 结尾片段：只认连续播放越过起点；拖动进度条、刚写入标记、进度恢复造成的大跳变
      // 都不自动结束，只显示按钮由用户决定。是否结束由合并后的 autoSkipSegments 控制
      // （片头/中段跳段，片尾结束本集，是否连播下一集仍看 autoplayNext）。
      if (
        p.autoSkipSegments &&
        restoredRef.current &&
        playbackStartedRef.current &&
        findCrossedEnding(segments, previous, current)
      ) {
        const ending = segments.find(
          (s) => s.type === 'ending' && previous < s.start && current >= s.start
        );
        finishBySkip(ending);
        return;
      }

      // 片头/中段片段：命中则自动跳到末尾（同一类操作，共用 autoSkipSegments 开关）；
      // 已处理过的片段本集不再反复拉扯。
      const active = findActiveSegment(segments, current);
      if (
        active &&
        active.type !== 'ending' &&
        p.autoSkipSegments &&
        !handledSegmentsRef.current.has(segmentKey(active)) &&
        !suppressedAutoRef.current.has(segmentKey(active)) &&
        restoredRef.current &&
        playbackStartedRef.current
      ) {
        if (skipTo(active.end)) {
          handledSegmentsRef.current.add(segmentKey(active));
          rememberSkip(current, active);
          showHint(active.type === 'opening' ? '已跳过片头' : '已跳过中段');
        }
      }

      // 按钮提示：当前落在某个未处理片段内（结尾片段显示「跳过片尾」）
      const prompt =
        active && !handledSegmentsRef.current.has(segmentKey(active)) ? active : null;
      updateSkipPrompt(prompt);
      const intro = !prompt && current > 3 && current < 170 && art.duration > 600;
      if (intro !== showIntroSkipRef.current) {
        showIntroSkipRef.current = intro;
        setShowIntroSkip(intro);
      }
    });
    art.on('video:seeked', () => {
      ensurePrefetch(currentMediaUrlRef.current, art.currentTime);
      // seek 是用户主动行为：拉平采样基准，避免下一拍被误判为「连续越过片尾」。
      // 暂停中 seek 不会触发 timeupdate，这里也同步刷新按钮的显隐。
      const current = art.currentTime;
      lastSampleRef.current = current;
      const segments = resolveSegments(propsRef.current.skipMark, art.duration);
      const active = findActiveSegment(segments, current);
      const prompt =
        active && !handledSegmentsRef.current.has(segmentKey(active)) ? active : null;
      updateSkipPrompt(prompt);
      const intro = !prompt && current > 3 && current < 170 && art.duration > 600;
      if (intro !== showIntroSkipRef.current) {
        showIntroSkipRef.current = intro;
        setShowIntroSkip(intro);
      }
    });
    art.on('video:pause', () => {
      // 跳过片尾会主动 pause：此时已按「看完」处理，不能再把片尾位置写回进度
      if (!endedRef.current) propsRef.current.onPause?.(art.currentTime, art.duration);
      // 暂停 = 预取黄金窗口：解除限速并无限铺满整集（用户主动行为，带宽占用可接受）
      // waiting 触发的限速在此解除，否则黄金窗口会被 500ms 轮询冻结
      getVideoPrefetcher().setThrottled(false);
      ensurePrefetch(currentMediaUrlRef.current, art.currentTime, 0);
    });
    art.on('video:waiting', () => {
      // 卡顿：预取临时让出带宽给播放
      getVideoPrefetcher().setThrottled(true);
      // 持续 buffering 超阈值给出明显提示 + 一键换源（暂停/未起播不算卡顿）
      if (playbackStartedRef.current && !art.video?.paused && Date.now() > stallSnoozeUntilRef.current) {
        if (stallTimerRef.current) clearTimeout(stallTimerRef.current);
        stallTimerRef.current = setTimeout(() => {
          if (!art.video?.paused && !endedRef.current) {
            setStallPrompt('播放卡顿，当前源可能不稳定');
          }
        }, STALL_PROMPT_MS);
      }
    });
    art.on('video:playing', () => {
      getVideoPrefetcher().setThrottled(false);
    });
    art.on('video:ended', () => {
      // finishBySkip 已经手动走过结束链路：这里不能重复触发 onEnded
      if (endedRef.current) return;
      endedRef.current = true;
      updateSkipPrompt(null);
      propsRef.current.onEnded?.();
    });

    // —— 键盘快捷键（旧版 hotkey:false + 自定义逻辑的移植） ——
    const shortcuts = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // 输入框或按钮获得焦点时不劫持按键：否则空格会吞掉按钮的默认激活
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.closest('button')) return;
      const current = artRef.current;
      if (!current) return;
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); return; } // 由父层处理集数切换
      if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); return; }
      switch (e.key) {
        case 'ArrowLeft':
          if (current.currentTime > 5) { current.currentTime -= 5; showHint('快退 5s'); e.preventDefault(); }
          break;
        case 'ArrowRight':
          if (current.duration - current.currentTime > 5) { current.currentTime += 5; showHint('快进 5s'); e.preventDefault(); }
          break;
        case 'ArrowUp':
          if (current.volume < 1) { current.volume = Math.min(1, current.volume + 0.1); showHint(`音量 ${Math.round(current.volume * 100)}%`); e.preventDefault(); }
          break;
        case 'ArrowDown':
          if (current.volume > 0) { current.volume = Math.max(0, current.volume - 0.1); showHint(`音量 ${Math.round(current.volume * 100)}%`); e.preventDefault(); }
          break;
        case ' ':
          current.toggle(); showHint('播放/暂停'); e.preventDefault();
          break;
        case 'f': case 'F':
          if (prefersWebFullscreen()) {
            current.fullscreenWeb = !current.fullscreenWeb;
          } else {
            current.fullscreen = !current.fullscreen;
          }
          e.preventDefault();
          break;
        // 标记类快捷键一律要求 Shift：这几键会直接写盘并影响整部剧，
        // 单键太容易误触（误记片头 = 之后每集都被跳过一大段）
        case 'i': case 'I':
          if (!e.shiftKey) break;
          propsRef.current.onRecordSegment?.({
            type: 'opening',
            start: 0,
            end: round1(current.currentTime),
          });
          e.preventDefault();
          break;
        case 'o': case 'O':
          if (!e.shiftKey) break;
          propsRef.current.onRecordSegment?.({
            type: 'ending',
            start: round1(current.currentTime),
            end: -1,
          });
          e.preventDefault();
          break;
        case 's': case 'S':
          if (!e.shiftKey) break;
          propsRef.current.onPendingStart(round1(current.currentTime));
          showHint('片段起点已记录，播放到终点后按 Shift+E');
          e.preventDefault();
          break;
        case 'e': case 'E': {
          if (!e.shiftKey) break;
          const start = propsRef.current.pendingStart;
          if (start === null) {
            showHint('请先按 Shift+S 记录片段起点');
          } else {
            const end = round1(current.currentTime);
            propsRef.current.onPendingStart(null);
            propsRef.current.onRecordSegment?.({ type: 'middle', start, end });
          }
          e.preventDefault();
          break;
        }
      }
    };
    document.addEventListener('keydown', shortcuts);

    // 全屏时播放器覆盖整个视口，无法依赖 mouseleave 判断“移出播放器”。
    // 改为按鼠标活动计时：停止移动后快速收起控制栏，移动时立即显示。
    let controlHideTimer: ReturnType<typeof setTimeout> | null = null;
    const showControlsOnPointerMove = () => {
      art.controls.show = true;
      if (controlHideTimer) clearTimeout(controlHideTimer);
      controlHideTimer = setTimeout(() => {
        if (!art.setting.show) art.controls.show = false;
      }, 800);
    };
    const hideControlsOnMouseLeave = () => {
      if (controlHideTimer) clearTimeout(controlHideTimer);
      controlHideTimer = null;
      art.controls.show = false;
    };
    // 触屏不监听 mousemove/mouseleave，也跳过初始显示：iOS 点按视频的合成事件
    // 序列是 mousemove → click，若 mousemove 先把 show 置 true，紧跟的 ArtPlayer
    // click toggle 会把它翻回 false——控制栏「闪一下即隐」，正是 issue #937 的病灶
    if (!touchPointer) {
      containerRef.current?.addEventListener('mousemove', showControlsOnPointerMove);
      containerRef.current?.addEventListener('mouseleave', hideControlsOnMouseLeave);
      showControlsOnPointerMove();
    }

    // —— 移动端手势：双击分区 / 长按 2 倍速 / 横滑快进快退 ——
    // 判定逻辑在 lib/player-gestures（有单测）；这里只做事件状态机。
    // 单击显隐控制栏延迟 DOUBLE_TAP_MS 判定：等确认不是双击再 toggle，
    // 避免双击时控制栏先闪一下。触摸产生的合成 click 统一吞掉（capture 阶段），
    // 桌面鼠标 click 不受影响（无 touch 标记不吞）。
    const el = containerRef.current;
    let gesture: {
      startX: number; startY: number; rect: DOMRect; edge: boolean;
      startTime: number; direction: SwipeDirection; swiping: boolean;
      longPressed: boolean; originalRate: number;
    } | null = null;
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let lastTap: { time: number; x: number; y: number } | null = null;
    let controlsToggleTimer: ReturnType<typeof setTimeout> | null = null;
    let swallowClickUntil = 0;

    const clearLongPressTimer = () => {
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
    };
    const endLongPress = () => {
      if (!gesture?.longPressed) return;
      art.video.playbackRate = gesture.originalRate;
      gesture.longPressed = false;
      setGesturePreview('');
      showHint(`${gesture.originalRate} 倍速`);
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || gesture) return;
      // 控制栏/进度条/设置/中央播放键上的触摸让给控件本身，不进手势层
      if ((e.target as HTMLElement).closest?.('.art-bottom, .art-settings, .art-state, .art-contextmenus')) return;
      const rect = el?.getBoundingClientRect();
      if (!rect) return;
      const t = e.touches[0];
      gesture = {
        startX: t.clientX, startY: t.clientY, rect,
        edge: isEdgeStart(t.clientX - rect.left, rect.width),
        startTime: art.currentTime, direction: 'pending',
        swiping: false, longPressed: false, originalRate: art.video.playbackRate,
      };
      // 长按 2 倍速：仅播放中；移动超阈值在 touchmove 里取消
      if (!art.video?.paused) {
        clearLongPressTimer();
        longPressTimer = setTimeout(() => {
          if (!gesture || gesture.swiping || art.video?.paused) return;
          gesture.longPressed = true;
          art.video.playbackRate = LONG_PRESS_RATE;
          setGesturePreview(`${LONG_PRESS_RATE.toFixed(1)}x 快进中`);
        }, LONG_PRESS_MS);
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!gesture || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - gesture.startX;
      const dy = t.clientY - gesture.startY;
      if (gesture.longPressed) { e.preventDefault(); return; }
      if (movedBeyondCancel(dx, dy)) clearLongPressTimer();
      if (gesture.direction === 'pending') {
        gesture.direction = classifySwipe(dx, dy);
        // 边缘起手不拦截横滑（系统侧滑返回）；竖滑放行页面滚动
        if (gesture.direction === 'horizontal' && !gesture.edge && art.duration > 0) {
          gesture.swiping = true;
        }
      }
      if (gesture.swiping) {
        e.preventDefault();
        const delta = swipeDeltaSeconds(dx, gesture.rect.width);
        const target = swipeTarget(gesture.startTime, dx, gesture.rect.width, art.duration);
        const sign = delta >= 0 ? '+' : '-';
        setGesturePreview(
          `${sign}${formatTime(Math.abs(delta))} → ${formatTime(target)} / ${formatTime(art.duration)}`,
        );
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      clearLongPressTimer();
      if (!gesture) return;
      const g = gesture;
      gesture = null;
      // 长按/横滑/双击/单击都吞掉随后的合成 click，防 ArtPlayer 再 toggle 一次
      swallowClickUntil = Date.now() + 600;
      if (g.longPressed) {
        art.video.playbackRate = g.originalRate;
        setGesturePreview('');
        showHint(`${g.originalRate} 倍速`);
        lastTap = null;
        return;
      }
      if (g.swiping) {
        const t = e.changedTouches[0];
        const dx = (t?.clientX ?? g.startX) - g.startX;
        const target = swipeTarget(g.startTime, dx, g.rect.width, art.duration);
        setGesturePreview('');
        if (skipTo(target)) showHint(`${formatTime(target)} / ${formatTime(art.duration)}`);
        lastTap = null;
        return;
      }
      if (g.direction !== 'pending') { lastTap = null; return; }
      // 点按：双击分区动作，或延迟单击 toggle 控制栏
      const now = Date.now();
      const tap = { time: now, x: g.startX, y: g.startY };
      if (isDoubleTap(lastTap, tap)) {
        lastTap = null;
        if (controlsToggleTimer) { clearTimeout(controlsToggleTimer); controlsToggleTimer = null; }
        const zone = tapZone(g.startX - g.rect.left, g.rect.width);
        if (zone === 'center') {
          if (art.video?.paused) { art.play(); showHint('播放'); }
          else { art.pause(); showHint('已暂停'); }
        } else {
          const target = doubleTapSeekTarget(art.currentTime, zone, art.duration);
          if (skipTo(target)) showHint(zone === 'right' ? '快进 10 秒' : '快退 10 秒');
        }
        return;
      }
      lastTap = tap;
      if (controlsToggleTimer) clearTimeout(controlsToggleTimer);
      controlsToggleTimer = setTimeout(() => {
        controlsToggleTimer = null;
        art.controls.show = !art.controls.show;
      }, 300);
    };
    const onTouchCancel = () => {
      clearLongPressTimer();
      endLongPress();
      gesture = null;
      setGesturePreview('');
      lastTap = null;
    };
    // 吞触摸合成 click：capture 阶段在容器拦截，ArtPlayer 的 video click 不再触发；
    // 控件区 click 不吞（手势层本就没接管），桌面鼠标 click 无标记不吞
    const onClickCapture = (e: Event) => {
      if (Date.now() > swallowClickUntil) return;
      if ((e.target as HTMLElement).closest?.('.art-bottom, .art-settings, .art-state, .art-contextmenus')) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // ArtPlayer 的 contextmenu 组件只在桌面端初始化（移动端构造函数里跳过 init），
    // 长按倍速因而会连带呼出系统原生菜单/气泡。播放器表面没有可用的原生菜单，统一抑制
    const onContextMenu = (e: Event) => e.preventDefault();
    el?.addEventListener('touchstart', onTouchStart, { passive: false });
    el?.addEventListener('touchend', onTouchEnd);
    el?.addEventListener('touchcancel', onTouchCancel);
    el?.addEventListener('touchmove', onTouchMove, { passive: false });
    el?.addEventListener('contextmenu', onContextMenu);

    // —— 拖动进度条预览气泡 ——
    // 只监听不拦截：ArtPlayer 自己的拖动 seek 照常工作，手势层也不受影响
    // （进度条在 .art-bottom 内，本就不进手势层）。
    const progressEl = art.template?.$progress as HTMLElement | undefined;
    let seekDragging = false;
    const updateSeekPreview = (clientX: number) => {
      const container = containerRef.current;
      if (!container || !progressEl || !(art.duration > 0)) return;
      const pRect = progressEl.getBoundingClientRect();
      const cRect = container.getBoundingClientRect();
      if (pRect.width === 0) return;
      const ratio = Math.min(1, Math.max(0, (clientX - pRect.left) / pRect.width));
      const target = ratio * art.duration;
      const left = Math.min(
        Math.max(clientX - cRect.left, 88),
        Math.max(88, cRect.width - 88)
      );
      const bottom = cRect.height - (pRect.top - cRect.top) + 10;
      setSeekPreview({ left, bottom, time: target });
      requestSeekFrame(target);
    };
    const onProgressPointerDown = (e: PointerEvent) => {
      seekDragging = true;
      updateSeekPreview(e.clientX);
    };
    const onProgressPointerMove = (e: PointerEvent) => {
      // 桌面悬停进度条也预览；触屏只在按下拖动时
      if (seekDragging || e.pointerType === 'mouse') updateSeekPreview(e.clientX);
    };
    const onWindowPointerMove = (e: PointerEvent) => {
      // 拖出进度条范围仍跟随；没在拖时绝不响应（否则鼠标在页面任何位置都冒气泡）
      if (seekDragging) updateSeekPreview(e.clientX);
    };
    const onProgressPointerUp = () => {
      seekDragging = false;
      setSeekPreview(null);
    };
    const onProgressPointerLeave = (e: PointerEvent) => {
      if (!seekDragging && e.pointerType === 'mouse') setSeekPreview(null);
    };
    progressEl?.addEventListener('pointerdown', onProgressPointerDown);
    progressEl?.addEventListener('pointermove', onProgressPointerMove);
    progressEl?.addEventListener('pointerleave', onProgressPointerLeave);
    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onProgressPointerUp);
    window.addEventListener('pointercancel', onProgressPointerUp);
    // 增强开启 + iPhone：原生全屏按钮改走网页全屏（系统播放器里没有增强画面）。
    // capture 阶段拦截，ArtPlayer 自己的 click 处理器就不会再触发。
    const onFullscreenCapture = (e: Event) => {
      if (!prefersWebFullscreen()) return;
      if (!(e.target as HTMLElement).closest?.('.art-control-fullscreen')) return;
      e.preventDefault();
      e.stopPropagation();
      art.fullscreenWeb = !art.fullscreenWeb;
    };
    el?.addEventListener('click', onFullscreenCapture, true);
    el?.addEventListener('click', onClickCapture, true);

    // 卸载与页面隐藏时保存进度
    const saveOnHide = () => {
      if (document.visibilityState === 'hidden' && !endedRef.current) {
        propsRef.current.onPause?.(art.currentTime, art.duration);
      }
    };
    document.addEventListener('visibilitychange', saveOnHide);

    return () => {
      // 卸载前刷一次最终进度，避免丢失最后几秒。
      // 已自然播完的集数不回写，避免覆盖 onEnded 里清除的「已看完」记录
      if (!endedRef.current) {
        try {
          propsRef.current.onPause?.(art.currentTime, art.duration);
        } catch { /* 忽略 */ }
      }
      document.removeEventListener('keydown', shortcuts);
      document.removeEventListener('visibilitychange', saveOnHide);
      volumeBoostRef.current?.dispose();
      volumeBoostRef.current = null;
      videoEnhanceRef.current?.dispose();
      videoEnhanceRef.current = null;
      clearStallTimers();
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      el?.removeEventListener('touchstart', onTouchStart);
      el?.removeEventListener('touchend', onTouchEnd);
      el?.removeEventListener('touchcancel', onTouchCancel);
      el?.removeEventListener('touchmove', onTouchMove);
      el?.removeEventListener('contextmenu', onContextMenu);
      progressEl?.removeEventListener('pointerdown', onProgressPointerDown);
      progressEl?.removeEventListener('pointermove', onProgressPointerMove);
      progressEl?.removeEventListener('pointerleave', onProgressPointerLeave);
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onProgressPointerUp);
      window.removeEventListener('pointercancel', onProgressPointerUp);
      destroySeekPreviewEngine();
      el?.removeEventListener('click', onFullscreenCapture, true);
      el?.removeEventListener('click', onClickCapture, true);
      clearLongPressTimer();
      if (controlsToggleTimer) clearTimeout(controlsToggleTimer);
      art.video?.removeEventListener('resize', reportVideoHeight);
      el?.removeEventListener('mousemove', showControlsOnPointerMove);
      el?.removeEventListener('mouseleave', hideControlsOnMouseLeave);
      if (controlHideTimer) clearTimeout(controlHideTimer);
      restoreCleanupRef.current?.();
      restoreCleanupRef.current = null;
      Artplayer.CONTROL_HIDE_TIME = ART_DEFAULT_CONTROL_HIDE_MS;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      recoveryRef.current?.dispose();
      getVideoPrefetcher().stop();
      // 播放页可能仍持有读取接口：销毁前显式置空，避免「记录当前」读到已销毁实例
      propsRef.current.onPlayerApi?.(null);
      art.destroy();
      artRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // —— 音量放大开关：播放中改设置即时生效，不必等重新起播 ——
  // 关闭走「单位增益直通」而不是拆链：createMediaElementSource 之后元素输出只走
  // 音频图，拆链会永久静音且无法恢复直连，所以只旁路增益与限幅。
  useEffect(() => {
    const video = artRef.current?.video as HTMLVideoElement | undefined;
    if (!video) return;
    if (volumeBoost) {
      volumeBoostRef.current = attachVolumeBoost(video) ?? volumeBoostRef.current;
      volumeBoostRef.current?.setBoost(true);
    } else {
      volumeBoostRef.current?.setBoost(false);
    }
  }, [volumeBoost]);

  // —— 4K增强开关：控制栏按钮/设置页改动即时生效；失败回退并拨回开关 ——
  useEffect(() => {
    const art = artRef.current;
    const video = art?.video as HTMLVideoElement | undefined;
    if (!art || !video) return;
    if (videoEnhance && !videoEnhanceRef.current) {
      videoEnhanceRef.current = attachVideoEnhance(video, () => {
        showHint('4K增强不可用，已回退原画质');
        propsRef.current.onToggleVideoEnhance?.(false);
      });
      if (!videoEnhanceRef.current) {
        showHint('4K增强不可用，已回退原画质');
        propsRef.current.onToggleVideoEnhance?.(false);
      }
    }
    videoEnhanceRef.current?.setEnabled(videoEnhance);
    art.controls?.update({
      name: 'video-enhance',
      style: { color: videoEnhance ? '#38bdf8' : '', opacity: videoEnhance ? '1' : '0.75' },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoEnhance]);

  // —— 底部细进度条开关：播放中改设置即时生效，不用重开视频 ——
  // 按「当前可见状态 + 设置」收敛，而不是无条件挂类：控制栏可见时挂着类名虽然不会让
  // 控制栏跳位（库样式里 art-control-show 的规则排在后面），但同组的
  // background-image:none 与 .art-progress-indicator{display:none!important} 会无条件
  // 生效——底部渐变遮罩和进度圆点就这么没了。所以任何时候都不留常驻类名。
  useEffect(() => {
    const player = artRef.current?.template?.$player;
    if (!player) return;
    syncMiniProgressBar(player.classList, {
      enabled: miniProgressBar,
      controlsShown: player.classList.contains(CONTROL_SHOW_CLASS),
    });
  }, [miniProgressBar]);

  // —— 上/下集禁用态：走 ArtPlayer 的 controls API 更新样式，不直接改 DOM ——
  // 直接 querySelector 改 style 在控件重建（切全屏/播放器重绘）后不会恢复，且依赖内部 class 名。
  useEffect(() => {
    const controls = artRef.current?.controls;
    if (!controls) return;
    controls.update({
      name: 'prev-episode',
      style: { opacity: hasPrevEpisode ? '1' : '0.4', pointerEvents: hasPrevEpisode ? 'auto' : 'none' },
    });
    controls.update({
      name: 'next-episode',
      style: { opacity: hasNextEpisode ? '1' : '0.4', pointerEvents: hasNextEpisode ? 'auto' : 'none' },
    });
  }, [hasPrevEpisode, hasNextEpisode, url]);

  // —— 标记变化：重置采样基准并立即刷新提示 ——
  // 刚写入片段时当前时间可能恰好等于新边界，若沿用上一拍采样会被判成
  // 「连续越过」而当场触发；把基准拉平后本集只保留手动按钮，下一集才自动。
  // 顺带覆盖暂停中修改标记的场景（没有 timeupdate 也要让按钮即时出现/消失）。
  useEffect(() => {
    const art = artRef.current;
    if (!art) return;
    const current = art.currentTime;
    lastSampleRef.current = Number.isFinite(current) ? current : 0;
    const segments = resolveSegments(skipMark, art.duration);
    const active = findActiveSegment(segments, current);
    const prompt =
      active && !handledSegmentsRef.current.has(segmentKey(active)) ? active : null;
    updateSkipPrompt(prompt);
    renderSkipMarks();
  }, [skipMark]);

  // —— 换集：仅切换 HLS 源，不重建播放器（保留网页全屏等状态） ——
  const firstUrlRef = useRef(true);
  useEffect(() => {
    // 挂载时的首次由创建 effect 的 customType 触发，跳过避免重复加载
    if (firstUrlRef.current) { firstUrlRef.current = false; return; }
    destroySeekPreviewEngine();
    setSeekPreview(null);
    loadEpisode(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // —— 广告过滤开关变化：重建 HLS loader（无需重建整个播放器） ——
  const firstAdFilterRef = useRef(true);
  useEffect(() => {
    if (firstAdFilterRef.current) { firstAdFilterRef.current = false; return; }
    if (artRef.current) {
      // 先把当前播放头落库（5s 节流可能还没写），再用它覆盖 DB/URL 里的旧位置；
      // 用当前实际媒体地址：代理回退生效时切广告过滤不应跳回直连形式
      const current = artRef.current.currentTime;
      if (typeof current === 'number' && Number.isFinite(current)) {
        propsRef.current.onTimeUpdate?.(current, artRef.current.duration);
      }
      loadEpisode(currentMediaUrlRef.current || propsRef.current.url, current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adFilter]);

  return (
    <div className="relative w-full h-full">
      <div ref={containerRef} className="w-full h-full" style={{ WebkitTouchCallout: 'none', touchAction: 'pan-y' }} />
      {showPoster && !error && (
        <div
          className="absolute inset-0 bg-black pointer-events-none"
          style={{
            backgroundImage: 'url(/player-poster.png)',
            backgroundSize: 'contain',
            backgroundPosition: 'center',
            backgroundRepeat: 'no-repeat',
          }}
        />
      )}
      {!error && skipPrompt && (
        <button
          type="button"
          className="absolute bottom-16 left-1/2 -translate-x-1/2 z-10 rounded-full bg-black/70 px-4 py-2 text-sm text-white transition-colors hover:bg-black/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onClick={() => {
            if (skipPrompt.type === 'ending') {
              finishBySkip(skipPrompt);
              return;
            }
            const from = artRef.current?.currentTime ?? 0;
            if (skipTo(skipPrompt.end)) {
              handledSegmentsRef.current.add(segmentKey(skipPrompt));
              rememberSkip(from, skipPrompt);
              updateSkipPrompt(null);
              showHint(skipPrompt.type === 'opening' ? '已跳过片头' : '已跳过中段');
            }
          }}
        >
          {skipPrompt.type === 'ending'
            ? '跳过片尾'
            : skipPrompt.type === 'opening'
              ? '跳过片头'
              : '跳过中段'}
        </button>
      )}
      {!error && showIntroSkip && !skipPrompt && (
        <button
          type="button"
          className="absolute bottom-20 right-4 z-10 rounded-full border border-white/40 bg-black/60 px-4 py-2 text-sm font-medium text-white backdrop-blur transition-colors hover:bg-black/85"
          onClick={() => {
            const art = artRef.current;
            if (!art) return;
            const target = Math.min(art.currentTime + 85, Math.max(0, art.duration - 1));
            if (skipTo(target)) showHint('已跳过片头（+85秒）');
            showIntroSkipRef.current = false;
            setShowIntroSkip(false);
          }}
        >
          跳过片头
        </button>
      )}
      {!error && stallPrompt && (
        <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-20 flex flex-wrap items-center justify-center gap-2 rounded-xl bg-black/85 px-4 py-2.5 text-sm text-white shadow-lg max-w-[92%]">
          <span>{stallPrompt}</span>
          <button
            type="button"
            className="rounded-full bg-accent px-3 py-1 text-xs font-medium text-white hover:brightness-110"
            onClick={() => requestSwitch(stallPrompt, 'auto')}
          >
            一键换源
          </button>
          <button
            type="button"
            className="rounded-full bg-white/20 px-3 py-1 text-xs font-medium hover:bg-white/30"
            onClick={() => requestSwitch(stallPrompt, 'manual')}
          >
            手动选源
          </button>
          <button
            type="button"
            className="rounded-full bg-white/10 px-3 py-1 text-xs hover:bg-white/20"
            onClick={() => {
              setStallPrompt('');
              stallSnoozeUntilRef.current = Date.now() + 30_000;
            }}
          >
            继续等待
          </button>
        </div>
      )}
      {error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 px-4 text-center">
          <p className="text-danger text-sm">{error}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button className="btn-primary btn-sm" onClick={() => requestSwitch(error, 'auto')}>
              一键换源
            </button>
            <button className="btn-ghost btn-sm" onClick={() => requestSwitch(error, 'manual')}>
              手动选源
            </button>
            <button className="btn-ghost btn-sm" onClick={() => location.reload()}>
              重新加载
            </button>
          </div>
        </div>
      )}
      {seekPreview && !error && (
        <div
          className="absolute z-20 pointer-events-none -translate-x-1/2 flex flex-col items-center"
          style={{ left: seekPreview.left, bottom: seekPreview.bottom }}
          aria-hidden
        >
          <div className="overflow-hidden rounded-lg border border-white/30 bg-black/85 shadow-lg">
            <canvas
              ref={seekCanvasRef}
              width={176}
              height={99}
              className={seekFrameReady ? 'block h-[99px] w-[176px]' : 'hidden'}
            />
            <div className="px-2 py-1 text-center text-xs font-medium text-white tabular-nums">
              {formatTime(seekPreview.time)} / {formatTime(artRef.current?.duration || 0)}
            </div>
          </div>
        </div>
      )}
      {gesturePreview && (
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-20 pointer-events-none rounded-full bg-black/70 px-4 py-2 text-base font-medium text-white tabular-nums">
          {gesturePreview}
        </div>
      )}
      {(hint || undoSkip) && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-sm text-white animate-fade-in">
          {/* 撤销窗口比普通提示长：hint 已淡出时仍要让用户知道刚才跳过了什么 */}
          <span className="pointer-events-none">
            {hint || (undoSkip ? `已跳过${SEGMENT_LABELS[undoSkip.segment.type]}` : '')}
          </span>
          {undoSkip && (
            <button
              type="button"
              className="pointer-events-auto shrink-0 rounded-full bg-white/20 px-2 py-0.5 text-xs font-medium transition-colors hover:bg-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              onClick={undoLastSkip}
            >
              撤销
            </button>
          )}
        </div>
      )}
      {autoplayNext && !error && (
        <div className="absolute bottom-16 right-3 text-[10px] text-muted bg-black/50 px-2 py-0.5 rounded pointer-events-none">
          自动连播已开启
        </div>
      )}
    </div>
  );
}
