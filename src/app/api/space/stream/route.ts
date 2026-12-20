import { guardRequest, jsonError } from '@/lib/api-guard';
import { isSpaceBlobUrl } from '@/lib/space';

export const runtime = 'nodejs';

/**
 * 云端空间视频中转播放：Blob 直链域名（*.blob.vercel-storage.com）
 * 大陆手机直连不通（2026-12-20 Ma 真机实测黑屏），改走本站域名中转，
 * Range 透传保证拖动进度。代价是耗 Vercel 流量（省流版一集约 28MB，
 * 100GB/月额度够看上千集）。仅已登录设备、仅本站 space/ 文件。
 */
export async function GET(req: Request) {
  const guard = await guardRequest(req);
  if (guard) return guard;
  const target = new URL(req.url).searchParams.get('u') ?? '';
  if (!isSpaceBlobUrl(target)) {
    return jsonError('只能播放云端空间里的文件', 400);
  }
  const range = req.headers.get('range');
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      headers: range ? { Range: range } : {},
      cache: 'no-store',
    });
  } catch {
    return jsonError('云端空间文件读取失败', 502);
  }
  if (!upstream.ok && upstream.status !== 206) {
    return jsonError(`云端空间文件读取失败（${upstream.status}）`, 502);
  }
  const headers = new Headers();
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has('content-type')) headers.set('content-type', 'video/mp4');
  headers.set('Cache-Control', 'private, no-store');
  return new Response(upstream.body, { status: upstream.status, headers });
}
