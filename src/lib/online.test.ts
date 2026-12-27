import { afterEach, describe, expect, it, vi } from 'vitest';
import { banDevice, claimOnlineSlot, getOnlineCount, getOnlineDevices, isDeviceBanned, MAX_ONLINE_DEVICES, recordHeartbeat, unbanDevice } from './online';

const KEYS = ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'];
const originals = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of KEYS) {
    if (originals[k] === undefined) delete process.env[k];
    else process.env[k] = originals[k];
  }
  vi.restoreAllMocks();
});

function configure() {
  process.env.KV_REST_API_URL = 'https://example.upstash.io';
  process.env.KV_REST_API_TOKEN = 'test-token';
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
}

describe('online 统计', () => {
  it('未配置 Redis 时静默降级', async () => {
    for (const k of KEYS) delete process.env[k];
    expect(await recordHeartbeat('11111111-1111-4111-8111-111111111111')).toBe(false);
    expect(await getOnlineCount()).toBeNull();
  });

  it('心跳写入 Sorted Set 并清理窗口外设备', async () => {
    configure();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => [{ result: 1 }, { result: 0 }],
    }));
    vi.stubGlobal('fetch', fetchMock);
    const now = 1_700_000_000_000;
    expect(await recordHeartbeat('11111111-1111-4111-8111-111111111111', now)).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.upstash.io/pipeline');
    const commands = JSON.parse(String(init.body));
    expect(commands[0]).toEqual(['ZADD', 'online:devices', now, '11111111-1111-4111-8111-111111111111']);
    expect(commands[1][0]).toBe('ZREMRANGEBYSCORE');
    expect(commands[1][3]).toBe(now - 5 * 60_000);
  });

  it('在线数取 ZCARD 结果，Redis 报错时返回 null', async () => {
    configure();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => [{ result: 0 }, { result: 3 }],
    })));
    expect(await getOnlineCount()).toBe(3);

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => [] })));
    expect(await getOnlineCount()).toBeNull();
  });

  it('带设备信息心跳写入 Hash 并设过期', async () => {
    configure();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => [{ result: 1 }, { result: 0 }, { result: 1 }, { result: 1 }],
    }));
    vi.stubGlobal('fetch', fetchMock);
    const now = 1_700_000_000_000;
    const id = '11111111-1111-4111-8111-111111111111';
    expect(await recordHeartbeat(id, now, { label: 'iPhone · iOS 17.2', platform: 'ios' })).toBe(true);
    const commands = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(commands[2][0]).toBe('HSET');
    expect(commands[2][1]).toBe('online:device-info');
    expect(JSON.parse(commands[2][3])).toEqual({ label: 'iPhone · iOS 17.2', platform: 'ios', lastSeen: now });
    expect(commands[3]).toEqual(['EXPIRE', 'online:device-info', 3600]);
  });

  it('在线设备列表：返回标签、清理过期 Hash 字段、无标签标未知', async () => {
    configure();
    const now = 1_700_000_000_000;
    const calls: unknown[][] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const commands = JSON.parse(String(init.body));
      calls.push(commands);
      if (commands[0][0] === 'HDEL') return { ok: true, json: async () => [{ result: 1 }] };
      return {
        ok: true,
        json: async () => [
          { result: 1 },
          { result: ['id-a', String(now - 1000), 'id-b', String(now - 2000)] },
          {
            result: [
              'id-a', JSON.stringify({ label: 'iPhone · iOS 17.2', platform: 'ios', lastSeen: now - 1000 }),
              'id-stale', JSON.stringify({ label: 'Pixel 8 · Android 14', platform: 'android', lastSeen: now - 999_000 }),
            ],
          },
        ],
      };
    }));
    const result = await getOnlineDevices(now);
    expect(result).toEqual({
      online: 2,
      devices: [
        { deviceId: 'id-a', label: 'iPhone', platform: 'ios', lastSeen: now - 1000 },
        { deviceId: 'id-b', label: '未知设备', platform: 'unknown', lastSeen: now - 2000 },
      ],
    });
    // 过期字段被 HDEL 清理
    expect(calls[1]).toEqual([['HDEL', 'online:device-info', 'id-stale']]);
  });

  it('封禁：写入封禁名单并移出在线集合；查封禁看到期时间', async () => {
    configure();
    const now = 1_700_000_000_000;
    const id = '11111111-1111-4111-8111-111111111111';
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => [{ result: 1 }, { result: 1 }, { result: 1 }, { result: 0 }],
    }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await banDevice(id, now)).toBe(true);
    const commands = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(commands[0]).toEqual(['ZADD', 'online:banned-devices', now + 30 * 24 * 60 * 60 * 1000, id]);
    expect(commands[1]).toEqual(['ZREM', 'online:devices', id]);
    expect(commands[2]).toEqual(['HDEL', 'online:device-info', id]);

    // 未到期 → 被封；已过期/无记录 → 未封；Redis 故障 → fail-open
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ result: String(now + 1000) }] })));
    expect(await isDeviceBanned(id, now)).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ result: String(now - 1000) }] })));
    expect(await isDeviceBanned(id, now)).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [{ result: null }] })));
    expect(await isDeviceBanned(id, now)).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => [] })));
    expect(await isDeviceBanned(id, now)).toBe(false);

    const unbanMock = vi.fn(async () => ({ ok: true, json: async () => [{ result: 1 }] }));
    vi.stubGlobal('fetch', unbanMock);
    expect(await unbanDevice(id)).toBe(true);
    const unbanCommands = JSON.parse(String((unbanMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(unbanCommands).toEqual([['ZREM', 'online:banned-devices', id]]);
  });

  it('在线上限 5 台：Lua 原子抢名额，满员返回 full，Redis 故障 fail-open', async () => {
    expect(MAX_ONLINE_DEVICES).toBe(5);
    const now = 1_700_000_000_000;
    const id = '11111111-1111-4111-8111-111111111111';

    // 未配置 Redis → unavailable（调用方放行）
    for (const k of KEYS) delete process.env[k];
    expect(await claimOnlineSlot(id, now)).toBe('unavailable');

    configure();
    // 抢到名额：EVAL 参数带 deviceId、窗口截止、上限 5；带标签时再写 Hash
    const calls: unknown[][] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const commands = JSON.parse(String(init.body));
      calls.push(commands);
      if (commands[0][0] === 'EVAL') return { ok: true, json: async () => [{ result: 1 }] };
      return { ok: true, json: async () => [{ result: 1 }, { result: 1 }] };
    }));
    expect(await claimOnlineSlot(id, now, { label: 'iPhone', platform: 'ios' })).toBe('ok');
    const evalCmd = calls[0][0] as unknown[];
    expect(evalCmd[0]).toBe('EVAL');
    expect(evalCmd[2]).toBe(1); // numkeys
    expect(evalCmd[3]).toBe('online:devices');
    expect(evalCmd[4]).toBe(id);
    expect(evalCmd[5]).toBe(now - 5 * 60_000); // 窗口截止（离线释放）
    expect(evalCmd[6]).toBe(now);
    expect(evalCmd[7]).toBe(5); // 上限
    // 脚本逻辑：已在线续期放行、新设备满员拒绝
    expect(String(evalCmd[1])).toContain('ZSCORE');
    expect(String(evalCmd[1])).toContain('ZCARD');
    expect((calls[1][0] as unknown[])[0]).toBe('HSET');

    // 满员：脚本返回 0 → full，且不写标签
    const fullCalls: unknown[][] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      fullCalls.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => [{ result: 0 }] };
    }));
    expect(await claimOnlineSlot(id, now, { label: 'iPhone', platform: 'ios' })).toBe('full');
    expect(fullCalls).toHaveLength(1);

    // Redis 报错 → unavailable（fail-open，不锁门）
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => [] })));
    expect(await claimOnlineSlot(id, now)).toBe('unavailable');
  });
});

