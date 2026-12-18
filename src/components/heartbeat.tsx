'use client';

import { useEffect } from 'react';
import { useAuth } from './auth';

const DEVICE_ID_KEY = 'ltv_device_id';
const HEARTBEAT_INTERVAL_MS = 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 匿名设备标识：localStorage 生成一次后复用，不含任何个人信息 */
function getDeviceId(): string | null {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && UUID_RE.test(existing)) return existing;
    const id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : null;
    if (!id) return null;
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return null;
  }
}

/**
 * 在线设备心跳：已登录时每 60 秒上报一次，供 /api/stats 统计在线设备数。
 * 页面不可见时暂停（切回前台立即补发）；失败静默，绝不打扰用户。
 */
export function Heartbeat() {
  const { verified } = useAuth();

  useEffect(() => {
    if (!verified) return;
    const deviceId = getDeviceId();
    if (!deviceId) return;

    let stopped = false;
    const send = () => {
      if (stopped || document.visibilityState !== 'visible') return;
      fetch('/api/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId }),
        keepalive: true,
      }).catch(() => {});
    };

    send();
    const timer = setInterval(send, HEARTBEAT_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') send();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [verified]);

  return null;
}
