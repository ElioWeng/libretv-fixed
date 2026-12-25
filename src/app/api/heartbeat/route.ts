import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { claimOnlineSlot, isDeviceBanned, MAX_ONLINE_DEVICES } from '@/lib/online';
import { parseUserAgent, refineDeviceLabel, type ClientHints } from '@/lib/device-label';
import { sessionInfoFromCookieHeader } from '@/lib/auth';

export const runtime = 'nodejs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 心跳限流：同一设备 20 秒内重复心跳直接放行不写 Redis，
 * 防已登录用户刷量打爆免费额度。内存 Map 多实例下不精确，
 * 但只作防刷下限，够用（与登录限流同一取舍）。
 * 注意：只有成功占到名额才记限流时间——被上限拒绝的设备
 * 下次心跳必须重新判定，不能被限流误放行。
 */
const lastSeen = new Map<string, number>();
const MIN_INTERVAL_MS = 20_000;

function throttled(deviceId: string, now: number): boolean {
  const prev = lastSeen.get(deviceId);
  return prev !== undefined && now - prev < MIN_INTERVAL_MS;
}

function markSeen(deviceId: string, now: number): void {
  lastSeen.set(deviceId, now);
  // 防 Map 无限增长：超限时清掉过期项
  if (lastSeen.size > 5000) {
    for (const [k, v] of lastSeen) {
      if (now - v >= MIN_INTERVAL_MS) lastSeen.delete(k);
    }
  }
}

/** 在线设备心跳：已登录前端每 60 秒上报一次匿名设备 UUID */
export async function POST(req: Request) {
  const guard = await guardRequest(req);
  if (guard) return guard;

  let deviceId: unknown;
  let hints: ClientHints | undefined;
  try {
    const body = await req.json();
    deviceId = body?.deviceId;
    if (body?.hints && typeof body.hints === 'object') hints = body.hints as ClientHints;
  } catch {
    deviceId = undefined;
  }
  if (typeof deviceId !== 'string' || !UUID_RE.test(deviceId)) {
    return NextResponse.json(
      { error: 'deviceId 格式不正确' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // 被仪表盘移除的设备：直查 Redis（不走 guard 的 60 秒缓存），立即拒绝。
  // guard 已校验 cookie 绑定的 deviceId，这里再查上报的 deviceId，
  // 覆盖旧 cookie 未绑定、或清 localStorage 换 UUID 的情况。
  if (await isDeviceBanned(deviceId)) {
    return NextResponse.json(
      { error: '该设备已被移除', blocked: true },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const now = Date.now();
  if (!throttled(deviceId, now)) {
    // 抢占/续期在线名额：已在线设备续期不受上限影响；
    // 新设备在满员时被拒绝；Redis 不可用 fail-open 静默降级。
    // 设备信息只存 UA 解析后的标签+平台，不存 IP、不存 UA 原文。
    const claim = await claimOnlineSlot(
      deviceId,
      now,
      refineDeviceLabel(parseUserAgent(req.headers.get('user-agent')), hints)
    );
    if (claim === 'full') {
      return NextResponse.json(
        {
          error: `在线设备已达上限（${MAX_ONLINE_DEVICES}台），请等其他设备离线后再试`,
          limitReached: true,
        },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    markSeen(deviceId, now);
  }
  // 旧格式 cookie 未绑设备：提示前端调 /api/auth/refresh 补绑（不用重新登录）
  const session = sessionInfoFromCookieHeader(req.headers.get('cookie'));
  return NextResponse.json(
    { ok: true, ...(session && !session.deviceId ? { rebind: true } : {}) },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
