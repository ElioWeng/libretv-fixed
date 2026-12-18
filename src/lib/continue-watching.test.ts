import { describe, expect, it } from 'vitest';
import { buildContinueWatching } from './continue-watching';
import type { HistoryEntry } from './db';

function entry(partial: Partial<HistoryEntry>): HistoryEntry {
  return {
    id: `${partial.sourceKey ?? 'a'}_${partial.vodId ?? '1'}`,
    sourceKey: 'a',
    vodId: '1',
    title: '剧A',
    episodeIndex: 2,
    totalEpisodes: 20,
    playbackPosition: 750,
    duration: 2700,
    timestamp: 1000,
    ...partial,
  };
}

describe('buildContinueWatching', () => {
  it('按最近观看排序并算进度比例', () => {
    const items = buildContinueWatching([
      entry({ title: '旧剧', vodId: '1', timestamp: 100 }),
      entry({ title: '新剧', vodId: '2', timestamp: 200 }),
    ]);
    expect(items.map((i) => i.entry.title)).toEqual(['新剧', '旧剧']);
    expect(items[0].resumeIndex).toBe(2);
    expect(items[0].resumePosition).toBe(750);
    expect(items[0].percent).toBeCloseTo((750 / 2700) * 100);
  });

  it('同剧跨源去重，只留最近一条', () => {
    const items = buildContinueWatching([
      entry({ sourceKey: 'a', timestamp: 100 }),
      entry({ sourceKey: 'b', vodId: '9', timestamp: 300 }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].entry.sourceKey).toBe('b');
  });

  it('本集看完续下一集、位置归零、无进度条', () => {
    const items = buildContinueWatching([
      entry({ playbackPosition: 2650, duration: 2700 }),
    ]);
    expect(items[0].resumeIndex).toBe(3);
    expect(items[0].resumePosition).toBe(0);
    expect(items[0].percent).toBeNull();
  });

  it('整部看完不再展示', () => {
    const items = buildContinueWatching([
      entry({ episodeIndex: 19, totalEpisodes: 20, playbackPosition: 2650 }),
    ]);
    expect(items).toHaveLength(0);
  });

  it('无总时长不编造进度比例，总集数未知不误判看完', () => {
    const items = buildContinueWatching([
      entry({ duration: 0, totalEpisodes: 0, playbackPosition: 9999 }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].percent).toBeNull();
    expect(items[0].resumePosition).toBe(9999);
  });

  it('限制条数', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      entry({ title: `剧${i}`, vodId: String(i), timestamp: i })
    );
    expect(buildContinueWatching(many)).toHaveLength(12);
    expect(buildContinueWatching(many, 3)).toHaveLength(3);
  });
});
