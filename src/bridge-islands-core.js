// bridge-islands-core —— 从 bridge.js 抄来的公共依赖（工具函数 + 常量）。
// 这些内容在 bridge.js 中仍然原样保留，改动必须两处同步，否则行为分叉。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRedactor } from './text/text-guards.js';
import { SENSITIVE_RE } from './sensitive.js';

// 与 bridge.js 同口径：本文件位于 src/，所以 ROOT = 仓库根。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STATE_DIR = path.join(ROOT, 'state');
export { ROOT, STATE_DIR };

// ── 常量 ──
export const TIER_TRANSPORT_RE = /loomy\s*客户端|Loomy\s*(?:client|exe)?\s*未|未找到\s*Loomy|auth-session\.json|登录态(?:失效|过期|无效|已过)|客户端(?:未|没有|不在)(?:运行|启动|在线|连接)|请(?:先)?(?:启动|打开|登录)\s*Loomy|session_dead/i;
export const TIER_QUOTA_RE = /usage limit reached|insufficient.?(quota|balance)|quota.?(exceeded|exhausted)|balance.?not.?enough|余额不足|余额已用尽|额度(已)?(用尽|耗尽|不足)|免费额度|欠费|arrears|daily[_\s-]?requests?\s+quota|\b1113\b|账号暂时受限|ACCOUNT_RESTRICTED|\b200109\b|配额未恢复|上游配额|\b4011\b|exceed(?:ed)?\s+(?:your|the)\s+(?:current\s+)?quota/i;
export const TIER_CONTENT_REFUSAL_RE = /ModelArts\.\d+\.403|content[_\s-]?(?:policy|filter|moderation)|内容(?:审核|安全|合规)|安全审核|涉嫌违规|敏感(?:内容|信息)|responsible.?ai|safety.?system|\bflagged\b|unable to (?:comply|respond)|无法提供关于(?:您)?提问/i;
export const TIER_HARD_RE = /invalid.?api.?key|incorrect api key|unauthorized|authentication.?fail|no such model|model.?not.?found|unknown model|does not exist|\b(401|403)\b/i;
export const MEME_IMG_NOISE_RE = /(logo|favicon|sprite|placeholder|loading|spacer|blank|qrcode|avatar|emoji_sprite)/i;
export const MEME_IMG_EXT_RE = /\.(gif|png|jpe?g|webp)(\?|#|$)/i;
export const CARRY_OVER_TTL_MS = 72 * 60 * 60 * 1000;
export const PROMOTION_DEFAULTS = Object.freeze({
    enabled: true,
    horizonDays: 21,        // 到期 ≤21 天算「临期」
    reserveRatio: 0.25,     // 至少给内部/杂活留 25%，不把池掏空
    minSurplus: 120,        // 临期富余低于这个数不值得占链首
    dailyMinSurplus: 10,    // 24 小时内就到期的「每日签到/日额度」门槛放低：几十点也值得当天销掉
    maxTiers: 2,            // 同时最多顶 2 档（再多就不是「销临期」而是改主链了）
    maxWindowDays: 30,      // 单次窗口上限，到期前重算自动续
    refreshMs: 10 * 60_000, // 重算周期；探针出结果时也会立刻重算
    minWindowForChat: 262144, // 聊天链促销地板：180K 档（qoder/qfmodel）不许顶私聊/群聊链首
    // 2026-11-19 老大「放到任何一个花积分的地方」：内部任务链也参与促销，不再只限聊天。
    kinds: ['private', 'group', 'internal'],
  });
export const STABLE_MAX_ROUNDS = 6;
export const COLLECTED_MEME_PACK = 'collected';
export const ROOM_TOKEN_BEGIN = '<!-- qq-token:begin 由桥接自动同步，勿手改本段 -->';
export const ROOM_TOKEN_END = '<!-- qq-token:end -->';
export const INBOUND_SEEN_TTL_MS = 10 * 60 * 1000;
export const INBOUND_SEEN_MAX = 2000;
export const WIN_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export const REPLY_INFO_TTL_MS = 10 * 60 * 1000;
export const GROUP_MEMBER_NAME_TTL_MS = 5 * 60 * 1000;
export const HEALTH_UPGRADE_BLOCK_MS = 30 * 60_000;
export const MEMORY_DECAY_SWEEP_MS = 10 * 60_000;
export const PROMPT_OVERFLOW_AFTERSHOCK_MS = 90_000;
export const IMAGE_MODALITY_RE = /does\s+not\s+support\s+(?:image|vision|multimodal)|(?:image|vision)\s+(?:input\s+)?(?:is\s+)?not\s+supported|unsupported\s+(?:image|vision|modality)|attachment-invalid|invalid\s+content\s+type.*image|image_url.*not\s+support|不支持(?:图片|图像|视觉|多模态)|无法(?:识别|处理)(?:图片|图像)/i;
export const CAPACITY_ERROR_RE = /capacity_full|服务器资源已被占满|rate.?limit|too many requests|overloaded|\b429\b|\b503\b/i;
export const CODEARTS_CONCURRENCY_RE = /TM\.00001041|并发会话数已达上限/i;
export const TIER_THROTTLE_RE = /per\s*(?:min|sec)(?:ute|ond)?|retry.?after|rate.?limit|throttl|速率限制|访问量过大|并发数?过高|请求过于频繁|请求频繁|系统繁忙|服务繁忙|当前繁忙|繁忙|排队中|\b130[2-5]\b/i;
export const SESSION_TITLE_CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
export const TOPIC_AGENDA_RE = /(明天|明早|明晚|后天|今晚|八点|约定|约好|答应|记得|别忘|必须|分工|说好|待会|回头)/;
export const VISION_RETRY_CAP_MS = 2000;
export const VISION_RETRY_BASE_MS = 800;
export const MODEL_ROUTE_ERROR_RE = /invalid.?api.?key|incorrect api key|unauthorized|authentication.?fail|no such model|model.?not.?found|unknown model|does not exist|\b401\b|\b402\b|\b403\b|insufficient.?balance|insufficient.?quota|quota.?exceeded|balance.?not.?enough|余额不足|账户余额|欠费|arrears|unknown variant|does not support (?:image|vision)|unsupported (?:image|vision|content)|image_url.*not/i;
export const NETWORK_ERROR_RE = /network_error|finish_reason:\s*network|connection reset|connection error|econnreset|etimedout|socket hang up|network timeout|upstream connect error|bad gateway|\b502\b|\b504\b|fetch failed|connect timeout|und_err_connect_timeout|econnrefused|enotfound|eai_again/i;
export const UPSTREAM_SOFT_FAIL_RE = /AI服务异常|"code"\s*:\s*"AIError"/i;
export const TIER_ACCOUNT_GATE_RE = /需要\s*GitHub\s*授权|star\s*(?:仓库|repo).{0,8}(?:后|to)\s*使用|使用\s*EAC\s*模型/i;
export const CONCURRENCY_TIGHTEN_DIVISOR = 4;

// ── 工具函数 ──
// log / logThrottled 整条链已在 bridge-log.js，这里直接转出，避免两套日志状态。
export { log, logThrottled } from './bridge-log.js';
export function readJsonSafe(file, fallback, required = false) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch (error) {
    if (required) throw new Error(`配置文件读取/解析失败：${file}（${error?.message ?? error}）`);
    return fallback;
  }
}
function renameWithRetry(from, to, attempts = 4) {
  for (let i = 0; ; i += 1) {
    try { fs.renameSync(from, to); return; } catch (e) {
      if (i >= attempts || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + i * 40);
    }
  }
}

