import { DATACENTER_RANGES_ENCODED } from './datacenter-ranges';

/**
 * 网络检测拦截（防 AI 爬虫 / 机房 IP 复刻站点）。
 *
 * 判定顺序（middleware 调用 decideBotGuard）：
 * 1. 已登录（有效 ltv_session）一律放行 —— Ma 开加速器 IP 变机房也不受影响；
 * 2. AI 爬虫 UA 直接 403，连登录页都不给；
 * 3. 工具/无头浏览器 UA 直接 403；
 * 4. 机房 IP（云厂商公开 IP 段快照）未登录时只给极简登录页，
 *    输对共享密码登录后放行全站（Ma 开 VPN 时走这条）；
 * 5. 行为信号异常（自称浏览器但无 Accept-Language 且无 Sec-Fetch 头）
 *    同机房 IP 处理，只给登录页。
 *
 * 局限（如实）：UA 可伪造、住宅代理 IP 不在机房段内、IPv6 未收录、
 * 快照之外的云厂商新增段会漏；真人用手机打开截图仿界面防不住。
 * 开关：环境变量 BOT_GUARD=off（或 0/false）关闭全部检测。
 */

/** AI 抓取/训练爬虫 UA 子串（小写匹配） */
const AI_CRAWLER_UA = [
  'gptbot',
  'chatgpt-user',
  'oai-searchbot',
  'claudebot',
  'claude-web',
  'anthropic-ai',
  'ccbot',
  'google-extended',
  'googleother',
  'perplexitybot',
  'perplexity-user',
  'bytespider',
  'amazonbot',
  'applebot-extended',
  'meta-externalagent',
  'meta-externalfetcher',
  'facebookbot',
  'cohere-ai',
  'cohere-training-data-crawler',
  'diffbot',
  'imagesiftbot',
  'omgilibot',
  'omgili',
  'timpibot',
  'youbot',
  'ai2bot',
  'ai2-bot',
  'duckassistbot',
  'mistralai-user',
  'xai-grok',
  'grokbot',
  'deepseekbot',
  'moonshotbot',
  'kimi-bot',
  'doubaobot',
  'qwenbot',
  'erniebot',
  'baiduspider-render',
  'petalbot',
  'semrushbot',
  'ahrefsbot',
  'mj12bot',
  'dotbot',
  'dataforseobot',
  'scrapy',
];

/** 自动化工具 / 无头浏览器 / 脚本客户端 UA 子串（小写匹配） */
const TOOL_UA = [
  'headlesschrome',
  'phantomjs',
  'puppeteer',
  'playwright',
  'selenium',
  'webdriver',
  'python-requests',
  'python-urllib',
  'aiohttp',
  'httpx',
  'curl/',
  'wget/',
  'go-http-client',
  'axios/',
  'node-fetch',
  'okhttp',
  'java/',
  'libwww-perl',
  'httpclient',
  'postmanruntime',
  'insomnia',
  'zgrab',
  'masscan',
  'nmap',
  'sqlmap',
  'nikto',
];

export function isAiCrawlerUa(ua: string | null | undefined): boolean {
  if (!ua) return false;
  const lower = ua.toLowerCase();
  return AI_CRAWLER_UA.some((s) => lower.includes(s));
}

export function isToolUa(ua: string | null | undefined): boolean {
  if (!ua || !ua.trim()) return true; // 无 UA 视为脚本客户端
  const lower = ua.toLowerCase();
  return TOOL_UA.some((s) => lower.includes(s));
}

/** IPv4 字符串转 uint32；非法/IPv6 返回 null */
export function ipv4ToInt(ip: string | null | undefined): number | null {
  if (!ip) return null;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

let decodedRanges: [number, number][] | null = null;

function getRanges(): [number, number][] {
  if (decodedRanges) return decodedRanges;
  const ranges: [number, number][] = [];
  let prevEnd = 0;
  for (const item of DATACENTER_RANGES_ENCODED.split(',')) {
    const [delta, len] = item.split(':');
    const start = prevEnd + parseInt(delta, 36);
    const end = start + parseInt(len, 36);
    ranges.push([start, end]);
    prevEnd = end;
  }
  decodedRanges = ranges;
  return ranges;
}

/** IP 是否落在已知机房（云厂商）IPv4 段内；IPv6/非法 IP 返回 false（不误拦） */
export function isDatacenterIp(ip: string | null | undefined): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  const ranges = getRanges();
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [start, end] = ranges[mid];
    if (n < start) hi = mid - 1;
    else if (n > end) lo = mid + 1;
    else return true;
  }
  return false;
}

export type BotGuardDecision = 'allow' | 'block' | 'login-only';

export interface BotGuardInput {
  userAgent: string | null;
  clientIp: string | null;
  hasValidSession: boolean;
  /** 是否页面导航请求（Accept 含 text/html） */
  isPageNavigation: boolean;
  acceptLanguage: string | null;
  secFetchMode: string | null;
}

export function decideBotGuard(input: BotGuardInput): BotGuardDecision {
  // 已登录一律放行（开加速器/VPN 也不拦）
  if (input.hasValidSession) return 'allow';
  // AI 爬虫与工具 UA 直接拦，连登录页都不给
  if (isAiCrawlerUa(input.userAgent)) return 'block';
  if (isToolUa(input.userAgent)) return 'block';
  // 机房 IP：只给登录页，输对密码后放行
  if (isDatacenterIp(input.clientIp)) return 'login-only';
  // 行为信号：自称浏览器打开页面，却无语言头也无 Sec-Fetch 头
  // （正常浏览器/微信/QQ 内置浏览器都会带 Accept-Language）
  if (
    input.isPageNavigation &&
    !input.acceptLanguage &&
    !input.secFetchMode
  ) {
    return 'login-only';
  }
  return 'allow';
}

/** BOT_GUARD=off/0/false 时关闭检测（默认开） */
export function isBotGuardEnabled(env: Record<string, string | undefined>): boolean {
  const v = (env.BOT_GUARD ?? '').trim().toLowerCase();
  return v !== 'off' && v !== '0' && v !== 'false';
}
