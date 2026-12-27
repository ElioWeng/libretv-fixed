import { NextResponse } from 'next/server';
import {
  getHistoryDevices,
  getOnlineDevices,
  MAX_ONLINE_DEVICES,
  ONLINE_WINDOW_MS,
} from '@/lib/online';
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
  // 历史登录设备（2026-12-28 起记录）；读取失败给空数组，不拖垮在线统计
  const history = (await getHistoryDevices()) ?? [];
  return NextResponse.json(
    {
      online: result.online,
      maxOnline: MAX_ONLINE_DEVICES,
      devices: result.devices,
      history,
      windowMinutes: ONLINE_WINDOW_MS / 60_000,
      ts: Date.now(),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
