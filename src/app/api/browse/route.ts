import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchBrowsePage, type BrowseCategory } from '@/lib/browse';

export const runtime = 'nodejs';

/** 首页分类浏览：短剧（含题材/状态子标签）/动漫/综艺/纪录片，厂长+如意聚合 */
export async function GET(req: Request) {
  const guarded = await guardRequest(req);
  if (guarded) return guarded;
  const sp = new URL(req.url).searchParams;
  const cat = sp.get('cat');
  const category: BrowseCategory = cat === 'anime' || cat === 'variety' || cat === 'doc' ? cat : 'short';
  try {
    const page = await fetchBrowsePage(category, Number(sp.get('pg') || 1), {
      genre: sp.get('genre') || undefined,
      status: sp.get('status') || undefined,
    });
    return NextResponse.json(page, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : '分类列表获取失败' }, { status: 502 });
  }
}
