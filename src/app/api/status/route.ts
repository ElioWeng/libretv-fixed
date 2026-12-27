import { NextResponse } from 'next/server';
import { getPasswordConfigError, isPasswordConfigured, sessionInfoFromCookieHeader } from '@/lib/auth';
import { isDeviceBanned } from '@/lib/online';
import { getEnvSourcesWithWarnings } from '@/lib/env-sources';
import { getEnvLiveSourcesWithWarnings } from '@/lib/env-live-sources';
import { getEnvSubscriptionsWithWarnings } from '@/lib/env-subscriptions';
import { getEnvRecommendSource } from '@/lib/env-recommend-source';
import { getEnvImageMode } from '@/lib/env-image-mode';

export const runtime = 'nodejs';

/** 站点状态：客户端据此决定是否弹出登录框 / 提示管理员配置密码，并获取预置采集站与预置直播源 */
export async function GET(req: Request) {
  const passwordRequired = isPasswordConfigured();
  const session = passwordRequired ? sessionInfoFromCookieHeader(req.headers.get('cookie')) : null;
  const blocked = !!session?.deviceId && (await isDeviceBanned(session.deviceId));
  const verified = !!session && !blocked;
  // 未登录只给最小状态，不下发源列表/版本等可复刻信息
  if (passwordRequired && !verified) {
    return NextResponse.json({
      passwordRequired,
      passwordConfigError: getPasswordConfigError(),
      verified: false,
    });
  }
  const envSources = getEnvSourcesWithWarnings();
  const envLiveSources = getEnvLiveSourcesWithWarnings();
  const envSubscriptions = getEnvSubscriptionsWithWarnings();
  return NextResponse.json({
    passwordRequired,
    // 配置错误文案不含密码本身，未登录也可下发，便于管理员定位弱密码问题
    passwordConfigError: getPasswordConfigError(),
    verified,
    // 构建时由 next.config.ts 从 package.json 注入
    version: process.env.APP_VERSION || 'dev',
    // 部署者通过 DEFAULT_SOURCES 预置的采集站
    defaultSources: envSources.items,
    // 部署者通过 DEFAULT_LIVE_SOURCES 预置的直播源（M3U 订阅）
    defaultLiveSources: envLiveSources.items,
    // 部署者通过 DEFAULT_SUBSCRIPTIONS 预置的 SourceList 订阅链接
    defaultSubscriptions: envSubscriptions.items,
    // 解析警告可能带源地址信息，只给已登录管理员
    ...(verified
      ? { envWarnings: [...envSources.warnings, ...envLiveSources.warnings, ...envSubscriptions.warnings] }
      : {}),
    // 部署者通过 DEFAULT_RECOMMEND_SOURCE 指定的首页推荐数据源默认值（未配置时为 null）
    defaultRecommendSource: getEnvRecommendSource() ?? null,
    // 部署者通过 DEFAULT_IMAGE_MODE 指定的封面图加载方式默认值（未配置时为 null）
    defaultImageMode: getEnvImageMode() ?? null,
  });
}
