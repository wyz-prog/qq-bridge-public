#!/usr/bin/env node
/**
 * diary-attribution-check.js — 日记引用归属的确定性闸门（零 token，2026-12-06）
 *
 * 解决什么（2026-12-05 真实 bug）：
 *   日记写「他倒是没嫌，只是说『别光发害羞，我不猜』，这话把我噎了一下」——
 *   但那句是 self（小吉自己）说的，不是老大说的。归属写反，连情绪反应都算错人头。
 *
 * 为什么是确定性代码而不是再写一条提示词（社区共识 + 本机同族案例 20261202）：
 *   - HIM / DPCA / CASK：说话人归属是 source monitoring，必须在写时/核验时
 *     绑定到 producer，不能让模型从自己的上下文里回忆。
 *   - nebelwolfi：把归属追踪从模型挪到应用层——speaker 是一等字段，
 *     模型对历史的回忆要拿权威记录核验，而不是采信。
 *   - reline / ollasync：每条转述都要可回溯到原文 + 时间，不能只是一段流畅散文。
 *   - 本机 20261202-quote-self-and-face-repeat：新增通道只给昵称 → 认错人；
 *     semantic-frame-pollution：提示管不了幻觉，靠出站闸 + 实测。
 *   所以这里不判断"模型会不会写对"，而是写完直接拿权威日档比对，写错了就报。
 *
 * 设计原则（避免假警报，AGENTS.md F.3）：
 *   只报「归属词明确 + 日档有确凿反证」的硬伤。
 *   拿不准的（归属词含糊、日档没原句、多处归属冲突）一律不报，记入 uncertain。
 *
 * 导出：
 *   checkDiaryAttribution(diaryText, day, opts) -> { ok, issues, uncertain, checked }
 *   buildAttributionTable(diaryText, day, opts) -> 给审计 prompt 的可读归属核对表
 *   formatAttributionReport(result) -> 一段可直接塞进 prompt 的中文文本
 *
 * opts: { chatDayDir } —— 测试可指向临时目录；默认走 chat-day-archive 的 ROOT。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteTextSync } from './atomic-write-sync.js';

const DEFAULT_DIR = path.join('D:/qq-bridge', 'state', 'chat-days');

function readDay(day, dir) {
  const file = path.join(dir || DEFAULT_DIR, `${String(day || '').trim()}.jsonl`);
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.text) out.push(rec);
    } catch { /* 坏行跳过 */ }
  }
  return out.sort((a, b) => Number(a.t) - Number(b.t));
}

