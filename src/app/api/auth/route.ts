import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, checkRateLimit, sessionInfoFromCookieHeader, signSession, checkPassword, clearRateLimit, getPasswordConfigError, isValidDeviceId } from '@/lib/auth';
import { claimOnlineSlot, isDeviceBanned, MAX_ONLINE_DEVICES } from '@/lib/online';
import { parseUserAgent } from '@/lib/device-label';

export const runtime = 'nodejs';

function isTrustProxyEnabled(): boolean {
  const val = (process.env.TRUST_PROXY ?? '').trim().toLowerCase();
  return val === 'true' || val === '1';
}

function getClientIp(req: NextRequest): string {
  if (isTrustProxyEnabled()) {
    // 取 XFF 最后一个：反代是往后追加真实 IP 的，第一个可能是客户端伪造塞进来的。
    // 前提：反代必须覆盖/追加该头，且应用端口不能被公网直连绕过反代。
    const xff = req.headers.get('x-forwarded-for');
    if (xff) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      const lastIp = parts[parts.length - 1];
      if (lastIp) return lastIp;
    }
    const realIp = req.headers.get('x-real-ip')?.trim();
    if (realIp) return realIp;
  }

  // Next.js Route Handler 拿不到连接 IP（req.ip 已移除）。
  // 未开 TRUST_PROXY 时所有请求共用一个限流桶（fail-closed）：
  // 直连部署请接受全局限流，反代部署请务必设 TRUST_PROXY=true。
  return 'direct-peer';
}

function shouldUseSecureCookie(req: NextRequest): boolean {
  const explicit = (process.env.COOKIE_SECURE ?? '').trim().toLowerCase();
  if (explicit === 'true' || explicit === '1') return true;
  if (explicit === 'false' || explicit === '0') return false;

  // 只在信任反代时才看 x-forwarded-proto，防止直连伪造。
  // 不能依赖 req.url——它是内部转发地址，并非用户侧原始协议；
  // nextUrl.protocol 仅作无反代信息时的兜底。
  if (isTrustProxyEnabled()) {
    const forwardedProto = req.headers
      .get('x-forwarded-proto')
      ?.split(',')[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto === 'https') return true;
    if (forwardedProto === 'http') return false;
  }
  return req.nextUrl.protocol === 'https:';
}

function buildAuthCookieOptions(req: NextRequest, maxAge?: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure: shouldUseSecureCookie(req),
    ...(typeof maxAge === 'number' ? { maxAge } : {}),
  };
}

export async function POST(req: NextRequest) {
  const configError = getPasswordConfigError();
  if (configError) {
    return NextResponse.json(
      { success: false, error: configError },
      { status: 503 }
    );
  }

  const ip = getClientIp(req);
  if (!checkRateLimit(ip)) {
    return NextResponse.json(
      { success: false, error: '尝试次数过多，请 10 分钟后再试' },
      { status: 429 }
    );
  }

  let password = '';
  let deviceId: string | null = null;
  try {
    const body = (await req.json()) as { password?: string; deviceId?: string };
    password = String(body.password ?? '');
    deviceId = isValidDeviceId(body.deviceId) ? body.deviceId : null;
  } catch {
    return NextResponse.json({ success: false, error: '请求格式错误' }, { status: 400 });
  }

  if (!checkPassword(password)) {
    return NextResponse.json({ success: false, error: '密码错误' }, { status: 401 });
  }

  // 被仪表盘移除的设备即使密码正确也拒绝登录（密码校验后才查，不泄漏封禁状态）
  if (deviceId && (await isDeviceBanned(deviceId))) {
    return NextResponse.json(
      { success: false, blocked: true, error: '该设备已被移除，无法登录' },
      { status: 403 }
    );
  }

  // 同时在线上限：登录即抢占名额（心跳续期），满员拒绝新设备；
  // 已在线设备重登只续期不受影响；无 deviceId 的旧客户端与
  // Redis 故障都 fail-open 放行（心跳侧仍会判定）。
  if (deviceId) {
    const claim = await claimOnlineSlot(
      deviceId,
      Date.now(),
      parseUserAgent(req.headers.get('user-agent'))
    );
    if (claim === 'full') {
      return NextResponse.json(
        {
          success: false,
          limitReached: true,
          error: `在线设备已达上限（${MAX_ONLINE_DEVICES}台），请等其他设备离线后再试`,
        },
        { status: 403 }
      );
    }
  }

  clearRateLimit(ip);
  const { token, expiresAt } = signSession(deviceId);
  const res = NextResponse.json({ success: true });
  res.cookies.set(
    SESSION_COOKIE,
    token,
    buildAuthCookieOptions(req, Math.floor((expiresAt - Date.now()) / 1000))
  );
  return res;
}

/** GET：查询当前会话状态（设备被移除时 verified=false 且 blocked=true） */
export async function GET(req: NextRequest) {
  const session = sessionInfoFromCookieHeader(req.headers.get('cookie'));
  if (session?.deviceId && (await isDeviceBanned(session.deviceId))) {
    return NextResponse.json({ success: true, verified: false, blocked: true });
  }
  return NextResponse.json({ success: true, verified: session !== null });
}

/** DELETE：登出（cookie 属性与登录时一致，确保能清干净） */
export async function DELETE(req: NextRequest) {
  const res = NextResponse.json({ success: true });
  res.cookies.set(SESSION_COOKIE, '', buildAuthCookieOptions(req, 0));
  return res;
}
