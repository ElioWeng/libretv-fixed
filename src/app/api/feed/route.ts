import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchFeedPage, type FeedCategory } from '@/lib/feed';

export const runtime = 'nodejs';

/** 抖音式短视频流：短剧/AI漫剧/搞笑分类最新列表，带前 5 集 m3u8 */
export async function GET(req: Request) {
  const guarded = await guardRequest(req);
  if (guarded) return guarded;
  const sp = new URL(req.url).searchParams;
  const cat = sp.get('cat');
  const category: FeedCategory = cat === 'ai' || cat === 'funny' ? cat : 'short';
  try {
    const page = await fetchFeedPage(category, Number(sp.get('pg') || 1));
    return NextResponse.json(page, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : '短视频加载失败' }, { status: 502 });
  }
}
