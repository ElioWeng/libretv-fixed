'use client';

import { useEffect } from 'react';

/** 注册 Service Worker（仅生产环境），并定期检查更新，避免长开页面一直用旧 SW。 */
export function SwRegister() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;

    let registration: ServiceWorkerRegistration | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;

    const checkUpdate = () => {
      registration?.update().catch(() => {});
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') checkUpdate();
    };

    const register = () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((reg) => {
          registration = reg;
          timer = setInterval(checkUpdate, 60 * 60 * 1000);
          document.addEventListener('visibilitychange', onVisible);
        })
        .catch((err) => {
          console.warn('Service Worker 注册失败:', err);
        });
    };

    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
    }

    return () => {
      window.removeEventListener('load', register);
      document.removeEventListener('visibilitychange', onVisible);
      if (timer) clearInterval(timer);
    };
  }, []);

  return null;
}
