import { describe, expect, it } from 'vitest';
import { parseUserAgent } from './device-label';

describe('parseUserAgent 设备标签', () => {
  it('iPhone Safari：标 iPhone + iOS 版本（UA 无具体型号）', () => {
    const ua =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
    expect(parseUserAgent(ua)).toEqual({ label: 'iPhone · iOS 17.2', platform: 'ios' });
  });

  it('iPad Safari', () => {
    const ua =
      'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
    expect(parseUserAgent(ua)).toEqual({ label: 'iPad · iOS 16.6', platform: 'ios' });
  });

  it('安卓 Chrome 三星：代号映射友好名', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 14; SM-S9180 Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36';
    expect(parseUserAgent(ua)).toEqual({ label: 'Galaxy S23 Ultra · Android 14', platform: 'android' });
  });

  it('安卓 Chrome 小米：保留机型名', () => {
    const ua =
      'Mozilla/5.0 (Linux; U; Android 13; zh-cn; 2211133C Build/TKQ1.221114.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/106.0.5249.126 Mobile Safari/537.36 XiaoMi/MiuiBrowser/14.0.0';
    const info = parseUserAgent(ua);
    expect(info.platform).toBe('android');
    expect(info.label).toContain('2211133C');
    expect(info.label).toContain('Android 13');
  });

  it('安卓 Pixel', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A.231205.015) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
    expect(parseUserAgent(ua)).toEqual({ label: 'Pixel 8 · Android 14', platform: 'android' });
  });

  it('安卓冻结 UA（机型 K）：标 Android 设备', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
    expect(parseUserAgent(ua)).toEqual({ label: 'Android 设备 · Android 10', platform: 'android' });
  });

  it('桌面 Chrome / Edge', () => {
    const chrome =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    expect(parseUserAgent(chrome)).toEqual({ label: 'Windows · Chrome', platform: 'desktop' });
    const edge = `${chrome} Edg/120.0.2210.91`;
    expect(parseUserAgent(edge)).toEqual({ label: 'Windows · Edge', platform: 'desktop' });
    const mac =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15';
    expect(parseUserAgent(mac)).toEqual({ label: 'Mac · Safari', platform: 'desktop' });
  });

  it('微信内置浏览器：iPhone 与安卓都加微信后缀', () => {
    const iphoneWx =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.47(0x18002f2c) NetType/WIFI Language/zh_CN';
    expect(parseUserAgent(iphoneWx)).toEqual({ label: 'iPhone · iOS 17.2 · 微信', platform: 'ios' });
    const androidWx =
      'Mozilla/5.0 (Linux; Android 13; 2201123C Build/TKQ1.220807.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/107.0.5304.141 Mobile Safari/537.36 XWEB/5063 MMWEBSDK/20230701 MMWEBID/1234 MicroMessenger/8.0.40.2420(0x28002837) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64';
    const info = parseUserAgent(androidWx);
    expect(info.platform).toBe('android');
    expect(info.label).toContain('2201123C');
    expect(info.label).toContain('微信');
  });

  it('空 UA / 无法识别', () => {
    expect(parseUserAgent(null)).toEqual({ label: '未知设备', platform: 'unknown' });
    expect(parseUserAgent('')).toEqual({ label: '未知设备', platform: 'unknown' });
    expect(parseUserAgent('curl/8.0')).toEqual({ label: '未知设备', platform: 'unknown' });
  });
});