/** 归一化文本：去所有空白/标点/引号，只留汉字数字字母——用于模糊比对。 */
function norm(s) {
  return String(s || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/**
 * 抓「...」/『...』引用句及前置归属主体。
 * 中文主语可以离动词很远（「他倒是没嫌，只是说『…』」），所以不能只认紧贴的
 * 「他说/我回」。策略：句子边界内、从右往左找最近的归属主体（他/她/我/老大/对方），
 * 排除介词宾语（「给我」「跟他说」里的我/他是宾语），再确认后面确实有说话动词。
 * 拿不准就不填 claimed —— 由调用方记入 uncertain，绝不硬报（AGENTS.md F.3）。
 */
function extractQuotes(text) {
  const out = [];
  const re = /([「『])([^」』]{2,80})([」』])/g;
  const PREP = /[给对跟和把被让叫替向朝]/;
  const SAY = /(?:倒是|却|就|才|也|又|还是|只是|反倒)?[,，\s]*(?:说|回|答|道|讲|问|嘟囔|念叨)/;
  let m;
  while ((m = re.exec(text)) !== null) {
    const quote = m[2].trim();
    if (!quote) continue;
    const rawBefore = text.slice(Math.max(0, m.index - 60), m.index);
    // 抹掉更早的引号内容，避免把引用内部的代词（如「你别让我猜」的我）当成归属主体
    const before = rawBefore.replace(/[「『][^」』]*[」』]/g, '');
    let boundary = -1;
    for (const ch of ['。', '！', '？', '\n', '；']) {
      const p = before.lastIndexOf(ch);
      if (p > boundary) boundary = p;
    }
    const seg = before.slice(boundary + 1);
    const cands = [...seg.matchAll(/(他|她|我|老大|对方)/g)]
      .map((x) => ({ who: x[1], pos: x.index })).reverse();
    let claimed = null;
    let subject = null;
    for (const c of cands) {
      const prev = c.pos > 0 ? seg[c.pos - 1] : '';
      const next = seg[c.pos + c.who.length] || '';
      if (PREP.test(prev) || PREP.test(next)) continue; // 介词宾语，不是主语
      if (!SAY.test(seg.slice(c.pos + c.who.length))) continue; // 后面没有说话动词
      subject = c.who;
      claimed = /^(他|她|老大|对方)$/.test(c.who) ? '对方' : '我方';
      break;
    }
    out.push({ quote, claimed, at: m.index, before: seg.slice(-30), subject });
  }
  return out;
}

/**
 * 抓不带引号的转述（边界优化 2026-12-06）：
 *   「中午他起来了，说等出锅先尝尝吧，不够再放」里的转述内容没有「」，
 *   但同样有归属主体和说话动词，写反了上一版闸门看不见。
 * 策略：句子边界内找主语（他/她/我/老大/对方）+ 紧邻说话动词，动词后到句末是转述内容；
 * 抹掉引号内容避免与 extractQuotes 重复；介词宾语排除；内容切成锚点片段便于回日档查。
 * 拿不准的仍不硬报——由调用方记 uncertain（AGENTS.md F.3）。
 */
function extractParaphrases(text) {
  const out = [];
  // 引号内容已由 extractQuotes 处理，这里挖空，避免重复 + 引用内代词当主语
  const clean = text.replace(/[「『][^」』]*[」』]/g, (m) => ' '.repeat(m.length));
  const segs = clean.split(/(?<=[。！？\n；])/);
  const SAY = /(?:倒是|却|就|才|也|又|还是|只是|反倒)?[,，\s]*(?:说|回|答|道|讲|问|嘟囔|念叨|提|答应|告诉我|跟我讲)/;
  const PREP = /[给对跟和把被让叫替向朝]/;
  for (const seg of segs) {
    const cands = [...seg.matchAll(/(他|她|我|老大|对方)/g)]
      .map((x) => ({ who: x[1], pos: x.index })).reverse();
    let taken = false;
    for (const c of cands) {
      const prev = c.pos > 0 ? seg[c.pos - 1] : '';
      const next = seg[c.pos + c.who.length] || '';
      if (PREP.test(prev) || PREP.test(next)) continue;
      const tail = seg.slice(c.pos + c.who.length);
      const sm = SAY.exec(tail);
      // 动词必须紧跟主语（中间最多 8 个修饰字），太远就不是这句的转述
      if (!sm || sm.index > 8) continue;
      let content = tail.slice(sm.index + sm[0].length)
        .replace(/^[：:，,\s]+/, '').split(/[。！？；]/)[0].trim();
      if (content.length < 3) continue;
      const anchors = content.split(/[、，,\s]+/)
        .map((s) => norm(s)).filter((s) => s.length >= 3);
      if (!anchors.length) continue;
      out.push({
        quote: content.slice(0, 80),
        anchors,
        claimed: /^(他|她|老大|对方)$/.test(c.who) ? '对方' : '我方',
        at: c.pos,
        before: seg.slice(Math.max(0, c.pos - 20), c.pos + c.who.length + sm[0].length),
        subject: c.who,
        kind: 'paraphrase',
      });
      taken = true;
      break; // 一句只认一个主语，避免嵌套误判
    }
    if (taken) continue;
  }
  return out;
}

/** 用转述的锚点片段回日档查真实归属；最长锚点优先（最可靠），返回同 findActual 结构。 */
function findActualByAnchors(anchors, rows) {
  const sorted = [...anchors].sort((a, b) => b.length - a.length);
  for (const a of sorted) {
    const hits = rows.filter((r) => norm(r.text).includes(a));
    if (!hits.length) continue;
    const self = hits.find((r) => r.who === 'self');
    const pick = self || hits[0];
    const d = new Date(Number(pick.t));
    const hhmm = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(d);
    const speakers = new Set(hits.map((r) => r.who));
    // 置信度校准（社区 Reality Monitoring 模式B / Whose Facts Win）：
    // 转述靠片段匹配，多处命中（尤其说话人不一致）= 真歧义；self 优先只是启发式，
    // 不是确凿反证，不能据此硬报。按 AGENTS.md F.3「拿不准记 uncertain」。
    return {
      who: pick.who === 'self' ? '我方' : '对方',
      speaker: String(pick.who || ''),
      evidence: `chat-days ${hhmm} [${pick.who}] ${String(pick.text).slice(0, 60)}`,
      ambiguous: speakers.size > 1 || hits.length > 1,
      candidateCount: hits.length,
      candidateSpeakers: [...speakers],
    };
  }
  return null;
}

/** 在日档里找这句的真实归属；返回 { who, evidence } 或 null。 */
function findActual(quote, rows) {
  const nq = norm(quote);
  if (!nq) return null;
  // 精确优先
  const exact = rows.filter((r) => norm(r.text) === nq);
  let hits = exact;
  // 退一步：日档文本包含引用 或 引用包含日档文本（应对截断/加标点）
  if (!hits.length) {
    hits = rows.filter((r) => {
      const nr = norm(r.text);
      return nr.length >= 6 && (nr.includes(nq) || nq.includes(nr));
    });
  }
  if (!hits.length) return null;
  // 明证优先：self 的记录比对方记录更该被采信（归属是"是不是我自己说的"，
  // 只要日档里有一条 self 原话，就足以推翻"对方说的"）。
  const self = hits.find((r) => r.who === 'self');
  const pick = self || hits[0];
  const d = new Date(Number(pick.t));
  const hhmm = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
  const speakers = new Set(hits.map((r) => r.who));
  // 置信度校准（社区 Reality Monitoring 模式B / Abstention arXiv 2405.02228）：
  // 多处命中且说话人混杂 = 归属不可判，必须弃答（uncertain），不能靠「self 优先」
  // 启发式硬报——那正是「看似有证据就停止 abstain、实则选错」的 evidence-induced confidence。
  // 精确单条命中（原 bug 场景）不算歧义，仍硬报；同一人多说几次也不算歧义。
  const ambiguous = speakers.size > 1 || (!exact.length && hits.length > 1);
  return {
    who: pick.who === 'self' ? '我方' : '对方',
    speaker: String(pick.who || ''),
    evidence: `chat-days ${hhmm} [${pick.who}] ${String(pick.text).slice(0, 60)}`,
    ambiguous,
    candidateCount: hits.length,
    candidateSpeakers: [...speakers],
  };
}

/**
 * 主检：扫日记引用，逐句回权威日档核对归属。
 * 返回 { ok, issues:[硬伤], uncertain:[拿不准的], checked:[核对过的正确引用] }
 */
export function checkDiaryAttribution(diaryText, day, opts = {}) {
  const text = String(diaryText || '');
  const rows = readDay(day, opts.chatDayDir);
  const quotes = extractQuotes(text);
  const paraphrases = extractParaphrases(text);
  const items = [...quotes, ...paraphrases]; // 带引号引用 + 无引号转述，统一核对
  const issues = [];
  const uncertain = [];
  const checked = [];
  for (const q of items) {
    const kind = q.kind || 'quote';
    if (!q.claimed) { uncertain.push({ quote: q.quote, why: '归属词不明确', kind }); continue; }
    const actual = kind === 'paraphrase'
      ? findActualByAnchors(q.anchors, rows)
      : findActual(q.quote, rows);
    if (!actual) {
      uncertain.push({ quote: q.quote, why: kind === 'paraphrase' ? '转述内容在日档里找不到原句' : '日档里找不到原句', kind });
      continue;
    }
    // 置信度校准：日档多处命中且说话人混杂 = 归属不可判 → 弃答进 uncertain，不硬报。
    // （社区 Reality Monitoring 模式B：置信度与正确性脱钩；Abstention 论文：
    //  看似有证据就停止 abstain、实则 surface-similarity 选错 → 这里显式保留弃答动作。）
    if (actual.ambiguous) {
      uncertain.push({
        quote: q.quote, claimed: q.claimed, actual: actual.who,
        speaker: actual.speaker, evidence: actual.evidence, kind,
        why: '日档多处命中且说话人混杂，归属不可判（弃答，不硬报）',
        verdict: 'AMBIGUOUS',
      });
      continue;
    }
    // 第三人称引用（他/她/别人说的第三方），不比对我方/对方
    if (q.claimed.startsWith('第三人')) { checked.push({ ...q, ...actual, verdict: 'skip-third-party' }); continue; }
    if (q.claimed === actual.who) { checked.push({ ...q, ...actual, verdict: 'ok' }); continue; }
    // 冲突：明确归属 + 确凿反证 → 硬伤
    issues.push({
      quote: q.quote,
      claimed: q.claimed,
      actual: actual.who,
      speaker: actual.speaker,
      evidence: actual.evidence,
      before: q.before,
      kind,
      verdict: 'MISATTRIBUTION',
      why: kind === 'paraphrase'
        ? `日记写成「${q.claimed}说${q.quote}」，但日档显示那是${actual.who}说的`
        : `日记写「${q.claimed}说」，但日档显示这句是${actual.who}说的`,
    });
  }
  return {
    ok: issues.length === 0,
    issues, uncertain, checked,
    quoteCount: items.length,
    paraphraseCount: paraphrases.length,
  };
}

/** 给审计 prompt 用的可读归属核对表。 */
export function formatAttributionReport(result) {
  if (!result || !result.quoteCount) return '（这一页没有引号引用，也没有可核对的转述，无需归属核对）';
  const lines = [];
  if (result.issues.length) {
    lines.push(`⚠️ 机器核验抓到 ${result.issues.length} 处归属硬伤：`);
    for (const i of result.issues) {
      const type = i.kind === 'paraphrase' ? '转述' : '引用';
      lines.push(`- 日记把这${type}写成「${i.claimed}说：${i.quote}」，但日档证明是${i.actual}说的（证据：${i.evidence}）。必须追加更正行。`);
    }
  } else {
    const pn = result.paraphraseCount || 0;
    lines.push(`✅ 机器核验：这一页 ${result.checked.length} 处（含 ${pn} 处无引号转述），归属都对得上日档。`);
  }
  for (const u of result.uncertain) {
    lines.push(`- 存疑（不判错，供你参考）：「${u.quote}」——${u.why}。`);
  }
  return lines.join('\n');
}

/** 兼容别名：审计 prompt 直接调这个拿一段文本。 */
export function buildAttributionTable(diaryText, day, opts = {}) {
  return formatAttributionReport(checkDiaryAttribution(diaryText, day, opts));
}

/**
 * 写时 provenance 绑定（2026-12-06 边界优化）——替代「写完再追加更正行」的事后闸。
 *
 * 社区依据：CASK 说记忆接口在把推理转成记录时丢掉了归属信号，要在**写入时**保存
 * 稳定的结构化关联；SpeakerMem-R1 用 verbatim 原文轨 + derived 结构化轨（每条带
 * owner/source/timestamp/provenance link）；CTXone 把每次记忆写入当 commit，记
 * who/when/intent/why；MemoryLake 用 Git 式版本保留每条事实的来源。共同点：
 * 归属是写时的一等字段，不是事后从上下文回忆出来的。
 *
 * 本机依据：2026-12-06「拆掉事后语义栏杆」——防模型语义行为的事后闸要拆，
 * 改为生成端 root fix，让错误不发生，而不是错误出现后拦住/更正。
 *
 * 双轨落盘：正文 verbatim 留在 diary/YYYY-MM-DD.md（appendSceneDiary 负责），
 * 本函数写 sidecar state/diary-provenance/YYYY-MM-DD.jsonl，每条引用/转述一行，
 * 带 claimed / actual / speaker / evidence / kind / 写入时间——写那一刻就绑定，
 * 不靠之后审计会话回忆。失败不影响正文写入（诚实降级，不假装成功）。
 */
export function recordDiaryProvenance(diaryText, day, opts = {}) {
  const text = String(diaryText || '');
  const date = String(day || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: '日期格式应为 YYYY-MM-DD' };
  let result;
  try { result = checkDiaryAttribution(text, date, opts); }
  catch (error) { return { ok: false, error: `归属核验失败：${error?.message ?? error}` }; }
  const items = [...(result.checked || []), ...(result.issues || [])];
  const at = new Date().toISOString();
  const sourceRef = `chat-days/${date}.jsonl`;
  const dir = opts.provenanceDir || path.join('D:/qq-bridge', 'state', 'diary-provenance');
  const file = path.join(dir, `${date}.jsonl`);
  // 幂等：同一事实多版本共存会污染注入面（社区：杜绝同事实多版本）。
  // 写前先读已有 sidecar 的 key，只追加没记过的条目。
  const keyOf = (it) => [date, it.quote, it.claimed, it.actual, it.kind || 'quote'].join('|');
  let seen = new Set();
  try {
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { seen.add(keyOf(JSON.parse(line))); } catch { /* 坏行跳过 */ }
      }
    }
  } catch { /* 读不到当空盘，后面写盘错误会如实报 */ }
  const fresh = items.filter((it) => !seen.has(keyOf(it)));
  const deduped = items.length - fresh.length;
  const lines = fresh.map((it) => JSON.stringify({
    t: at,
    verifiedAt: at,
    sourceRef,
    date,
    quote: it.quote,
    claimed: it.claimed || null,
    actual: it.actual || null,
    speaker: it.speaker || null,
    evidence: it.evidence || null,
    kind: it.kind || 'quote',
    verdict: it.verdict || 'MISATTRIBUTION',
  }));
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (lines.length) fs.appendFileSync(file, `${lines.join('\n')}\n`, 'utf8');
    return { ok: true, file, count: lines.length, deduped };
  } catch (error) {
    // 写盘失败不静默降级：落 outbox 待补写队列，返回失败 + 队列路径。
    // （社区「转账式验证」：每条记忆更新都要能解释和补回；memo-as-source：不能假装成功。）
    let outbox = null;
    try {
      const obDir = opts.outboxDir || path.join(dir, '.outbox');
      fs.mkdirSync(obDir, { recursive: true });
      outbox = path.join(obDir, `outbox-pending-${date}.jsonl`);
      // outbox 存**完整** provenance 记录（不是只有引用），relay 补写时不用重跑核验，
      // 也避免「补写时日档变了导致归属漂移」。带 attempts/nextAttemptAt 供有界重试。
      const pending = fresh.map((it) => JSON.stringify({
        t: at, verifiedAt: at, sourceRef, date,
        quote: it.quote,
        claimed: it.claimed || null,
        actual: it.actual || null,
        speaker: it.speaker || null,
        evidence: it.evidence || null,
        kind: it.kind || 'quote',
        verdict: it.verdict || 'MISATTRIBUTION',
        attempts: 0,
        nextAttemptAt: null,
        reason: `provenance 写盘失败：${error?.message ?? error}`,
      }));
      if (pending.length) fs.appendFileSync(outbox, `${pending.join('\n')}\n`, 'utf8');
    } catch (obErr) { outbox = `outbox 写入也失败：${obErr?.message ?? obErr}`; }
    return { ok: false, error: `provenance 写盘失败：${error?.message ?? error}`, outbox };
  }
}

