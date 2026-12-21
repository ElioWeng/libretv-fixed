import { describe, expect, it } from 'vitest';
import { mergeShortDramaLists } from './short-drama';

describe('mergeShortDramaLists', () => {
  it('按更新时间倒序、同名去重、remarks 作角标', () => {
    const items = mergeShortDramaLists([
      { sourceKey: 'a', items: [
        { vod_id: 1, vod_name: '旧剧', vod_pic: 'p1', vod_remarks: '已完结', vod_time: '2026-12-20 10:00:00' },
        { vod_id: 2, vod_name: '同名剧', vod_pic: 'p2', vod_time: '2026-12-21 09:00:00' },
      ]},
      { sourceKey: 'b', items: [
        { vod_id: 3, vod_name: '同名剧', vod_pic: 'p3', vod_time: '2026-12-21 12:00:00' },
        { vod_id: 4, vod_name: '新剧', vod_pic: 'p4', vod_remarks: '更新至30集', vod_time: '2026-12-21 18:00:00' },
        { vod_id: 5, vod_name: '  ', vod_time: '2026-12-21 19:00:00' },
      ]},
    ]);
    expect(items.map((i) => i.title)).toEqual(['新剧', '同名剧', '旧剧']);
    expect(items[0].badge).toBe('更新至30集');
    expect(items[2].badge).toBe('已完结');
  });
});
