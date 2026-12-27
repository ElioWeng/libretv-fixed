/**
 * 在线设备统计：前端心跳写入 Upstash Redis Sorted Set，
 * score 为最近一次心跳的时间戳（毫秒），统计窗口内活跃设备数即在线数。
 *
 * 走 Upstash REST API（原生 fetch，无新增依赖）。环境变量由 Vercel
 * Marketplace 的 Upstash 集成自动注入（KV_REST_API_URL / KV_REST_API_TOKEN，
 * 也兼容 UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN）。
 * 未配置或 Redis 不可用时所有函数静默降级（返回 null），不影响站点功能。
 */

import { normalizeDeviceLabel, type DeviceInfo } from './device-label';

export const ONLINE_WINDOW_MS = 5 * 60_000;
/** 同时在线设备上限：窗口内活跃设备达到此数后，新设备登录/心跳被拒绝 */
export const MAX_ONLINE_DEVICES = 5;
const ONLINE_KEY = 'online:devices';
/** 设备标签 Hash：deviceId -> JSON {label, platform, lastSeen}（不存 IP/UA 原文） */
const DEVICE_INFO_KEY = 'online:device-info';
/** Hash 整体过期兜底（每次心跳续期），防无人访问时残留无限增长 */
const DEVICE_INFO_TTL_SEC = 3600;
/**
 * 历史登录设备 Hash：deviceId -> JSON
 * {label, platform, firstSeen, lastSeen, days, lastDay}，不过期。
 * 只存标签+平台+时间，不存 IP/UA 原文。2026-12-28 起记录，
 * 之前登录过的设备无记录、无法补。
 */
const HISTORY_KEY = 'history:devices';
/** 历史设备保留上限，超出按 lastSeen 淘汰最旧（stats 读取时清理） */
const HISTORY_MAX = 200;

export interface HistoryDevice {
  deviceId: string;
  label: string;
  platform: DeviceInfo['platform'];
  firstSeen: number;
  lastSeen: number;
  /** 出现过的天数（Asia/Shanghai 日期计） */
  days: number;
  /** 当前是否在线（5 分钟窗口内有心跳） */
  online: boolean;
}

export interface OnlineDevice {
  /** 仪表盘移除设备时用；stats 接口有密钥鉴权才下发 */
  deviceId: string;
  label: string;
  platform: DeviceInfo['platform'];
  lastSeen: number;
}

/** 封禁名单 Sorted Set：score 为封禁到期时间戳（毫秒） */
const BANNED_KEY = 'online:banned-devices';
export const BAN_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 天