function hhmmss(t) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date(Number(t)));
}

/** 给模型的拒写文案：带日档**原文行**（时间到秒 + 真实说话人），让它一次写对，减少反复重写的 token。 */
export function formatWriteRejection(result, day, opts = {}) {
  const issues = (result && result.issues) || [];
  if (!issues.length) return '';
  const rows = day ? readDay(day, opts.chatDayDir) : [];
  const lines = issues.map((i) => {
    const nq = norm(i.quote);
    const hit = rows.find((r) => norm(r.text) === nq)
      || rows.find((r) => {
        const nr = norm(r.text);
        return nr.length >= 6 && (nr.includes(nq) || nq.includes(nr));
      });
    const raw = hit
      ? `日档原文（${hhmmss(hit.t)} · ${hit.who === 'self' ? '我方/self' : '对方'}）：${String(hit.text).slice(0, 120)}`
      : `日档证据：${i.evidence || '无'}`;
    return `- 「${i.quote}」：日记写成${i.claimed}说的，但日档证明是${i.actual}说的。${raw}`;
  });
  return `归属写反了，没写进去；请按下面日档原文改对后重写整段（别再猜）：\n${lines.join('\n')}`;
}

/**
 * 审计更正行豁免判据：只有**整段都是更正行**（可带标题、空行）才算合法更正文本。
 * 正文里夹一行「- 更正：」不能让整段绕过写时核验——否则模型塞一行就过闸。
 */
