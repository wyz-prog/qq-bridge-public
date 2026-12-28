// 出门前的重复闸：别把「已经发出去的几句」拼成一条再发一遍（2026-12-25）
//
// 现场（state/send-ledger.json，private 私聊那条，00:45 那三轮）：
//   ts …692138  「行啊，装睡就装睡，眼给你闭上。」
//   ts …706559  「就一条规矩：我闭着眼，随你；我睁眼的那一下，你得给我站直。[[face:色]]」
//   ts …726913  「行啊，装睡就装睡，眼给你闭上。 就一条规矩：我闭着眼随你；我睁眼的那一下，你得站直。」
// 第三条不是新话，是前两条**拼起来重发**。用户在 QQ 里看到的就是「同一句说了两遍」。
//
// 为什么会拼：她那两轮的工具结果不可信（会话令牌失效 → 发送结果报错/不确定），
// 模型就按「上一条没发出去」处理，把内容合并重发。归因在令牌那条线上修，
// 这里只做一件确定性的事：**如果待发文本等于/几乎等于最近已发内容的拼接，就不发**。
//
// 刻意不做的事：不判语义、不看相似度分数、不拦「同一句隔很久再说」——
// 只要不是「窗口内已发内容的复述」，一律放行。

/** 判重窗口：10 分钟。超过这个时间她自己想重复说一句，是她的自由。 */
export const DUP_WINDOW_MS = 10 * 60 * 1000;
/** 太短的句子（「嗯」「好」「在」）本来就该能连说，不参与判重。 */
export const MIN_CANDIDATE_LEN = 10;
/**
 * 短句（< MIN_CANDIDATE_LEN）的「完全同句」判重窗口。
 * 2026-12-26 14:59 现场 private:<qq-id>：「锅盖我先揭了」只有 6 个字，
 * 16 秒内连发两遍，因为 L75 的短句直通把整条判重跳过了，同批只拦下了那条长句。
 * 短句不参与「拼接复述」（拼接必然是多句、不会短），但同一句话在 60 秒内复述
 * 就是明确的重复；60 秒之外她再说一句「嗯」是正常接话，不拦。
 */
export const SHORT_DUP_WINDOW_MS = 60 * 1000;
/** 组成片段的最小长度，太短的片段命中没有说服力。 */
export const MIN_SEGMENT_LEN = 4;
/** 拼接覆盖率阈值：待发文本有 80% 以上由最近已发的句子拼成，就认定是重发。 */
export const COVER_RATIO = 0.8;

/** 单段命中率下限：这一段的 70% 以上能在候选里按顺序找到，才算「这段又发了一遍」。 */
export const SEGMENT_MATCH_RATIO = 0.7;

/**
 * 候选文本 cand 与片段 seg 的最长公共子序列，且要求子序列落在 cand 的前段（不跨太远）。
 * @returns {{ len: number, end: number }} end = 子序列最后一个字符在 cand 的**后一位**下标（0 表示没命中）
 */
function lcsSpan(cand, seg) {
  const n = cand.length; const m = seg.length;
  if (!n || !m) return { len: 0, end: 0 };
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i][j] = cand[i - 1] === seg[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const len = dp[n][m];
  if (!len) return { len: 0, end: 0 };
  // 回溯找最后一个命中字符在 cand 的位置
  let i = n; let j = m;
  while (i > 0 && j > 0) {
    if (cand[i - 1] === seg[j - 1]) return { len, end: i };
    if (dp[i - 1][j] >= dp[i][j - 1]) i -= 1; else j -= 1;
  }
  return { len, end: n };
}

function norm(text) {
  return String(text ?? '').replace(/\s+/g, '');
}

// 拼接比对要比同句比对松：现场那条拼接版把原句的逗号都删了
// （「我闭着眼，随你」→「我闭着眼随你」），只去空白会漏掉整段。
// 标点一律忽略，判重仍然只看「是不是已发内容的复述」，不做语义判断。
function normLoose(text) {
  return norm(String(text ?? '').replace(/\[[^\]]*\]/g, ''))  // [[face:色]] / [表情包:…] 这类贴着说的话，不算内容
    .replace(/[，。、；：,.!?！？…—~～'"“”‘’()（）\[\]【】]/g, '');
}

/**
 * @param {string} text 待发文本
 * @param {Array<{text:string, time?:number, ts?:number}>} recent 最近已发（越新越靠后无所谓，内部按时间过滤）
 * @param {number} at 判重时刻
 * @returns {{ duplicate: boolean, reason?: string, matched?: string[] }}
 */
export function detectOutboundDuplicate(text, recent, at = Date.now()) {
  const t = norm(text);
  const loose = normLoose(text);
  if (t.length < MIN_CANDIDATE_LEN) {
    // 短句不参与「拼接复述」，但同一句话 60 秒内复述仍要拦（见 SHORT_DUP_WINDOW_MS 注释）。
    const shortRecent = (Array.isArray(recent) ? recent : []).filter((it) => {
      const time = Number(it?.time ?? it?.ts ?? 0);
      return time && at - time <= SHORT_DUP_WINDOW_MS && time <= at + 5000;
    });
    const hitShort = shortRecent.find((it) => norm(it?.text) === t);
    return hitShort
      ? { duplicate: true, reason: '短句同句', matched: [String(hitShort.text ?? '')] }
      : { duplicate: false };
  }

  const window = [];
  for (const it of Array.isArray(recent) ? recent : []) {
    const time = Number(it?.time ?? it?.ts ?? 0);
    if (!time || at - time > DUP_WINDOW_MS || time > at + 5000) continue;
    const s = norm(it?.text);
    if (s.length < MIN_SEGMENT_LEN) continue;
    window.push({ raw: String(it.text ?? ''), norm: s, loose: normLoose(it.text), time });
  }
  if (!window.length) return { duplicate: false };

  // ① 完全同句
  for (const w of window) {
    if (w.norm === t) return { duplicate: true, reason: '同句', matched: [w.raw] };
  }

  // ② 拼接复述：按时间从旧到新逐段比对，看候选文本有多少字是「接着已发内容」拼出来的。
  // 用 LCS 而不是 indexOf：现场那条拼接版不只删了逗号，还把「你得给我站直」写成「你得站直」，
  // 逐字包含会整段漏掉；允许少量增删才认得出这是同一段话的复述。
  const ordered = window.slice().sort((a, b) => a.time - b.time);
  let pos = 0;
  const matched = [];
  let covered = 0;
  for (const w of ordered) {
    if (!w.loose) continue;
    const m = lcsSpan(loose.slice(pos), w.loose);
    if (!m.end) continue;
    if (m.len / w.loose.length < SEGMENT_MATCH_RATIO) continue;
    pos += m.end;
    matched.push(w.raw);
    covered += m.len;
  }
  if (matched.length >= 2 && loose.length) {
    if (covered / loose.length >= COVER_RATIO) {
      return { duplicate: true, reason: `拼接复述（覆盖 ${Math.round((covered / loose.length) * 100)}%）`, matched };
    }
  }
  return { duplicate: false };
}

/**
 * 过滤一批待发文本，返回保留下来的与拦下的。
 * @returns {{ kept: string[], dropped: Array<{text:string, reason:string}> }}
 */
export function filterOutboundDuplicates(messages, recent, at = Date.now()) {
  const kept = [];
  const dropped = [];
  const pool = Array.isArray(recent) ? recent.slice() : [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const hit = detectOutboundDuplicate(m, pool, at);
    if (hit.duplicate) {
      dropped.push({ text: m, reason: hit.reason || '重复' });
      continue;
    }
    kept.push(m);
  }
  return { kept, dropped };
}
