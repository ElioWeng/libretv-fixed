import { NextResponse } from 'next/server';
import { del, list } from '@vercel/blob';
import { guardRequest, jsonError } from '@/lib/api-guard';
import {
  SPACE_PREFIX,
  SPACE_QUOTA_BYTES,
  SPACE_TTL_DAYS,
  isSpaceBlobUrl,
  titleFromSpacePathname,
  type SpaceItem,
} from '@/lib/space';

export const runtime = 'nodejs';

/**
 * 云端上传空间列表/删除（Vercel Blob）。
 * 鉴权走站点会话（guardRequest）：未登录看不到列表、删不了。
 * Blob 本身是 public + 随机后缀，链接不可猜；列表只对已登录设备下发。
 * 顺带清理超过 TTL 的残留（上传时已设 ttlDays，这里兜底旧文件）。
 */
export async function GET(req: Request) {
  const guard = await guardRequest(req);
  if (guard) return guard;
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return jsonError('云端空间未配置', 503);
  }
  try {
    const { blobs } = await list({ prefix: SPACE_PREFIX, limit: 100 });
    const cutoff = Date.now() - SPACE_TTL_DAYS * 24 * 3600 * 1000;
    const expired = blobs.filter((b) => new Date(b.uploadedAt).getTime() < cutoff);
    if (expired.length > 0) {
      await del(expired.map((b) => b.url)).catch(() => {});
    }
    const items: SpaceItem[] = blobs
      .filter((b) => !expired.includes(b))
      .map((b) => ({
        url: b.url,
        pathname: b.pathname,
        title: titleFromSpacePathname(b.pathname),
        size: b.size,
        uploadedAt: new Date(b.uploadedAt).toISOString(),
      }))
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
    return NextResponse.json(
      {
        items,
        usedBytes: items.reduce((sum, i) => sum + i.size, 0),
        quotaBytes: SPACE_QUOTA_BYTES,
        ttlDays: SPACE_TTL_DAYS,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return jsonError(
      `云端空间读取失败：${err instanceof Error ? err.message : '未知错误'}`,
      502
    );
  }
}

export async function DELETE(req: Request) {
  const guard = await guardRequest(req);
  if (guard) return guard;
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return jsonError('云端空间未配置', 503);
  }
  let url = '';
  try {
    const body = (await req.json()) as { url?: unknown };
    url = typeof body.url === 'string' ? body.url : '';
  } catch {
    return jsonError('请求格式不正确', 400);
  }
  if (!isSpaceBlobUrl(url)) {
    return jsonError('只能删除云端空间里的文件', 400);
  }
  try {
    await del(url);
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return jsonError(
      `删除失败：${err instanceof Error ? err.message : '未知错误'}`,
      502
    );
  }
}
