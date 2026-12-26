/**
 * 「做法手册」的按需检索层（knowledge-base/guides/*.md）。
 *
 * 为什么要单独一层，而不是把手册塞进提示词：
 *   手册是长文，每条唤醒都注入 = 每轮付一次 token，而画动图这种活一天碰不到几次；
 *   需要时再查才划算。这里只在她主动调工具时返回片段，不参与任何自动注入。
 *
 * 与 qq_learn 的分工（别混）：
 *   expirence 库（experience-lib）存「她自己摸索出来的策略」，会被自动召回并注入提示词；
 *   这里存「事先写好的说明书」，只有被问到时才出现，一字不进提示词。
 */
import fs from 'node:fs';
import path from 'node:path';

export const GUIDES_DEFAULTS = Object.freeze({
  // 命中阈值：0.5 ≈ 一半的有效字落在标题/标签/适用场景上（或二字组对上了）。
  // 调低会让「随便问点什么都能搜到一篇」——比搜不到更糟，她会拿错手册硬套。
  minScore: 0.5,
  limit: 3,
  // 单次读取上限：手册可能很长，一次全塞进去会挤掉她真正的思考空间。
  maxBodyChars: 7000
});

function norm(s) {
  return String(s ?? '').replace(/\r\n/g, '\n');
}

/**
 * 极简 frontmatter 解析：只认 `key: value` 和 `key: [a, b, c]`。
 * 不引 yaml 库——手册是我们自己写的，格式可控，多一个依赖不值。
 */
export function parseFrontmatter(text) {
  const src = norm(text);
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  if (!m) return { meta: {}, body: src };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    const key = kv[1];
    let value = kv[2].trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      value = value.slice(1, -1).split(',')
        .map((x) => x.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      value = value.replace(/^["']|["']$/g, '');
    }
    meta[key] = value;
  }
  return { meta, body: src.slice(m[0].length) };
}

/** 以 `## ` 切小节；第一个 `##` 之前的内容记为前言（_intro），不单列。 */
export function splitSections(body) {
  const out = [];
  let cur = null;
  let intro = [];
  for (const line of norm(body).split('\n')) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      if (cur) out.push(cur);
      cur = { title: h[1], text: [] };
      continue;
    }
    if (cur) cur.text.push(line);
    else intro.push(line);
  }
  if (cur) out.push(cur);
  return {
    intro: intro.join('\n').trim(),
    sections: out.map((s) => ({ title: s.title, text: s.text.join('\n').trim() }))
  };
}

/** 读目录下全部手册。单个文件坏掉不影响其它（手册是手写的，迟早会有格式错的）。 */
export function listGuides(guidesDir) {
  let files = [];
  try {
    files = fs.readdirSync(guidesDir).filter((f) => f.toLowerCase().endsWith('.md')).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(guidesDir, file), 'utf8');
      const { meta, body } = parseFrontmatter(raw);
      const { sections } = splitSections(body);
      out.push({
        id: String(meta.id || file.replace(/\.md$/i, '')),
        file,
        title: String(meta.title || file.replace(/\.md$/i, '')),
        intent: String(meta.intent || ''),
        tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
        updated: String(meta.updated || ''),
        body,
        sectionTitles: sections.map((s) => s.title),
        sections
      });
    } catch {
      // 读不了就跳过：宁可少一条，也不要让整次检索 500。
    }
  }
  return out;
}

