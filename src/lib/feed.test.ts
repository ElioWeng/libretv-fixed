import { describe, expect, it } from 'vitest';
import { parseEpisodes } from './feed';

describe('parseEpisodes', () => {
  it('解析名$地址#集，只留 m3u8，上限 5 集', () => {
    const eps = parseEpisodes('第1集$https://a.com/1.m3u8#第2集$https://a.com/share/2#第3集$https://a.com/3.m3u8?x=1$$$第1集$https://b.com/1.m3u8');
    expect(eps).toEqual([
      { name: '第1集', url: 'https://a.com/1.m3u8' },
      { name: '第3集', url: 'https://a.com/3.m3u8?x=1' },
    ]);
    expect(parseEpisodes(undefined)).toEqual([]);
  });
});
