/**
 * 移动端播放手势纯逻辑：双击分区、长按倍速、横滑快进/快退。
 * 只做判定与计算不碰 DOM/播放器，便于单测；事件接入见 player-shell。
 * ArtPlayer 自带手势（横滑实时 seek）已关闭，避免与这里的「松手跳转」冲突。
 */

/** 长按判定时间（ms）：按住超过此时长且未移动才触发临时倍速 */
export const LONG_PRESS_MS = 450;
/** 长按临时倍速 */
export const LONG_PRESS_RATE = 2;
/** 移动超过此距离（px）取消长按（转滑动判定） */
export const MOVE_CANCEL_PX = 10;
/** 滑动方向锁定阈值（px）：位移超过才判定横/竖，竖滑不误触快进 */
export const SWIPE_LOCK_PX = 12;
/** 双击间隔上限（ms） */
export const DOUBLE_TAP_MS = 300;
/** 双击两次落点最大距离（px），超了算两次单击 */
export const DOUBLE_TAP_DIST_PX = 60;
/** 双击左/右侧快退/快进秒数 */
export const DOUBLE_TAP_SEEK_SECONDS = 10;
/** 横滑整屏宽对应的秒数：固定 ±90s，大跨度跳转走进度条 */
export const SWIPE_FULL_WIDTH_SECONDS = 90;
/** 屏幕左右边缘安全区（px）：此内起手不拦截横滑，留给系统侧滑返回 */
export const EDGE_SAFE_PX = 24;

export type TapZone = 'left' | 'center' | 'right';
export type SwipeDirection = 'pending' | 'horizontal' | 'vertical';

/** 双击分区：横向三等分，中央暂停/播放，左快退、右快进 */
export function tapZone(x: number, width: number): TapZone {
  if (!Number.isFinite(x) || !Number.isFinite(width) || width <= 0) return 'center';
  const ratio = x / width;
  if (ratio < 1 / 3) return 'left';
  if (ratio > 2 / 3) return 'right';
  return 'center';
}

/** 起手点是否在左右边缘安全区内（相对播放器左上角的 x） */
export function isEdgeStart(x: number, width: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(width) || width <= 0) return false;
  return x < EDGE_SAFE_PX || x > width - EDGE_SAFE_PX;
}

/**
 * 滑动方向锁定：位移未过阈值为 pending；
 * 横向位移明显占优才锁 horizontal，否则 vertical（竖滑放行页面滚动，不快进）。
 */
export function classifySwipe(dx: number, dy: number): SwipeDirection {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (Math.max(ax, ay) < SWIPE_LOCK_PX) return 'pending';
  return ax > ay * 1.2 ? 'horizontal' : 'vertical';
}

/** 横滑位移 → 秒数增量（整屏宽 = ±90s） */
export function swipeDeltaSeconds(dx: number, width: number): number {
  if (!Number.isFinite(dx) || !Number.isFinite(width) || width <= 0) return 0;
  return (dx / width) * SWIPE_FULL_WIDTH_SECONDS;
}

/** 横滑目标位置：起点 + 增量，夹在 [0, 时长-1]（避免滑到末尾直接触发 ended） */
export function swipeTarget(startTime: number, dx: number, width: number, duration: number): number {
  const start = Number.isFinite(startTime) && startTime > 0 ? startTime : 0;
  const target = start + swipeDeltaSeconds(dx, width);
  if (Number.isFinite(duration) && duration > 0) {
    return Math.min(Math.max(0, target), Math.max(0, duration - 1));
  }
  return Math.max(0, target);
}

/** 双击左/右侧目标位置（±10s，同样夹末尾） */
export function doubleTapSeekTarget(current: number, zone: TapZone, duration: number): number {
  const cur = Number.isFinite(current) && current > 0 ? current : 0;
  const delta = zone === 'right' ? DOUBLE_TAP_SEEK_SECONDS : zone === 'left' ? -DOUBLE_TAP_SEEK_SECONDS : 0;
  const target = cur + delta;
  if (Number.isFinite(duration) && duration > 0) {
    return Math.min(Math.max(0, target), Math.max(0, duration - 1));
  }
  return Math.max(0, target);
}

/** 是否构成双击：间隔与落点距离都在阈值内 */
export function isDoubleTap(
  prev: { time: number; x: number; y: number } | null,
  next: { time: number; x: number; y: number },
): boolean {
  if (!prev) return false;
  if (next.time - prev.time > DOUBLE_TAP_MS || next.time < prev.time) return false;
  return Math.hypot(next.x - prev.x, next.y - prev.y) <= DOUBLE_TAP_DIST_PX;
}

/** 移动是否已取消长按 */
export function movedBeyondCancel(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > MOVE_CANCEL_PX;
}
