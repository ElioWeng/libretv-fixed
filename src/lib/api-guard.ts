import { NextResponse } from 'next/server';
import { isPasswordConfigured, sessionInfoFromCookieHeader } from './auth';
import { isDeviceBanned } from './online';

/**
 * 封禁检查缓存：guard 在每个 API 请求（含视频分片代理）都会走，
 * 同一设备 60 秒内只查一次 Redis。移除设备后心跳接口直查 Redis
 * 立即生效，API 侧最迟 60 秒内跟上。
 */
const banCache = new Map<string, { banned: boolean; checkedAt: number }>();
const BAN_CACHE_MS = 60_000;

export function invalidateBanCache(deviceId: string): void {
  banCache.delete(deviceId);
}

async function deviceBanned(deviceId: string): Promise<boolean> {
  const now = Date.now();
  const hit = banCache.get(deviceId);
  if (hit && now - hit.checkedAt < BAN_CACHE_MS) return hit.banned;
  const banned = await isDeviceBanned(deviceId, now);
  banCache.set(deviceId, { banned, checkedAt: now });
  if (banCache.size > 5000) {
    for (const [k, v] of banCache) {
      if (now - v.checkedAt >= BAN_CACHE_MS) banCache.delete(k);
    }
  }
  return banned;
}

/**
 * API Route 共享守卫：未配置密码 503、未登录 401、设备被移除 403。
 * 旧格式 cookie（无 deviceId）放行，由心跳触发补绑设备后才受封禁约束。
 */
export async function guardRequest(req: Request): Promise<NextResponse | null> {
  if (!isPasswordConfigured()) {
    return NextResponse.json(
      { error: '服务器未设置 PASSWORD 环境变量' },
      { status: 503 }
    );
  }
  const session = sessionInfoFromCookieHeader(req.headers.get('cookie'));
  if (!session) {
    return NextResponse.json({ error: '未登录' }, { status: 401 });
  }
  if (session.deviceId && (await deviceBanned(session.deviceId))) {
    return NextResponse.json(
      { error: '该设备已被移除', blocked: true },
      { status: 403 }
    );
  }
  return null;
}

export function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}
