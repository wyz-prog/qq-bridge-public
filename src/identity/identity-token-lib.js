/**
 * 身份票（2026-12-19）—— 一张票，绑人不绑窗口。
 *
 * 为什么要它：
 *   原来 agentToken 是**按会话签发**的（bridge-get-social-v2-state.js），家会话不是二代
 *   会话，永远拿不到票。2026-12-19 18:16 她在家里想接群里的话，原话是「令牌不对，那是
 *   控制台令牌，不是会话令牌」「这个群的令牌我手上没有，从家里发不出去」。她不是不想去，
 *   是这张票在物理上不存在。
 *
 * 这张票换的是**授权模型**，不是"多给一个 token"：
 *   · 会话票 = 你现在站在这个窗口里，所以你能动这个窗口（场所绑定）；
 *   · 身份票 = 你就是你，白名单内的场所你都能走进去（人绑定）。
 *   票本身只决定"是不是她"；"能不能发、发多少"另外由白名单 + 配额闸回答
 *   （见 identity-quota-lib.js）。凭证管身份、配额管礼貌，两件事不焊在一起。
 *
 * 安全边界（改之前先读）：
 *   1. 这张票只在**白名单**（config.allow.groups / allow.private）内生效，白名单是最终边界；
 *      白名单绝不能为了这张票放宽。
 *   2. 票只存 state/identity-token.json，0600；**不许进 prompt、不许出现在回复里**。
 *      MCP 侧由 server 自己读盘补齐（mcp-snowluma-core.mjs 的 resolveAgentToken），
 *      所以模型从头到尾看不到这串字符。
 *   3. 定长比较（timingSafeEqual），和 agentTokenOk 同口径，不给逐字节试探留时延差。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const IDENTITY_TOKEN_FILE = 'identity-token.json';

// 64 位十六进制 = 32 字节随机。长度写死，宽松匹配会把空串/残缺串当合法票。
const TOKEN_RE = /^[0-9a-f]{64}$/;

export function identityTokenPath(stateDir) {
  return path.join(stateDir, IDENTITY_TOKEN_FILE);
}

/** 读票；文件不存在、格式不对、被截断 → null（失败关闭，绝不放行空票）。 */
export function readIdentityTokenFile(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const t = String(j?.token ?? '').trim();
    return TOKEN_RE.test(t) ? t : null;
  } catch {
    return null;
  }
}

/** 签发（幂等）：已有合法票就原样返回，不无谓轮换——轮换会让所有在跑的会话瞬间失权。 */
export function ensureIdentityToken(file) {
  const existing = readIdentityTokenFile(file);
  if (existing) return { token: existing, created: false };
  const token = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  const payload = {
    version: 1,
    token,
    at: new Date().toISOString(),
    note: '小吉的身份票：绑人不绑窗口；只对 config.allow 白名单生效，配额见 identity-quota-lib.js'
  };
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  return { token, created: true };
}

/** 定长比较。任一为空直接 false，不进 timingSafeEqual（它要求等长 Buffer）。 */
export function sameIdentityToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  // 先卡形状再比内容：文件被手改成短串/带空格时，这里直接不放行（不是只靠文件那侧的校验）。
  if (!TOKEN_RE.test(a) || !TOKEN_RE.test(b)) return false;
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * 带 mtime 缓存的读取器：签发/轮换后**不用重启桥接**，下一个请求就生效。
 * 每个请求一次 statSync 的成本可以忽略（本机磁盘），换来的是"改完就能用"。
 */
export function makeIdentityTokenReader(file) {
  let cache = { mtimeMs: -1, token: null };
  return function getIdentityToken() {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      cache = { mtimeMs: -1, token: null };
      return null;
    }
    if (st.mtimeMs !== cache.mtimeMs) {
      cache = { mtimeMs: st.mtimeMs, token: readIdentityTokenFile(file) };
    }
    return cache.token;
  };
}
