import crypto from 'node:crypto';
import { NextResponse } from 'next/server';

/** 恒定时间比对，避免密钥被逐字节时序猜测 */
function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * 统计/管理接口鉴权：请求头 x-stats-secret 必须等于环境变量 STATS_SECRET；
 * 未配置时一律拒绝。返回 null 表示放行，否则是 401 响应。
 */
export function guardStatsRequest(req: Request): NextResponse | null {
  const expected = process.env.STATS_SECRET;
  if (!expected || !secretMatches(req.headers.get('x-stats-secret'), expected)) {
    return NextResponse.json(
      { error: '未授权' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  return null;
}
