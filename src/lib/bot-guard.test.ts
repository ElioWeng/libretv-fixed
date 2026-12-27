import { describe, expect, it } from 'vitest';
import {
  decideBotGuard,
  isAiCrawlerUa,
  isBotGuardEnabled,
  isDatacenterIp,
  isToolUa,
  type BotGuardInput,
} from './bot-guard';

const NORMAL_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const WECHAT_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40';

function input(overrides: Partial<BotGuardInput> = {}): BotGuardInput {
  return {
    userAgent: NORMAL_UA,
    clientIp: '114.114.114.114',
    hasValidSession: false,
    isPageNavigation: true,
    acceptLanguage: 'zh-CN,zh;q=0.9',
    secFetchMode: 'navigate',
    ...overrides,
  };
}

describe('isAiCrawlerUa', () => {
  it('拦主流 AI 爬虫', () => {
    expect(isAiCrawlerUa('Mozilla/5.0 (compatible; GPTBot/1.2)')).toBe(true);
    expect(isAiCrawlerUa('ClaudeBot/1.0')).toBe(true);
    expect(isAiCrawlerUa('Mozilla/5.0 (compatible; Bytespider)')).toBe(true);
    expect(isAiCrawlerUa('PerplexityBot/1.0')).toBe(true);
  });
  it('不误拦正常浏览器与微信', () => {
    expect(isAiCrawlerUa(NORMAL_UA)).toBe(false);
    expect(isAiCrawlerUa(WECHAT_UA)).toBe(false);
    expect(isAiCrawlerUa(null)).toBe(false);
  });
});

describe('isToolUa', () => {
  it('拦工具与无头浏览器', () => {
    expect(isToolUa('curl/8.5.0')).toBe(true);
    expect(isToolUa('python-requests/2.32')).toBe(true);
    expect(isToolUa('Mozilla/5.0 HeadlessChrome/120.0 Safari/537.36')).toBe(true);
    expect(isToolUa('')).toBe(true);
    expect(isToolUa(null)).toBe(true);
  });
  it('不误拦正常浏览器', () => {
    expect(isToolUa(NORMAL_UA)).toBe(false);
    expect(isToolUa(WECHAT_UA)).toBe(false);
  });
});

describe('isDatacenterIp', () => {
  it('识别云厂商 IP 段', () => {
    expect(isDatacenterIp('52.94.0.1')).toBe(true); // AWS
    expect(isDatacenterIp('20.0.0.1')).toBe(true); // Azure
    expect(isDatacenterIp('104.16.0.1')).toBe(true); // Cloudflare
  });
  it('不误拦住宅/DNS 等普通 IP', () => {
    expect(isDatacenterIp('114.114.114.114')).toBe(false);
    expect(isDatacenterIp('8.8.8.8')).toBe(false);
    expect(isDatacenterIp('192.168.1.1')).toBe(false);
  });
  it('IPv6 与非法 IP 不误拦', () => {
    expect(isDatacenterIp('2409:8a00::1')).toBe(false);
    expect(isDatacenterIp('not-an-ip')).toBe(false);
    expect(isDatacenterIp(null)).toBe(false);
  });
});

describe('decideBotGuard', () => {
  it('已登录一律放行（机房 IP + 爬虫 UA 也不拦）', () => {
    expect(
      decideBotGuard(
        input({ hasValidSession: true, clientIp: '52.94.0.1', userAgent: 'GPTBot/1.2' })
      )
    ).toBe('allow');
  });
  it('AI 爬虫未登录直接拦', () => {
    expect(decideBotGuard(input({ userAgent: 'GPTBot/1.2' }))).toBe('block');
  });
  it('工具 UA 未登录直接拦', () => {
    expect(decideBotGuard(input({ userAgent: 'curl/8.5.0' }))).toBe('block');
  });
  it('机房 IP 正常浏览器只给登录页', () => {
    expect(decideBotGuard(input({ clientIp: '52.94.0.1' }))).toBe('login-only');
  });
  it('行为异常（无语言头无 Sec-Fetch）只给登录页', () => {
    expect(decideBotGuard(input({ acceptLanguage: null, secFetchMode: null }))).toBe(
      'login-only'
    );
  });
  it('正常手机浏览器未登录也只给登录页（不暴露首页壳）', () => {
    expect(decideBotGuard(input())).toBe('login-only');
    expect(decideBotGuard(input({ userAgent: WECHAT_UA }))).toBe('login-only');
  });
  it('未登录 API 请求同样 login-only（middleware 回 401）', () => {
    expect(
      decideBotGuard(
        input({ isPageNavigation: false, acceptLanguage: null, secFetchMode: null })
      )
    ).toBe('login-only');
  });
});

describe('isBotGuardEnabled', () => {
  it('默认开，off/0/false 关', () => {
    expect(isBotGuardEnabled({})).toBe(true);
    expect(isBotGuardEnabled({ BOT_GUARD: 'off' })).toBe(false);
    expect(isBotGuardEnabled({ BOT_GUARD: '0' })).toBe(false);
    expect(isBotGuardEnabled({ BOT_GUARD: 'false' })).toBe(false);
    expect(isBotGuardEnabled({ BOT_GUARD: 'on' })).toBe(true);
  });
});
