import { describe, expect, it } from 'vitest';
import { isSpaceBlobUrl, spacePathnameForTitle, titleFromSpacePathname } from './space';

describe('space pathname', () => {
  it('标题编码往返（含随机后缀）', () => {
    const pathname = spacePathnameForTitle('狂飙 第1集');
    expect(pathname.startsWith('space/v1--')).toBe(true);
    // Blob 随机后缀插在扩展名前
    const withSuffix = pathname.replace(/\.mp4$/, '-AbCdEfGhIjKlMnOp.mp4');
    expect(titleFromSpacePathname(withSuffix)).toBe('狂飙 第1集');
    expect(titleFromSpacePathname(pathname)).toBe('狂飙 第1集');
  });

  it('空标题兜底', () => {
    expect(titleFromSpacePathname(spacePathnameForTitle('  '))).toBe('未命名视频');
  });

  it('isSpaceBlobUrl 只认本站 space 前缀的 Blob 地址', () => {
    expect(
      isSpaceBlobUrl('https://abc.public.blob.vercel-storage.com/space/v1--x-AbCdEfGhIjKl.mp4')
    ).toBe(true);
    expect(isSpaceBlobUrl('https://abc.public.blob.vercel-storage.com/other/x.mp4')).toBe(false);
    expect(isSpaceBlobUrl('https://evil.example.com/space/x.mp4')).toBe(false);
    expect(isSpaceBlobUrl('not-a-url')).toBe(false);
  });
});
