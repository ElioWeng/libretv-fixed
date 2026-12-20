import { NextResponse } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { SPACE_MAX_FILE_BYTES, SPACE_PREFIX, SPACE_TTL_DAYS } from '@/lib/space';

export const runtime = 'nodejs';

/**
 * 云端空间客户端直传的 token 签发（文件不经本站函数，无 4.5MB body 上限）。
 * 仅已登录设备可签发；只许写 space/ 前缀、只许视频类型、单文件上限、
 * 随机后缀防猜、14 天自动过期。
 */
export async function POST(req: Request) {
  const guard = await guardRequest(req);
  if (guard) return guard;
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return jsonError('云端空间未配置', 503);
  }
  const body = (await req.json()) as HandleUploadBody;
  try {
    const json = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith(SPACE_PREFIX)) {
          throw new Error('只能上传到云端空间目录');
        }
        return {
          allowedContentTypes: ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska'],
          maximumSizeInBytes: SPACE_MAX_FILE_BYTES,
          addRandomSuffix: true,
          ttlDays: SPACE_TTL_DAYS,
        };
      },
    });
    return NextResponse.json(json);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '上传签发失败', 400);
  }
}
