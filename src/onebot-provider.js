// OneBot 提供商抽象层。
//
// 作用：把「token 从哪来 / 用哪个 WS 客户端」与具体提供商解耦，使 qq-bridge 在
// SnowLuma 之外也能接 NapCat / LLOneBot 等标准 OneBot v11 实现。
//
// 默认 provider = 'snowluma'（行为与原版完全一致，零回归）；
// 'generic' 走静态配置（cfg.onebot），用于将来 SnowLuma 不可用时的无缝切换。
//
// 关键不变量：默认路径必须字节级等价于「直接调用 discoverSnowLumaConnection +
// new SnowLumaWebSocketClient」。本文件对 snowluma 分支就是直接委托，没有额外的
// 行为差异；所有改动只在 generic 分支生效。
import { SnowLumaWebSocketClient } from '@snowluma/sdk';
import { discoverSnowLumaConnection } from './snowluma-conn.js';
import { OneBotWsClient } from './onebot-ws.js';

export const SUPPORTED_PROVIDERS = ['snowluma', 'generic'];

/** 解析当前 provider；非法/缺失一律回落 snowluma（保证默认行为不变）。 */
export function resolveProvider(cfg) {
  const p = String((cfg && cfg.onebotProvider) || 'snowluma').toLowerCase();
  return SUPPORTED_PROVIDERS.includes(p) ? p : 'snowluma';
}

/**
 * 统一端点解析，返回与 discoverSnowLumaConnection 相同形状：
 *   { ok, token(http), wsToken, wsUrl, baseUrl(httpUrl), source, self, error, uin }
 * - snowluma：原样委托 discoverSnowLumaConnection（含 per-account 双 token 发现 + 自愈）。
 * - generic ：读 cfg.onebot 静态值，并用 get_login_info 实测验证可达。
 */
export async function resolveOneBotAuth({ cfg, timeoutMs = 4000 } = {}) {
  if (resolveProvider(cfg) === 'generic') {
    const o = (cfg && cfg.onebot) || {};
    const httpUrl = String(o.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const wsUrl = o.wsUrl || 'ws://127.0.0.1:3001';
    const token = o.accessToken || '';
    let self = null;
    let ok = true;
    let error = '';
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(`${httpUrl}/get_login_info`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: '{}',
        signal: ctrl.signal
      });
      clearTimeout(timer);
      const j = await res.json().catch(() => ({}));
      if (j && j.data) self = j.data;
      else { ok = false; error = `get_login_info 返回异常: ${JSON.stringify(j).slice(0, 120)}`; }
    } catch (e) {
      ok = false;
      error = (e && e.message) || String(e);
    }
    return {
      ok,
      token,
      wsToken: token,
      wsUrl,
      baseUrl: httpUrl,
      source: 'config.onebot',
      self,
      error,
      uin: self && self.user_id != null ? String(self.user_id) : null
    };
  }
  // 默认：SnowLuma（行为不变）
  return discoverSnowLumaConnection({ cfg, timeoutMs });
}

/**
 * 按 provider 选择 WS 客户端实例。
 * - snowluma：原样 new SnowLumaWebSocketClient（默认路径，零回归）。
 * - generic ：new OneBotWsClient（标准 OneBot v11，dormant 直到切换）。
 */
export function createOneBotClient({ cfg } = {}) {
  if (resolveProvider(cfg) === 'generic') {
    const o = (cfg && cfg.onebot) || {};
    return new OneBotWsClient({
      url: o.wsUrl || 'ws://127.0.0.1:3001',
      accessToken: o.accessToken || undefined,
      httpUrl: o.httpUrl || 'http://127.0.0.1:3000'
    });
  }
  return new SnowLumaWebSocketClient({
    url: cfg.snowluma.wsUrl,
    accessToken: cfg.snowluma.accessToken || undefined,
    reconnect: true
  });
}
