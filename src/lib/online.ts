/**
 * 在线设备统计：前端心跳写入 Upstash Redis Sorted Set，
 * score 为最近一次心跳的时间戳（毫秒），统计窗口内活跃设备数即在线数。
 *
 * 走 Upstash REST API（原生 fetch，无新增依赖）。环境变量由 Vercel
 * Marketplace 的 Upstash 集成自动注入（KV_REST_API_URL / KV_REST_API_TOKEN，
 * 也兼容 UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN）。
 * 未配置或 Redis 不可用时所有函数静默降级（返回 null），不影响站点功能。
 */

export const ONLINE_WINDOW_MS = 5 * 60_000;
const ONLINE_KEY = 'online:devices';

function redisConfig(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

/** 执行一组 Redis 命令（pipeline），成功返回每条命令的 result，失败返回 null */
async function redisPipeline(commands: (string | number)[][]): Promise<unknown[] | null> {
  const cfg = redisConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { result?: unknown; error?: string }[];
    if (!Array.isArray(data) || data.some((d) => d?.error)) return null;
    return data.map((d) => d.result);
  } catch {
    return null;
  }
}

/** 记录一次心跳并清理窗口外设备；成功返回 true，降级返回 false */
export async function recordHeartbeat(deviceId: string, now = Date.now()): Promise<boolean> {
  const results = await redisPipeline([
    ['ZADD', ONLINE_KEY, now, deviceId],
    ['ZREMRANGEBYSCORE', ONLINE_KEY, '-inf', now - ONLINE_WINDOW_MS],
  ]);
  return results !== null;
}

/** 最近窗口内活跃设备数；Redis 不可用返回 null（与「0 人在线」区分） */
export async function getOnlineCount(now = Date.now()): Promise<number | null> {
  const results = await redisPipeline([
    ['ZREMRANGEBYSCORE', ONLINE_KEY, '-inf', now - ONLINE_WINDOW_MS],
    ['ZCARD', ONLINE_KEY],
  ]);
  if (!results) return null;
  const count = Number(results[1]);
  return Number.isFinite(count) ? count : null;
}

/** 移除某设备（测试清理等场景用） */
export async function removeDevice(deviceId: string): Promise<boolean> {
  const results = await redisPipeline([['ZREM', ONLINE_KEY, deviceId]]);
  return results !== null;
}
