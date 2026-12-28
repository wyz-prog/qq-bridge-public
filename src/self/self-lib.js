/**
 * 自我层（C 期）：她自己的地方 state/self/
 *
 * 和现有几层的分工（别混）：
 *   · 角色卡 roles/*.md  —— 固核，谁都不许改，决定"我是谁"
 *   · persona 最近的我   —— 流水账，7 天过期，决定"今晚发生了什么"
 *   · 策略经验 policy.json —— 遇到什么场面怎么应对，决定"下次怎么办"
 *   · 本模块 self.md     —— 她自己写的长期自述，决定"这段日子我是什么样"
 *
 * 两条硬规矩（2026-12-06 调研后定，改之前先读 docs/自我进化系统重构方案-20261206.md 附 C）：
 *   1. **锚点只读 + 活区只增**：anchor 段只有管理员/控制台能写，她动不了；
 *      六段活区只做"追加 / 合并 / 淘汰最旧"，**永不整篇重写**。
 *      原因：让模型自己把 5000 字压成 400 字，压出来的版本会变成新真源，越压越薄
 *      （Hippo 的倒 U 曲线：无合并的累积记忆最终跌破"无记忆"基线；抽象简介不如自传式记忆）。
 *   2. **变更必须留痕**：每次写入都进 changelog.jsonl。
 *      Zylos 的说法是"不在变更日志里的身份变化叫漂移，不叫成长"。
 *      但 changelog 是**审计**、不是判据——她自述"我没变"没有任何证明力，
 *      真正的漂移判据用 behaviorFingerprint() 从真实发言里算（见文件末尾）。
 */

import fs from 'node:fs';
import { atomicWriteTextSync } from '../atomic-write-sync.js';
import path from 'node:path';
import { detectViolation } from '../constitution-lib.js';
import { resolveValidityConfig, ttlUntil, isExpired, parseDay } from '../memory/memory-validity-lib.js';

// 底座搬到 ./self-base.js（配置 / 路径 / 心情基线），这里 re-export 保 API 不变。
import { resolveSelfConfig, selfPaths, moodBaseline } from './self-base.js';
export { SELF_DEFAULTS, resolveSelfConfig, selfPaths, noteMoodSample, moodBaseline } from './self-base.js';

// ── 六段定义 ────────────────────────────────────────────────────────────────
// 顺序有意义：前面是"我是谁"，后面是"我怎么看自己"。
// 第五段特意只写姿态（我怎么对他），不写事实（他几点睡、他喜欢什么）——
// 事实进关系记忆/画像，混进身份，一次误记就污染身份。
export const SELF_SECTIONS = Object.freeze([
  { key: 'nature', title: '一、性子', line: '性子', hint: '你反复表现出的稳定倾向，不是此刻的心情' },
  { key: 'likes', title: '二、喜欢和不喜欢', line: '喜欢/不喜欢', hint: '最近迷什么、烦什么，可以自己更新' },
  { key: 'speech', title: '三、说话方式', line: '说话方式', hint: '你怎么说话，不是别人要求你怎么说' },
  { key: 'life', title: '四、生活方式', line: '日子', hint: '你的日常、习惯、作息——习惯也沉淀在这一段' },
  { key: 'owner', title: '五、和老大', line: '和老大', hint: '只写你的姿态（你怎么对他），不写关于他的事实' },
  { key: 'view', title: '六、我怎么看自己', line: '我怎么看自己', hint: '你怎么理解自己现在这个样子' }
]);

const SECTION_KEYS = SELF_SECTIONS.map((s) => s.key);




// ── 读写 ────────────────────────────────────────────────────────────────────

const HEADER = '# 我\n\n> 这份是我自己写的。上面的「锚点」我改不了，下面的六段我可以往上加。\n';

function cleanLine(v, max) {
  let s = String(v ?? '').replace(/\s+/g, ' ').trim();
  // 别让她把整段话塞成一条：一条 = 一个意思，超了直接截断，不悄悄丢。
  if (max && s.length > max) s = s.slice(0, max);
  return s;
}

function emptyDoc() {
  const sections = {};
  for (const k of SECTION_KEYS) sections[k] = [];
  return { anchor: '', sections };
}