describe('历史登录设备', () => {
  it('parseHistoryHash 按最后出现倒序、标在线、跳过坏数据', async () => {
    const { parseHistoryHash } = await import('./online');
    const flat = [
      'id-old',
      JSON.stringify({ label: 'iPhone', platform: 'ios', firstSeen: 1000, lastSeen: 2000, days: 3 }),
      'id-new',
      JSON.stringify({ label: 'Pixel 8', platform: 'android', firstSeen: 3000, lastSeen: 9000, days: 1 }),
      'id-bad',
      'not-json',
    ];
    const list = parseHistoryHash(flat, new Set(['id-new']), 10000);
    expect(list.map((d) => d.deviceId)).toEqual(['id-new', 'id-old']);
    expect(list[0].online).toBe(true);
    expect(list[1].online).toBe(false);
    expect(list[1].days).toBe(3);
    expect(list[1].firstSeen).toBe(1000);
  });

  it('未配置 Redis 时历史读写静默降级', async () => {
    for (const k of KEYS) delete process.env[k];
    const { getHistoryDevices, recordHistoryDevice } = await import('./online');
    expect(await getHistoryDevices()).toBeNull();
    expect(
      await recordHistoryDevice('11111111-1111-4111-8111-111111111111', {
        label: 'iPhone',
        platform: 'ios',
      })
    ).toBe(false);
  });
});
