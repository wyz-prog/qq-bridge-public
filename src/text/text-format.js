// text-format —— 出站文本预处理与排版判据（原 bridge-islands-peel-1 里的 5 个函数）。
// 2026-12-24：peel-1 到 793/800 行顶线，先把「路径脱敏 / 幕后自述摘除 / 中文空格提醒」
// 这一族搬出来；peel-1 保留同名 re-export，调用方零改动。
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { looksLikeLocalPath, SENSITIVE_RE } from '../sensitive.js';
import { META_NARRATION_LINE_RE } from '../prompt-templates.js';
import { classifyInternalMonologue, stripDispatchNarration } from '../reply/reply-quality.js';
import { isCjkLikeChar } from '../bridge-pure-utils-more.js';

export function preprocessPaths(text) {
  let s = String(text ?? '');

  // ① 预处理Markdown链接中的路径
  s = s.replace(/!?\[([^\]\n]*)\]\(\s*<([^>\n]*)>\s*\)|!?\[([^\]\n]*)\]\(([^)\s]*)\)/g, (whole, a1, t1, a2, t2) => {
    const anchor = String(a1 ?? a2 ?? '');
    const target = String(t1 ?? t2 ?? '').trim();
    if (!target || !looksLikeLocalPath(target)) return whole;

    // 如果锚文本为空或包含敏感信息，直接返回锚文本
    const cleanAnchor = anchor.replace(/\s+/g, ' ').trim();
    if (!cleanAnchor || SENSITIVE_RE.test(cleanAnchor)) {
      return cleanAnchor || '[文件]';
    }

    return cleanAnchor;
  });

  // ② 预处理散落的路径片段（在非链接上下文中）
  s = s.replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'<>|]+|\\\\[^\\\s"'<>|]+\\[^\s"'<>|]+|(?<![A-Za-z0-9])(?:\/home\/|\/Users\/|\/etc\/|\/var\/|\/root\/)[^\s"'<>|]*/gi, '[本地文件]');

  return s;
}

export function stripMetaNarrationLines(text) {
  const NL = String.fromCharCode(10);
  const lines = String(text ?? '').split(NL);
  const kept = lines.filter((line) => !META_NARRATION_LINE_RE.test(line.trim()));
  const joined = kept.join(NL).trim();
  // 2026-11-06 补：上面的按行 ^…$ 对「单行多句」完全无效。22:29 那条
  // 「收尾了。这窗口没新消息，潜水配置留着，等下回有人找我再抬头。」就是这么漏出去的。
  // 不改判据形态、只往正则里加词，下一次换个句式还会漏；这里改成整段级判定：
  // 摘完行后若整段每句都在报告后台动作 → 清空（cleanOutbound 会安静不发）。
  // 判定器在 reply-quality.js，纯函数可回放；串门叙事与夹了人话的混合段一律放行。
  const monoKind = joined ? classifyInternalMonologue(joined) : null;
  if (joined && monoKind) {
    return { text: '', removed: lines.length - kept.length + 1, monoKind };
  }
  // 2026-11-07 补：夹了一句人话的「混合文本」整段级判定按保守口径放行，
  // 前半的幕后自述却跟着漏出去（00:47:38「收尾完成。群里…保持潜水，明早八点见。」）。
  // 按句摘掉调度自述，只把说给对方的话发出去；纯函数可全库回放。
  const dispatch = joined ? stripDispatchNarration(joined) : null;
  if (dispatch && dispatch.removed) {
    return { text: dispatch.text, removed: lines.length - kept.length + dispatch.removed, monoKind: null, dispatchRemoved: dispatch.removed };
  }
  return { text: joined, removed: lines.length - kept.length, monoKind: null };
}

export function convertExampleSpacesToComma(line) {
  const chars = Array.from(String(line ?? ''));
  const NO_REPLACE = new Set(['/', '\\', '(', ')', '[', ']', '{', '}', '"', "'", '<', '>', '|', '&', '=', ':', ';', ',', '.', '。', '，', '、']);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === ' ' || ch === '\t') {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      const prevCjk = !!prev && isCjkLikeChar(prev);
      const nextCjk = !!next && isCjkLikeChar(next);
      const prevBlocked = !!prev && NO_REPLACE.has(prev);
      const nextBlocked = !!next && NO_REPLACE.has(next);
      if ((prevCjk || nextCjk) && !prevBlocked && !nextBlocked) {
        out += '，';
        continue;
      }
    }
    out += ch;
  }
  return out;
}

export function findCjkSpaceWarning(messages) {
  const bad = [];
  for (let i = 0; i < (messages || []).length; i++) {
    const chars = Array.from(String(messages[i] ?? ''));
    for (let j = 0; j < chars.length; j++) {
      const ch = chars[j];
      if (ch !== ' ' && ch !== '\t') continue;
      const prev = chars[j - 1];
      const next = chars[j + 1];
      if (prev && next && isCjkLikeChar(prev) && isCjkLikeChar(next)) {
        bad.push(i + 1);
        break;
      }
    }
  }
  if (!bad.length) return null;
  const list = [...new Set(bad)];
  const label = list.length === 1 ? `第 ${list[0]} 条` : `第 ${list.join('、')} 条`;
  return `${label}消息内部有中文空格，真人一般不这么打；可删掉空格用标点，或拆成数组多条。`;
}

export function normalizeLocalFilePath(raw) {
  let s = String(raw ?? '').trim();
  if (/^file:\/\//i.test(s)) {
    try { s = fileURLToPath(s); } catch { /* 落回原字符串 */ }
  } else if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) {
    s = path.join(os.homedir(), s.slice(1));
  }
  return path.resolve(s);
}
