'use client';

import { useEffect, useState } from 'react';

/**
 * 开屏动画：整站挂载时全屏展示品牌标识，约 1.5 秒后淡出移除。
 * - 服务端直接渲染遮罩，首帧即是开屏，不会先闪一下首页再盖上；
 * - 只在整页加载时播一次，站内路由切换不重播（组件常驻 Providers）；
 * - 点按任意处可立即跳过；系统开启「减弱动态效果」时 CSS 直接隐藏，不挡操作；
 * - z-index 压过登录框（95）、低于 toast（100），开屏结束才露出登录/首页。
 */
export function SplashScreen() {
  const [phase, setPhase] = useState<'show' | 'leaving' | 'gone'>('show');

  useEffect(() => {
    const leave = window.setTimeout(() => setPhase('leaving'), 1150);
    const gone = window.setTimeout(() => setPhase('gone'), 1600);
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
      {/* 氛围光晕：蓝/粉两团柔光缓慢呼吸，与首页渐变同一套配色 */}
      <div className="splash-glow splash-glow-blue" />
      <div className="splash-glow splash-glow-pink" />

      <div className="relative flex flex-col items-center px-6">
        {/* 玻璃图标牌：弹簧缩放入场 */}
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
        </div>

        <div className="splash-title brand-gradient mt-6 text-5xl font-bold tracking-tight">
          LibreTV
        </div>
        <div className="splash-subtitle mt-2 text-sm text-muted">免费在线视频搜索与观看</div>

        {/* 加载进度线：1.15 秒填满，与淡出时机对齐 */}
        <div className="splash-bar-track mt-8 h-1 w-36 overflow-hidden rounded-full">
          <div className="splash-bar h-full rounded-full" />
        </div>
      </div>
    </div>
  );
}
