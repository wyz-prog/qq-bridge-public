// 文本切段：把一条 AI 回复切成 QQ 上该发几条消息。
//
// 为什么单独成模块（2026-12-11）：
//   这 5 个函数原本长在 `bridge.js` 的 `main()` 里（23184–23346 行），全部是纯函数，
//   零闭包依赖、零 IO、零状态。它们是"发送前最后一道整形"，也是历史上出过 P1 的地方
//   （URL 占位符被拦腰切断 → URL 整条丢失 + 裸 NUL 发进群）。纯函数留在 4 万行文件里，
//   唯一的测试办法是从源码里 text-slice 出来 eval —— 实测 `scripts/test-voice.mjs` 就是
//   这么干的。抽出来之后测试能直接 import 真身，不再测副本。
//
// 约束：**纯函数，不许引入 fs / 网络 / 全局状态**。需要配置就由调用方从参数传进来。

/** 按 max 硬切长文本，URL 用 \u0000URL<n>\u0000 占位符保护，绝不切碎占位符与代理对。 */
export function splitLongSegment(segment, max) {
  const s = String(segment ?? '').trim();
  if (!s) return [];
  const safeMax = Number.isFinite(max) && max >= 1 ? Math.floor(max) : 500;
  if (s.length <= safeMax) return [s];

  const urlRe = /https?:\/\/[^\s，。；、]+/g;
  const urls = [];
  const masked = s.replace(urlRe, (m) => {
    urls.push(m);
    return `\u0000URL${urls.length - 1}\u0000`;
  });

  const raw = masked.split(/([，、；：,;:])/);
  const tokens = [];
  for (let i = 0; i < raw.length; i += 2) {
    tokens.push(((raw[i] ?? '') + (raw[i + 1] ?? '')).trim());
  }
  const out = [];
  let cur = '';
  // ⚠️ 占位符 \u0000URL<n>\u0000 必须是**不可切开的最小单位**。
  // 早先的实现对超长 token 直接按 safeMax 硬切，会把占位符拦腰截断
  // （如 "\u0000UR" + "L0\u0000"），后面的还原正则 \u0000URL(\d+)\u0000 就匹配不上 →
  // **URL 整条丢失 + 裸 NUL + 字面量 "URL0" 被发进 QQ 消息**（实测 13 个偏移里 5 个损坏）。
  // 这里改成按占位符边界切分，宁可某段略超 max 也绝不切碎占位符。
  const PLACEHOLDER_ALL = /\u0000URL\d+\u0000/g;
  /** 把 token 切成 {text, isPlaceholder} 序列（占位符整体一块，绝不拆） */
  const splitByPlaceholder = (tok) => {
    const parts = [];
    let last = 0;
    let m;
    PLACEHOLDER_ALL.lastIndex = 0;
    while ((m = PLACEHOLDER_ALL.exec(tok)) !== null) {
      if (m.index > last) parts.push({ text: tok.slice(last, m.index), isPlaceholder: false });
      parts.push({ text: m[0], isPlaceholder: true });
      last = m.index + m[0].length;
    }
    if (last < tok.length) parts.push({ text: tok.slice(last), isPlaceholder: false });
    return parts;
  };
  for (const tok of tokens) {
    if (!tok) continue;
    if (tok.length > safeMax) {
      if (cur) { out.push(cur); cur = ''; }
      for (const piece of splitByPlaceholder(tok)) {
        // 占位符整块输出；普通文本仍按 safeMax 切
        if (piece.isPlaceholder) { out.push(piece.text); continue; }
        for (let i = 0; i < piece.text.length;) {
          let end = Math.min(i + safeMax, piece.text.length);
          // 绝不在代理对（emoji、部分生僻字）中间下刀：硬切会产生「半个 emoji」，
          // 两个孤立代理各自成为一条 QQ 消息、永远无法再拼回，群友看到的就是乱码方块。
          // 退一格把整个字符让给下一段；若退成空串就不退（safeMax 极小时），
          // 宁可硬切也要保证循环一定前进。逻辑内联在此，函数保持自包含
          // —— scripts/test-text-split.mjs 直接 import 本函数，不再从源码里 text-slice 出来 eval。
          if (end < piece.text.length && end - i > 1) {
            const last = piece.text.charCodeAt(end - 1);
            if (last >= 0xd800 && last <= 0xdbff) end -= 1;
          }
          out.push(piece.text.slice(i, end));
          i += end > i ? end - i : safeMax;
        }
      }
    } else if (cur.length + tok.length <= safeMax) {
      cur += tok;
    } else {
      out.push(cur);
      cur = tok;
    }
  }
  if (cur) out.push(cur);

  return out
    .map((chunk) => chunk.replace(/\u0000URL(\d+)\u0000/g, (_, i) => urls[Number(i)] ?? ''))
    .filter(Boolean);
}

