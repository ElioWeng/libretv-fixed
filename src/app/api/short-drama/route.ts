import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchShortDramaPage } from '@/lib/short-drama';

export const runtime = 'nodejs';

/** 短剧专区：厂长 + 如意短剧分类最新列表合并分页，服务端转发 + 10 分钟缓存 */
export async function GET(req: Request) {
  const guarded = await guardRequest(req);
  if (guarded) return guarded;

  const pg = Number(new URL(req.url).searchParams.get('pg') || 1);
  try {
    const page = await fetchShortDramaPage(pg);
    return NextResponse.json(page, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '短剧列表获取失败' },
      { status: 502 }
    );
  }
}
