import { describe, expect, it } from 'vitest';
import { normalizeDeviceLabel, parseUserAgent } from './device-label';

describe('parseUserAgent 设备标签', () => {
  it('iPhone Safari：只标 iPhone（UA 无具体型号、不带系统）', () => {
    const ua =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
    expect(parseUserAgent(ua)).toEqual({ label: 'iPhone', platform: 'ios' });
  });

  it('iPad Safari', () => {
    const ua =
      'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
    expect(parseUserAgent(ua)).toEqual({ label: 'iPad', platform: 'ios' });
  });

  it('安卓 Chrome 三星：代号映射友好名', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 14; SM-S9180 Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36';
    expect(parseUserAgent(ua)).toEqual({ label: 'Galaxy S23 Ultra', platform: 'android' });
  });

  it('安卓 Chrome 小米：代码映射手机名字', () => {
    const ua =
      'Mozilla/5.0 (Linux; U; Android 13; zh-cn; 2211133C Build/TKQ1.221114.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/106.0.5249.126 Mobile Safari/537.36 XiaoMi/MiuiBrowser/14.0.0';
    expect(parseUserAgent(ua)).toEqual({ label: 'Xiaomi 13', platform: 'android' });
  });

  it('安卓 Pixel', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A.231205.015) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
    expect(parseUserAgent(ua)).toEqual({ label: 'Pixel 8', platform: 'android' });
  });

  it('安卓冻结 UA（机型 K）：标 Android 设备', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
    expect(parseUserAgent(ua)).toEqual({ label: 'Android 设备', platform: 'android' });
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

  it('微信内置浏览器：只显示设备名字', () => {
    const iphoneWx =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.47(0x18002f2c) NetType/WIFI Language/zh_CN';
    expect(parseUserAgent(iphoneWx)).toEqual({ label: 'iPhone', platform: 'ios' });
    const androidWx =
      'Mozilla/5.0 (Linux; Android 13; 2201123C Build/TKQ1.220807.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/107.0.5304.141 Mobile Safari/537.36 XWEB/5063 MMWEBSDK/20230701 MMWEBID/1234 MicroMessenger/8.0.40.2420(0x28002837) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64';
    expect(parseUserAgent(androidWx)).toEqual({ label: 'Xiaomi 12', platform: 'android' });
  });

  it('空 UA / 无法识别', () => {
    expect(parseUserAgent(null)).toEqual({ label: '未知设备', platform: 'unknown' });
    expect(parseUserAgent('')).toEqual({ label: '未知设备', platform: 'unknown' });
    expect(parseUserAgent('curl/8.0')).toEqual({ label: '未知设备', platform: 'unknown' });
  });

  it('国行安卓代码映射手机名字（vivo/OPPO/一加/realme/荣耀/华为）', () => {
    const mk = (model: string) =>
      `Mozilla/5.0 (Linux; Android 16; ${model} Build/XX) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36`;
    expect(parseUserAgent(mk('V2536A')).label).toBe('iQOO Z11 Turbo');
    expect(parseUserAgent(mk('V2309A')).label).toBe('vivo X100');
    expect(parseUserAgent(mk('PKG110')).label).toBe('一加 Ace 5');
    expect(parseUserAgent(mk('RMX3888')).label).toBe('真我 GT5 Pro');
    expect(parseUserAgent(mk('BVL-AN00')).label).toBe('荣耀 Magic6');
    expect(parseUserAgent(mk('ALN-AL00')).label).toBe('华为 Mate 60 Pro');
    expect(parseUserAgent(mk('23127PN0CC')).label).toBe('Xiaomi 14');
  });

  it('未知代码原样显示；旧标签归一去掉系统并映射名字', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 15; ZZ9999X Build/XX) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36';
    expect(parseUserAgent(ua).label).toBe('ZZ9999X');
    expect(normalizeDeviceLabel('V2536A · Android 16')).toBe('iQOO Z11 Turbo');
    expect(normalizeDeviceLabel('iPhone · iOS 18.7')).toBe('iPhone');
    expect(normalizeDeviceLabel('Galaxy S23 Ultra · Android 14')).toBe('Galaxy S23 Ultra');
  });
});
