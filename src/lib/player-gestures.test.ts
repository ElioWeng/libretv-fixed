import { describe, expect, it } from 'vitest';

import {
  classifySwipe,
  doubleTapSeekTarget,
  isDoubleTap,
  isEdgeStart,
  movedBeyondCancel,
  swipeDeltaSeconds,
  swipeTarget,
  tapZone,
} from './player-gestures';

describe('tapZone 双击分区', () => {
  it('横向三等分：左/中央/右', () => {
    expect(tapZone(50, 300)).toBe('left');
    expect(tapZone(150, 300)).toBe('center');
    expect(tapZone(250, 300)).toBe('right');
    expect(tapZone(100, 300)).toBe('center');
    expect(tapZone(200, 300)).toBe('center');
  });
  it('异常输入回中央', () => {
    expect(tapZone(Number.NaN, 300)).toBe('center');
    expect(tapZone(10, 0)).toBe('center');
  });
});

describe('isEdgeStart 边缘安全区', () => {
  it('左右 24px 内为安全区', () => {
    expect(isEdgeStart(0, 400)).toBe(true);
    expect(isEdgeStart(23, 400)).toBe(true);
    expect(isEdgeStart(24, 400)).toBe(false);
    expect(isEdgeStart(200, 400)).toBe(false);
    expect(isEdgeStart(377, 400)).toBe(true);
    expect(isEdgeStart(376, 400)).toBe(false);
  });
});

describe('classifySwipe 方向锁定', () => {
  it('小位移 pending', () => {
    expect(classifySwipe(5, 3)).toBe('pending');
    expect(classifySwipe(0, 0)).toBe('pending');
  });
  it('横向占优锁 horizontal', () => {
    expect(classifySwipe(40, 10)).toBe('horizontal');
    expect(classifySwipe(-40, -10)).toBe('horizontal');
  });
  it('竖向或斜向不占优锁 vertical（不误触快进）', () => {
    expect(classifySwipe(10, 40)).toBe('vertical');
    expect(classifySwipe(30, 30)).toBe('vertical');
  });
});

describe('横滑映射', () => {
  it('整屏宽 = 90 秒，半屏 45 秒，方向带符号', () => {
    expect(swipeDeltaSeconds(400, 400)).toBe(90);
    expect(swipeDeltaSeconds(200, 400)).toBe(45);
    expect(swipeDeltaSeconds(-200, 400)).toBe(-45);
    expect(swipeDeltaSeconds(100, 0)).toBe(0);
  });
  it('目标位置夹在 [0, 时长-1]', () => {
    expect(swipeTarget(600, 200, 400, 2700)).toBe(645);
    expect(swipeTarget(10, -400, 400, 2700)).toBe(0);
    expect(swipeTarget(2690, 400, 400, 2700)).toBe(2699);
    expect(swipeTarget(600, 200, 400, Number.NaN)).toBe(645);
  });
});

describe('doubleTapSeekTarget', () => {
  it('右 +10、左 -10、中央不动，夹边界', () => {
    expect(doubleTapSeekTarget(100, 'right', 2700)).toBe(110);
    expect(doubleTapSeekTarget(100, 'left', 2700)).toBe(90);
    expect(doubleTapSeekTarget(100, 'center', 2700)).toBe(100);
    expect(doubleTapSeekTarget(5, 'left', 2700)).toBe(0);
    expect(doubleTapSeekTarget(2695, 'right', 2700)).toBe(2699);
  });
});

describe('isDoubleTap / movedBeyondCancel', () => {
  it('间隔与距离都在阈值内才算双击', () => {
    const prev = { time: 1000, x: 150, y: 100 };
    expect(isDoubleTap(prev, { time: 1250, x: 160, y: 105 })).toBe(true);
    expect(isDoubleTap(prev, { time: 1400, x: 150, y: 100 })).toBe(false);
    expect(isDoubleTap(prev, { time: 1100, x: 300, y: 100 })).toBe(false);
    expect(isDoubleTap(null, { time: 1100, x: 150, y: 100 })).toBe(false);
  });
  it('移动超 10px 取消长按', () => {
    expect(movedBeyondCancel(3, 4)).toBe(false);
    expect(movedBeyondCancel(11, 0)).toBe(true);
    expect(movedBeyondCancel(8, 8)).toBe(true);
  });
});
