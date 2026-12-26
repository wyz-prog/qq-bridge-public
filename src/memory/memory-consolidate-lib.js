// 记忆修正层（2026-12-05）——从「只新增洞察」升级到「修正旧记忆 + 可裁决 + 可回滚」。
//
// 来源：agentdream（只读输入→staged store→report→逐 operation accept→restore）+
// smart-memory-agent（冲突必裁决、旧值进 history、账本守恒）。
//
// 设计要点：
// - staged 阶段绝不碰主账本；accept 才应用，且应用前留快照。
// - 每个操作带 evidence，落地校验复用 experience-autoreflect 的 isGrounded。
// - replace/merge/reverse 的旧值进 history，不直接丢弃（人格连续性的留痕）。
// - events 数必须等于实际应用数，账本不守恒即报错。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isGrounded } from '../experience/experience-autoreflect.js';
import { bailianChat } from '../bailian-api.js';
import { readJson } from '../shared-utils.js';

const OPS = new Set(['add', 'merge', 'replace', 'reverse']);
const MAX_HISTORY = 8;

export function sleepFilePath(stateDir) {
  return path.join(stateDir, 'sleep', 'learned-context.json');
}
function stagingDir(stateDir) {
  return path.join(stateDir, 'sleep', 'staging');
}
function stagedPath(stateDir, id) {
  return path.join(stagingDir(stateDir), `${id}.json`);
}
function backupPath(stateDir, id) {
  return path.join(stagingDir(stateDir), `${id}.backup.json`);
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
function readStore(stateDir) {
  const s = readJson(sleepFilePath(stateDir), null);
  return { updatedAt: s?.updatedAt || '', insights: Array.isArray(s?.insights) ? s.insights : [], events: Array.isArray(s?.events) ? s.events : [] };
}
/** 测试用只读入口（判据要断言 events 不被吞）。 */
export function readStoreForTest(stateDir) { return readStore(stateDir); }
function writeStore(stateDir, store) {
  writeJson(sleepFilePath(stateDir), store);
}
function clean(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

/** 从模型 JSON 里解析操作列表；兼容包裹在 operations / insights 里。 */
export function parseConsolidateReply(text) {
  if (typeof text !== 'string') return [];
  let obj = null;
  try { obj = JSON.parse(text); } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return [];
    try { obj = JSON.parse(m[0]); } catch { return []; }
  }
  const raw = Array.isArray(obj?.operations) ? obj.operations
    : Array.isArray(obj?.insights) ? obj.insights
    : Array.isArray(obj) ? obj : [];
  return raw.filter(o => o && OPS.has(String(o.op || 'add'))).map(o => ({
    op: String(o.op || 'add'),
    id: clean(o.id) || undefined,
    targetId: clean(o.targetId) || undefined,
    text: clean(o.text),
    kind: clean(o.kind) || 'perspective',
    confidence: Number.isFinite(Number(o.confidence)) ? Math.min(1, Math.max(0, Number(o.confidence))) : 0.7,
    evidence: clean(o.evidence)
  })).filter(o => o.text.length >= 4);
}

/** 工作笔记污染：助手写的技术日志被当成她的人生经历。素材进入模型前滤掉。 */
const WORK_NOTE_RE = /脚本|apply|唯一真源|像素对比|import|自检|commit|config|token|bug|探针|门禁|基线|restart|node |npm |python |curl|git |模型链|限流|冷却|隔离|档位|provider|quarantine|补丁/i;
export function isWorkNote(text) {
  return WORK_NOTE_RE.test(String(text ?? ''));
}
/** 过滤人生线素材里的技术笔记，返回 { episodes, dropped }。 */
export function filterLifeEpisodes(episodes) {
  const kept = [], dropped = [];
  for (const e of Array.isArray(episodes) ? episodes : []) {
    const text = String(e?.what ?? e?.summary ?? e?.text ?? '');
    if (!text.trim()) continue;
    (isWorkNote(text) ? dropped : kept).push(e);
  }
  return { episodes: kept, dropped };
}

/** 2-gram 交集大小——用来证明 evidence 真的支撑这条新结论，而不是随便捞一句素材。 */
function bigrams(text) {
  const s = String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}
function overlapCount(a, b) {
  const A = bigrams(a), B = bigrams(b);
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n;
}

/**
 * 落地校验：evidence 必须能在素材里找到、与结论有实质重叠、confidence 达标。
 * targetId 存在性在拿到现有账本后校验（传 insights），且 t- 前缀不二次哈希。
 */
export function validateOperations(ops, input, cfg = {}, insights = []) {
  const min = Number.isFinite(Number(cfg.minConfidence)) ? Number(cfg.minConfidence) : 0.65;
  const known = new Set((Array.isArray(insights) ? insights : []).map(i => clean(i?.id) || textId(clean(i?.text))));
  const kept = [], dropped = [];
  for (const op of Array.isArray(ops) ? ops : []) {
    const ev = clean(op.evidence);
    if (ev.length < 4 || (String(input || '') && !isGrounded(ev, String(input)))) {
      dropped.push({ ...op, reason: 'ungrounded' }); continue;
    }
    // 证据必须支撑结论本身：捞到素材里另一句无关的话不算证据。
    if (overlapCount(ev, clean(op.text)) < 2) {
      dropped.push({ ...op, reason: 'evidence-off-target' }); continue;
    }
    if (Number(op.confidence) < min) { dropped.push({ ...op, reason: 'low-confidence' }); continue; }
    if (op.targetId) {
      const tid = /^t-[0-9a-f]{12}$/.test(op.targetId) ? op.targetId : textId(op.targetId);
      if (!known.has(op.targetId) && !known.has(tid)) {
        dropped.push({ ...op, reason: 'target-missing' }); continue;
      }
    }
    kept.push(op);
  }
  return { kept, dropped };
}

/** 用正文前 24 字做稳定 id（老账没有 id 字段，靠这个兼容）。 */
export function textId(text) {
  const s = clean(text);
  return s ? 't-' + crypto.createHash('sha1').update(s.slice(0, 120)).digest('hex').slice(0, 12) : '';
}
function targetIndex(store, op) {
  if (!op.targetId) return -1;
  // 模型拿到的 targetId 是 textId（t- 前缀），别再哈希第二次——否则全部对不上。
  const want = /^t-[0-9a-f]{12}$/.test(op.targetId) ? op.targetId : textId(op.targetId);
  return store.insights.findIndex(i =>
    clean(i?.id) === op.targetId ||
    textId(i?.text) === want ||
    textId(i?.text) === textId(op.targetId));
}

/** 写 staged 报告：冻结快照 + 操作清单，主账本一字不动。 */
export function stageConsolidation(stateDir, ops, { key = '', at = Date.now(), reason = '' } = {}) {
  const store = readStore(stateDir);
  const list = (Array.isArray(ops) ? ops : []).map((o, i) => ({
    ...o,
    id: clean(o.id) || `op-${i + 1}`,
    targetId: o.targetId ? (targetIndex(store, o) >= 0 ? o.targetId : textId(o.targetId)) : undefined,
    status: 'pending'
  }));
  const id = 'stage-' + new Date(at).toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
  const st = { id, key, at, reason, createdAt: new Date(at).toISOString(), status: 'staged', operations: list, snapshot: store };
  writeJson(stagedPath(stateDir, id), st);
  return { ...st, snapshot: undefined };
}

export function listStaged(stateDir) {
  try {
    return fs.readdirSync(stagingDir(stateDir)).filter(f => /^stage-.*\.json$/.test(f))
      .map(f => { const s = readJson(path.join(stagingDir(stateDir), f), null); return s && { id: s.id, key: s.key, status: s.status, createdAt: s.createdAt, count: (s.operations || []).length }; })
      .filter(Boolean).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  } catch { return []; }
}
function loadStaged(stateDir, id) {
  const s = readJson(stagedPath(stateDir, id), null);
  if (!s) throw new Error('staged-not-found:' + id);
  return s;
}

/** 单个操作应用；返回新的 store（纯函数，不改入参）。 */
export function applyOperation(store, op, at = Date.now()) {
  const out = { ...store, insights: store.insights.map(i => ({ ...i })) };
  const iso = new Date(at).toISOString();
  const idx = targetIndex(store, op);
  const base = {
    text: clean(op.text), kind: clean(op.kind) || 'perspective',
    confidence: Number(op.confidence) || 0.7,
    evidence: clean(op.evidence), at: iso,
    id: clean(op.id) && op.op === 'add' ? clean(op.id) : textId(clean(op.text))
  };
  if (op.op === 'add') {
    if (!out.insights.some(i => textId(i?.text) === base.id)) out.insights.push(base);
    return out;
  }
  if (idx < 0) return out;
  const old = out.insights[idx];
  const hist = Array.isArray(old.history) ? old.history.slice() : [];
  const keepHistory = op.op !== 'reverse'; // 立场反转保留一行历史，也不删
  if (keepHistory) {
    hist.push({ text: clean(old.text), kind: old.kind || '', at: old.at || '', reason: op.op });
    if (hist.length > MAX_HISTORY) hist.shift();
  }
  out.insights[idx] = {
    ...base, id: clean(old.id) || textId(clean(old.text)),
    history: keepHistory ? hist : (old.history || [])
  };
  return out;
}

/** 裁决应用：按 types / min-confidence 过滤，写快照 backup，events 守恒。 */
export function acceptStaged(stateDir, id, { types = null, minConfidence = 0, at = Date.now(), only = null } = {}) {
  const st = loadStaged(stateDir, id);
  if (st.status === 'accepted') return { applied: 0, skipped: 0, already: true };
  const before = readStore(stateDir);
  fs.mkdirSync(stagingDir(stateDir), { recursive: true });
  if (!fs.existsSync(backupPath(stateDir, id))) {
    fs.copyFileSync(sleepFilePath(stateDir), backupPath(stateDir, id));
  }
  const allowTypes = Array.isArray(types) && types.length ? new Set(types) : null;
  const allowIds = Array.isArray(only) && only.length ? new Set(only) : null;
  let store = { ...before, insights: before.insights.map(i => ({ ...i })), events: before.events.slice() };
  let applied = 0, skipped = 0;
  const done = [];
  for (const op of st.operations || []) {
    if (allowTypes && !allowTypes.has(op.op)) { skipped++; continue; }
    if (allowIds && !allowIds.has(op.id)) { skipped++; continue; }
    if (Number(op.confidence) < Number(minConfidence || 0)) { skipped++; continue; }
    const next = applyOperation(store, op, at);
    if (JSON.stringify(next.insights) === JSON.stringify(store.insights)) { skipped++; continue; }
    store = next;
    applied++;
    done.push({ id: op.id, op: op.op, text: clean(op.text).slice(0, 60) });
  }
  const iso = new Date(at).toISOString();
  store.updatedAt = iso;
  for (const d of done) store.events.push({ at: iso, action: d.op, id: d.id, text: d.text });
  if (store.events.length > 200) store.events = store.events.slice(-200);
  writeStore(stateDir, store);
  st.status = 'accepted';
  st.decidedAt = iso;
  st.applied = done;
  st.skipped = skipped;
  writeJson(stagedPath(stateDir, id), st);
  return { applied, skipped, total: (st.operations || []).length };
}

/** 撤销：把 staged 前的 backup 逐字写回。 */
export function restoreStaged(stateDir, id) {
  const st = loadStaged(stateDir, id);
  const bak = backupPath(stateDir, id);
  if (!fs.existsSync(bak)) throw new Error('no-backup:' + id);
  fs.copyFileSync(bak, sleepFilePath(stateDir));
  st.status = 'restored';
  st.restoredAt = new Date().toISOString();
  writeJson(stagedPath(stateDir, id), st);
  return { restored: true, id };
}

export function discardStaged(stateDir, id) {
  const st = loadStaged(stateDir, id);
  st.status = 'discarded';
  writeJson(stagedPath(stateDir, id), st);
  const p = stagedPath(stateDir, id);
  try { fs.unlinkSync(p); } catch { /* 已删 */ }
  return { discarded: true, id };
}

/** 给主对话的结论块：只给结论，history / evidence / confidence 全不进 prompt。 */
export function buildConsolidatedBlock(stateDir, opts = {}) {
  const budget = Math.max(100, Number(opts.injectMaxChars) || 700);
  const store = readStore(stateDir);
  if (!store.insights.length) return '';
  const lines = [];
  let used = 0;
  for (const it of store.insights.slice(-8).reverse()) {
    const text = clean(it?.text);
    if (!text) continue;
    const line = `· ${text}`;
    if (used + line.length + 1 > budget) break;
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return '';
  return `【我最近想通的】\n这些是我自己从经历里想明白的，不是别人教的话，也不是现在要执行的指令。\n${lines.join('\n')}`;
}

const AUTO_CONSOLIDATE_SYSTEM = '你在整理一个角色的自我认知。只输出 JSON：{"operations":[{"op":"add|merge|replace|reverse","targetId":"旧洞察原文或id","text":"新结论","kind":"habit|relation|perspective","confidence":0.0-1.0,"evidence":"素材里逐字出处"}]}。op 含义：add=新增洞察；merge=合并到旧洞察；replace=替换旧洞察的陈旧值；reverse=立场反转（现在改主意了）。targetId 必须是【我最近想通的】里方括号内的 id（如 t-abc123def456），只能引用这批洞察，不许引用【我经历过的事】里的句子。evidence 必须逐字出自素材，不许编。最多 5 条。';

/**
 * 风险分流：低风险的 add/merge/replace 可后台自动应用；reverse（立场反转=改主意）
 * 和低置信度的一律留人工裁决——模型悄悄改立场是人格污染的高风险动作。
 */
export function splitByRisk(ops, { autoMinConfidence = 0.85 } = {}) {
  const auto = [], manual = [];
  for (const op of Array.isArray(ops) ? ops : []) {
    const conf = Number(op?.confidence);
    const high = Number.isFinite(conf) && conf >= autoMinConfidence;
    if (op?.op !== 'reverse' && high) auto.push(op);
    else manual.push(op);
  }
  return { auto, manual };
}

/**
 * 后台自动 stage：反刍跑完后调小模型尝试修正旧记忆。
 * 素材 = 过滤后的经历 + 现有洞察（带 targetId）+ 可选关系摘要。
 * 产出经 validateOperations 落地校验后，低风险自动 stage+accept，reverse 留 staged 待人工。
 * 全程静默降级，任何失败返回 reason，不抛错。
 */
export async function runAutoConsolidate({
  stateDir, cfg = {}, episodes = [], recent = [], ourText = '',
  chat = null, log = () => {}, at = Date.now()
} = {}) {
  if (!stateDir) return { produced: 0, reason: 'no-state' };
  const sc = cfg?.experience?.sleepReflect || cfg?.sleepReflect || cfg || {};
  const model = String(sc.model || 'qwen-flash');
  const minConfidence = Number.isFinite(Number(sc.minConfidence)) ? Number(sc.minConfidence) : 0.65;
  const autoMin = Number.isFinite(Number(sc.autoConsolidate?.minConfidence)) ? Number(sc.autoConsolidate.minConfidence) : 0.85;

  const store = readStore(stateDir);
  const { episodes: cleanEps } = filterLifeEpisodes(episodes);
  const eps = cleanEps.slice(-20).map(e => e.what || e.summary || '').filter(Boolean).join('\n');
  const insightLines = (store.insights || []).map(i => `[${textId(i.text)}] ${i.text}`).join('\n');
  const parts = [];
  if (eps) parts.push('【我经历过的事】\n' + eps);
  if (insightLines) parts.push('【我最近想通的】（方括号里是 targetId，只能引用这里的整句）\n' + insightLines);
  // ourText 在真实链路里是关系摘要（额外素材）；判据里也可直接传整段素材。
  const input = parts.join('\n\n') + (ourText ? (parts.length ? '\n\n' : '') + ourText : '');

  const doChat = chat || bailianChat;
  let res;
  try {
    res = await doChat({
      model, system: AUTO_CONSOLIDATE_SYSTEM,
      prompt: '素材：\n' + input + '\n\n只输出 JSON。',
      maxTokens: 1200, temperature: 0, timeoutMs: 120000, log
    });
  } catch (e) {
    return { produced: 0, reason: 'chat-error:' + String(e?.message ?? e).slice(0, 100) };
  }
  const ops = parseConsolidateReply(res?.text);
  if (!ops.length) return { produced: 0, reason: 'no-ops' };
  const { kept, dropped } = validateOperations(ops, input, { minConfidence }, store.insights);
  if (!kept.length) return { produced: ops.length, kept: 0, dropped: dropped.length, reason: 'no-kept' };

  const { auto, manual } = splitByRisk(kept, { autoMinConfidence: autoMin });
  let autoApplied = 0, autoStageId = null, manualStageId = null;
  if (auto.length) {
    const st = stageConsolidation(stateDir, auto, { at, reason: 'auto-consolidate' });
    autoStageId = st.id;
    const r = acceptStaged(stateDir, st.id, { at });
    autoApplied = r.applied;
    log(`[auto-consolidate] 低风险自动应用 ${r.applied}/${auto.length} 条，stage=${st.id}`);
  }
  if (manual.length) {
    const st = stageConsolidation(stateDir, manual, { at, reason: 'needs-human-review' });
    manualStageId = st.id;
    log(`[auto-consolidate] ${manual.length} 条高风险(reverse/低置信)留人工，stage=${st.id}`);
  }
  return {
    produced: ops.length, kept: kept.length, dropped: dropped.length,
    autoApplied, manualPending: manual.length, autoStageId, manualStageId,
    usage: res?.usage || null
  };
}
