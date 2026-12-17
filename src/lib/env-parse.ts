/**
 * 环境变量配置的公共解析工具：逐项容错、isAdult 归一化、整数夹值。
 * 供 env-sources / env-live-sources / env-subscriptions / source-list / search 共用，
 * 避免各处规则分叉。
 */

export interface ParsedEnvResult<T> {
  items: T[];
  warnings: string[];
}

// 同一警告只打一次日志：getEnv* 在每次 /api/status 请求时都会重新解析，
// 配置写错时不能每来一个请求就刷一遍日志。
const warnedKeys = new Set<string>();
function warnOnce(msg: string) {
  if (warnedKeys.has(msg)) return;
  warnedKeys.add(msg);
  console.warn(msg);
}

/**
 * 解析 JSON 数组环境变量，逐项校验：合法项保留，非法项跳过并记入 warnings。
 * 整体 JSON 语法错误 / 不是数组时返回空 items + 一条 warning（无从逐项挽救）。
 */
export function parseJsonArrayWithWarnings<T>(
  rawEnv: string | undefined,
  envName: string,
  validateItem: (item: unknown, index: number) => { valid: true; value: T } | { valid: false; reason: string }
): ParsedEnvResult<T> {
  const trimmed = (rawEnv ?? '').trim();
  if (!trimmed) {
    return { items: [], warnings: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const msg = `${envName} JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`;
    warnOnce(msg);
    return { items: [], warnings: [msg] };
  }

  if (!Array.isArray(parsed)) {
    const msg = `${envName} 必须为 JSON 数组`;
    warnOnce(msg);
    return { items: [], warnings: [msg] };
  }

  const items: T[] = [];
  const warnings: string[] = [];

  parsed.forEach((entry, idx) => {
    try {
      const check = validateItem(entry, idx);
      if (check.valid) {
        items.push(check.value);
      } else {
        const warnMsg = `${envName}[${idx}] 已跳过: ${check.reason}`;
        warnOnce(warnMsg);
        warnings.push(warnMsg);
      }
    } catch (err) {
      const warnMsg = `${envName}[${idx}] 已跳过: ${err instanceof Error ? err.message : String(err)}`;
      warnOnce(warnMsg);
      warnings.push(warnMsg);
    }
  });

  return { items, warnings };
}

/**
 * isAdult 归一化：兼容 true / 1 / "true" / "1" / "yes"。
 * 订阅与环境变量里把布尔写成字符串很常见，只认严格 true 会让敏感源漏标。
 */
export function normalizeAdultFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }
  return false;
}

/**
 * 整数环境变量夹值：未设置 / 空字符串 / 非数字走 fallback，超出范围夹到边界。
 * 注意 Number('') === 0，空字符串必须先判，否则会被夹成最小值。
 */
export function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}
