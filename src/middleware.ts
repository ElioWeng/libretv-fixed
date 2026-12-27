import { NextRequest, NextResponse } from 'next/server';
import { decideBotGuard, isBotGuardEnabled } from '@/lib/bot-guard';

/**
 * 网络检测拦截（防 AI 爬虫 / 机房 IP 复刻站点），判定逻辑见 lib/bot-guard。
 *
 * - 已登录（有效 ltv_session）一律放行，开加速器/VPN 不受影响；
 * - AI 爬虫 / 工具 UA 直接 403；
 * - 所有未登录请求只给极简登录页（不下发首页壳/JS/CSS/API 数据），
 *   输对共享密码登录后放行全站；未登录 API 回 401，静态资源 403
 *   （含 sw.js，不泄露版本；已登录设备带 cookie 正常更新 SW）；
 * - 环境变量 BOT_GUARD=off 可整体关闭。
 *
 * Edge runtime 无 node:crypto，会话校验用 Web Crypto 复刻 lib/auth 的
 * HMAC 规则（密钥 PROXY_SECRET，未设时 sha256(password + salt)）。
 */

const SESSION_COOKIE = 'ltv_session';
const WEAK_PASSWORDS = new Set([
  'change-me',
  'libretv',
  'password',
  '123456',
  '12345678',
  'admin',
  'qwerty',
  'default',
]);

function getPassword(): string {
  const pwd = process.env.PASSWORD ?? '';
  if (!pwd.trim()) return '';
  if (WEAK_PASSWORDS.has(pwd.trim().toLowerCase()) || pwd.length < 8) return '';
  return pwd;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hasValidSession(req: NextRequest): Promise<boolean> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return false;
  const password = getPassword();
  if (!password) return false;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const secret =
    process.env.PROXY_SECRET || (await sha256Hex(password + ':libretv::session-salt'));
  const expected = await hmacHex(secret, payload);
  if (sig.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return false;
  const expiresAt = parseInt(payload.split('.')[0], 10);
  return Number.isFinite(expiresAt) && Date.now() < expiresAt;
}

function getClientIp(req: NextRequest): string | null {
  // Vercel 边缘注入 x-real-ip（客户端真实 IP）；x-forwarded-for 兜底取第一个
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0]?.trim() || null;
  return null;
}

const LOGIN_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>LibreTV 登录</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#eef1f6;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#1a2233}
.card{background:#fff;border-radius:20px;padding:36px 28px;width:min(88vw,360px);box-shadow:0 12px 40px rgba(30,50,100,.12);text-align:center}
h1{font-size:22px;margin:0 0 6px}p{color:#7a8699;font-size:14px;margin:0 0 22px}
input{width:100%;padding:13px 16px;border:1.5px solid #dde3ee;border-radius:12px;font-size:16px;outline:none}
input:focus{border-color:#2f6bff}
button{width:100%;margin-top:14px;padding:13px;border:0;border-radius:12px;background:#2f6bff;color:#fff;font-size:16px;font-weight:600;cursor:pointer}
button:disabled{opacity:.55}
#err{color:#e5484d;font-size:14px;min-height:20px;margin-top:12px}
</style>
</head>
<body>
<div class="card">
<h1>LibreTV</h1>
<p>请输入密码登录</p>
<input id="pwd" type="password" placeholder="密码" autocomplete="current-password">
<button id="btn">登录</button>
<div id="err"></div>
</div>
<script>
var pwd=document.getElementById('pwd'),btn=document.getElementById('btn'),err=document.getElementById('err');
function deviceId(){try{var id=localStorage.getItem('ltv_device_id');if(id)return id;id=crypto.randomUUID();localStorage.setItem('ltv_device_id',id);return id}catch(e){return null}}
async function login(){
  btn.disabled=true;err.textContent='';
  try{
    var r=await fetch('/api/auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:pwd.value,deviceId:deviceId()})});
    var d=await r.json().catch(function(){return{}});
    if(r.ok&&d.success){location.href='/';return}
    err.textContent=d.error||'登录失败，请重试';
  }catch(e){err.textContent='网络错误，请重试'}
  btn.disabled=false;
}
btn.onclick=login;
pwd.onkeydown=function(e){if(e.key==='Enter')login()};
pwd.focus();
</script>
</body>
</html>`;

function forbidden(): NextResponse {
  return new NextResponse('403 Forbidden', {
    status: 403,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function middleware(req: NextRequest): Promise<NextResponse> {
  if (!isBotGuardEnabled(process.env)) return NextResponse.next();
  // 未配置合格密码时不拦截，避免把管理员锁在门外（生产已配置）
  if (!getPassword()) return NextResponse.next();

  const decision = decideBotGuard({
    userAgent: req.headers.get('user-agent'),
    clientIp: getClientIp(req),
    hasValidSession: await hasValidSession(req),
    isPageNavigation: (req.headers.get('accept') ?? '').includes('text/html'),
    acceptLanguage: req.headers.get('accept-language'),
    secFetchMode: req.headers.get('sec-fetch-mode'),
  });

  if (decision === 'allow') return NextResponse.next();
  if (decision === 'block') return forbidden();

  // login-only：未登录只给极简登录页与登录接口
  const { pathname } = req.nextUrl;
  if (pathname === '/api/auth' && req.method === 'POST') return NextResponse.next();
  if (pathname.startsWith('/api/')) {
    return NextResponse.json(
      { error: '未登录' },
      { status: 401, headers: { 'cache-control': 'no-store' } }
    );
  }
  if (req.method === 'GET' && (req.headers.get('accept') ?? '').includes('text/html')) {
    return new NextResponse(LOGIN_PAGE, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  return forbidden();
}

export const config = {
  // 全站拦截（含静态资源，防爬虫抓 JS/CSS 复刻界面）
  matcher: '/:path*',
};
