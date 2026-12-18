import { describe, expect, it } from 'vitest';

import {
  computeEnhanceRect,
  enhanceColorForStrength,
  enhanceStrengthForWidth,
} from './video-enhance';

/**
 * 4K增强纯函数测试：强度分档与 canvas 覆盖区域。
 * GL 渲染本身在 node 环境测不了，靠线上/真机验证；这里锁住
 * 「低清强、高清克制」与「渲染不超显示尺寸×dpr 上限」两条约定。
 */
describe('enhanceStrengthForWidth', () => {
  it('低清源强一点，1080P 克制，4K 源最弱', () => {
    expect(enhanceStrengthForWidth(854)).toBeGreaterThan(enhanceStrengthForWidth(1280));
    expect(enhanceStrengthForWidth(1280)).toBeGreaterThan(enhanceStrengthForWidth(1920));
    expect(enhanceStrengthForWidth(1920)).toBeGreaterThan(enhanceStrengthForWidth(3840));
  });

  it('宽银幕 1920 宽与满幅 1080P 同档', () => {
    expect(enhanceStrengthForWidth(1920)).toBe(0.45);
  });

  it('未知宽度回退中间强度', () => {
    expect(enhanceStrengthForWidth(0)).toBe(0.5);
    expect(enhanceStrengthForWidth(Number.NaN)).toBe(0.5);
  });
});

describe('enhanceColorForStrength', () => {
  it('对比/饱和只轻微提升', () => {
    const { contrast, saturation } = enhanceColorForStrength(0.7);
    expect(contrast).toBeGreaterThan(1);
    expect(contrast).toBeLessThan(1.06);
    expect(saturation).toBeGreaterThan(1);
    expect(saturation).toBeLessThan(1.09);
  });

  it('强度 0 时不改变色彩', () => {
    expect(enhanceColorForStrength(0)).toEqual({ contrast: 1, saturation: 1 });
  });
});

describe('computeEnhanceRect', () => {
  it('宽银幕 contain 居中，上下留黑边', () => {
    // 播放器 16:9，视频 1920x800（2.4:1）
    const rect = computeEnhanceRect(1600, 900, 1920, 800, 2);
    expect(rect).not.toBeNull();
    expect(rect!.width).toBe(1600);
    expect(rect!.height).toBe(667);
    expect(rect!.left).toBe(0);
    expect(rect!.top).toBe(117);
  });

  it('竖屏视频左右留黑边', () => {
    const rect = computeEnhanceRect(1600, 900, 720, 1280, 1);
    expect(rect!.height).toBe(900);
    expect(rect!.width).toBe(506);
    expect(rect!.left).toBe(547);
  });

  it('后备像素不超过显示尺寸 × min(dpr,2)，不渲染 3840', () => {
    const rect = computeEnhanceRect(852, 393, 1920, 1080, 3);
    expect(rect!.pixelWidth).toBeLessThanOrEqual(rect!.width * 2);
    expect(rect!.pixelHeight).toBeLessThanOrEqual(rect!.height * 2);
  });

  it('画幅比拉伸模式铺满播放器', () => {
    const rect = computeEnhanceRect(1600, 900, 1920, 800, 1, true);
    expect(rect).toMatchObject({ left: 0, top: 0, width: 1600, height: 900 });
  });

  it('播放器尺寸为 0 时返回 null', () => {
    expect(computeEnhanceRect(0, 900, 1920, 1080, 1)).toBeNull();
  });
});
