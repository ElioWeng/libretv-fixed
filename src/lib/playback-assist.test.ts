import { describe, expect, it } from 'vitest';
import {
  alignedEpisodeIndex,
  resumeEpisodeIndex,
  shouldPromptStall,
  skipIntroTarget,
  sortBySourceSpeed,
} from './playback-assist';

describe('skipIntroTarget', () => {
  it('快进 85 秒', () => {
    expect(skipIntroTarget(0, 3600)).toBe(85);
    expect(skipIntroTarget(10, 3600)).toBe(95);
  });
  it('不超过时长末尾', () => {
    expect(skipIntroTarget(3550, 3600)).toBe(3599);
    expect(skipIntroTarget(3599.5, 3600)).toBe(3599.5);
  });
  it('时长未知时只加 85', () => {
    expect(skipIntroTarget(5, 0)).toBe(90);
    expect(skipIntroTarget(Number.NaN, Number.NaN)).toBe(85);
  });
});

describe('shouldPromptStall', () => {
  it('达到 8 秒才提示', () => {
    expect(shouldPromptStall(7_999)).toBe(false);
    expect(shouldPromptStall(8_000)).toBe(true);
  });
});

describe('sortBySourceSpeed', () => {
  const items = [
    { sourceKey: 'slow', id: 1 },
    { sourceKey: 'fast', id: 2 },
    { sourceKey: 'unknown', id: 3 },
    { sourceKey: 'mid', id: 4 },
  ];
  it('快源在前、未知耗时最后', () => {
    const sorted = sortBySourceSpeed(items, { slow: 3000, fast: 400, mid: 1200 });
    expect(sorted.map((i) => i.sourceKey)).toEqual(['fast', 'mid', 'slow', 'unknown']);
  });
  it('同速按画质降序', () => {
    const sorted = sortBySourceSpeed(
      items,
      { slow: 1000, fast: 1000, mid: 1000, unknown: 1000 },
      (i) => i.id
    );
    expect(sorted.map((i) => i.id)).toEqual([4, 3, 2, 1]);
  });
  it('无耗时数据保持原顺序', () => {
    expect(sortBySourceSpeed(items, {}).map((i) => i.id)).toEqual([1, 2, 3, 4]);
  });
});

describe('resumeEpisodeIndex', () => {
  it('回到上次集数', () => {
    expect(resumeEpisodeIndex({ episodeIndex: 5, playbackPosition: 300, duration: 2700 }, 40)).toBe(5);
  });
  it('本集看完续下一集，最后一集看完无续播', () => {
    expect(resumeEpisodeIndex({ episodeIndex: 5, playbackPosition: 2600, duration: 2700 }, 40)).toBe(6);
    expect(resumeEpisodeIndex({ episodeIndex: 39, playbackPosition: 2600, duration: 2700 }, 40)).toBeNull();
  });
  it('无历史或越界返回 null', () => {
    expect(resumeEpisodeIndex(null, 40)).toBeNull();
    expect(resumeEpisodeIndex({ episodeIndex: 50, playbackPosition: 10, duration: 100 }, 40)).toBeNull();
  });
});

describe('alignedEpisodeIndex', () => {
  it('同集优先，集数不足夹到最后一集', () => {
    expect(alignedEpisodeIndex(5, 40)).toBe(5);
    expect(alignedEpisodeIndex(39, 20)).toBe(19);
    expect(alignedEpisodeIndex(3, 0)).toBe(0);
  });
});
