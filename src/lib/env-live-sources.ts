import type { LiveSourceConfig } from './types';
import { parseJsonArrayWithWarnings, type ParsedEnvResult } from './env-parse';

/**
 * 部署者通过 DEFAULT_LIVE_SOURCES 环境变量预置的直播源（M3U 订阅）。
 * 格式为 JSON 数组：[{"name":"源名","url":"https://.../list.m3u","epg":"https://.../epg.xml.gz"}]
 * 逐项容错：合法项保留，非法项跳过并记入 warnings。模式与 env-sources.ts 对齐。
 */
export function getEnvLiveSourcesWithWarnings(): ParsedEnvResult<LiveSourceConfig> {
  return parseJsonArrayWithWarnings(process.env.DEFAULT_LIVE_SOURCES, 'DEFAULT_LIVE_SOURCES', (item, i) => {
    if (typeof item !== 'object' || item === null) return { valid: false, reason: '不是对象' };
    const { name, url, epg } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim()) return { valid: false, reason: '缺少 name' };
    if (typeof url !== 'string' || !/^https?:\/\//.test(url.trim())) {
      return { valid: false, reason: 'url 必须以 http:// 或 https:// 开头' };
    }
    return { valid: true, value: {
      key: `envlive_${i}`, name: name.trim(), url: url.trim().replace(/\/+$/, ''),
      epg: typeof epg === 'string' && epg.trim() ? epg.trim() : undefined,
    } };
  });
}

export function getEnvLiveSources(): LiveSourceConfig[] {
  return getEnvLiveSourcesWithWarnings().items;
}
