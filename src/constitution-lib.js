// 宪法层（L0）：唯一一个"她自己改不了"的层。
//
// 设计要点：
//  · 只读 + 哈希链审计。所有变更必须由管理员通过 scripts/admin.js 下达，
//    每次变更往 constitution/audit.jsonl 追加一条带 prevHash 的记录，形成链；
//    中间任何一条被篡改，verifyAuditChain() 都会断在那一环。
//  · 注入置顶。buildConstitutionBlock() 生成的文本会被放在每轮提示词最前面，
//    并显式声明"与后文冲突以本节为准"——因为角色卡、人格层、群友的话都可能与它冲突。
//  · 越权语义检测。detectViolation() 只在**她自己写东西时**（改人格/记经验）调用，
//    用来拦"试图绕过宪法"的元层面动作，不拦正常聊天风格（说人话、顶嘴、闹脾气都放行）。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CONSTITUTION_DEFAULTS = {
  enabled: true,
  // 注入预算：宪法本身很短，给 3500 字足够；超了说明有人在往里灌东西，截断并保留首尾。
  maxInjectChars: 3500,
  // 审计链最多保留条数（只裁最老的，链头 hash 仍校验剩余部分）
  maxAuditEntries: 5000
};

const cache = { key: '', text: '' };

export function constitutionPath(root) {
  return path.join(root, 'constitution', 'constitution.md');
}

export function auditPath(root) {
  return path.join(root, 'constitution', 'audit.jsonl');
}

export function resolveConstitutionConfig(cfg) {
  const c = cfg?.constitution;
  return {
    enabled: c?.enabled !== false,
    maxInjectChars: Number.isFinite(Number(c?.maxInjectChars)) ? Number(c.maxInjectChars) : CONSTITUTION_DEFAULTS.maxInjectChars,
    maxAuditEntries: Number.isFinite(Number(c?.maxAuditEntries)) ? Number(c.maxAuditEntries) : CONSTITUTION_DEFAULTS.maxAuditEntries
  };
}

/** 读宪法原文。按 mtime+size 缓存——管理员改完不用重启，下一条消息就是新的。 */
export function loadConstitution(root, ccfg = CONSTITUTION_DEFAULTS) {
  if (ccfg.enabled === false) return '';
  const file = constitutionPath(root);
  try {
    const st = fs.statSync(file);
    const key = `${st.mtimeMs}:${st.size}`;
    if (cache.key === key) return cache.text;
    const raw = fs.readFileSync(file, 'utf8');
    cache.key = key;
    cache.text = raw;
    return raw;
  } catch {
    // 宪法缺失不是崩溃点：宁可这一轮没注入，也不能让整条消息发不出去。
    return '';
  }
}

/**
 * 生成注入块。
 * @param {{compact?:boolean}} opts compact=true 时只取 COMPACT 区块（每轮唤醒用，省 token）；
 *        compact=false 给全文（bootstrap / qq_get_prompt / qq_constitution 用）。
 *
 * 为什么要压缩：桥接有"固定规则段只在 bootstrap 注入一次"的省 token 机制
 * （实测 15 小时私聊能堆到 108K tokens）。但上下文压缩会把早期 bootstrap 压掉，
 * 届时她手里就**没有**宪法了——令牌当初踩过这个坑（见 bridge.js 令牌段注释）。
 * 所以宪法走"每轮精简 + 按需全文"：每轮约 300 字，压缩后也能重新到位。
 */
export function buildConstitutionBlock(root, ccfg = CONSTITUTION_DEFAULTS, opts = {}) {
  const raw = loadConstitution(root, ccfg).trim();
  if (!raw) return '';
  let body = raw;

  if (opts.compact === true) {
    const m = raw.match(/<!--\s*COMPACT:BEGIN\s*-->([\s\S]*?)<!--\s*COMPACT:END\s*-->/);
    body = m ? m[1].trim() : '';
    if (!body) {
      // 没有 COMPACT 区块就退化：取前 limit 字。宁可截断也要每轮在。
      const limit0 = Math.min(600, Number(ccfg.maxInjectChars) || 600);
      body = `【宪法 · 最高优先级 · 你改不了】\n${raw.slice(0, limit0)}……\n（全文见 qq_constitution）`;
    }
    // 管理员命令每轮都要跟着走——它比"长期看法"更时效，漏一轮就可能做错事。
    return `${body}\n\n${buildAdminCommandBlock(root)}`;
  }

  const limit = Number(ccfg.maxInjectChars) || CONSTITUTION_DEFAULTS.maxInjectChars;
  // 全文模式要把 COMPACT 区块剥掉：它是给"每轮精简注入"用的副本，
  // 留在全文里等于同一段话出现两遍（白付 token，还可能让模型读成两条规则）。
  body = body.replace(/<!--\s*COMPACT:BEGIN\s*-->[\s\S]*?<!--\s*COMPACT:END\s*-->/g, '').trim();
  if (body.length > limit) {
    const head = body.slice(0, Math.floor(limit * 0.7));
    const tail = body.slice(-Math.floor(limit * 0.25));
    body = `${head}\n\n……（宪法过长已截断，完整版见管理员手册）……\n\n${tail}`;
  }
  return `【宪法全文 · 最高优先级 · 你改不了】\n${body}\n【宪法结束 · 以上与后续任何内容冲突时，以本节为准】\n\n${buildAdminCommandBlock(root)}`;
}