function redisConfig(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

/** 执行一组 Redis 命令（pipeline），成功返回每条命令的 result，失败返回 null */
export async function redisPipeline(commands: (string | number)[][]): Promise<unknown[] | null> {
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
export async function recordHeartbeat(
  deviceId: string,
  now = Date.now(),
  info?: DeviceInfo
): Promise<boolean> {
  const commands: (string | number)[][] = [
    ['ZADD', ONLINE_KEY, now, deviceId],
    ['ZREMRANGEBYSCORE', ONLINE_KEY, '-inf', now - ONLINE_WINDOW_MS],
  ];
  if (info) {
    commands.push(
      ['HSET', DEVICE_INFO_KEY, deviceId, JSON.stringify({ ...info, lastSeen: now })],
      ['EXPIRE', DEVICE_INFO_KEY, DEVICE_INFO_TTL_SEC]
    );
  }
  const results = await redisPipeline(commands);
  return results !== null;
}

/**
 * 抢占/续期在线名额（登录与心跳共用），Lua 脚本原子执行防并发超限：
 * - 已在窗口内的设备：续期心跳，永远放行（不受上限影响）；
 * - 新设备：窗口内活跃数 < MAX_ONLINE_DEVICES 才加入并放行，满员返回 'full'；
 * - 设备离线超窗口自动被清理释放名额；被封禁设备不在集合内、不占名额。
 * Redis 未配置/不可用返回 'unavailable'，调用方应 fail-open 放行，
 * 统计服务故障不能把所有人锁门外。
 */
const CLAIM_SLOT_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[2])
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if score and tonumber(score) > tonumber(ARGV[2]) then
  redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
  return 1
end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then
  return 0
end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
return 1
`;

export type ClaimSlotResult = 'ok' | 'full' | 'unavailable';

export async function claimOnlineSlot(
  deviceId: string,
  now = Date.now(),
  info?: DeviceInfo
): Promise<ClaimSlotResult> {
  const results = await redisPipeline([
    [
      'EVAL',
      CLAIM_SLOT_SCRIPT,
      1,
      ONLINE_KEY,
      deviceId,
      now - ONLINE_WINDOW_MS,
      now,
      MAX_ONLINE_DEVICES,
    ],
  ]);
  if (!results) return 'unavailable';
  if (Number(results[0]) !== 1) return 'full';
  if (info) {
    // 标签写入失败不影响名额（仪表盘显示「未知设备」兜底）
    await redisPipeline([
      ['HSET', DEVICE_INFO_KEY, deviceId, JSON.stringify({ ...info, lastSeen: now })],
      ['EXPIRE', DEVICE_INFO_KEY, DEVICE_INFO_TTL_SEC],
    ]);
    // 历史设备 upsert（登录与心跳都走 claimOnlineSlot），失败静默不影响使用
    await recordHistoryDevice(deviceId, info, now);
  }
  return 'ok';
}

/**
 * 历史设备 upsert（Lua 原子）：保留 firstSeen，更新 lastSeen，
 * 跨天（Asia/Shanghai）时 days+1；新标签比旧标签短时保留旧标签
 * （登录时无 hints 标签较粗，心跳带详细型号，别被登录覆盖回去）。
 */
const HISTORY_UPSERT_SCRIPT = `
local raw = redis.call('HGET', KEYS[1], ARGV[1])
local now = tonumber(ARGV[4])
local label, platform, firstSeen, days, lastDay = ARGV[2], ARGV[3], now, 1, ARGV[5]
if raw then
  local ok, old = pcall(cjson.decode, raw)
  if ok and type(old) == 'table' then
    if tonumber(old.firstSeen) then firstSeen = tonumber(old.firstSeen) end
    if tonumber(old.days) then days = tonumber(old.days) end
    if old.lastDay == ARGV[5] then
      lastDay = old.lastDay
    else
      days = days + 1
    end
    if type(old.label) == 'string' and #old.label > #label then label = old.label end
  end
end
redis.call('HSET', KEYS[1], ARGV[1], cjson.encode({
  label = label, platform = platform,
  firstSeen = firstSeen, lastSeen = now, days = days, lastDay = lastDay
}))
return 1
`;

function shanghaiDay(now: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** 记录/更新一台历史设备；Redis 不可用静默返回 false（fail-open） */
export async function recordHistoryDevice(
  deviceId: string,
  info: DeviceInfo,
  now = Date.now()
): Promise<boolean> {
  const results = await redisPipeline([
    [
      'EVAL',
      HISTORY_UPSERT_SCRIPT,
      1,
      HISTORY_KEY,
      deviceId,
      info.label,
      info.platform,
      now,
      shanghaiDay(now),
    ],
  ]);
  return results !== null;
}

/** 解析历史 Hash 的 HGETALL 平铺结果（纯函数，便于单测）；坏数据跳过 */
export function parseHistoryHash(
  flat: unknown[],
  onlineIds: Set<string>,
  now = Date.now()
): HistoryDevice[] {
  const devices: HistoryDevice[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const id = String(flat[i]);
    try {
      const v = JSON.parse(String(flat[i + 1])) as Record<string, unknown>;
      const platform = (['ios', 'android', 'desktop'].includes(String(v.platform))
        ? v.platform
        : 'unknown') as HistoryDevice['platform'];
      const lastSeen = Number(v.lastSeen);
      const firstSeen = Number(v.firstSeen);
      devices.push({
        deviceId: id,
        label:
          typeof v.label === 'string' && v.label
            ? normalizeDeviceLabel(v.label)
            : '未知设备',
        platform,
        firstSeen: Number.isFinite(firstSeen) ? firstSeen : now,
        lastSeen: Number.isFinite(lastSeen) ? lastSeen : now,
        days: Number.isFinite(Number(v.days)) && Number(v.days) > 0 ? Number(v.days) : 1,
        online: onlineIds.has(id),
      });
    } catch {
      // 坏数据跳过，不让一条脏记录拖垮整个列表
    }
  }
  return devices.sort((a, b) => b.lastSeen - a.lastSeen);
}

/**
 * 历史登录设备列表（按最后出现倒序，带当前在线状态）。
 * Redis 不可用返回 null；超上限时顺带淘汰最旧记录。
 */
export async function getHistoryDevices(
  now = Date.now()
): Promise<HistoryDevice[] | null> {
  const cutoff = now - ONLINE_WINDOW_MS;
  const results = await redisPipeline([
    ['HGETALL', HISTORY_KEY],
    ['ZRANGEBYSCORE', ONLINE_KEY, `(${cutoff}`, '+inf'],
  ]);
  if (!results) return null;
  const onlineIds = new Set(
    (Array.isArray(results[1]) ? (results[1] as unknown[]) : []).map(String)
  );
  const devices = parseHistoryHash(
    Array.isArray(results[0]) ? (results[0] as unknown[]) : [],
    onlineIds,
    now
  );
  if (devices.length > HISTORY_MAX) {
    const stale = devices.slice(HISTORY_MAX).map((d) => d.deviceId);
    await redisPipeline([['HDEL', HISTORY_KEY, ...stale]]);
    return devices.slice(0, HISTORY_MAX);
  }
  return devices;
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

/**
 * 窗口内在线设备列表（标签+平台+最近心跳），顺带清理 Hash 里过期设备信息。
 * Redis 不可用返回 null。旧版心跳没写标签的设备标「未知设备」。
 */
export async function getOnlineDevices(
  now = Date.now()
): Promise<{ online: number; devices: OnlineDevice[] } | null> {
  const cutoff = now - ONLINE_WINDOW_MS;
  const results = await redisPipeline([
    ['ZREMRANGEBYSCORE', ONLINE_KEY, '-inf', cutoff],
    ['ZRANGEBYSCORE', ONLINE_KEY, `(${cutoff}`, '+inf', 'WITHSCORES'],
    ['HGETALL', DEVICE_INFO_KEY],
  ]);
  if (!results) return null;

  const flat = Array.isArray(results[1]) ? (results[1] as unknown[]) : [];
  const active = new Map<string, number>();
  for (let i = 0; i + 1 < flat.length; i += 2) {
    active.set(String(flat[i]), Number(flat[i + 1]));
  }

  const hashFlat = Array.isArray(results[2]) ? (results[2] as unknown[]) : [];
  const infoById = new Map<string, { label?: string; platform?: string; lastSeen?: number }>();
  const staleFields: string[] = [];
  for (let i = 0; i + 1 < hashFlat.length; i += 2) {
    const id = String(hashFlat[i]);
    if (!active.has(id)) {
      staleFields.push(id);
      continue;
    }
    try {
      infoById.set(id, JSON.parse(String(hashFlat[i + 1])));
    } catch {
      staleFields.push(id);
    }
  }
  if (staleFields.length > 0) {
    // 清理过期/损坏的设备信息，失败不影响本次返回
    await redisPipeline([['HDEL', DEVICE_INFO_KEY, ...staleFields]]);
  }

  const devices: OnlineDevice[] = [...active.entries()]
    .map(([id, score]) => {
      const info = infoById.get(id);
      const platform = (['ios', 'android', 'desktop'].includes(info?.platform ?? '')
        ? info!.platform
        : 'unknown') as OnlineDevice['platform'];
      return {
        deviceId: id,
        label: typeof info?.label === 'string' && info.label ? normalizeDeviceLabel(info.label) : '未知设备',
        platform,
        lastSeen: Number.isFinite(score) ? score : (info?.lastSeen ?? now),
      };
    })
    .sort((a, b) => b.lastSeen - a.lastSeen);

  return { online: devices.length, devices };
}

/**
 * 封禁设备（仪表盘「移除设备」）：加入封禁名单 30 天并从在线集合移除。
 * Redis 不可用返回 false（调用方应报错，不要假装踢成功）。
 */
export async function banDevice(deviceId: string, now = Date.now()): Promise<boolean> {
  const results = await redisPipeline([
    ['ZADD', BANNED_KEY, now + BAN_DURATION_MS, deviceId],
    ['ZREM', ONLINE_KEY, deviceId],
    ['HDEL', DEVICE_INFO_KEY, deviceId],
    ['ZREMRANGEBYSCORE', BANNED_KEY, '-inf', now],
  ]);
  return results !== null;
}

/** 解除封禁 */
export async function unbanDevice(deviceId: string): Promise<boolean> {
  const results = await redisPipeline([['ZREM', BANNED_KEY, deviceId]]);
  return results !== null;
}

/**
 * 设备是否被封禁。Redis 不可用返回 false（fail-open）：
 * 统计服务故障不能把所有人锁门外。
 */
export async function isDeviceBanned(deviceId: string, now = Date.now()): Promise<boolean> {
  const results = await redisPipeline([['ZSCORE', BANNED_KEY, deviceId]]);
  if (!results) return false;
  const until = Number(results[0]);
  return Number.isFinite(until) && until > now;
}

/** 移除某设备（测试清理等场景用） */
export async function removeDevice(deviceId: string): Promise<boolean> {
  const results = await redisPipeline([
    ['ZREM', ONLINE_KEY, deviceId],
    ['HDEL', DEVICE_INFO_KEY, deviceId],
  ]);
  return results !== null;
}