export function isPureCorrectionText(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  return lines.every((l) => /^-\s*更正：/.test(l) || /^#{1,6}\s/.test(l));
}

/**
 * outbox relay（2026-12-06 第四次边界优化）——把写盘失败时暂存的 provenance 补进主 sidecar。
 *
 * 社区 transactional outbox 共识（forgeplex/appkit、KINGsBlog、derar.dev、nexifer）：
 *   - 发布标志轮询（published 标记），不用「最高 id 游标」——游标会漏掉晚提交早分配 id 的事件。
 *   - claim / lease 两段式：短事务里选中到期未发布项并写租约，投递时不占连接；崩溃后租约过期可回收。
 *   - attempts + 指数退避（封顶 5 分钟）+ 超上限进 DLQ（failed_at），不无限重试、不静默丢。
 *   - 至少一次投递 + 消费幂等（复用本文件已有的 (date,quote,claimed,actual,kind) 键去重）。
 *   - 单条失败不阻塞后续项；死信单独留档供重放。
 *
 * 这里没有数据库，用 JSONL 文件模拟：outbox-pending-<date>.jsonl 是待发布表，
 * 主 sidecar 是目标表，成功项从 pending 移除（=发布标志），失败项更新 attempts/nextAttemptAt。
 */
const OUTBOX_MAX_ATTEMPTS = 5;
const OUTBOX_MAX_BACKOFF_MS = 5 * 60 * 1000; // 社区：退避封顶 5 分钟
const OUTBOX_LEASE_MS = 60 * 1000;

export function drainProvenanceOutbox(opts = {}) {
  const stats = { scanned: 0, published: 0, deferred: 0, deadLettered: 0, failed: 0 };
  const dir = opts.provenanceDir || path.join('D:/qq-bridge', 'state', 'diary-provenance');
  const obDir = opts.outboxDir || path.join(dir, '.outbox');
  let names = [];
  try { names = fs.readdirSync(obDir); } catch { return stats; }
  const now = Date.now();
  for (const name of names.sort()) {
    if (!/^outbox-pending-.*\.jsonl$/.test(name)) continue; // 发布标志轮询：只认 pending 文件
    const file = path.join(obDir, name);
    let rows = [];
    try {
      rows = fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    } catch { continue; }
    const keep = [];
    for (const line of rows) {
      let rec;
      try { rec = JSON.parse(line); } catch { stats.failed += 1; continue; }
      stats.scanned += 1;
      // 租约未到期：别的 relay 正在处理，本轮跳过（崩溃后租约过期会被别的 relay 接走）
      if (rec.claimedUntil && Date.parse(rec.claimedUntil) > now) {
        keep.push(line); stats.deferred += 1; continue;
      }
      // 退避未到：保留等下一轮
      if (rec.nextAttemptAt && Date.parse(rec.nextAttemptAt) > now) {
        keep.push(line); stats.deferred += 1; continue;
      }
      // 超上限：进 DLQ，移出投递热路径（社区 failed_at / 死信）
      if (Number(rec.attempts || 0) >= OUTBOX_MAX_ATTEMPTS) {
        try {
          const dlq = path.join(obDir, `outbox-failed-${rec.date || 'unknown'}.jsonl`);
          fs.appendFileSync(dlq, `${JSON.stringify({ ...rec, failedAt: new Date(now).toISOString() })}\n`, 'utf8');
          stats.deadLettered += 1;
        } catch { stats.failed += 1; }
        continue;
      }
      // 投递（成功则从 pending 移除 = 发布标志；失败保留并更新租约/退避）
      try {
        const item = {
          t: rec.t || new Date(now).toISOString(),
          verifiedAt: rec.verifiedAt || rec.t || new Date(now).toISOString(),
          sourceRef: rec.sourceRef || `chat-days/${rec.date}.jsonl`,
          date: rec.date, quote: rec.quote,
          claimed: rec.claimed ?? null, actual: rec.actual ?? null,
          speaker: rec.speaker ?? null, evidence: rec.evidence ?? null,
          kind: rec.kind || 'quote', verdict: rec.verdict || 'MISATTRIBUTION',
        };
        fs.mkdirSync(dir, { recursive: true });
        const mainFile = path.join(dir, `${rec.date}.jsonl`);
        // 消费幂等：同键不重复写（社区 inbox / 唯一约束）
        let seen = new Set();
        try {
          if (fs.existsSync(mainFile)) {
            for (const l of fs.readFileSync(mainFile, 'utf8').split('\n')) {
              if (!l.trim()) continue;
              try {
                const d = JSON.parse(l);
                seen.add([d.date, d.quote, d.claimed, d.actual, d.kind || 'quote'].join('|'));
              } catch { /* 坏行跳过 */ }
            }
          }
        } catch { /* 读不到当空盘 */ }
        const key = [item.date, item.quote, item.claimed, item.actual, item.kind].join('|');
        if (!seen.has(key)) fs.appendFileSync(mainFile, `${JSON.stringify(item)}\n`, 'utf8');
        stats.published += 1; // = 发布标志：成功后不留在 pending
      } catch (error) {
        const attempts = Number(rec.attempts || 0) + 1;
        const backoff = Math.min(2 ** attempts * 1000, OUTBOX_MAX_BACKOFF_MS);
        const retryAt = new Date(Date.now() + backoff).toISOString();
        keep.push(JSON.stringify({
          ...rec, attempts,
          nextAttemptAt: retryAt,
          claimedUntil: new Date(Date.now() + OUTBOX_LEASE_MS).toISOString(),
          lastError: `relay 补写失败：${error?.message ?? error}`,
        }));
        stats.failed += 1;
      }
    }
    // 原子写回 pending（随机 tmp + mode 0o600 + rename 重试），避免写一半 crash 导致重复/丢失
    try {
      atomicWriteTextSync(file, keep.length ? `${keep.join('\n')}\n` : '');
    } catch (error) { stats.failed += 1; }
  }
  return stats;
}
