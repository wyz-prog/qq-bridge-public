// 黑话会话摘要器：把一条 DSH 会话投影里「值得留下的东西」抽出来。
//
// 为什么不用 LLM（2026-10-30 决策）：
// 1. 这些会话的产出**本来就是结构化 JSON** —— 提取轮回 `[{content, source_id}]`，
//    考究轮回 `[{content, meaning, usage, example}]`。解析它就等于把知识蒸馏出来，
//    调用模型只是把同样的信息换个说法，还引入花钱、联网失败、结果不稳定的风险。
// 2. 模型链（`dsh.modelChain`）目前只服务于「会话模型降级」，没有通用 LLM 调用入口；
//    为了摘要新建一条付费链路不划算。
//
// 因此这里走**纯本地解析**：零成本、零网络、可重复执行、结果确定。
//
// 关键容错：会话可能在写到一半时被杀（本机守护经常被外部终止），response 里的
// JSON 块可能是半截的。`extractJsonPayloads` 先整体 parse，失败再降级到逐字段正则，
// 保证「有一半信息也留下一半」，而不是整条会话被当成垃圾。

const RESEARCH_MARK = /深度联网考究|黑话研究员/;
const EXTRACT_MARK = /黑话学习器|提取/;

/** 从一段文本里抽出 ```json ... ```（或裸 JSON）代码块并解析。 */
export function extractJsonPayloads(text) {
  const out = [];
  const src = String(text ?? '');
  if (!src.trim()) return out;
  const blocks = [];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/g;
  let m;
  while ((m = fenced.exec(src)) !== null) blocks.push(m[1]);
  if (blocks.length === 0) blocks.push(src);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      out.push(parsed);
      continue;
    } catch {}
    // 半截 JSON：补尾括号再试一次（数组被截断最常见）
    const repaired = repairTruncated(trimmed);
    if (repaired !== trimmed) {
      try {
        out.push(JSON.parse(repaired));
        continue;
      } catch {}
    }
    // 最后兜底：逐字段抠。至少把词条名捞出来。
    const salvaged = salvageFields(trimmed);
    if (salvaged.length) out.push(salvaged);
  }
  return out;
}

/** 把被截断的 JSON 数组/对象补全（只允许补尾，不臆造内容）。 */
function repairTruncated(text) {
  let t = text.trimEnd();
  // 去掉尾部孤立的逗号/冒号/半个 key
  t = t.replace(/[,:]\s*$/, '').replace(/,\s*"[^"]*"\s*:\s*$/, '');
  const open = [...t].reduce((n, c) => (c === '[' || c === '{' ? n + 1 : c === ']' || c === '}' ? n - 1 : n), 0);
  if (open <= 0) return text;
  let s = t;
  // 逐个补：先看当前最内层是对象还是数组
  const stack = [];
  let inStr = false, esc = false;
  for (const ch of t) {
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === '[') stack.push('[');
    else if (ch === '{') stack.push('{');
    else if (ch === ']' || ch === '}') stack.pop();
  }
  let out = s;
  if (inStr) out += '"';
  for (let i = stack.length - 1; i >= 0; i -= 1) out += stack[i] === '{' ? '}' : ']';
  return out;
}

/** 兜底：正则抠出 {content, meaning, usage, example} 三件套。 */
function salvageFields(text) {
  const rows = [];
  const re = /"content"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const content = unescapeJsonString(m[1]);
    if (!content) continue;
    // 尝试在该片段附近找同源的 meaning
    const tail = text.slice(m.index, Math.min(text.length, m.index + 600));
    const meaning = (tail.match(/"meaning"\s*:\s*"((?:[^"\\]|\\.)*)"/) || [])[1];
    rows.push({ content, ...(meaning ? { meaning: unescapeJsonString(meaning) } : {}) });
  }
  return rows;
}

function unescapeJsonString(s) {
  try { return JSON.parse(`"${s}"`); } catch { return s; }
}

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/**
 * 汇总一条会话。
 * @param {{record: object, sessionId?: string, fileSize?: number}} input
 */
