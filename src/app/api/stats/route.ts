import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { getOnlineCount, ONLINE_WINDOW_MS } from '@/lib/online';

export const runtime = 'nodejs';

/** 恒定时间比对，避免密钥被逐字节时序猜测 */
function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * 只读统计接口（供外部仪表盘读取在线设备数）。
 * 鉴权：请求头 x-stats-secret 必须等于环境变量 STATS_SECRET；
 * 未配置 STATS_SECRET 时一律拒绝，不裸奔公开。
 */
export async function GET(req: Request) {
  const expected = process.env.STATS_SECRET;
  if (!expected || !secretMatches(req.headers.get('x-stats-secret'), expected)) {
    return NextResponse.json(
      { error: '未授权' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const online = await getOnlineCount();
  if (online === null) {
    return NextResponse.json(
      { error: '统计服务不可用', online: null },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  return NextResponse.json(
    { online, windowMinutes: ONLINE_WINDOW_MS / 60_000, ts: Date.now() },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
