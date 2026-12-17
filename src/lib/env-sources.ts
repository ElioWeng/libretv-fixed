import type { SourceConfig } from './types';
import { normalizeAdultFlag, parseJsonArrayWithWarnings, type ParsedEnvResult } from './env-parse';

/**
 * 部署者通过 DEFAULT_SOURCES 环境变量预置的采集站。
 * 格式为 JSON 数组：[{"name":"源名","url":"https://.../api.php/provide/vod","detail":"https://...","isAdult":false}]
 * 逐项容错：合法项保留，非法项跳过并记入 warnings（经 /api/status 给已登录管理员）。
 */
export function getEnvSourcesWithWarnings(): ParsedEnvResult<SourceConfig> {
  return parseJsonArrayWithWarnings(process.env.DEFAULT_SOURCES, 'DEFAULT_SOURCES', (item, i) => {
    if (typeof item !== 'object' || item === null) return { valid: false, reason: '不是对象' };
    const { name, url, detail, isAdult } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim()) return { valid: false, reason: '缺少 name' };
    if (typeof url !== 'string' || !/^https?:\/\//.test(url.trim())) {
      return { valid: false, reason: 'url 必须以 http:// 或 https:// 开头' };
    }
    return { valid: true, value: {
      key: `env_${i}`, name: name.trim(), url: url.trim().replace(/\/+$/, ''),
      detail: typeof detail === 'string' && detail.trim() ? detail.trim() : undefined,
      isAdult: normalizeAdultFlag(isAdult),
    } };
  });
}

export function getEnvSources(): SourceConfig[] {
  return getEnvSourcesWithWarnings().items;
}