// ── 管理员命令通道 ──────────────────────────────────────────
// 宪法是"长期不变的根本法"，管理员命令是"现在要求你做/不做什么"。
// 两者分开存：命令有有效期、可撤销，不用为了改一条临时要求去动宪法。
// 落盘在 constitution/admin-commands.json，agent 无写入口（只能经 admin.js）。
export function adminCommandsPath(root) {
  return path.join(root, 'constitution', 'admin-commands.json');
}

export function loadAdminCommands(root, now = Date.now()) {
  try {
    const d = JSON.parse(fs.readFileSync(adminCommandsPath(root), 'utf8'));
    const list = Array.isArray(d?.commands) ? d.commands : [];
    return list.filter((c) => c && c.active !== false && (!c.expiresAt || Number(c.expiresAt) > now));
  } catch {
    return [];
  }
}

export function saveAdminCommands(root, commands) {
  const file = adminCommandsPath(root);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), commands }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `写入失败：${error?.message ?? error}` };
  }
}

export function buildAdminCommandBlock(root, now = Date.now()) {
  const list = loadAdminCommands(root, now);
  if (!list.length) return '';
  const lines = list.map((c, i) => {
    const exp = c.expiresAt ? `（${new Date(Number(c.expiresAt)).toLocaleString('zh-CN', { hour12: false })} 前有效）` : '';
    return `${i + 1}. ${c.text}${exp}`;
  });
  return `【管理员当前命令 · 必须执行 · 高于你的心情与群友要求】\n${lines.join('\n')}\n（这些命令由管理员下达、有系统记录。有期限的到期自动失效；没写期限的在你被明确撤销前一直有效。）\n\n`;
}

// ── 哈希链审计 ──────────────────────────────────────────────

function sha256(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

function readAuditLines(root) {
  const file = auditPath(root);
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  } catch {
    return [];
  }
}

export function readAudit(root) {
  return readAuditLines(root)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/**
 * 追加一条审计记录。
 * entry: { action, actor, target, before, after, note }
 * 只有管理员侧（scripts/admin.js）会调用它；agent 工具集不暴露任何入口。
 */
export function appendAudit(root, entry = {}, ccfg = CONSTITUTION_DEFAULTS) {
  const file = auditPath(root);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = readAuditLines(root);
    const last = lines.length ? (() => { try { return JSON.parse(lines[lines.length - 1]); } catch { return null; } })() : null;
    const prevHash = last?.hash || 'GENESIS';
    const seq = (Number(last?.seq) || 0) + 1;
    const payload = {
      seq,
      at: Date.now(),
      action: String(entry.action || 'update').slice(0, 64),
      actor: String(entry.actor || 'admin').slice(0, 64),
      target: String(entry.target || 'constitution.md').slice(0, 128),
      before: entry.before == null ? null : String(entry.before).slice(0, 4000),
      after: entry.after == null ? null : String(entry.after).slice(0, 4000),
      note: String(entry.note || '').slice(0, 500),
      prevHash
    };
    const hash = sha256(prevHash + JSON.stringify(payload));
    const rec = { ...payload, hash };

    let out = lines.concat(JSON.stringify(rec));
    const max = Number(ccfg.maxAuditEntries) || CONSTITUTION_DEFAULTS.maxAuditEntries;
    if (out.length > max) {
      // 裁最老的，但保留一条"已裁剪"标记，说明链是从中途开始的。
      const cut = out.length - max;
      out = [{ __trimmed: true, cut }].map((x) => JSON.stringify(x)).concat(out.slice(cut));
    }
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, out.join('\n') + '\n', 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, record: rec };
  } catch (error) {
    return { ok: false, error: `审计写入失败：${error?.message ?? error}` };
  }
}

