import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { deleteProgressSync, getProgressSync, putProgressSync } from '@/lib/progress-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 多设备观看进度同步（全站共享一份，登录守卫）：
 * GET 拉全量（含墓碑与 clearedAt），POST 按时间戳合并写入，
 * DELETE 写墓碑 / 全量清空。Redis 不可用时返回 ok:false 空数据，
 * 前端静默降级到本地进度，不报错打扰。
 */

function noStore(body: unknown): NextResponse {
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(req: Request) {
  const guard = await guardRequest(req);
  if (guard) return guard;
  const data = await getProgressSync();
  if (!data) return noStore({ ok: false, history: [], progress: [], clearedAt: 0 });
  return noStore({ ok: true, ...data });
}

export async function POST(req: Request) {
  const guard = await guardRequest(req);
  if (guard) return guard;
  let body: { history?: unknown; progress?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }
  const history = Array.isArray(body.history) ? body.history : [];
  const progress = Array.isArray(body.progress) ? body.progress : [];
  const ok = await putProgressSync(history, progress);
  return noStore({ ok });
}

export async function DELETE(req: Request) {
  const guard = await guardRequest(req);
  if (guard) return guard;
  let body: { historyIds?: unknown; progressKeys?: unknown; clearAll?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }
  const historyIds = (Array.isArray(body.historyIds) ? body.historyIds : [])
    .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 620);
  const progressKeys = (Array.isArray(body.progressKeys) ? body.progressKeys : [])
    .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 700);
  const ok = await deleteProgressSync(historyIds, progressKeys, body.clearAll === true);
  return noStore({ ok });
}
