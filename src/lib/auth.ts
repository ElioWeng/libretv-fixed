import crypto from 'node:crypto';

/**
 * 会话鉴权：httpOnly cookie + HMAC 签名。
 *
 * 相比旧版的改进：
 * - 页面源码不再下发 sha256(password)，前端拿不到任何可重放的凭证；
 * - 兼容模式「哈希即凭证」被彻底移除；
 * - 登录接口只接受 POST body，不再把明文密码放 query。
 */

export const SESSION_COOKIE = 'ltv_session';
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 天

const WEAK_PASSWORD_VALUES = new Set([
  'change-me',
  'libretv',
  'password',
  '123456',
  '12345678',
  'admin',
  'qwerty',
  'default',
]);

export function isWeakPasswordValue(pwd: string): boolean {
  const normalized = pwd.trim().toLowerCase();
  if (!normalized) return true;
  if (WEAK_PASSWORD_VALUES.has(normalized)) return true;
  if (pwd.length < 8) return true;
  return false;
}

/** PASSWORD 配置错误文案（不含密码本身）；配置正常时返回 null */
export function getPasswordConfigError(): string | null {
  const pwd = process.env.PASSWORD ?? '';
  if (!pwd.trim()) {
    return '未配置 PASSWORD 环境变量，请在部署配置中设置强密码';
  }
  if (isWeakPasswordValue(pwd)) {
    return '当前 PASSWORD 为弱密码或默认示例值，已被安全策略拒绝，请修改为长度不少于 8 位的强密码';
  }
  return null;
}

export function isPasswordConfigured(): boolean {
  return getPasswordConfigError() === null;
}

/**
 * 当前有效密码；未配置/弱密码时返回空字符串。
 * 不要抛异常：verifySession / checkPassword 都会走到这里，抛错会让
 * GET /api/auth 在弱密码/未配置时返回 500 而不是未登录。
 * 也不做 trim：密码按原样比对，避免首尾空格被悄悄吃掉。
 */
export function getPassword(): string {
  if (getPasswordConfigError()) return '';
  return process.env.PASSWORD ?? '';
}

function getSecret(): string {
  if (process.env.PROXY_SECRET) return process.env.PROXY_SECRET;
  return crypto.createHash('sha256').update(getPassword() + ':libretv::session-salt').digest('hex');
}

function hmac(payload: string): string {
  return crypto.createHmac('sha256', getSecret()).update(payload).digest('hex');
}

/** 生成签名会话 token：`<expiresAtMs>.<hmac>` */
export function signSession(): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = String(expiresAt);
  return { token: `${payload}.${hmac(payload)}`, expiresAt };
}

/** 校验会话 token 的签名与有效期 */
export function verifySession(token: string | undefined | null): boolean {
  if (!token) return false;
  // 密码未配置/为弱密码时一律视为未登录（即使设了 PROXY_SECRET 也不放行旧会话）
  if (getPasswordConfigError()) return false;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = hmac(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  const expiresAt = parseInt(payload, 10);
  if (!Number.isFinite(expiresAt)) return false;
  return Date.now() < expiresAt;
}

/** 恒定时间比较密码（比较 sha256 摘要避免长度泄漏） */
export function checkPassword(input: string): boolean {
  if (getPasswordConfigError()) return false;
  const password = getPassword();
  if (!password) return false;
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(password).digest();
  return crypto.timingSafeEqual(a, b);
}

/** 从请求 Cookie 中解析会话 */
export function sessionFromCookieHeader(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  const cookies = cookieHeader.split(';');
  for (const c of cookies) {
    const eq = c.indexOf('=');
    if (eq === -1) continue;
    const name = c.slice(0, eq).trim();
    if (name === SESSION_COOKIE) {
      return verifySession(decodeURIComponent(c.slice(eq + 1).trim()));
    }
  }
  return false;
}

// —— 登录速率限制（内存实现，单实例部署足够；多实例可换 Redis） ——

const attemptMap = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 10 * 60 * 1000;

export function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = attemptMap.get(ip);
  if (!entry || now > entry.resetAt) {
    attemptMap.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (entry.count >= MAX_ATTEMPTS) return false;
  entry.count += 1;
  return true;
}

export function clearRateLimit(ip: string): void {
  attemptMap.delete(ip);
}

// 定期清理过期限流记录，避免长期运行下 Map 膨胀
if (typeof setInterval === 'function') {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of attemptMap) {
      if (now > entry.resetAt) attemptMap.delete(ip);
    }
  }, 60 * 1000);
  // 不阻止 Node 进程退出
  if (typeof timer.unref === 'function') timer.unref();
}