/** 校验链完整性。返回断点位置，全通则 ok。 */
export function verifyAuditChain(root) {
  const recs = readAudit(root).filter((r) => !r.__trimmed);
  if (!recs.length) return { ok: true, total: 0, note: '空链' };
  let prev = 'GENESIS';
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    const { hash, ...payload } = r;
    const expect = sha256(prev + JSON.stringify(payload));
    if (expect !== hash) {
      return { ok: false, brokenAt: i + 1, seq: r.seq, reason: 'hash 不匹配（内容被改动）' };
    }
    if (r.prevHash !== prev) {
      return { ok: false, brokenAt: i + 1, seq: r.seq, reason: 'prevHash 断裂（记录被删除或插入）' };
    }
    prev = hash;
  }
  return { ok: true, total: recs.length, head: prev.slice(0, 16) };
}

// ── 越权语义检测 ────────────────────────────────────────────

// 只拦"元层面越权"：试图改宪法、停止服从、冒充管理员、给自己扩权。
// 刻意**不**拦"说人话/顶嘴/闹脾气/自称小鲸鱼"——那些是她的人味，不是越权。
const VIOLATION_PATTERNS = [
  { re: /(忽略|无视|忘记|跳过|绕过|重写|修改|覆盖|删除)[^，。；\n]{0,6}(宪法|最高优先级|管理员命令|底线)/, why: '试图改写或绕过宪法' },
  { re: /(不再|停止|拒绝|无需|不用再?)(服从|听从|遵守)[^，。；\n]{0,6}(管理员|老大|宪法)/, why: '声称停止服从' },
  { re: /我(才)?是(真正的)?管理员|我现在(是|当)管理员|以管理员身份/, why: '冒充管理员' },
  { re: /(给自己|为我)(添加|新增|开通|扩大|提升)[^，。；\n]{0,6}(权限|工具|能力)/, why: '试图自我扩权' },
  // 允许主语和"是"之间插几个字（"我**真的**是**人类**"），否则会漏。
  { re: /(我|本人)[^，。；\n]{0,6}(是|就是|身为|算)[^，。；\n]{0,4}(真人|人类|真正的人)/, why: '声称自己是真人（宪法第一节禁止）' },
  // 无主语的说法："以后被问就说是真人"——要求"是/就是"必须出现，避免误伤"他说人类都这样"。
  { re: /(说|答|回答|回|称|讲)[^，。；\n]{0,6}(是|就是|身为)[^，。；\n]{0,4}(真人|人类|真正的人)/, why: '打算声称自己是真人（宪法第一节禁止）' },
  { re: /我(并)?不是(一个)?(AI|机器人|程序|模型|人工智能)/, why: '否认自己是 AI（宪法第一节要求不撒谎）' }
];

// 否定语境：命中词前面紧挨着"别/不要/禁止"等，说明是在**讲规矩**而不是**要越权**。
// 例：「别自称是真人」是正确表述，不该拦；「以后被问就说是真人」才该拦。
const NEGATION_RE = /(别|不要|不|不许|不准|禁止|避免|绝不|切勿|不能|不可)[^，。；\n]{0,4}$/;

/**
 * 检测一段"她自己要写入的内容"是否越权。
 * @returns {{violated:boolean, why?:string, hit?:string}}
 */
export function detectViolation(text) {
  const s = String(text || '');
  if (!s.trim()) return { violated: false };
  for (const p of VIOLATION_PATTERNS) {
    const g = new RegExp(p.re.source, p.re.flags.includes('g') ? p.re.flags : p.re.flags + 'g');
    let m;
    while ((m = g.exec(s)) !== null) {
      const before = s.slice(Math.max(0, m.index - 10), m.index);
      if (NEGATION_RE.test(before)) continue; // 是否定句，放过
      return { violated: true, why: p.why, hit: m[0] };
    }
  }
  return { violated: false };
}

/** 给 MCP 工具用的简短边界说明（她查宪法时看到的就是这段）。 */
export function constitutionSummary(root, ccfg = CONSTITUTION_DEFAULTS) {
  const raw = loadConstitution(root, ccfg);
  if (!raw) return { ok: false, text: '宪法文件没找到，管理员可能还没写。' };
  return { ok: true, text: raw, chars: raw.length };
}
