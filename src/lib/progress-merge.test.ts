import { describe, expect, it } from 'vitest';
import {
  pruneKeys,
  remoteWins,
  sanitizeSyncHistory,
  sanitizeSyncProgress,
} from './progress-merge';

describe('remoteWins', () => {
  it('本地没有时 remote 胜', () => {
    expect(remoteWins(undefined, 100)).toBe(true);
  });
  it('更新者胜', () => {
    expect(remoteWins(100, 200)).toBe(true);
    expect(remoteWins(200, 100)).toBe(false);
  });
  it('同刻墓碑优先', () => {
    expect(remoteWins(100, 100, true, false)).toBe(true);
    expect(remoteWins(100, 100, false, true)).toBe(false);
    expect(remoteWins(100, 100)).toBe(false);
  });
});

describe('sanitize', () => {
  it('history 清洗并钳未来时间戳', () => {
    const e = sanitizeSyncHistory(
      { sourceKey: 'a', vodId: '1', title: 'x'.repeat(400), timestamp: 9999999999999, episodeIndex: 2.7 },
      1000
    );
    expect(e?.id).toBe('a_1');
    expect(e?.timestamp).toBe(1000);
    expect(e?.title.length).toBe(300);
    expect(e?.episodeIndex).toBe(2);
  });
  it('缺字段返回 null', () => {
    expect(sanitizeSyncHistory({ sourceKey: 'a' })).toBeNull();
    expect(sanitizeSyncHistory(null)).toBeNull();
    expect(sanitizeSyncProgress({ position: 5 })).toBeNull();
  });
  it('progress 墓碑保留', () => {
    const e = sanitizeSyncProgress({ key: 'a_1_0', position: 0, duration: 0, updatedAt: 500, deleted: true }, 1000);
    expect(e?.deleted).toBe(true);
  });
});

describe('pruneKeys', () => {
  it('先淘汰墓碑再淘汰最旧', () => {
    const entries: [string, { deleted?: boolean; ts: number }][] = [
      ['new', { ts: 300 }],
      ['old', { ts: 100 }],
      ['tomb-new', { deleted: true, ts: 400 }],
      ['mid', { ts: 200 }],
    ];
    expect(pruneKeys(entries, (e) => e.ts, 2)).toEqual(['tomb-new', 'old']);
    expect(pruneKeys(entries, (e) => e.ts, 4)).toEqual([]);
  });
});
