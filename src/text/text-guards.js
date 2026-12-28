// 文本与标识符清洗：从 bridge.js 整块搬出（2026-12-13，第二十三刀）。
//
// 为什么搬：这 5 个函数不碰任何模块级状态，却因为写在 3.8 万行的 bridge.js 里，
// 只能靠「启动整个 bot 再发一条消息」来验证。搬出来后它们能被单独 import，
// 可测试维的分子（能被独立 import 的 src 文件数）才动得了；变异网也才挂得上去。
//
// 行为逐字未改。唯一的签名变化是 redactSensitiveText：它原来闭包读 SENSITIVE_RE 与
// KNOWN_AGENT_TOKENS 两个模块常量，现在用 createRedactor 注入，bridge.js 那边一行绑定即可，
// 8 个调用点一个字不用改。

// 防止底层网关把文本中的 [CQ: 当作 CQ 码解析：替换为全角冒号。
export function escapeCqText(text) {
  return String(text ?? '').replace(/\[CQ:/gi, '[CQ：');
}

// 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
export function unquoteJsonString(value) {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if (t.startsWith('"')) {
    try {
      const parsed = JSON.parse(t);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  return value;
}

// 管理员 QQ（ownerQQ）规范化：空值=未设置；必须是正整数 QQ 号。
export function normalizeOwnerQQ(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (!/^\d+$/.test(s)) throw new Error('ownerQQ 必须是 QQ 号（正整数）');
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error('ownerQQ 必须是 QQ 号（正整数）');
  return n;
}

// 白名单/黑名单值规范化：只接受字符串或数字数组，非数组按空列表处理（fail-closed 语义由调用方决定）。
export function normalizeIdList(value) {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v).trim()).filter((v) => /^\d+$/.test(v));
}

export function sanitizeRoleName(name) {
  return String(name ?? '').replace(/[^\w\u4e00-\u9fff-]/g, '');
}

// 敏感文本脱敏：把 pattern 命中的片段替换为 ***，再把已知 agent token 逐个抹掉。
// pattern 通常不带 g 标志，这里动态补 g 以替换所有命中片段；pattern 非法时原样返回。
export function createRedactor({ pattern, tokens = [] } = {}) {
  return function redactSensitiveText(text) {
    let raw = String(text ?? '');
    if (pattern) {
      try {
        const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g';
        raw = raw.replace(new RegExp(pattern.source, flags), '***');
      } catch {}
    }
    for (const token of tokens) {
      if (token && raw.includes(token)) raw = raw.split(token).join('***');
    }
    return raw;
  };
}