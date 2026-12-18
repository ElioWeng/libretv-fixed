import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { recordHeartbeat } from '@/lib/online';

export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 心跳限流：同一设备 20 秒内重复心跳直接放行不写 Redis，
 * 防已登录用户刷量打爆免费额度。内存 Map 多实例下不精确，
 * 但只作防刷下限，够用（与登录限流同一取舍）。
 */
const lastSeen = new Map<string, number>();
const MIN_INTERVAL_MS = 20_000;

function throttled(deviceId: string, now: number): boolean {
  const prev = lastSeen.get(deviceId);
  if (prev !== undefined && now - prev < MIN_INTERVAL_MS) return true;
  lastSeen.set(deviceId, now);
  // 防 Map 无限增长：超限时清掉过期项
  if (lastSeen.size > 5000) {
    for (const [k, v] of lastSeen) {
      if (now - v >= MIN_INTERVAL_MS) lastSeen.delete(k);
    }
  }
  return false;
}

/** 在线设备心跳：已登录前端每 60 秒上报一次匿名设备 UUID */
export async function POST(req: Request) {
  const guard = guardRequest(req);
  if (guard) return guard;

  let deviceId: unknown;
  try {
    deviceId = (await req.json())?.deviceId;
  } catch {
    deviceId = undefined;
  }
  if (typeof deviceId !== 'string' || !UUID_RE.test(deviceId)) {
    return NextResponse.json(
      { error: 'deviceId 格式不正确' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const now = Date.now();
  // Redis 不可用也返回 200 静默降级，心跳失败绝不打扰用户
  if (!throttled(deviceId, now)) {
    await recordHeartbeat(deviceId, now);
  }
  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
