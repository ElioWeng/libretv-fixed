'use client';

import { useEffect, useState, type CSSProperties } from 'react';

/** 标题逐字入场：每个字母独立延迟（CSS 变量传给 .splash-letter） */
const TITLE = 'LibreTV'.split('');

/**
 * 背景微光粒子：位置/大小/延迟写死，保证服务端与客户端渲染一致（不用随机数）。
 * left/top 为百分比，size 为 px，delay 为 ms。
 */
const PARTICLES: { left: string; top: string; size: number; delay: number }[] = [
  { left: '12%', top: '22%', size: 3, delay: 0 },
  { left: '22%', top: '68%', size: 2, delay: 240 },
  { left: '30%', top: '14%', size: 2, delay: 480 },
  { left: '38%', top: '82%', size: 3, delay: 120 },
  { left: '47%', top: '10%', size: 2, delay: 640 },
  { left: '55%', top: '88%', size: 2, delay: 320 },
  { left: '63%', top: '16%', size: 3, delay: 80 },
  { left: '71%', top: '76%', size: 2, delay: 520 },
  { left: '79%', top: '28%', size: 2, delay: 200 },
  { left: '86%', top: '60%', size: 3, delay: 400 },
  { left: '90%', top: '12%', size: 2, delay: 720 },
  { left: '8%', top: '48%', size: 2, delay: 560 },
];

/**
 * 开屏动画（高级版）：电影感品牌揭示，约 2.1 秒后幕布式上掀移除。
 * - 深空底 + 蓝/粉极光光晕缓漂 + 微光粒子升起 + 胶片噪点与暗角；
 * - 图标牌外圈流光环旋转、牌面一道高光扫过，标题逐字去模糊浮现并带渐变流光；
 * - 副标题字距展开，细进度线带光点推进；退场整层 clip 上掀如幕布拉开；
 * - 服务端直接渲染遮罩，首帧即是开屏；只在整页加载播一次，站内切页不重播；
 * - 点按任意处立即跳过；系统开启「减弱动态效果」时 CSS 直接隐藏，不挡操作；
 * - z-index 压过登录框（95）、低于 toast（100），开屏结束才露出登录/首页。
 */
export function SplashScreen() {
  const [phase, setPhase] = useState<'show' | 'leaving' | 'gone'>('show');

  useEffect(() => {
    // 同一会话只播一次：搜索等场景页面被系统重载时不再重播开屏（Ma 2026-12-25 报一搜索就重新进）
    try {
      if (sessionStorage.getItem('libretv-splash-played')) { setPhase('gone'); return; }
      sessionStorage.setItem('libretv-splash-played', '1');
    } catch { /* 隐私模式忽略 */ }
    const leave = window.setTimeout(() => setPhase('leaving'), 1900);
    const gone = window.setTimeout(() => setPhase('gone'), 2600);
    return () => {
      window.clearTimeout(leave);
      window.clearTimeout(gone);
    };
  }, []);

  if (phase === 'gone') return null;

  return (
    <div
      role="presentation"
      aria-hidden="true"
      onClick={() => setPhase('gone')}
      className={`splash-screen fixed inset-0 z-[96] flex flex-col items-center justify-center overflow-hidden ${
        phase === 'leaving' ? 'splash-leaving' : ''
      }`}
    >
      {/* 极光光晕：蓝/粉两团柔光缓慢漂移呼吸 */}
      <div className="splash-glow splash-glow-blue" />
      <div className="splash-glow splash-glow-pink" />
      <div className="splash-glow splash-glow-orange" />
      <div className="splash-glow splash-glow-teal" />
      {/* 巨幕光束（Ma 2026-12-22 选 R）：五色光束自上打下、缓慢摆动 */}
      {['#ffbe5a', '#78dcff', '#ff6ebe', '#96ffbe', '#be96ff'].map((c, i) => (
        <span
          key={c}
          className="splash-beam"
          style={{ left: `${8 + i * 19}%`, background: `linear-gradient(to bottom, ${c}59, ${c}14 55%, transparent 82%)`, animationDelay: `${i * 140}ms` } as CSSProperties}
        />
      ))}
      {/* 微光粒子 */}
      {PARTICLES.map((p, i) => (
        <span
          key={i}
          className="splash-particle"
          style={
            {
              left: p.left,
              top: p.top,
              width: p.size,
              height: p.size,
              '--particle-delay': `${p.delay}ms`,
            } as CSSProperties
          }
        />
      ))}
      {/* 胶片噪点 + 暗角 */}
      <div className="splash-grain" />
      <div className="splash-vignette" />

      <div className="splash-inner relative flex flex-col items-center px-6">
        {/* 图标牌：外圈流光环 + 玻璃牌面高光扫过 */}
        <div className="splash-logo-wrap">
          <div className="splash-ring" />
          <div className="splash-logo glass-strong flex h-24 w-24 items-center justify-center rounded-[28px]">
            {/* eslint-disable-next-line @next/next/no-img-element -- 开屏图标走静态文件，避免图片优化管线延迟首帧 */}
            <img
              src="/icons/icon-192.png"
              alt=""
              width={72}
              height={72}
              className="h-[72px] w-[72px] rounded-[20px]"
              draggable={false}
            />
            <span className="splash-shine" />
          </div>
        </div>

        {/* 标题逐字揭示 */}
        <div className="splash-title mt-7 flex text-5xl font-bold" aria-label="LibreTV">
          {TITLE.map((ch, i) => (
            <span
              key={i}
              className="splash-letter"
              style={{ '--letter-delay': `${260 + i * 70}ms` } as CSSProperties}
            >
              {ch}
            </span>
          ))}
        </div>
        <div className="splash-subtitle mt-3 text-[13px] text-muted">
          免费在线视频搜索与观看
        </div>

        {/* 细进度线 + 推进光点 */}
        <div className="splash-bar-track mt-9 h-[3px] w-40 overflow-visible rounded-full">
          <div className="splash-bar h-full rounded-full" />
        </div>
      </div>
    </div>
  );
}
