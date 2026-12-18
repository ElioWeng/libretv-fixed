import { NextRequest, NextResponse } from 'next/server';
import {
  SESSION_COOKIE,
  isValidDeviceId,
  sessionInfoFromCookieHeader,
  signSession,
} from '@/lib/auth';
import { isDeviceBanned } from '@/lib/online';

export const runtime = 'nodejs';

function shouldUseSecureCookie(req: NextRequest): boolean {
  const explicit = (process.env.COOKIE_SECURE ?? '').trim().toLowerCase();
  if (explicit === 'true' || explicit === '1') return true;
  if (explicit === 'false' || explicit === '0') return false;
  const trustProxy = ['true', '1'].includes((process.env.TRUST_PROXY ?? '').trim().toLowerCase());
  if (trustProxy) {
    const proto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    if (proto === 'https') return true;
    if (proto === 'http') return false;
  }
  return req.nextUrl.protocol === 'https:';
}

/**
 * 旧格式 cookie（无 deviceId）补绑设备：会话有效时换发带 deviceId 的新 cookie，
 * 用户不用重新登录。已绑定的 cookie 不允许换绑（防被封设备换 UUID 洗白）。
 */
export async function POST(req: NextRequest) {
  const session = sessionInfoFromCookieHeader(req.headers.get('cookie'));
  if (!session) {
    return NextResponse.json({ success: false, error: '未登录' }, { status: 401 });
  }
  if (session.deviceId) {
    if (await isDeviceBanned(session.deviceId)) {
      return NextResponse.json(
        { success: false, blocked: true, error: '该设备已被移除' },
        { status: 403 }
      );
    }
    return NextResponse.json({ success: true, alreadyBound: true });
  }

  let deviceId: string | null = null;
  try {
    const body = (await req.json()) as { deviceId?: string };
    deviceId = isValidDeviceId(body.deviceId) ? body.deviceId : null;
  } catch {
    deviceId = null;
  }
  if (!deviceId) {
    return NextResponse.json({ success: false, error: 'deviceId 格式不正确' }, { status: 400 });
  }
  if (await isDeviceBanned(deviceId)) {
    return NextResponse.json(
      { success: false, blocked: true, error: '该设备已被移除，无法登录' },
      { status: 403 }
    );
  }

  const { token, expiresAt } = signSession(deviceId);
  const res = NextResponse.json({ success: true });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: shouldUseSecureCookie(req),
    maxAge: Math.floor((expiresAt - Date.now()) / 1000),
  });
  return res;
}
