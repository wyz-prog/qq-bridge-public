// 网关用量计量与决策留痕（2026-12-12 从 bridge.js 的 startConsoleServer 里搬出来）
//
// 为什么搬：这段只有 50 行，但每一次请求都会经过它，而且错的方式都很安静——
//   · 预算闸把 0 当成"不限"写错，要么把用户挡在门外，要么一分钱也拦不住；
//   · 计数只加请求不记 token，账面永远"没超额"，等账单来了才知道；
//   · 决策日志不轮转会涨到几百 MB，最后 statSync 自己把请求拖慢。
// 这些都不抛错，只是数字慢慢不对。埋在那台 10 671 行的处理器里，测不到也看不出来。
//
// 依赖全部注入（fs / 三个文件路径 / now），所以测试用临时目录跑，不碰真实 state。

import fsDefault from 'node:fs';

/**
 * @param {object} opts
 * @param {string} opts.usageFile     gateway-usage.json 绝对路径
 * @param {string} opts.decisionsFile gateway-decisions.jsonl 绝对路径
 * @param {string} opts.stateDir      state 目录
 * @param {object} [opts.fs]          文件系统实现
 * @param {() => Date} [opts.now]     取当前时间（测试用）
 * @param {number} [opts.decisionsMaxBytes] 决策日志轮转阈值，默认 2MB
 * @param {number} [opts.decisionsKeep]     轮转后保留行数，默认 5000
 */
export function createGatewayUsage({
  usageFile,
  decisionsFile,
  stateDir,
  fs = fsDefault,
  now = () => new Date(),
  decisionsMaxBytes = 2 * 1024 * 1024,
  decisionsKeep = 5000,
}) {
  const today = () => {
    const day = now().toISOString().slice(0, 10);
    let doc = null;
    try { doc = JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch { doc = null; }
    return (!doc || doc.day !== day) ? { day, byKey: {} } : doc;
  };

  // 预算闸：请求数与 token 两个口径，任一超限即 429；0 = 不限。
  // token 是「请求前按 messages 估算」的累计值，不是供应商回传的精确 usage。
  const budgetAllows = (auth) => {
    if (!auth.dailyRequestLimit && !auth.dailyTokenLimit) return { ok: true };
    const doc = today();
    const row = doc.byKey?.[auth.keyName] || {};
    const used = Number(row.requests) || 0;
    const tokens = Number(row.tokens) || 0;
    if (auth.dailyRequestLimit && used >= auth.dailyRequestLimit) {
      return { ok: false, kind: 'requests', used, limit: auth.dailyRequestLimit };
    }
    if (auth.dailyTokenLimit && tokens >= auth.dailyTokenLimit) {
      return { ok: false, kind: 'tokens', used: tokens, limit: auth.dailyTokenLimit };
    }
    return { ok: true };
  };

  const bump = (auth, tokens) => {
    try {
      const doc = today();
      const row = doc.byKey[auth.keyName] || { requests: 0, tokens: 0 };
      row.requests += 1;
      row.tokens += Math.max(0, Number(tokens) || 0);
      doc.byKey[auth.keyName] = row;
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(usageFile, JSON.stringify(doc), 'utf8');
    } catch { /* 计量失败不影响转发 */ }
  };

  const decisions = (rec) => {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.appendFileSync(decisionsFile, JSON.stringify(rec) + '\n', 'utf8');
      if (fs.statSync(decisionsFile).size > decisionsMaxBytes) {
        const lines = fs.readFileSync(decisionsFile, 'utf8').split('\n').filter(Boolean);
        fs.writeFileSync(decisionsFile, lines.slice(-decisionsKeep).join('\n') + '\n', 'utf8');
      }
    } catch { /* 留痕失败不影响主流程 */ }
  };

  return { today, budgetAllows, bump, decisions };
}

/**
 * 复读的「成熟杠杆」：采样惩罚（2026-12-11 加，2026-12-12 搬出来）。
 *
 * OpenAI 官方口径：frequency_penalty 按「token 在已生成文本里出现的次数」惩罚，直接降低
 * 逐字复述的概率；presence_penalty 惩罚「已出现过」的 token，推动换话题；合理区间 0.1~1，
 * 超过 2 会明显掉质量。这比事后拦句子更靠前——不阻止她开口，只让她别用同一套词。
 * 只在聊天别名上生效（private/group/scripts），杂活/摘要不加（要的是稳定复现，不是多样性）。
 *
 * 注意两条静默行为，搬出来时刻意保留：
 *   · 显式传了 0 的字段不覆盖（调用方自己关掉某一项）；
 *   · 任何异常都原样返回 payload —— 惩罚器不该成为请求失败的原因。
 */
export function applyRepetitionPenalty(payload, alias, cfg) {
  try {
    const rp = cfg.dsh?.gateway?.repetitionPenalty;
    if (!rp || rp.enabled === false) return payload;
    const aliases = Array.isArray(rp.aliases) ? rp.aliases.map(String) : ['private', 'group', 'scripts'];
    if (!aliases.includes(String(alias))) return payload;
    const f = Number(rp.frequency);
    const p = Number(rp.presence);
    const out = { ...payload };
    if (Number.isFinite(f) && f !== 0 && out.frequency_penalty == null) out.frequency_penalty = f;
    if (Number.isFinite(p) && p !== 0 && out.presence_penalty == null) out.presence_penalty = p;
    return out;
  } catch { return payload; }
}