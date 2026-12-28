// 注入体积审计（纯函数、零 IO，可离线单测）。
//
// 为什么要有这个（2026-12-05 老大：「小吉还是呆呆傻傻的」）：
//   现网实测一轮群聊唤醒要喂 28787 字快照 + 17375 字 prompt + 11908 字条款 + 11393 字人设，
//   而承载模型全是免费弱档（router/loomy-glm low / glm-4.7-flash / qwen-flash）。
//   社区共识是「塞越多越笨」（Anthropic《Effective context engineering for AI agents》）。
//   但「到底哪一层最肥」此前只能靠人肉翻日志——日志里注入行本身就不全，
//   所以先把「量」变成一条可重复跑的只读命令，再谈瘦身。
//
// 边界：
//   1. 只读。不写任何 state、不动 config、不重启任何进程。
//   2. 解析失败/认不出的行一律进 unknown，绝不静默丢弃（否则审计自己会说谎）。
//   3. 「省 N 字」的节流行不算注入量，单列 saved（否则瘦身效果无法验证）。
//   4. 同一轮 prompt 被 buildWakePromptV2 上报两次（快照行 + 唤醒行）→ 按
//      (会话, 分钟, 字数) 去重，否则注入总量会被凭空翻倍。

/** 注入来源白名单。顺序即报表展示顺序（按「常驻 vs 一次性」分组）。 */
export const SOURCES = Object.freeze([
  'snapshot',        // 未读快照 + 回顾（随消息量涨，最不可控）
  'wakePrompt',      // 唤醒 prompt 整体（buildWakePromptV2 的产物）
  'clauses',         // repeat-inject 全量条款
  'roleCard',        // role-inject 人设卡
  'worldMemory',     // dsh-world 记忆
  'relationSummary', // 关系压缩摘要（我们的记忆）
  'experience',      // 经验区
  'slang',           // 黑话表
  'nudge',           // 还嘴/好恶/好感/收尾等小段提示
  'unknown',         // 认不出的注入行（审计盲区，报表里必须看得见）
]);

/**
 * 节流行：不是注入量，是上轮省下的字数。
 * 实测两种写法都有：`省 8708`（repeat-inject 省略段）与 `省 11393 字`（role-inject / stable-dedup），
 * 所以「字」可选。
 */
const SAVED_RE = /省\s*(\d+)\s*字?/;

/**
 * 认一行的注入来源。返回 null 表示这行与注入无关。
 * 顺序敏感：更具体的模式放前面。
 */
function classify(line) {
  // 节流/去重行 —— 单独处理
  if (/\[\s*(?:repeat-inject|role-inject|stable-dedup)\s*\]/.test(line) && SAVED_RE.test(line)) {
    return { source: 'saved', saved: true };
  }
  if (/\[\s*reserved2\s*\]\s*唤醒快照/.test(line)) return { source: 'snapshot', cumulative: true };
  if (/\[\s*reserved2\s*\]\s*唤醒\s+\S+\s*[（(].*[）)]\s*prompt\s*\d+\s*字/.test(line)) return { source: 'wakePrompt' };
  if (/\[\s*repeat-inject\s*\]/.test(line)) return { source: 'clauses' };
  if (/\[\s*role-inject\s*\]/.test(line)) return { source: 'roleCard' };
  if (/\[\s*reserved2\s*\]\s*已注入\s*dsh-world\s*记忆/.test(line)) return { source: 'worldMemory' };
  if (/\[\s*reserved2\s*\]\s*已注入关系压缩摘要/.test(line)) return { source: 'relationSummary' };
  if (/\[\s*inject-budget\s*\]/.test(line)) return { source: 'experience' };
  if (/\[\s*分档\s*\]/.test(line)) return { source: 'slang' };
  if (/\[\s*(?:还嘴|好恶|好感|收尾|口语|玩梗|guide)\s*\]/.test(line)) return { source: 'nudge' };
  // 兜底：带「N 字」且看着像注入的，落到 unknown，报表里点名（不许静默丢）
  if (/注入|注入\s*\d+\s*字/.test(line) && /\d+\s*字/.test(line)) return { source: 'unknown' };
  return null;
}

/** 取一行里的「N 字」。取不到返回 null（该行不算注入量，但会进 unknown 计数）。 */
function pickChars(line) {
  const m = line.match(/(\d+)\s*字/);
  if (m) return Number(m[1]);
  const m2 = line.match(/注入\s*(\d+)/);
  return m2 ? Number(m2[1]) : null;
}

/** 取会话 key（private:xxx / group:xxx）。取不到返回 ''。 */
function pickKey(line) {
  const m = line.match(/((?:private|group):\d+)/);
  return m ? m[1] : '';
}

/** 取 HH:MM（用来把同一轮的两次上报归并）。 */
function pickMinute(line) {
  const m = line.match(/^(\d{2}:\d{2})/);
  return m ? m[1] : '';
}

/**
 * 把桥接日志解析成注入明细。
 *
 * @param {string} logText 原始日志文本（多行）
 * @param {{includeSaved?: boolean}} [opts] includeSaved=true 时把节流行也返回（source='saved'）
 * @returns {{source:string, chars:number, key:string, minute:string, raw:string, saved?:boolean}[]}
 */
