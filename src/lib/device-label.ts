/**
 * 从 User-Agent 解析设备标签（只存标签，不存 UA 原文、不存 IP）。
 *
 * - iPhone/iPad：苹果 UA 不含具体型号，只能标「iPhone」
 * - 安卓：UA 里带机型代号（如 V2536A、SM-S9180），映射成手机名字
 * - 桌面：标「系统 · 浏览器」
 * 标签只显示设备名字，不带系统版本。
 */

import { ANDROID_MODEL_NAMES } from './device-models';

export interface DeviceInfo {
  label: string;
  platform: 'ios' | 'android' | 'desktop' | 'unknown';
}

/** 三星常见机型代号 → 友好名（映射不到就原样显示代号） */
const SAMSUNG_MODELS: Record<string, string> = {
  'SM-S928': 'Galaxy S24 Ultra',
  'SM-S926': 'Galaxy S24+',
  'SM-S921': 'Galaxy S24',
  'SM-S918': 'Galaxy S23 Ultra',
  'SM-S916': 'Galaxy S23+',
  'SM-S911': 'Galaxy S23',
  'SM-S908': 'Galaxy S22 Ultra',
  'SM-S906': 'Galaxy S22+',
  'SM-S901': 'Galaxy S22',
  'SM-G998': 'Galaxy S21 Ultra',
  'SM-G991': 'Galaxy S21',
  'SM-F946': 'Galaxy Z Fold5',
  'SM-F956': 'Galaxy Z Fold6',
  'SM-F731': 'Galaxy Z Flip5',
  'SM-F741': 'Galaxy Z Flip6',
  'SM-A556': 'Galaxy A55',
  'SM-A546': 'Galaxy A54',
  'SM-A356': 'Galaxy A35',
  'SM-A256': 'Galaxy A25',
  'SM-A156': 'Galaxy A15',
  'SM-X710': 'Galaxy Tab S9',
  'SM-X810': 'Galaxy Tab S9+',
  'SM-X910': 'Galaxy Tab S9 Ultra',
};

export function friendlyModel(model: string): string {
  const exact = ANDROID_MODEL_NAMES[model.toUpperCase()];
  if (exact) return exact;
  const samsung = model.match(/^SM-[A-Z]\d{3}/i);
  if (samsung) {
    const hit = SAMSUNG_MODELS[samsung[0].toUpperCase()];
    if (hit) return hit;
  }
  return model;
}

function browserName(ua: string): string {
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return '浏览器';
}

/** 旧标签（带系统版本/代码）归一成只显示名字，stats 返回时用 */
export function normalizeDeviceLabel(label: string): string {
  const name = label
    .replace(/\s*·\s*(Android|iOS)\s*[\d.]+/gi, '')
    .replace(/\s*·\s*微信/g, '')
    .trim();
  return friendlyModel(name);
}

export function parseUserAgent(ua: string | null | undefined): DeviceInfo {
  if (!ua) return { label: '未知设备', platform: 'unknown' };

  // iPhone / iPad / iPod：UA 不给具体型号
  const iosDevice = ua.match(/\b(iPhone|iPad|iPod)\b/);
  if (iosDevice) {
    return { label: iosDevice[1], platform: 'ios' };
  }

  // 安卓：机型在 "Android 版本; 机型 Build/" 或 "Android 版本; 机型)" 里
  const android = ua.match(/Android[ /](\d+(?:\.\d+)?)/i);
  if (android) {
    const modelMatch =
      ua.match(/Android[^;)]*;\s*(?:[a-z]{2}-[A-Z]{2};\s*)?([^;)]+?)(?:\s+Build\/|\))/i) ||
      ua.match(/;\s*([^;)]+?)\s+Build\//i);
    let model = modelMatch?.[1]?.trim().replace(/\s+/g, ' ') ?? '';
    // Chrome 冻结 UA 机型为 "K" 或空，视为未知机型
    if (!model || model === 'K' || /^wv$/i.test(model)) model = '';
    const label = model ? friendlyModel(model) : 'Android 设备';
    return { label, platform: 'android' };
  }

  // 桌面
  let os = '';
  if (/Windows NT/.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/.test(ua)) os = 'Mac';
  else if (/Linux|X11/.test(ua)) os = 'Linux';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  if (os) {
    return { label: `${os} · ${browserName(ua)}`, platform: 'desktop' };
  }

  return { label: '未知设备', platform: 'unknown' };
}
