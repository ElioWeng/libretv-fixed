'use client';

import { useEffect } from 'react';
import { useAuth } from './auth';
import { useToast } from './toast';
import { getDeviceId } from '@/lib/device-id';

const HEARTBEAT_INTERVAL_MS = 60_000;

/**
 * 在线设备心跳：已登录时每 60 秒上报一次，供 /api/stats 统计在线设备。
 * 页面不可见时暂停（切回前台立即补发）；普通失败静默，绝不打扰用户。
 * 特殊状态：
 * - 403 blocked：设备已被仪表盘移除，清会话并回到登录页提示；
 * - 403 limitReached：同时在线已满 5 台，清会话并回到登录页提示；
 * - rebind：旧格式 cookie 未绑设备，调 /api/auth/refresh 补绑（不用重新登录）。
 */
export function Heartbeat() {
  const { verified, logout, openLogin } = useAuth();
  const { toast } = useToast();

  useEffect(() => {
    if (!verified) return;
    const deviceId = getDeviceId();
    if (!deviceId) return;

    let stopped = false;
    let rebound = false;
    // 设备详细型号：安卓读 UA-CH 真实机型，iPhone 上报屏幕尺寸供服务端推断型号
    let model = '';
    const uaData = (navigator as Navigator & { userAgentData?: { getHighEntropyValues?: (h: string[]) => Promise<{ model?: string }> } }).userAgentData;
    uaData?.getHighEntropyValues?.(['model']).then((v) => { model = v.model ?? ''; }).catch(() => {});
    const send = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId, hints: { model, screenW: window.screen.width, screenH: window.screen.height, dpr: window.devicePixelRatio } }),
          keepalive: true,
        });
        if (res.status === 403) {
          const data = (await res.json().catch(() => null)) as {
            blocked?: boolean;
            limitReached?: boolean;
            error?: string;
          } | null;
          if ((data?.blocked || data?.limitReached) && !stopped) {
            stopped = true;
            await logout();
            toast(
              data.limitReached
                ? data.error || '在线设备已达上限（5台），请等其他设备离线后再试'
                : '该设备已被管理员移除',
              'error'
            );
            openLogin();
          }
          return;
        }
        if (res.ok && !rebound) {
          const data = (await res.json().catch(() => null)) as { rebind?: boolean } | null;
          if (data?.rebind) {
            rebound = true;
            await fetch('/api/auth/refresh', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ deviceId, hints: { model, screenW: window.screen.width, screenH: window.screen.height, dpr: window.devicePixelRatio } }),
            }).catch(() => {});
          }
        }
      } catch {
        // 网络失败静默，下个周期重试
      }
    };

    void send();
    const timer = setInterval(() => void send(), HEARTBEAT_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void send();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [verified, logout, openLogin, toast]);

  return null;
}