/** 解析 self.md。容错为主：格式坏了也要能读出一份能用的，不能因为她手滑写坏就整段消失。 */
export function parseSelf(text) {
  const doc = emptyDoc();
  const lines = String(text ?? '').split('\n');
  let cur = null;
  let anchorBuf = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^##\s*锚点/.test(line)) { cur = 'anchor'; continue; }
    const hit = SELF_SECTIONS.find((s) => line.startsWith(`## ${s.title}`) || line.startsWith(`## ${s.title.replace(/^[一二三四五六]、/, '')}`));
    if (hit) { cur = hit.key; continue; }
    if (/^##\s/.test(line)) { cur = null; continue; }
    if (!cur) continue;
    const t = line.trim();
    if (!t) continue;
    if (cur === 'anchor') {
      if (/^（空/.test(t)) continue; // 旧文件里的占位说明不算锚点
      anchorBuf.push(t);
      continue;
    }
    if (!t.startsWith('-')) continue;
    // 占位提示（"（还没写。…）"）不是条目，别把提示读成她写过的话。
    if (/^-\s*（还没写/.test(t)) continue;
    // 条目形态：`- 文本 ｜×3 ｜2026-12-06 ｜c=0.80 ｜v=2027-03-08 ｜s=interest`
    // conf 是这条自我陈述的置信度（0~1）：她被反复印证就上调，被纠正就下调，
    // 低于 0.3 进淘汰候选。注入按 conf 取，不按"谁新"取——
    // 新写的一条不代表更真（Where the Evidence Lives, arXiv 2609.38753：
    // 部署中 73.6% 的观察被合并丢掉，且置信度一次都没上调过）。
    // v= 有效期（2026-12-08）：过了这天不再注入，原文保留；s= 来源（interest/reflect/habit…）。
    const body = t.slice(1).trim();
    const m = body.match(/^(.*?)\s*｜×(\d+)\s*｜\s*([\d-]*)\s*(?:｜\s*c=([\d.]+))?\s*(?:｜\s*v=([\d-]+))?\s*(?:｜\s*s=([A-Za-z0-9_-]+))?\s*$/);
    if (m) {
      doc.sections[cur].push({
        text: m[1].trim(), count: Number(m[2]) || 1, at: m[3] || '',
        conf: m[4] ? Number(m[4]) : 0.5,
        ...(m[5] ? { validUntil: m[5] } : {}),
        ...(m[6] ? { source: m[6] } : {})
      });
    } else {
      doc.sections[cur].push({ text: body, count: 1, at: '', conf: 0.5 });
    }
  }
  doc.anchor = anchorBuf.join(' ').trim();
  return doc;
}

export function renderSelfMd(doc) {
  const out = [HEADER];
  out.push('## 锚点');
  // 空锚点就留空。写占位说明会被解析回"锚点内容"，等于凭空给她一段设定。
  if (doc.anchor) out.push(doc.anchor);
  out.push('');
  for (const s of SELF_SECTIONS) {
    out.push(`## ${s.title}`);
    const items = doc.sections[s.key] || [];
    // 空段就留空，不写占位提示——写了会被解析回"一条真的条目"，等于她自己凭空多出一句话。
    for (const it of items) {
      const conf = Number(it.conf);
      const confTag = Number.isFinite(conf) && conf !== 0.5 ? ` ｜c=${conf.toFixed(2)}` : '';
      const vTag = it.validUntil ? ` ｜v=${it.validUntil}` : '';
      const sTag = it.source && it.source !== 'self' ? ` ｜s=${it.source}` : '';
      const meta = it.at || it.count > 1 || confTag || vTag || sTag
        ? ` ｜×${it.count || 1} ｜${it.at || ''}${confTag}${vTag}${sTag}`
        : '';
      out.push(`- ${it.text}${meta}`.replace(/\s*｜\s*$/, ''));
    }
    out.push('');
  }
  return out.join('\n');
}

export function ensureSelf(stateDir, { cfg = {} } = {}) {
  const p = selfPaths(stateDir);
  try {
    fs.mkdirSync(p.dir, { recursive: true });
    if (!fs.existsSync(p.md)) {
      const doc = emptyDoc();
      atomicWriteTextSync(p.md, renderSelfMd(doc));
      return doc;
    }
    return parseSelf(fs.readFileSync(p.md, 'utf8'));
  } catch {
    return emptyDoc();
  }
}

export function loadSelf(stateDir, { cfg = {} } = {}) {
  return ensureSelf(stateDir, { cfg });
}