// 判断字符是否属于“中文汉字”范围，用于识别空格分句意图。
// 注意：这里只认汉字，不认中文标点/全角符号，避免“你好， 世界”这种 AI 排版空格被误拆。
export function isCjkChar(ch) {
  if (!ch) return false;
  const code = ch.codePointAt(0);
  return (
    (code >= 0x4E00 && code <= 0x9FFF) ||
    (code >= 0x3400 && code <= 0x4DBF) ||
    (code >= 0xF900 && code <= 0xFAFF)
  );
}

// 按“有意的空格”拆分：真人不会主动用空格，因此 AI 回复里的空格视为分条信号。
// 空格两侧只要有一侧是中文/中文标点，就按分条处理（包括中英文/数字之间的空格）。
// 注意：该逻辑只用于一代 reserved 的自动转发文本；二代 reserved2 不走这里，二代必须显式用数组分条。
export function splitByCjkSpaces(src) {
  const tokens = String(src ?? '').split(/\s+/).map((t) => t.trim()).filter(Boolean);
  if (tokens.length <= 1) return tokens;
  const groups = [];
  let cur = tokens[0];
  for (let i = 1; i < tokens.length; i++) {
    const prevLast = [...cur].pop() || '';
    const currFirst = [...tokens[i]][0] || '';
    // 空格两侧只要有一侧是汉字，就视为分条信号。
    if (isCjkChar(prevLast) || isCjkChar(currFirst)) {
      groups.push(cur);
      cur = tokens[i];
    } else {
      cur = cur + ' ' + tokens[i];
    }
  }
  if (cur) groups.push(cur);
  return groups;
}

/** 中文边缘字符判定：汉字、中文标点、全角标点都算（比 isCjkChar 更宽）。 */
export function isCjkEdgeChar(ch) {
  const code = String(ch ?? '').codePointAt(0);
  if (!Number.isFinite(code)) return false;
  if (code >= 0x4e00 && code <= 0x9fff) return true;   // 基本汉字
  if (code >= 0x3400 && code <= 0x4dbf) return true;   // 扩展 A
  if (code >= 0xf900 && code <= 0xfaff) return true;   // 兼容汉字
  if (code >= 0x3000 && code <= 0x303f) return true;   // 中文标点（，。！？…）
  if (code >= 0xff01 && code <= 0xff60) return true;   // 全角标点/字母数字
  return false;
}

/**
 * 二代「一句话塞两件事」的**窄条件**兜底拆分。
 *
 * 背景（2026-10-28 22:2x 实测）：二代分条只能靠模型显式把 messages 传成数组，
 * 而模型虽然已经开始用数组，却常把两件事挤在一个元素里（实测发出过
 * "你们聊吃的 我困了"、"尾巴又不是刀 — 那你怕什么"）。真人微信不会这么打字 ——
 * 挤一条既不像人话，QQ 上那个空格/破折号还格外显眼。
 *
 * 这里只在**极窄**的条件下拆，避免误伤：
 *   · 整条 ≤ 40 字；
 *   · 被**一个**分隔符分成两段（多于两段不拆）：空格、或破折号（—/——/–）；
 *     逗号、顿号**不**算 —— 「我看到了你的表情包，不过这边暂时看不到图片内容」
 *     这种用连接词兜住的整句拆开会显得突兀；
 *   · 两段都 ≥ 3 字（"好的 谢谢" 这种两字的不拆，拆了反而啰嗦）；
 *   · 两段的首尾都是中文/中文标点 —— 这一条挡住「我看了下 README.md」这类
 *     中英文混排：真人写英文单词时不会把一个词劈成两条消息。
 * 命中就拆成两条，不命中一律原样发。
 */
export function splitCjkSpacePair(text) {
  const src = String(text ?? '').trim();
  if (!src || src.length > 40) return [src];
  // 只允许普通空格/破折号作为分隔：出现换行/制表符说明模型本意是排版，不要拆
  if (/[^\S ]/.test(src)) return [src];
  const okPair = (a, b) => {
    if ([...a].length < 3 || [...b].length < 3) return false;
    const first = [...a][0] ?? '';
    const lastA = [...a].pop() ?? '';
    const firstB = [...b][0] ?? '';
    const lastB = [...b].pop() ?? '';
    return isCjkEdgeChar(first) && isCjkEdgeChar(lastA)
      && isCjkEdgeChar(firstB) && isCjkEdgeChar(lastB);
  };
  // 优先按破折号拆：中文里破折号几乎总是「另起一句」，语义边界比空格清楚
  const dashParts = src.split(/\s*(?:——|[—–])\s*/).filter(Boolean);
  if (dashParts.length === 2 && okPair(dashParts[0], dashParts[1])) return dashParts;
  const spaceParts = src.split(' ').filter(Boolean);
  if (spaceParts.length === 2 && okPair(spaceParts[0], spaceParts[1])) return spaceParts;
  return [src];
}