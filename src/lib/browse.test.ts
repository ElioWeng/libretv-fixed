import { describe, expect, it } from 'vitest';
import { applyShortStatus } from './browse';

describe('applyShortStatus', () => {
  const items = [{ badge: '已完结' }, { badge: '更新至30集' }, {}];
  it('已完结/连载中按 remarks 筛', () => {
    expect(applyShortStatus(items, '已完结', [])).toHaveLength(1);
    expect(applyShortStatus(items, '连载中', [])).toEqual([{ badge: '更新至30集' }]);
  });
  it('热门无 hits 数据保持原序', () => {
    expect(applyShortStatus(items, '热门', [0, 0, 0])).toEqual(items);
  });
});