export function summarizeSessionRecord({ record, sessionId, fileSize } = {}) {
  const rows = record?.rows ?? {};
  const identity = record?.identity ?? {};
  const title = clean(rows?.title?.val);
  const turns = Array.isArray(rows?.turnOutline?.val?.turns) ? rows.turnOutline.val.turns : [];

  const candidates = new Set();
  const researched = [];
  const seen = new Set();
  let extractTurns = 0;
  let researchTurns = 0;

  for (const turn of turns) {
    const prompt = String(turn?.prompt ?? '');
    const response = String(turn?.response ?? '');
    const isResearch = RESEARCH_MARK.test(prompt);
    const isExtract = !isResearch && EXTRACT_MARK.test(prompt);
    if (isResearch) researchTurns += 1;
    else if (isExtract) extractTurns += 1;

    for (const payload of extractJsonPayloads(response)) {
      const items = Array.isArray(payload) ? payload : (payload && typeof payload === 'object' ? [payload] : []);
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const content = clean(item.content ?? item.term ?? item.word);
        if (!content) continue;
        if (isResearch) {
          const key = content;
          if (seen.has(key)) continue;
          seen.add(key);
          researched.push({
            content,
            ...(item.meaning ? { meaning: clean(item.meaning) } : {}),
            ...(item.usage ? { usage: clean(item.usage) } : {}),
          });
        } else {
          candidates.add(content);
        }
      }
    }
  }
  // 已考究过的不再重复计入候选
  for (const r of researched) candidates.delete(r.content);

  const usage = rows?.tokenUsage?.val?.totals ?? {};
  const cost = rows?.costUsage?.val ?? {};

  const kind = /dsh-mnemon/i.test(title)
    ? 'mnemon-review'
    : (/黑话|slang|slang-agent/i.test(title) || extractTurns + researchTurns > 0 ? 'slang' : 'other');

  const summary = buildSummary({ kind, title, turns: turns.length, extractTurns, researchTurns, candidates, researched });

  return {
    v: 1,
    sessionId: sessionId ?? null,
    kind,
    title,
    cwd: clean(identity.cwd),
    createdAt: Number(identity.createdAt ?? 0) || null,
    lastActivityAt: Number(rows?.timeContext?.val?.lastMessageTime ?? 0) || null,
    turns: { total: turns.length, extract: extractTurns, research: researchTurns },
    candidates: [...candidates],
    researched,
    usage: {
      uncachedInputTokens: Number(usage.uncachedInputTokens ?? 0) || 0,
      outputTokens: Number(usage.outputTokens ?? 0) || 0,
      cacheReadTokens: Number(usage.cacheReadTokens ?? 0) || 0,
    },
    cost: cost?.totals ? { ...cost.totals } : undefined,
    fileSize: fileSize ?? null,
    digestedAt: new Date().toISOString(),
    summary,
  };
}

function buildSummary({ kind, title, turns, extractTurns, researchTurns, candidates, researched }) {
  const head = `[${kind}] ${title || '(无标题)'}`;
  const stat = `共 ${turns} 轮（提取 ${extractTurns} / 考究 ${researchTurns}）`;
  const candLine = candidates.length ? `候选词条 ${candidates.length} 个：${candidates.slice(0, 30).join('、')}${candidates.length > 30 ? '…' : ''}` : '候选词条 0 个';
  const resLine = researched.length
    ? `已考究 ${researched.length} 条：${researched.slice(0, 12).map((r) => `${r.content}${r.meaning ? `（${r.meaning.slice(0, 40)}）` : ''}`).join('；')}${researched.length > 12 ? '…' : ''}`
    : '已考究 0 条';
  return `${head}｜${stat}｜${candLine}｜${resLine}`;
}

/** 读一个会话投影文件并摘要。读失败返回 null（调用方决定怎么处理）。 */
export function summarizeSessionFile(file, { sessionId } = {}) {
  let json;
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  let size = null;
  try { size = fs.statSync(file).size; } catch {}
  const id = sessionId ?? cleanFileNameToId(file);
  return summarizeSessionRecord({ record: json?.record ?? json, sessionId: id, fileSize: size });
}

function cleanFileNameToId(file) {
  const base = String(file).replace(/\\/g, '/').split('/').pop() ?? '';
  return base.replace(/\.json$/, '');
}
