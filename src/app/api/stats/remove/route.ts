import { NextResponse } from 'next/server';
import { isValidDeviceId } from '@/lib/auth';
import { banDevice, unbanDevice, BAN_DURATION_MS } from '@/lib/online';
import { guardStatsRequest } from '@/lib/stats-auth';
import { invalidateBanCache } from '@/lib/api-guard';

export const runtime = 'nodejs';

/**
 * 仪表盘「移除设备」：把设备加入封禁名单 30 天并从在线集合移除。
 * 被封设备的心跳/登录/API 请求都会被拒（cookie 里绑定的 deviceId 一并校验，
 * 清 localStorage 换 UUID 绕不过已签发 cookie；但重新登录+新 UUID 仍可绕过，
 * 这是共享密码体系的固有限制）。
 * body: { deviceId, action?: 'remove' | 'unban' }，unban 用于误踢恢复。
 * 鉴权：x-stats-secret（见 stats-auth）。
 */
export async function POST(req: Request) {
  const guard = guardStatsRequest(req);
  if (guard) return guard;

  let body: { deviceId?: unknown; action?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: '请求格式错误' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  if (!isValidDeviceId(body.deviceId)) {
    return NextResponse.json(
      { error: 'deviceId 格式不正确' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const ok =
    body.action === 'unban'
      ? await unbanDevice(body.deviceId)
      : await banDevice(body.deviceId);
  if (!ok) {
    return NextResponse.json(
      { error: '统计服务不可用，操作未生效' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  invalidateBanCache(body.deviceId);
  return NextResponse.json(
    {
      ok: true,
      deviceId: body.deviceId,
      action: body.action === 'unban' ? 'unban' : 'remove',
      ...(body.action === 'unban' ? {} : { bannedUntil: Date.now() + BAN_DURATION_MS }),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