export function parseInjectionLines(logText, opts = {}) {
  const { includeSaved = false } = opts;
  const rows = [];
  const seenPrompt = new Set();

  for (const raw of String(logText ?? '').split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const cls = classify(raw);
    if (!cls) continue;

    if (cls.saved) {
      const savedChars = Number(SAVED_RE.exec(raw)[1]);
      if (includeSaved) {
        rows.push({ source: 'saved', chars: savedChars, key: pickKey(raw), minute: pickMinute(raw), raw, saved: true });
      }
      continue;
    }

    const chars = pickChars(raw);
    if (chars == null) continue;

    // 同一轮 prompt 两次上报去重（快照行与唤醒行报的是同一个 promptText.length）
    if (cls.source === 'wakePrompt') {
      const sig = `${pickKey(raw)}|${pickMinute(raw)}|${chars}`;
      if (seenPrompt.has(sig)) continue;
      seenPrompt.add(sig);
    }

    rows.push({ source: cls.source, chars, key: pickKey(raw), minute: pickMinute(raw), raw, cumulative: !!cls.cumulative });
  }

  return rows;
}

/**
 * 角色卡拆段统计。
 *
 * @param {string} cardText 角色卡全文
 * @returns {{total:number, bodyChars:number, alwaysChars:number, onDemandChars:number,
 *            sections:{heading:string, chars:number, onDemand:boolean}[]}}
 */
export function roleCardStats(cardText) {
  const text = String(cardText ?? '');
  const lines = text.split(/\r?\n/);
  const sections = [];
  let cur = null;

  for (const line of lines) {
    const m = line.match(/^##\s+(.+)$/);
    if (m) {
      cur = { heading: m[1].trim(), chars: 0, onDemand: /按需/.test(m[1]) };
      sections.push(cur);
    } else if (cur) {
      cur.chars += line.length + 1;
    }
  }

  const bodyChars = sections.reduce((s, x) => s + x.chars, 0);
  const alwaysChars = sections.filter((s) => !s.onDemand).reduce((s, x) => s + x.chars, 0);
  const onDemandChars = sections.filter((s) => s.onDemand).reduce((s, x) => s + x.chars, 0);

  return { total: text.length, bodyChars, alwaysChars, onDemandChars, sections };
}

/**
 * 按来源汇总。
 *
 * 口径（2026-12-05 现场纠正）：`唤醒快照 … 含快照共 N 字` 里的 N 是**拼完快照之后的
 * promptText 总长**（见 bridge.js:32353，promptText 已先拼了记忆/关系摘要/正文），
 * 不是快照自身体积。所以它和 wakePrompt 行**不能相加**——相加等于把同一轮算两遍，
 * 审计会自己把注入量夸大。cumulative 行走单独的 peak 口径，不进 sum。
 *
 * @param {{source:string, chars:number, cumulative?:boolean}[]} rows
 * @returns {Record<string,{count:number,sum:number,max:number,mean:number,cumulative?:boolean}>}
 */
export function summarize(rows) {
  const out = {};
  for (const r of rows ?? []) {
    const src = r.source ?? 'unknown';
    const o = out[src] ?? (out[src] = { count: 0, sum: 0, max: 0, mean: 0 });
    o.count += 1;
    if (r.cumulative) {
      o.cumulative = true;
    } else {
      o.sum += r.chars;
    }
    if (r.chars > o.max) o.max = r.chars;
  }
  for (const o of Object.values(out)) o.mean = o.count ? Math.round(o.sum / o.count) : 0;
  return out;
}

/**
 * 人读的报表。
 * @param {Record<string,{count:number,sum:number,max:number,mean:number}>} summary
 * @param {{budget?: number, title?: string}} [opts] budget = 单轮注入预算（字），超了要点名
 */
export function formatReport(summary, opts = {}) {
  const { budget = 12000, title = '注入体积审计' } = opts;
  const entries = Object.entries(summary ?? {});
  if (!entries.length) return `${title}\n（没有解析到任何注入行）`;

  const lines = [title, ''];
  const sorted = entries.sort((a, b) => b[1].max - a[1].max);
  let totalSum = 0;

  for (const [src, o] of sorted) {
    if (!o.cumulative) totalSum += o.sum;
    const sumCell = o.cumulative ? '（累计口径）' : String(o.sum).padStart(7);
    lines.push(
      `${src.padEnd(16)} 次数 ${String(o.count).padStart(4)}  合计 ${sumCell.padStart(7)}  均 ${String(o.mean).padStart(6)}  最大 ${String(o.max).padStart(6)}`
    );
  }

  lines.push('');
  lines.push(`可相加部分合计 ${totalSum} 字（不含累计口径行——那行是拼完后的总长，加进去等于算两遍）`);

  const biggest = sorted[0];
  if (biggest && biggest[1].max > budget) {
    lines.push(`⚠️ 最大单项 ${biggest[0]} ${biggest[1].max} 字 > 预算 ${budget} 字（超预算）`);
  }

  return lines.join('\n');
}