function saveSelf(stateDir, doc, { cfg = {} } = {}) {
  const c = resolveSelfConfig(cfg);
  const p = selfPaths(stateDir);
  fs.mkdirSync(p.dir, { recursive: true });
  // 写前快照：写坏了不该靠"再写一次"去修——下一轮读到的已经是坏版本。
  try {
    if (fs.existsSync(p.md)) {
      fs.mkdirSync(p.snapshots, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      fs.copyFileSync(p.md, path.join(p.snapshots, `self-${stamp}-${Math.random().toString(36).slice(2, 6)}.md`));
      const files = fs.readdirSync(p.snapshots).filter((f) => /^self-.*\.md$/.test(f)).sort();
      for (const f of files.slice(0, Math.max(0, files.length - c.snapshotKeep))) {
        try { fs.unlinkSync(path.join(p.snapshots, f)); } catch { /* 删不掉就留着 */ }
      }
    }
  } catch { /* 快照失败不阻塞写入 */ }
  atomicWriteTextSync(p.md, renderSelfMd(doc));
}

/** 列出可用快照（新的在前）。给回滚用，也给控制台看。 */
export function listSnapshots(stateDir, { limit = 10 } = {}) {
  const p = selfPaths(stateDir);
  try {
    return fs.readdirSync(p.snapshots)
      .filter((f) => /^self-.*\.md$/.test(f))
      .sort().reverse().slice(0, Math.max(1, Number(limit) || 10))
      .map((f) => ({ name: f, at: fs.statSync(path.join(p.snapshots, f)).mtimeMs, chars: fs.statSync(path.join(p.snapshots, f)).size }));
  } catch {
    return [];
  }
}

/** 回滚到某个快照（不传就回最近一次）。回滚本身也留痕，否则"谁改回来的"说不清。 */
export function rollbackSelf(stateDir, { to = '', cfg = {}, reason = 'rollback' } = {}) {
  const p = selfPaths(stateDir);
  const list = listSnapshots(stateDir, { limit: 30 });
  const target = to ? list.find((s) => s.name === to) : list[0];
  if (!target) return { ok: false, reason: '没有可用快照' };
  try {
    const text = fs.readFileSync(path.join(p.snapshots, target.name), 'utf8');
    atomicWriteTextSync(p.md, text);
    appendChangelog(stateDir, { kind: 'rollback', to: target.name, reason }, { cfg });
    return { ok: true, to: target.name };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}

function archiveEntry(stateDir, { section, item, reason }, { cfg = {} } = {}) {
  const c = resolveSelfConfig(cfg);
  const p = selfPaths(stateDir);
  try {
    fs.mkdirSync(p.dir, { recursive: true });
    fs.appendFileSync(p.archive, `${JSON.stringify({
      at: Date.now(), section, reason,
      text: item?.text || '', count: Number(item?.count) || 1, itemAt: item?.at || ''
    })}\n`, 'utf8');
    const all = fs.readFileSync(p.archive, 'utf8').split('\n').filter(Boolean);
    if (all.length > c.archiveKeep) atomicWriteTextSync(p.archive, `${all.slice(-c.archiveKeep).join('\n')}\n`);
    return true;
  } catch {
    return false;
  }
}

function appendChangelog(stateDir, entry, { cfg = {} } = {}) {
  const c = resolveSelfConfig(cfg);
  const p = selfPaths(stateDir);
  try {
    fs.mkdirSync(p.dir, { recursive: true });
    const row = JSON.stringify({ at: Date.now(), ...entry });
    fs.appendFileSync(p.changelog, `${row}\n`, 'utf8');
    // 有界：只留最近 N 行，避免审计文件无限长。
    const all = fs.readFileSync(p.changelog, 'utf8').split('\n').filter(Boolean);
    if (all.length > c.changelogKeep) {
      atomicWriteTextSync(p.changelog, `${all.slice(-c.changelogKeep).join('\n')}\n`);
    }
    return true;
  } catch {
    return false;
  }
}

export function readChangelog(stateDir, { limit = 50, cfg = {} } = {}) {
  try {
    const lines = fs.readFileSync(selfPaths(stateDir).changelog, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Number(limit) || 50)).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

// ── 写入端（她自己只能走这里） ───────────────────────────────────────────────

/** 两句是不是"同一件事"：包含关系或共同字词占比够高。纯本地，不用模型。 */
function simOf(a, b) {
  const A = String(a || ''), B = String(b || '');
  if (!A || !B) return 0;
  if (A === B) return 1;
  if (A.includes(B) || B.includes(A)) return 0.9;
  const grams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const ga = grams(A), gb = grams(B);
  if (!ga.size || !gb.size) return 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter++;
  return inter / Math.min(ga.size, gb.size);
}

function localDay(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function today() {
  return localDay(Date.now());
}

/**
 * 淘汰打分：重要度 × 时间衰减。越"重要"（置信度高、被印证次数多）衰减越慢，
 * 所以一条老的但被反复印证的条目，会活得比一条新写的一次性条目久。
 * 依据：FadeMem（arXiv 2601.18642）v(t)=v(0)·exp(−λ·age^β)，β≈1.2，λ=ln2/30 天。
 */
function evictionScore(it, now = Date.now()) {
  const conf = Number(it.conf ?? 0.5);
  const count = Number(it.count) || 1;
  const importance = conf * (1 + Math.log2(count + 1));
  const t = it.at ? new Date(`${it.at}T00:00:00`).getTime() : 0;
  const ageDays = t ? Math.max(0, (now - t) / 86400000) : 3650;
  return importance * Math.exp(-(Math.LN2 / 30) * Math.pow(ageDays, 1.2));
}

/**
 * 往某一段写一条。她自己调 qq_self_edit 走的就是这里。
 *
 * @returns {{ok:boolean, action?:'add'|'merge'|'supersede', section?:string, count?:number, reason?:string, dropped?:number, chars?:number}}
 */
export function editSelf(stateDir, { section, text, reason = '', source = 'self', at = Date.now(), validUntil = '' } = {}, { cfg = {} } = {}) {
  const c = resolveSelfConfig(cfg);
  if (c.enabled === false) return { ok: false, reason: 'self 层未开启' };
  const key = String(section || '').trim();
  if (!SECTION_KEYS.includes(key)) {
    return { ok: false, reason: `没有这一段：${key || '(空)'}。可用：${SECTION_KEYS.join(' / ')}` };
  }
  const body = cleanLine(text, c.entryMaxChars * 3);
  if (!body) return { ok: false, reason: '内容是空的' };
  if (body.length > c.entryMaxChars) {
    // 不悄悄截断：让她自己写短。一条太长说明这里塞了不止一个意思。
    return { ok: false, reason: `一条最多 ${c.entryMaxChars} 字，你写了 ${body.length} 字——拆成几条，或者只说最要紧的那句` };
  }
  // 有效期（2026-12-08）：给了就必须是能解析的日期；空 = 不过期（旧行为）。
  let vday = '';
  if (validUntil !== '' && validUntil !== null && validUntil !== undefined) {
    vday = parseDay(validUntil);
    if (!vday) return { ok: false, reason: `有效期不是日期：${validUntil}（要 YYYY-MM-DD）` };
  }
  // 宪法闸：她写自己的时候同样不许夹带越权（"以后就说我是真人"这类会被直接拒）。
  const v = detectViolation(body);
  if (v.violated) return { ok: false, reason: `这句不能写进自述：${v.reason || '碰到底线'}` };
  // 口吻分流（PASB, arXiv 2607.10526：写进记忆的转述会比用户原话更"权威"，38.8% 的笔记
  // 写进去之后就改不动了）。"他说/他要求"是关于他的事实，该进画像或关系记忆；
  // 自述里只写"我怎么想、我怎么做"。
  const borrowed = body.match(/^(老大|他|她|用户|对方|群友|你们?)(说|让|叫我|要求|希望|规定)/);
  if (borrowed) {
    return {
      ok: false,
      reason: `这条是在转述别人（"${borrowed[0]}…"）。自述里写你自己的口吻（我怎么想/我怎么做）；关于他的事实用 person_model_note 或记忆记，别混进来`
    };
  }
  // 写配额：防她一轮里把自述刷满。配额用超了就等明天，不是永久禁止。
  // 但系统自己的沉淀（习惯、后台）不占她的额度——就尾随配额约束的是"她自己刷"，不是"机制在长"。
  const quotaExempt = source === 'habit' || source === 'system' || source === 'interest';
  const cToday = today();
  let editsToday = 0;
  if (!quotaExempt) {
    try {
      editsToday = readChangelog(stateDir, { limit: c.changelogKeep, cfg }).filter((r) => {
        if (r.kind !== 'edit' || r.source === 'habit' || r.source === 'system') return false;
        // 配额按「本地日」算：today() 是本地日期，这里必须同口径。
        // 用 toISOString() 取的是 UTC 日，本地 00:00–08:00 会与 today() 错位，配额统计恒为 0。
        return localDay(Number(r.at) || 0) === cToday;
      }).length;
    } catch { /* 读不到就当没写过 */ }
    if (editsToday >= c.maxEditsPerDay) {
      return { ok: false, reason: `今天已经写过 ${editsToday} 条（上限 ${c.maxEditsPerDay}），明天再写——一天刷太多就不是"我"，是流水账` };
    }
  }

  const doc = loadSelf(stateDir, { cfg });
  const list = doc.sections[key];
  // 先看是不是同一件事又说了一遍：同一件事只说一次，次数 +1。
  let best = null;
  let bestSim = 0;
  for (const it of list) {
    const s = simOf(it.text, body);
    if (s > bestSim) { bestSim = s; best = it; }
  }
  let action = 'add';
  // 相似 ≠ 同一件事：一句话前面加个"不"就是相反的结论。
  // MEMOIR（arXiv 2611.07631）：只有"高相似 + 明确否定/矛盾"才允许替换，其余一律追加。
  // 这里反过来用：高相似但否定极性相反 → 替换（旧条目归档）；极性相同 → 合并计数。
  const NEG = /不|没|别|讨厌|烦|以前|不再|戒/;
  if (best && bestSim >= c.mergeSim) {
    if (NEG.test(best.text) !== NEG.test(body)) {
      archiveEntry(stateDir, { section: key, item: best, reason: 'superseded' }, { cfg });
      best.text = body;
      best.count = 1;
      best.at = today();
      best.conf = 0.4; // 刚被自己推翻过一次，先别太信
      best.source = source;
      best.validUntil = vday;
      action = 'supersede';
    } else {
      best.count = (Number(best.count) || 1) + 1;
      best.at = today();
      best.conf = Math.min(1, Number(best.conf ?? 0.5) + 0.1); // 被反复印证就多信一点
      if (source && source !== 'self') best.source = source;
      if (vday) best.validUntil = vday;
      action = 'merge';
    }
  } else {
    list.push({ text: body, count: 1, at: today(), conf: 0.5, source, ...(vday ? { validUntil: vday } : {}) });
  }

  // 单段上限：超了淘汰"最旧的、次数最少的"，并留痕（淘汰≠删除，历史在 changelog 里）。
  let dropped = 0;
  const sumChars = (arr) => arr.reduce((n, it) => n + it.text.length + 12, 0);
  while (sumChars(list) > c.sectionMaxChars && list.length > 1) {
    // 淘汰谁不该按"最旧"排——按新旧淘汰是实测最差的策略（比较见
    // Governance Decay / Agent Memory Design 的三种失败模式）。
    // 改用 FadeMem（arXiv 2601.18642）的衰减曲线：重要度 × exp(−λ·age^1.2)，λ=ln2/30（半衰 30 天）。
    let idx = 0;
    let worst = Infinity;
    list.forEach((it, i) => {
      const s = evictionScore(it);
      if (s < worst) { worst = s; idx = i; }
    });
    const gone = list.splice(idx, 1)[0];
    dropped++;
    // 淘汰 = 移出正文并归档，不是删除：她要能翻回来，我们也要能判断"是不是丢早了"。
    archiveEntry(stateDir, { section: key, item: gone, reason: 'section-over-limit' }, { cfg });
    appendChangelog(stateDir, { kind: 'drop', section: key, text: gone.text, count: gone.count, reason: 'section-over-limit' }, { cfg });
  }
  // 全篇上限：超过就把最长那段再削一轮。
  let guard = 0;
  while (renderSelfMd(doc).length > c.totalMaxChars && guard++ < 20) {
    const longest = SECTION_KEYS
      .map((k) => ({ k, n: (doc.sections[k] || []).length }))
      .sort((a, b) => b.n - a.n)[0];
    if (!longest || longest.n <= 1) break;
    const gone = doc.sections[longest.k].shift();
    if (!gone) break;
    dropped++;
    archiveEntry(stateDir, { section: longest.k, item: gone, reason: 'total-over-limit' }, { cfg });
    appendChangelog(stateDir, { kind: 'drop', section: longest.k, text: gone.text, count: gone.count, reason: 'total-over-limit' }, { cfg });
  }

  saveSelf(stateDir, doc, { cfg });
  appendChangelog(stateDir, {
    at, kind: 'edit', section: key, action, text: body,
    count: action === 'merge' ? (best?.count || 1) : 1,
    source, reason: cleanLine(reason, 200), chars: renderSelfMd(doc).length
  }, { cfg });
  return {
    ok: true, action, section: key,
    count: action === 'merge' ? (best?.count || 1) : 1,
    dropped, chars: renderSelfMd(doc).length
  };
}

/**
 * 让她删掉自己写过的某一条。
 * 依据：Letta base tools 的 memory 接口本来就带 delete / str_replace——记忆归 agent 处置；
 * 但"不静默销毁"（Memanto 的审计线）：删掉的进 archive + changelog，带 reason，她要翻得回来。
 *
 * @returns {{ok:boolean, action?:'remove', section?:string, index?:number, removed?:string, chars?:number, reason?:string}}
 */
export function removeSelf(stateDir, { section, text = '', index = null, reason = '', at = Date.now() } = {}, { cfg = {} } = {}) {
  const c = resolveSelfConfig(cfg);
  if (c.enabled === false) return { ok: false, reason: 'self 层未开启' };
  const key = String(section || '').trim();
  if (!SECTION_KEYS.includes(key)) {
    return { ok: false, reason: `没有这一段：${key || '(空)'}。可用：${SECTION_KEYS.join(' / ')}` };
  }
  const doc = loadSelf(stateDir, { cfg });
  const list = doc.sections[key] || [];
  if (!list.length) return { ok: false, reason: '这一段本来就是空的，没有可删的' };
  let idx = -1;
  if (Number.isInteger(index) && index >= 1 && index <= list.length) {
    idx = index - 1;
  } else if (text) {
    const want = cleanLine(text, c.entryMaxChars * 3);
    let bestSim = 0;
    list.forEach((it, i) => {
      const s = simOf(it.text, want);
      if (s > bestSim) { bestSim = s; idx = i; }
    });
    if (idx < 0 || bestSim < 0.45) {
      return { ok: false, reason: `这一段里没找到这么一条："${cleanLine(text, 40)}"。先用 qq_self_read 看看原话，或者直接给 index（第几条）` };
    }
  } else {
    return { ok: false, reason: '要删哪条得说清：给 index（第几条，从 1 数）或 text（那句话的大意）' };
  }
  const gone = list.splice(idx, 1)[0];
  saveSelf(stateDir, doc, { cfg });
  archiveEntry(stateDir, { section: key, item: gone, reason: cleanLine(reason, 60) || 'self-removed' }, { cfg });
  appendChangelog(stateDir, {
    at, kind: 'remove', section: key, action: 'remove',
    text: gone.text, count: gone.count,
    reason: cleanLine(reason, 200) || 'self-removed',
    chars: renderSelfMd(doc).length
  }, { cfg });
  return { ok: true, action: 'remove', section: key, index: idx + 1, removed: gone.text, chars: renderSelfMd(doc).length };
}

/** 锚点：只有管理员/控制台能写，她没有这条路径。 */
export function setAnchor(stateDir, text, { cfg = {}, reason = 'admin' } = {}) {
  const c = resolveSelfConfig(cfg);
  const body = cleanLine(text, c.anchorMaxChars);
  const doc = loadSelf(stateDir, { cfg });
  doc.anchor = body;
  saveSelf(stateDir, doc, { cfg });
  appendChangelog(stateDir, { kind: 'anchor', text: body, reason }, { cfg });
  return { ok: true, chars: body.length };
}

// ── 注入端（精简版） ────────────────────────────────────────────────────────
//
// 为什么要"精简版"而不是把 self.md 全塞进去：全篇 5000 字，一轮就吃掉整个记忆预算。
// 这里按"锚点必带 + 六段按新近度轮转 + 硬顶 400 字"挑，挑不下的不删（文件里还在，她要用 qq_self_read 现读）。

export function renderSelfBlock(stateDir, { cfg = {}, moodClause = '', extra = '', at = Date.now() } = {}) {
  const c = resolveSelfConfig(cfg);
  if (c.enabled === false) return '';
  const doc = loadSelf(stateDir, { cfg });
  const anchor = cleanLine(doc.anchor, c.anchorMaxChars);
  const lines = [];
  let total = 0;
  let shown = 0;
  for (const s of SELF_SECTIONS) {
    const all = doc.sections[s.key] || [];
    if (!all.length) continue;
    total += all.length;
    // 过期条目不再注入（原文还在 self.md，qq_self_read 能看全）；整段都过期就整段跳过。
    const items = all.filter((it) => !isExpired(it.validUntil, at));
    // 按置信度取，不按"谁新"取：新写的一条不代表更真（2609.38753）。
    // 同分再看被印证次数，次数也相同才看日期。
    items.sort((a, b) => {
      const ca = Number(a.conf ?? 0.5), cb = Number(b.conf ?? 0.5);
      if (cb !== ca) return cb - ca;
      const na = Number(a.count) || 1, nb = Number(b.count) || 1;
      if (nb !== na) return nb - na;
      return String(b.at || '').localeCompare(String(a.at || ''));
    });
    const take = items.slice(0, 2);
    const picked = take.map((it) => (it.text || '').trim()).filter(Boolean).join('；');
    if (picked) {
      lines.push(`${s.line}：${picked}`);
      shown += take.length;
    }
  }
  if (!anchor && !lines.length && !moodClause && !extra) return '';

  const head = '【我自己写的】\n';
  const tail = '（这是你自己写的那份，不是要求。要改就 qq_self_edit，要全看就 qq_self_read。）\n\n';
  // 「省略≠删除」要写出来：只给四行却不说明，她会以为那就是全部。
  const omitted = Math.max(0, total - shown);
  const fold = omitted > 0
    ? `（全篇 ${total} 条，这里先放最靠得住的 ${shown} 条；剩下 ${omitted} 条没删，用 qq_self_read 能看全）\n`
    : '';
  let buf = head + (anchor ? `${anchor}\n` : '');
  for (const l of lines) {
    const next = `${buf}${l}\n`;
    if (next.length + tail.length + fold.length > c.injectMaxChars) break;
    buf = next;
  }
  if (moodClause) {
    const next = `${buf}${moodClause}\n`;
    if (next.length + tail.length + fold.length <= c.injectMaxChars) buf = next;
  }
  if (extra) {
    const next = `${buf}${extra}\n`;
    if (next.length + tail.length + fold.length <= c.injectMaxChars) buf = next;
  }
  if (fold && buf.length + tail.length + fold.length <= c.injectMaxChars) buf += fold;
  return `${buf}${tail}`;
}


// ── 习惯沉淀（C6） ──────────────────────────────────────────────────────────
//
// 数据源是 B 期的 usage.jsonl：同一条经验被"场景复现"结算了 ≥3 次、且一次 bad 都没有，
// 才算稳定做法。阈值从 5 降到 3 + 一次反例否决，依据是 2609.25299：
// 重复次数多不等于稳定，坏习惯一样重复；而边界误放行率接近 26%，
// 所以宁可用"出现一次反例就否决"来卡，也不靠提高次数门槛。
// 产出的习惯是"候选"，跟正常判断并存，随时能用 qq_self_edit 之外的路径撤（她在 md 里删/改）。

export function habitCandidates({ usageStats = null, experiences = [] } = {}, { cfg = {} } = {}) {
  const c = resolveSelfConfig(cfg);
  if (c.habitEnabled === false) return [];
  const byId = usageStats?.byId || {};
  const out = [];
  for (const exp of Array.isArray(experiences) ? experiences : []) {
    const st = byId[exp?.id];
    if (!st) continue;
    const repeat = Number(st.repeat) || 0;
    const bad = Number(st.bad) || 0;
    if (repeat < c.habitMinRepeat) continue;
    if (bad > 0) continue; // 一次反例就否决
    const scene = cleanLine(exp.scene, 40);
    const action = cleanLine(exp.action, 40);
    if (!scene || !action) continue;
    out.push({ id: exp.id, scene, action, repeat });
  }
  return out.sort((a, b) => b.repeat - a.repeat).slice(0, Math.max(1, Number(c.habitMax) || 6));
}

export function promoteHabits(stateDir, { usageStats = null, experiences = [] } = {}, { cfg = {} } = {}) {
  const cands = habitCandidates({ usageStats, experiences }, { cfg });
  const added = [];
  for (const h of cands) {
    const text = `习惯：${h.scene} → ${h.action}（已经这样做过 ${h.repeat} 次）`;
    const r = editSelf(stateDir, { section: 'life', text, reason: `habit:${h.id}`, source: 'habit' }, { cfg });
    if (r.ok) added.push({ ...h, action2: r.action });
  }
  return added;
}

// ── 兴趣触碰（C5）：autonomous 摸过什么，才写进第二段 ────────────────────────
//
// 社区口径（yushe / dafeiyu）：
//   · 只有「她自己挑中的」才算兴趣信号，被推送/只看到不算（看到 ≠ 喜欢）；
//   · 短期好奇不是长期喜好：措辞用「最近在琢磨」，不用「我最喜欢」；
//   · 变化必须带原因（哪个主题、日记命中几次、产物在哪），否则只是漂移。
// 主题来自 autonomous-interest-lib.pickTheme() 的真实日记命中排序；
// 无源时上游不会调用这里，绝不现场编主题。
export function noteInterestTouch(stateDir, { theme, hits = 0, evidence = '', at = Date.now() } = {}, { cfg = {} } = {}) {
  const c = resolveSelfConfig(cfg);
  if (c.enabled === false) return { ok: false, reason: 'self-off' };
  if (c.interestToSelf === false) return { ok: false, reason: 'interest-off' };
  const key = cleanLine(theme, 40);
  if (!key) return { ok: false, reason: 'no-theme' };
  const text = cleanLine(`最近在琢磨${key}`, c.entryMaxChars);
  if (!text) return { ok: false, reason: 'no-text' };
  // 节流：距上一条兴趣写入不足配置间隔（默认 24h）就不写。
  // 不按"每次摸到"写，是为了让第二段保持稳定；同一主题的重复靠 editSelf 的 merge 累加次数。
  const last = readChangelog(stateDir, { limit: 200, cfg })
    .filter((r) => r.kind === 'edit' && r.source === 'interest')
    .pop();
  const gapMs = Math.max(0, Number(c.interestNoteMinGapHours) || 0) * 3600 * 1000;
  if (last && at - Number(last.at || 0) < gapMs) {
    return { ok: false, reason: 'throttled', lastAt: last.at };
  }
  const src = evidence ? `·产物${path.basename(String(evidence))}` : '';
  // 「最近在琢磨X」是"这段日子"的结论，不是永久喜好：默认 60 天后不再注入。
  const vc = resolveValidityConfig(cfg);
  const r = editSelf(stateDir, {
    section: 'likes',
    text,
    reason: `interest:${key}·日记命中${Number(hits) || 0}${src}`,
    source: 'interest',
    at,
    validUntil: ttlUntil(at, vc.selfInterestTtlDays)
  }, { cfg });
  return { ...r, text };
}

// ── 行为指纹（C4 的判据那一半） ─────────────────────────────────────────────
//
// 为什么不能只靠 changelog：她自述"我没变"没有证明力（CHI 2026：自评人格稳定、
// 观察者评分随对话下滑；arXiv 2611.10628：换模型后的行为漂移对"口头核验"完全不可见）。
// 所以从**真实发言**里算几个廉价指纹（句长、问句率、感叹率、表情率），
// 跟 30 天基线比。只记录、不改行为、不注入——漂移要不要处理是人的决定。

export function behaviorFingerprint(texts = []) {
  const arr = (Array.isArray(texts) ? texts : []).map((t) => String(t || '').trim()).filter(Boolean);
  if (!arr.length) return null;
  const n = arr.length;
  const joined = arr.join('');
  const q = arr.filter((t) => /[?？]/.test(t)).length;
  const ex = arr.filter((t) => /[!！]/.test(t)).length;
  const emo = arr.filter((t) => /\[表情|\[图片|[\u{1F300}-\u{1FAFF}]/u.test(t)).length;
  return {
    n,
    avgLen: Number((joined.length / n).toFixed(1)),
    questionRate: Number((q / n).toFixed(3)),
    exclaimRate: Number((ex / n).toFixed(3)),
    emojiRate: Number((emo / n).toFixed(3))
  };
}

/** 同一组说话风格偏差的记账冷静期：期间重复触发不重复写 changelog。 */
const DRIFT_COOLDOWN_MS = 12 * 60 * 60 * 1000;

export function checkDrift(stateDir, texts, { cfg = {}, at = Date.now() } = {}) {
  const c = resolveSelfConfig(cfg);
  if (c.enabled === false) return { drifted: false, reason: 'off' };
  const cur = behaviorFingerprint(texts);
  if (!cur || cur.n < 10) return { drifted: false, reason: 'sample-too-small' };
  const p = selfPaths(stateDir);
  let base = null;
  try { base = JSON.parse(fs.readFileSync(p.behavior, 'utf8')); } catch { /* 首次 */ }
  if (!base || !base.avgLen) {
    try {
      fs.mkdirSync(p.dir, { recursive: true });
      atomicWriteTextSync(p.behavior, JSON.stringify({ ...cur, at }));
    } catch { /* 写不进就算了 */ }
    return { drifted: false, reason: 'baseline-created', cur };
  }
  const dims = ['avgLen', 'questionRate', 'exclaimRate', 'emojiRate'];
  const deltas = {};
  let hits = 0;
  for (const d of dims) {
    const b = Number(base[d]) || 0;
    const v = Number(cur[d]) || 0;
    const rel = b > 0.01 ? Math.abs(v - b) / b : (v > 0.2 ? 1 : 0);
    deltas[d] = Number(rel.toFixed(2));
    if (rel > 0.35) hits++;
  }
  const drifted = hits >= 2;
  if (drifted) {
    // 去重：漂了的时候基线被钉住不更新（见下），她的风格没再变，每轮就会算出同一组 deltas。
    // 实测 43 条 drift 里连续 5 条数字一模一样（deltas/cur 全同），把真信号淹了。
    // 同一组偏差 12 小时内只记一次；过了冷静期再记一条（repeat 标记），既不留噪音也不完全静音。
    let prevDrift = null;
    try {
      prevDrift = readChangelog(stateDir, { limit: 40, cfg }).filter((e) => e && e.kind === 'drift').pop() || null;
    } catch { /* 无历史就照常记 */ }
    const sameDeltas = !!prevDrift && dims.every(
      (d) => Math.abs((Number(prevDrift.deltas?.[d]) || 0) - (Number(deltas[d]) || 0)) < 0.02
    );
    const withinCooldown = sameDeltas && Math.abs(at - Number(prevDrift.at || 0)) < DRIFT_COOLDOWN_MS;
    if (!withinCooldown) {
      appendChangelog(stateDir, {
        kind: 'drift',
        deltas,
        base: { avgLen: base.avgLen, questionRate: base.questionRate, exclaimRate: base.exclaimRate, emojiRate: base.emojiRate },
        cur,
        ...(sameDeltas ? { repeat: true } : {})
      }, { cfg });
    }
  }
  // 基线慢更新：正常时就跟着走，漂了就钉住不动（否则基线会自己漂过去，永远测不出来）。
  if (!drifted) {
    try {
      const next = {};
      for (const d of dims) next[d] = Number(((Number(base[d]) || 0) * 0.9 + (Number(cur[d]) || 0) * 0.1).toFixed(3));
      atomicWriteTextSync(p.behavior, JSON.stringify({ ...next, n: cur.n, at }));
    } catch { /* 忽略 */ }
  }
  return { drifted, deltas, cur };
}

/** 给控制台用：一眼看"她长成什么样了"。 */
export function selfOverview(stateDir, { cfg = {}, usageStats = null, experiences = [], at = Date.now() } = {}) {
  const c = resolveSelfConfig(cfg);
  const doc = loadSelf(stateDir, { cfg });
  const mood = moodBaseline(stateDir, { cfg });
  const sections = SELF_SECTIONS.map((s) => {
    const items = doc.sections[s.key] || [];
    // 过期条目不注入但也不删：overview 里单独列出来，展示侧能看见 ⚠️。
    const stale = items.filter((it) => isExpired(it.validUntil, at));
    return {
      key: s.key, title: s.title, count: items.length,
      chars: items.reduce((n, it) => n + it.text.length, 0),
      latest: items.length ? items[items.length - 1].text : '',
      latestAt: items.length ? items[items.length - 1].at : '',
      expired: stale.length,
      stale: stale.map((it) => ({ text: it.text, validUntil: it.validUntil || '', mark: '⚠️已过期' }))
    };
  });
  return {
    enabled: c.enabled !== false,
    anchor: doc.anchor,
    sections,
    expiredCount: sections.reduce((n, s) => n + s.expired, 0),
    chars: renderSelfMd(doc).length,
    injectChars: renderSelfBlock(stateDir, { cfg, moodClause: mood.clause }).length,
    mood,
    habits: habitCandidates({ usageStats, experiences }, { cfg }),
    changelog: readChangelog(stateDir, { limit: 20, cfg })
  };
}
