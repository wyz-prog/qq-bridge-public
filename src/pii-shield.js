// 输入侧 PII 脱敏（2026-11-24）。
//
// 定位：PIIProxy 下线后，补「发给模型之前」这一层；**默认关闭**，由
// config.security.redactInbound === true 打开。关闭时本模块不参与任何链路，
// 行为与改造前完全一致。
//
// 设计取「脱敏 → 请求 → 回填」模式（参考 llm-redact 的思路，未引入其依赖）：
//   ① redactPii() 把手机号/身份证/银行卡换成形如 ⟦PHONE_1⟧ 的占位符；
//   ② 模型只看到占位符，看不到真值；
//   ③ 模型回复里出现占位符时，restorePii() / createStreamRestorer() 换回真值。
//
// 为什么用 ⟦⟧：QQ 侧已有 `[[face:…]]` 语法，方括号会和表情标记打架；这对
// 数学括号在聊天文本里几乎不会自然出现，模型也认得。
//
// 已知边界：
//   · 只覆盖结构化强的三类（手机号/身份证/银行卡），姓名/地址不做（中文误伤高）；
//   · 同一段文本内相同值复用同一个占位符；不同轮次各自编号，回填按会话合并；
//   · 占位符对模型是"未知记号"，极少数情况下可能被改写/翻译 —— 回填只认真实
//     出现过的占位符，改写过的不会被误替换（宁可留占位符，也不猜）。
import { randomUUID } from 'node:crypto';

const TAGS = { phone: 'PHONE', idcard: 'IDCARD', bank: 'BANK' };

function luhnOk(digits) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

// 与 outbound-guard 口径一致：身份证要求「前 6 位 + 合法生日」，银行卡必须过 Luhn。
const RULES = [
  {
    kind: 'idcard',
    re: /(?<!\d)([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?!\d)/g,
  },
  {
    kind: 'bank',
    re: /(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)/g,
    accept: (m) => {
      const d = m.replace(/[ -]/g, '');
      return d.length >= 16 && d.length <= 19 && luhnOk(d);
    },
  },
  {
    kind: 'phone',
    re: /(?<![\d+])(?:\+?86[-\s]?)?(1[3-9]\d{9})(?!\d)/g,
  },
];

/**
 * 脱敏一段文本。
 * @param {string} text
 * @returns {{text: string, placeholders: {ph: string, value: string, kind: string}[]}}
 */
export function redactPii(text) {
  let out = String(text ?? '');
  const byValue = new Map(); // value -> placeholder（同值复用）
  const counters = { phone: 0, idcard: 0, bank: 0 };
  const placeholders = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, (m, captured) => {
      if (rule.accept && !rule.accept(m)) return m;
      // 没有捕获组时，replace 的第二个参数是 offset（数字），不能当号码用。
      const value = typeof captured === 'string' ? captured : m;
      const key = rule.kind === 'bank' ? value.replace(/[ -]/g, '') : value;
      if (byValue.has(key)) return byValue.get(key);
      counters[rule.kind] += 1;
      const ph = `⟦${TAGS[rule.kind]}_${counters[rule.kind]}⟧`;
      byValue.set(key, ph);
      placeholders.push({ ph, value, kind: rule.kind });
      // 带 +86 前缀的，前缀一并吞掉（只回填号码本体，不再补 +86）。
      return ph;
    });
    rule.re.lastIndex = 0;
  }
  return { text: out, placeholders };
}

/**
 * 把占位符换回真值。只替换 map 里确实存在的占位符，模型改写过的记号保持原样。
 * @param {string} text
 * @param {{placeholders?: {ph:string, value:string}[]}} map
 */
export function restorePii(text, map) {
  let out = String(text ?? '');
  const list = Array.isArray(map?.placeholders) ? map.placeholders : [];
  // 长的先换，避免 ⟦PHONE_1⟧ 与 ⟦PHONE_10⟧ 之类的包含关系（本模块按 1..n 编号，仍保守处理）。
  for (const p of [...list].sort((a, b) => b.ph.length - a.ph.length)) {
    if (p?.ph && p.value) out = out.split(p.ph).join(p.value);
  }
  return out;
}

/**
 * 流式回填：处理占位符被拆到两个 chunk 的情况。
 * 只缓存「最后一个 ⟦ 之后、且仍是某个占位符前缀」的尾巴，其余立即输出，
 * 不改变正常文本的到达时序。
 * @param {{placeholders?: {ph:string, value:string}[]}} map
 */
export function createStreamRestorer(map) {
  const list = Array.isArray(map?.placeholders) ? map.placeholders : [];
  const phs = list.map((p) => p?.ph).filter(Boolean);
  let buf = '';
  const flushText = (s) => restorePii(s, map);
  return {
    push(chunk) {
      buf += String(chunk ?? '');
      const idx = buf.lastIndexOf('⟦');
      if (idx === -1) {
        const out = flushText(buf);
        buf = '';
        return out;
      }
      const tail = buf.slice(idx);
      const mayBePrefix = phs.some((ph) => ph.startsWith(tail));
      if (mayBePrefix) {
        const out = flushText(buf.slice(0, idx));
        buf = tail;
        return out;
      }
      const out = flushText(buf);
      buf = '';
      return out;
    },
    flush() {
      const out = flushText(buf);
      buf = '';
      return out;
    },
  };
}

/**
 * 配置读取：只有显式 true 才开，缺省/拼错都为关。
 * @param {{security?: {redactInbound?: boolean}}} cfg
 */
export function isInboundRedactEnabled(cfg) {
  return cfg?.security?.redactInbound === true;
}

/** 便捷封装：关闭时原样返回，且不产生任何 map。 */
export function shieldIfEnabled(text, cfg) {
  if (!isInboundRedactEnabled(cfg)) return { text: String(text ?? ''), placeholders: [], enabled: false };
  const r = redactPii(text);
  return { ...r, enabled: true };
}

/** 合并多轮的占位符表（同一会话连续发多条消息时用）。 */
export function mergePlaceholders(target, incoming) {
  const out = Array.isArray(target?.placeholders) ? target.placeholders.slice() : [];
  for (const p of incoming?.placeholders ?? []) {
    if (p?.ph && !out.some((x) => x.ph === p.ph)) out.push(p);
  }
  return { placeholders: out };
}

/** 生成一个不会与真值冲突的占位符示例（自测用，不参与运行）。 */
export function samplePlaceholder(kind = 'phone') {
  return `⟦${TAGS[kind] ?? 'PII'}_${randomUUID().slice(0, 4)}⟧`;
}
