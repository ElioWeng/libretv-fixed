import { NextResponse } from 'next/server';
import { getOnlineDevices, MAX_ONLINE_DEVICES, ONLINE_WINDOW_MS } from '@/lib/online';
import { guardStatsRequest } from '@/lib/stats-auth';

export const runtime = 'nodejs';

/**
 * 只读统计接口（供外部仪表盘读取在线设备）。
 * 鉴权：x-stats-secret（见 stats-auth）。devices 带 deviceId，
 * 供仪表盘「移除设备」时调用 POST /api/stats/remove。
 */
export async function GET(req: Request) {
  const guard = guardStatsRequest(req);
  if (guard) return guard;

  const result = await getOnlineDevices();
  if (result === null) {
    return NextResponse.json(
      { error: '统计服务不可用', online: null },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  return NextResponse.json(
    {
      online: result.online,
      maxOnline: MAX_ONLINE_DEVICES,
      devices: result.devices,
      windowMinutes: ONLINE_WINDOW_MS / 60_000,
      ts: Date.now(),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
