// 自我回声（2026-12-10；2026-12-13 对照 dsh-world 源码补三处）
//
// 差距：家里那份「我是谁」7454 B、有 .history、是她自己改的；
// QQ 侧 state/self/self.md 只有 1147 B，六个活区基本是空的。
// 也就是说：她在家里认得自己，到了 QQ 只剩一段几百字的摘要 + 一句本体锚点。
//
// 这里不改哪份是"真源"，只做一件最小的事：把家里那份里最能定义她的几节
// （默认 `自我描述` + `性子`）逐字取一段，随唤醒注入，让"她自己写的自己"跟着她进 QQ。
//
// 边界：
//   · 原文逐字，不改写不缩写（人味在这些句子里，一改就没了）；
//   · 缺文件/读不到/该节为空 → 整段不注入（fail-open）；
//   · 有硬上限（默认 900 字），按整行收，不留半句。
//
// 2026-12-13 对照 dsh-world 0.8.9 源码（lib/self.js）补的三处：
//   1. 截断要说出来。dsh-world 的 renderSelf 会写「后面还有 N 字没读进来；挑最要紧的留下吧」，
//      我方此前是静默截断——她不知道自己只被看见一部分，容易把没读到的当已知。
//   2. 读盘带缓存。dsh-world 只在会话开关/压缩/冷回时重读，我方每轮 readFileSync；
//      改成按 (文件, mtime, size) 记忆，内容不变就不重复读盘，输出天然稳定。
//   3. 暴露 meta（用了哪些节、截了多少字），供只读报表观察漂移，不改调用方签名。

import fs from 'node:fs';

export const IDENTITY_ECHO_DEFAULTS = Object.freeze({
  enabled: true,
  // 家里那份；只读，不写
  file: '/home/user/.dsh/worlds/default/room/我是谁.md',
  // 按"最定义她"排序：先她怎么描述自己，再性子，再和老大；剩下几节有空间才进。
  sections: ['自我描述', '性子', '和老大的关系', '说话方式', '喜欢和不喜欢', '生活习惯'],
  maxChars: 1400
});

function cfgOf(cfg = {}) {
  const c = (cfg && cfg.socialV2 && cfg.socialV2.identityEcho) || {};
  const secs = Array.isArray(c.sections) && c.sections.length ? c.sections.map(String) : IDENTITY_ECHO_DEFAULTS.sections;
  return {
    enabled: c.enabled !== false,
    file: c.file ? String(c.file) : IDENTITY_ECHO_DEFAULTS.file,
    sections: secs,
    maxChars: Number(c.maxChars) > 0 ? Number(c.maxChars) : IDENTITY_ECHO_DEFAULTS.maxChars
  };
}

/** 把 markdown 按 `## 标题` 切片 → Map */
export function parseSections(text) {
  const map = new Map();
  let cur = null;
  const buf = [];
  const flush = () => { if (cur) map.set(cur, buf.join('\n').trim()); };
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) { flush(); cur = m[1].trim(); buf.length = 0; continue; }
    if (/^#\s/.test(line)) { flush(); cur = null; buf.length = 0; continue; }
    if (cur) buf.push(line);
  }
  flush();
  return map;
}

// 按 (路径, mtimeMs, size) 记住上一次读到的内容；内容不变就不重复读盘。
let readCache = null;
function readSelfCached(file) {
  try {
    const st = fs.statSync(file);
    if (readCache && readCache.file === file && readCache.mtimeMs === st.mtimeMs && readCache.size === st.size) {
      return readCache.text;
    }
    const text = fs.readFileSync(file, 'utf8');
    readCache = { file, mtimeMs: st.mtimeMs, size: st.size, text };
    return text;
  } catch {
    return null;
  }
}

/**
 * 拼注入段，同时给出这次到底用了什么。
 * text 为 '' 表示不该注入（关掉/没文件/没内容/一句都放不下）。
 * @param {{cfg?:object, file?:string, maxChars?:number}} opts
 */
export function buildIdentityEchoDetailed({ cfg, file, maxChars } = {}) {
  const c = cfgOf(cfg);
  if (!c.enabled) return { text: '', meta: { reason: 'disabled' } };
  const target = file || c.file;
  const cap = Number(maxChars) > 0 ? Number(maxChars) : c.maxChars;
  const raw = readSelfCached(target);
  if (raw === null) return { text: '', meta: { reason: 'unreadable', file: target } };
  const secs = parseSections(raw);
  // 节名跨版本会漂移（「和老大的关系」vs「和老大」），先精确找，找不到再按包含关系兜底一次。
  const findSection = (name) => {
    if (secs.has(name)) return name;
    for (const key of secs.keys()) {
      if (key.includes(name) || name.includes(key)) return key;
    }
    return null;
  };
  const picked = [];
  for (const name of c.sections) {
    const key = findSection(name);
    const body = key ? secs.get(key) : undefined;
    if (body) picked.push({ name: key, body });
  }
  if (!picked.length) {
    return { text: '', meta: { reason: 'no-sections', file: target, wanted: c.sections, available: [...secs.keys()] } };
  }

  const lines = ['【我最近的样子】这几节是我自己写的，不是设定卡。原文照搬，说话时按它来，不用复述它。'];
  let used = lines[0].length;
  const taken = [];
  let rest = 0; // 被上限挡掉的字符数（本次想注入、但没放进来）
  for (const p of picked) {
    const head = `（${p.name}）`;
    const bodyLines = p.body.split(/\r?\n/).filter(Boolean);
    const bodyAll = bodyLines.join('\n').length;
    // 标题进得去、正文一行都进不去时，宁可整节不写，也别留一个空标题。
    const firstLine = bodyLines[0] || '';
    if (used + head.length + 1 + firstLine.length + 1 > cap) { rest += bodyAll; continue; }
    lines.push(head);
    used += head.length + 1;
    let takenChars = 0;
    for (const ln of bodyLines) {
      if (used + ln.length + 1 > cap) { rest += ln.length; continue; }
      lines.push(ln);
      used += ln.length + 1;
      takenChars += ln.length;
    }
    taken.push({ name: p.name, chars: takenChars });
  }
  if (lines.length <= 1) return { text: '', meta: { reason: 'empty-after-cap', file: target, cap } };

  // 第二处：截断不静默。她知道"自己只被看见前面这些"，才不会把没读到的当已知。
  if (rest > 0) {
    lines.push(`（这份自述我只读到前面这些，后面还有 ${rest} 字没读到——没读到的部分别当成已知。）`);
  }
  return {
    text: lines.join('\n') + '\n\n',
    meta: { file: target, cap, used, rest, sections: taken }
  };
}

/** 兼容原签名：只要文本。 */
export function buildIdentityEcho(opts = {}) {
  return buildIdentityEchoDetailed(opts).text;
}