/** 中文友好的二字组（与 experience-lib 同思路，但这里只做「是否出现过」判断）。 */
function grams(text) {
  const t = String(text ?? '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  if (t.length === 1) out.add(t);
  return out;
}

/**
 * 中文虚词/补语表：这些字在 query 里几乎不携带意图，留着会让「怎么弄」「怎么办」
 * 这类问句靠「怎么」两字误命中所有手册。命中判断时先剔掉。
 */
const STOP_CHARS = new Set([
  '的', '了', '是', '在', '有', '和', '与', '就', '都', '也', '还', '而', '但', '或',
  '我', '你', '他', '她', '它', '们', '咱', '人',
  '怎', '么', '什', '啥', '哪', '这', '那', '样', '如', '何',
  '要', '想', '能', '会', '可', '以', '该', '得', '需',
  '把', '被', '给', '对', '从', '向', '让', '叫', '使',
  '一', '个', '些', '点', '儿', '下', '上', '来', '去', '起', '过',
  '吗', '呢', '吧', '啊', '呀', '哦', '嗯', '嘛', '啦', '呗'
]);

/**
 * 打分：标题 3 分 / 标签 2 分 / 适用场景 1.5 分 / 正文 0.5 分，按 query 二字组数归一到 0~1。
 * 标题级命中权重高，是因为「我问的是动图，你就该给我动图那篇」，而不是正文里偶然提过一次动图的手册。
 */
function bigramScore(guide, qGrams) {
  if (!qGrams.size) return 0;
  const title = guide.title.toLowerCase();
  const tags = guide.tags.join(' ').toLowerCase();
  const intent = guide.intent.toLowerCase();
  const body = guide.body.toLowerCase();
  let sum = 0;
  for (const g of qGrams) {
    if (title.includes(g)) sum += 3;
    else if (tags.includes(g)) sum += 2;
    else if (intent.includes(g)) sum += 1.5;
    else if (body.includes(g)) sum += 0.5;
  }
  return sum / qGrams.size / 3;
}

/**
 * 有效字符覆盖率：query 去掉虚词后，有多少比例的字出现在「标题 / 标签 / 适用场景」里。
 * 为什么需要它：二字组对语序敏感——「让图动起来」不含二字组「动图」，会漏掉最该命中的那篇。
 * 为什么不算正文：正文长、常用字多，覆盖率天然虚高，等于没有区分度。
 */
/**
 * 字面覆盖度打分。2026-12-10 补正文命中加权（照 dsh-world memoryMatch.js：
 * 正文命中优先于仅标题命中）——原来只看 title/tags/intent，body 完全不参与打分。
 * 元数据命中乘 0.9，正文命中最高 1.0，因此同分时正文命中胜出。
 */
export function coverageScore(guide, query) {
  const chars = new Set(
    String(query ?? '').toLowerCase().replace(/[\s\p{P}]+/gu, '')
      .split('')
      .filter((ch) => !STOP_CHARS.has(ch))
  );
  if (!chars.size) return 0;
  const fields = [
    String(guide?.title ?? '').toLowerCase(),
    (Array.isArray(guide?.tags) ? guide.tags : []).join(' ').toLowerCase(),
    String(guide?.intent ?? '').toLowerCase(),
  ];
  let meta = 0;
  for (const field of fields) {
    let hit = 0;
    for (const ch of chars) if (field.includes(ch)) hit++;
    meta = Math.max(meta, hit / chars.size);
  }
  const metaScore = meta * 0.9;

  // 正文按小节分段取最高覆盖（splitSections 已识别 "## " 标题）。
  const body = norm(guide?.body ?? '');
  let bodyScore = 0;
  if (body) {
    const parts = splitSections(body);
    const units = [parts.intro, ...parts.sections.map((s) => `${s.title}\n${s.text}`)].filter(Boolean);
    for (const unit of units) {
      const text = String(unit).toLowerCase();
      let hit = 0;
      for (const ch of chars) if (text.includes(ch)) hit++;
      bodyScore = Math.max(bodyScore, hit / chars.size);
    }
  }
  return Math.max(metaScore, bodyScore);
}

/**
 * 正文命中定位：返回命中行号与小节名（照 dsh-world matchingLines 的偏移算行号思路）。
 * 只做定位，不改变 searchGuides 的返回结构——需要行号的调用方直接用这个函数。
 */
export function coverageMatch(guide, query) {
  const score = coverageScore(guide, query);
  const chars = [...new Set(
    String(query ?? '').toLowerCase().replace(/[\s\p{P}]+/gu, '')
      .split('')
      .filter((ch) => !STOP_CHARS.has(ch))
  )];
  const body = norm(guide?.body ?? '');
  const low = body.toLowerCase();
  let at = -1;
  for (const ch of chars) {
    const i = low.indexOf(ch);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  let line = 0;
  let section = '';
  if (at >= 0) {
    line = body.slice(0, at).split('\n').length;
    const parts = splitSections(body);
    let cursor = 0;
    for (const s of parts.sections) {
      const idx = low.indexOf(s.title.toLowerCase(), cursor);
      if (idx >= 0 && idx <= at) { section = s.title; cursor = idx + s.title.length; }
      else break;
    }
  }
  return { score, line, section, hits: chars.filter((ch) => low.includes(ch)).length };
}

function scoreGuide(guide, qGrams, query) {
  return Math.max(bigramScore(guide, qGrams), coverageScore(guide, query));
}

/** 摘一小段命中位置的原文，让标题不直观时也能判断「是不是这篇」。 */
function excerptOf(guide, qGrams, span = 70) {
  const text = norm(guide.body).replace(/\s+/g, ' ');
  let best = -1;
  let bestGram = '';
  for (const g of qGrams) {
    const i = text.toLowerCase().indexOf(g);
    if (i >= 0 && (best < 0 || i < best)) { best = i; bestGram = g; }
  }
  if (best < 0) return '';
  const start = Math.max(0, best - span);
  const end = Math.min(text.length, best + span);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/**
 * 检索手册。返回按相关度排序的索引条目（**不含全文**，只带命中摘录和小节名）。
 * 全文要用 readGuide 单独取——一次给一篇，她才不会把三篇手册一起读进上下文。
 */
export function searchGuides(guidesDir, query, opts = {}) {
  const { minScore = GUIDES_DEFAULTS.minScore, limit = GUIDES_DEFAULTS.limit } = opts;
  const qGrams = grams(query);
  if (!qGrams.size) return [];
  const scored = [];
  for (const guide of listGuides(guidesDir)) {
    const score = scoreGuide(guide, qGrams, query);
    if (score < minScore) continue;
    scored.push({
      id: guide.id,
      title: guide.title,
      intent: guide.intent,
      tags: guide.tags,
      sections: guide.sectionTitles,
      excerpt: excerptOf(guide, qGrams),
      score: Number(score.toFixed(2))
    });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, limit));
}

/**
 * 读一篇手册（可只读某一节）。
 * topic 允许传 id、标题或标题片段；对不上时退化成检索一次，尽量不让她空手。
 */
export function readGuide(guidesDir, topic, opts = {}) {
  const { section, maxChars = GUIDES_DEFAULTS.maxBodyChars } = opts;
  const all = listGuides(guidesDir);
  if (!all.length) return { ok: false, error: '手册库是空的（knowledge-base/guides/ 下没有 .md）' };

  const key = String(topic ?? '').trim().toLowerCase();
  let hit = null;
  if (key) {
    hit = all.find((g) => g.id.toLowerCase() === key)
      || all.find((g) => g.title.toLowerCase() === key)
      || all.find((g) => g.id.toLowerCase().includes(key) || g.title.toLowerCase().includes(key));
    if (!hit) {
      const found = searchGuides(guidesDir, topic, { limit: 1 });
      if (found.length) hit = all.find((g) => g.id === found[0].id) || null;
    }
  }
  if (!hit) {
    return {
      ok: false,
      error: `找不到手册「${topic || '(空)'}」`,
      available: all.map((g) => ({ id: g.id, title: g.title }))
    };
  }

  const base = {
    ok: true,
    id: hit.id,
    title: hit.title,
    updated: hit.updated,
    sections: hit.sectionTitles,
    truncated: false
  };

  if (section) {
    const want = String(section).trim().toLowerCase();
    const sec = hit.sections.find((s) => s.title.toLowerCase() === want)
      || hit.sections.find((s) => s.title.toLowerCase().includes(want))
      || null;
    if (!sec) {
      return {
        ...base,
        ok: false,
        error: `《${hit.title}》里没有「${section}」这一节`,
        sections: hit.sectionTitles
      };
    }
    const body = `## ${sec.title}\n${sec.text}`;
    const cut = body.length > maxChars;
    return { ...base, section: sec.title, body: cut ? `${body.slice(0, maxChars)}\n…（已截断，需要剩余部分可按小节单读）` : body, truncated: cut };
  }

  const full = norm(hit.body).trim();
  const cut = full.length > maxChars;
  return {
    ...base,
    body: cut ? `${full.slice(0, maxChars)}\n…（已截断，可用 section 参数只读某一节：${hit.sectionTitles.join(' / ')}）` : full,
    truncated: cut
  };
}

/** 目录视图：不传任何参数时给她看「都有哪些手册」。 */
export function guideCatalog(guidesDir) {
  return listGuides(guidesDir).map((g) => ({
    id: g.id,
    title: g.title,
    intent: g.intent,
    sections: g.sectionTitles
  }));
}
