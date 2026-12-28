// 记忆体检核心（2026-11-17）
//
// 只读三处真源，产出结构化报告；CLI（scripts/memory-checkup.mjs）和控制台（bridge 端点）共用。
// 不做任何写入、不调用模型：所有改动都要人确认后手工做，避免自动误删记忆。
//
// 检查项：
//   ① 完全重复：归一化后完全相同的行（跨文件 / 同文件）
//   ② 高度相似：双字组 Jaccard ≥ 0.85（只比 ≥8 字的行，短句噪音大）
//   ③ 疑似矛盾：同一实体前后紧邻「喜欢/讨厌」等极性词，且正负各至少一次（已收紧规则，见 pickPolarity）

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const DEFAULTS = Object.freeze({
  persona: path.join(os.homedir(), '.dsh', 'worlds', 'default', 'persona.md'),
  ours: path.join(os.homedir(), '.dsh', 'worlds', 'default', 'room', '我们的记忆.md'),
  digest: path.join(os.homedir(), '.dsh', 'worlds', 'default', 'memory-digest.jsonl'),
});

export function normLine(s) {
  return String(s || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[-*·\d.、)\s]+/, '')
    .replace(/[\s，。！？、；：“”"'（）()【】…—]/g, '')
    .trim();
}

function readLines(file, tag) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('<!--')) continue;
    const key = normLine(t);
    if (key.length < 4) continue;
    out.push({ tag, raw: t, key });
  }
  return out;
}

/** 按天摘要（memory-digest.jsonl）也算一处注入来源：它和 persona 重复同样浪费前缀。 */
function readDigestLines(file) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    for (const t of String(j?.text ?? '').split('\n')) {
      const s = t.trim();
      if (!s) continue;
      const key = normLine(s);
      if (key.length >= 8) out.push({ tag: 'digest', raw: s, key });
    }
  }
  return out;
}

/** 递归找 { 分类: [条目] } 或 { text } 形式的轻量记忆条目 */
function collectMemory(obj, pathStr, out) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (typeof item === 'string') {
        const key = normLine(item);
        if (key.length >= 4) out.push({ tag: `memory${pathStr}`, raw: item, key });
      } else collectMemory(item, pathStr, out);
    }
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'memory' || k === 'memories') { collectMemory(v, `${pathStr}/${k}`, out); continue; }
    if (v && typeof v === 'object') collectMemory(v, `${pathStr}/${k}`, out);
  }
}

/**
 * 收紧了「疑似矛盾」规则：极性词后面紧跟的 2-4 个字才算实体。
 * 旧规则按整句抽实体，导致「不叫主人」这类话和「喜欢被叫主人」撞车（实测 2/2 全误报）。
 */
const POLAR_RE = /(不喜欢|不爱吃|不爱喝|不爱|讨厌|最喜欢|喜欢|最爱吃|最爱喝|最爱|爱吃|爱喝|受不了)/g;
const STOP_ENT = /^(的|了|被|在|和|跟|他|她|它|你|我|们|这|那|个|是|有|都|也|太|很|特别|有点)/;
// 实体遇到连接词/停用词就切：不然「喜欢香菜和折耳根」会抽成「香菜和折」，和「讨厌香菜，但折耳根可以」对不上
const CUT_ENT = /[的|和|跟|与|但|而|也|都|就|还|被|在|，。！？、；：,.!?;:]/;

export function pickPolarity(key) {
  const out = [];
  POLAR_RE.lastIndex = 0;
  let m;
  while ((m = POLAR_RE.exec(key))) {
    let after = key.slice(m.index + m[0].length, m.index + m[0].length + 8);
    const cut = after.search(CUT_ENT);
    if (cut >= 0) after = after.slice(0, cut);
    const ent = after.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
    if (ent.length < 2 || STOP_ENT.test(ent)) continue;
    const neg = /^(不喜欢|不爱|讨厌|受不了)/.test(m[0]);
    out.push({ polarity: neg ? 'neg' : 'pos', entity: ent.slice(0, 3) });
  }
  return out;
}

/**
 * 跑一次体检。
 * @param {{persona?:string, ours?:string, stateFile?:string}} opts
 * @returns {{at:string, sources:object, total:number, exactDup:Array, nearDup:Array, conflicts:Array}}
 */
export function runCheckup(opts = {}) {
  const persona = opts.persona || DEFAULTS.persona;
  const ours = opts.ours || DEFAULTS.ours;
  const digest = opts.digest || DEFAULTS.digest;
  const stateFile = opts.stateFile || path.join(process.cwd(), 'state', 'social-v2.json');

  const personaLines = readLines(persona, 'persona');
  const ourLines = readLines(ours, '我们的记忆');
  const digestLines = readDigestLines(digest);
  const lines = [...personaLines, ...ourLines, ...digestLines];

  let memoryCount = 0;
  try {
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const mem = [];
    collectMemory(st?.conversations, '', mem);
    memoryCount = mem.length;
    lines.push(...mem);
  } catch {}

  // ① 完全重复
  const byKey = new Map();
  for (const l of lines) {
    if (!byKey.has(l.key)) byKey.set(l.key, []);
    byKey.get(l.key).push(l);
  }
  const exactDup = [...byKey.values()]
    .filter((g) => g.length > 1)
    .map((g) => {
      const tags = [...new Set(g.map((x) => x.tag))];
      // 跨来源重复：注入时会去重（persona 由 DSH 注入，我们这侧会跳过重复行），不用手工处理；
      // 同来源重复：同一份文件里自己重复，必须手工清理。
      return { tags, kind: tags.length > 1 ? 'cross' : 'same', text: g[0].raw.slice(0, 80), count: g.length };
    });

  // ② 高度相似
  const bigrams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const jac = (a, b) => {
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter || 1);
  };
  const longLines = lines.filter((l) => l.key.length >= 8).map((l) => ({ ...l, bg: bigrams(l.key) }));
  const nearDup = [];
  for (let i = 0; i < longLines.length; i++) {
    for (let j = i + 1; j < longLines.length; j++) {
      const a = longLines[i];
      const b = longLines[j];
      if (a.key === b.key) continue;
      const s = jac(a.bg, b.bg);
      if (s >= 0.85) nearDup.push({ score: Math.round(s * 100) / 100, a: a.raw.slice(0, 60), b: b.raw.slice(0, 60) });
    }
  }

  // ③ 疑似矛盾（同一实体 + 相反极性）
  const conflicts = [];
  const seen = new Set();
  for (const l of lines) {
    const pol = pickPolarity(l.key);
    if (!pol.length) continue;
    for (const p of pol) {
      for (const other of lines) {
        if (other === l) continue;
        for (const q of pickPolarity(other.key)) {
          if (p.entity !== q.entity || p.polarity === q.polarity) continue;
          const key = [p.entity, l.raw.slice(0, 30), other.raw.slice(0, 30)].sort().join('|');
          if (seen.has(key)) continue;
          seen.add(key);
          conflicts.push({ entity: p.entity, a: l.raw.slice(0, 60), b: other.raw.slice(0, 60) });
        }
      }
    }
  }

  return {
    at: new Date().toISOString(),
    sources: { persona: personaLines.length, ours: ourLines.length, digest: digestLines.length, memory: memoryCount },
    total: lines.length,
    exactDup,
    nearDup,
    conflicts,
  };
}
