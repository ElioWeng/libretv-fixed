import { afterEach, describe, expect, it, vi } from 'vitest';
import { getOnlineCount, recordHeartbeat } from './online';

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
});