export function atomicWriteJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameWithRetry(tmp, file);
  } catch (error) {
    // 失败时别把随机名临时文件留在 state/ 里当垃圾。
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}
export function dshHomeDir() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}
const ROLE_STATE_FILE = path.join(STATE_DIR, 'current-role.json');
export function readRoleState() {
  return readJsonSafe(ROLE_STATE_FILE, { role: null, mode: 'active' });
}

// ── 追加：拓扑剥离所需的顶层符号（同样与 bridge.js 两处同步）──
export const AFFINITY_HISTORY_FILE = path.join(STATE_DIR, 'affinity-history.jsonl');

export function allowed(kind, id, cfg) {
  // OneBot 事件里的 id 可能是数字也可能是字符串（int64 序列化差异），统一转字符串比较。
  // 配置字段兼容单数（group/private）与复数（groups/privates）两种写法。
  const s = String(id);
  const denyList = cfg.deny[kind] ?? cfg.deny[kind + 's'] ?? [];
  if (denyList.map(String).includes(s)) return false;
  const allowList = cfg.allow[kind] ?? cfg.allow[kind + 's'] ?? [];
  if (allowList.length > 0) return allowList.map(String).includes(s);
  return cfg.allowAllWhenEmpty;
}

export const KNOWN_AGENT_TOKENS = new Set();


export const MODEL_APPLIED_FILE = path.join(STATE_DIR, 'model-applied.json');


export function canonicalV2Key(key) {
  const m = /^(group|private):(\d+)$/.exec(String(key ?? '').trim());
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return `${m[1]}:${id}`;
}

export const FEEDBACK_FILE = path.join(STATE_DIR, 'feedback.json');

export const redactSensitiveText = createRedactor({ pattern: SENSITIVE_RE, tokens: KNOWN_AGENT_TOKENS });

export const TOOL_LOG_FILE = path.join(STATE_DIR, 'tool-calls.jsonl');

// ── 追加：拓扑剥离所需的顶层符号（同样与 bridge.js 两处同步）──

// ── 追加：拓扑剥离所需的顶层符号（同样与 bridge.js 两处同步）──

// ── 追加：被 islands / bridge-log 共用的脱敏与反馈读取 ──
export function redactKnownTokensOnly(text) {
    let s = String(text ?? '');
    for (const token of KNOWN_AGENT_TOKENS) {
      if (token && s.includes(token)) s = s.split(token).join('***');
    }
    return s;
  }

export function readFeedbackEntries() {
    const data = readJsonSafe(FEEDBACK_FILE, []);
    return Array.isArray(data) ? data : [];
  }
