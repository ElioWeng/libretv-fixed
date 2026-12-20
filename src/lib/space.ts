/**
 * 云端上传空间（Vercel Blob，public store + 随机后缀）：
 * - 奶龙用我这边网络下载压缩后上传，Ma 在站内看，看完自动删除；
 * - Ma 也可自己从手机上传。免费额度 1GB 存储 / 10GB 月流量（Hobby），
 *   超限 Blob 停用 30 天，所以单文件与总量都要克制，14 天自动过期兜底。
 * - pathname 约定：`space/v1--<encodeURIComponent(标题)>.<ext>`，
 *   Blob 随机后缀插在扩展名前，列表时反解标题，无需额外数据库。
 */

export const SPACE_PREFIX = 'space/';
export const SPACE_TTL_DAYS = 14;
export const SPACE_MAX_FILE_BYTES = 900 * 1024 * 1024;
export const SPACE_QUOTA_BYTES = 1024 * 1024 * 1024;

export interface SpaceItem {
  url: string;
  pathname: string;
  title: string;
  size: number;
  uploadedAt: string;
}

export function spacePathnameForTitle(title: string, ext = 'mp4'): string {
  const clean = title.trim().slice(0, 80) || '未命名视频';
  return `${SPACE_PREFIX}v1--${encodeURIComponent(clean)}.${ext.replace(/^\./, '')}`;
}

export function titleFromSpacePathname(pathname: string): string {
  const name = pathname.startsWith(SPACE_PREFIX) ? pathname.slice(SPACE_PREFIX.length) : pathname;
  const noExt = name.replace(/\.[a-zA-Z0-9]{2,5}$/, '');
  const body = noExt.startsWith('v1--') ? noExt.slice(4) : noExt;
  // Blob addRandomSuffix 在扩展名前加 `-<随机串>`，反解标题时去掉
  const withoutSuffix = body.replace(/-[A-Za-z0-9]{10,}$/, '');
  try {
    return decodeURIComponent(withoutSuffix) || '未命名视频';
  } catch {
    return withoutSuffix || '未命名视频';
  }
}

export function isSpaceBlobUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      u.hostname.endsWith('.blob.vercel-storage.com') &&
      decodeURIComponent(u.pathname).startsWith(`/${SPACE_PREFIX}`)
    );
  } catch {
    return false;
  }
}

/** 站内中转播放地址（Blob 直链大陆直连不通，走本站域名，见 /api/space/stream） */
export function spaceStreamUrl(blobUrl: string): string {
  return `/api/space/stream?u=${encodeURIComponent(blobUrl)}`;
}
