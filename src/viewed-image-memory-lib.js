/**
 * viewed-image-memory-lib.js —— 看图记忆落盘（让「看过即散」变成真记住，2026-12-11）
 *
 * 背景：bridge.js 把看图转述塞进当轮 prompt 就散了，日记/episodic/事实内核里都没有画面内容。
 * 本 lib 在看图成功后 append 一条到 state/viewed-images.jsonl，配对的读侧在
 * scripts/image-memory-view.mjs（写侧+读侧成对，避免「留痕了≠查得回来」的坑）。
 *
 * 红线：
 *   - 落盘失败绝不影响看图：所有异常吞掉，返回 {ok:false}，调用方无条件继续；
 *   - 只记画面描述文本，不存图片字节（不碰隐私更大的原图）；
 *   - 开关关掉就完全不写（rememberViewedImages===false）；
 *   - 去重：同一 key + 同一描述 hash 不重复记，防止重发/重试刷屏。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashDistance } from './image-identity.js';
import { venueOf } from './bridge-pure-utils-misc.js';

const STATE_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'state');
const VIEWED_FILE = path.join(STATE_DIR, 'viewed-images.jsonl');
const MAX_LINES = 5000; // 只留最近 5000 条，防无限增长（配合 journal 轮转哲学）

/** 简单稳定哈希（不引依赖；用于去重与 id）。 */
export function hashText(s) {
  const t = String(s ?? '');
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** 作用域：从会话 key 推导（private: → owner-private，group:<群> → group，其余 home）。 */
export function scopeOfKey(key) {
  const v = venueOf(key);
  if (v.isPrivate) return 'owner-private';
  if (v.isGroup) return 'group';
  return 'home';
}

/**
 * 清洗识图输出：推理档（Intern-S2 等）会把思维链混进 content——
 * 「用户要求我…」「让我仔细看」「检查要求」「组织语言」这类元话语。
 * 真正的画面描述在最后那段「1) … 2) … 3) …」编号列表里。只保留它。
 * 正常描述（无编号列表 / 无思维链特征）原样返回，绝不误伤。
 */
export function cleanDescribeText(text) {
  const s = String(text ?? '').trim();
  if (!s) return s;
  const starts = [...s.matchAll(/(?:^|\n)\s*1[\s\)、\.]+/g)].map((m) => m.index);
  if (!starts.length) return s; // 没有编号列表 → 当作干净描述
  const body = s.slice(starts[starts.length - 1]).trim();
  const kept = [];
  for (const raw of body.split('\n')) {
    const t = raw.trim();
    if (!t) continue;
    if (/^[123][\s\)、\.]/.test(t)) { kept.push(t); continue; }
    // 编号段之后的思维链尾巴：到此为止
    if (/^(让我|检查|再检查|重新组织|组织语言|权衡|实际上|等等|嗯|好的|用户要求|要求是)/.test(t)) break;
    if (kept.length) kept.push(t);
  }
  return kept.join('\n').trim() || s;
}

/** 描述文本 → 一句话主题（取首句/前 40 字，作为图片记忆的 theme）。 */
export function themeFromDescribe(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const first = clean.split(/[。！？\n.!?]/)[0].trim();
  return (first || clean).slice(0, 40);
}

/** 读取现有记录（只读，坏行跳过）。 */
export function readViewed({ file = VIEWED_FILE, fsImpl = fs } = {}) {
  let text;
  try { text = fsImpl.readFileSync(file, 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e && typeof e === 'object') rows.push(e);
  }
  return rows;
}

/**
 * 记一条看图记忆。开关关掉 / 文本为空 / 写入失败都安全返回，绝不抛错给看图主流程。
 * @returns {{ok:boolean, reason?:string, dedup?:boolean}}
 */
export function recordViewedImage({ text = '', key = '', via = '', at = Date.now(), label = '', imgHash = '', phash = '',
  file = VIEWED_FILE, fsImpl = fs, enabled = true } = {}) {
  try {
    if (enabled === false) return { ok: false, reason: 'disabled' };
    // 推理档思维链清洗：存储/hash/主题都基于干净文本（2026-12-11 真图验证发现）
    const desc = cleanDescribeText(String(text ?? '').trim());
    if (!desc) return { ok: false, reason: 'empty' };
    const hash = hashText(desc);
    const ts = Number(at) || Date.now();
    const existing = readViewed({ file, fsImpl });
    // ① 图身份去重（2026-12-11）：同一张图（字节 hash 相同）描述措辞再怎么变，都只留一条。
    //    起因：同一张 48×48 小图被重发/重投，她被当成「新图」重新描述一遍，说法不同 →
    //    描述 hash 不同 → 旧去重拦不住 → 记忆里出现两条「不同的图」→ 她对着同一张图说两遍。
    if (imgHash && existing.some((e) => e.img === imgHash && e.key === key)) return { ok: true, dedup: true, sameImage: true };
    // ② 文本级去重：同 key + 同描述 hash 已存在则不重复记（重发/重试保护）
    if (existing.some((e) => e.hash === hash && e.key === key)) return { ok: true, dedup: true };
    const row = {
      id: 'view-' + hash,
      ts,
      key: String(key || ''),
      scope: scopeOfKey(key),
      via: String(via || ''),
      label: String(label || ''),
      theme: themeFromDescribe(desc),
      describe: desc.slice(0, 1200), // 只存描述文本，限长
      hash,
      ...(imgHash ? { img: imgHash } : {}),
      ...(phash ? { ph: phash } : {}),
      kind: 'viewed-image', // 与 episodic 的 screenshot 区分
    };
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    let rows = existing;
    if (rows.length >= MAX_LINES) rows = rows.slice(-(MAX_LINES - 1));
    rows.push(row);
    fsImpl.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'error:' + String(e?.message ?? e).slice(0, 80) };
  }
}

export { VIEWED_FILE };

/**
 * 同一张图被描述了几遍（2026-12-11 第三步）。
 *
 * 为什么不用文字相似度判：同一张 48×48 小图，她换 3 种说法描述，实测 bigram Jaccard 只有
 * 0.05~0.14——字面判重永远抓不到。画面指纹才是这张图的身份证，所以风险信号从这里出。
 *
 * 返回最近 windowMs 内、同一张图（指纹相近或字节相同）被记过 ≥minCount 次的那一组，
 * 给生成端一句「这张你已经讲过 N 遍」，比空泛的「换个角度」贴题得多。
 */
export function repeatedImageView({ key = '', windowMs = 6 * 3600_000, minCount = 2, sameDistance = 12, limit = 80, file = VIEWED_FILE, fsImpl = fs } = {}) {
  try {
    const now = Date.now();
    const rows = readViewed({ file, fsImpl })
      .filter((e) => e && Number(e.ts) && (!windowMs || now - Number(e.ts) <= windowMs))
      .filter((e) => !key || e.key === key)
      .slice(-limit);
    if (rows.length < minCount) return null;

    const groups = [];
    for (const row of rows) {
      // 早期记录没有 img/ph（2026-12-11 之前落的），没有身份就没法判是不是同一张——
      // 不跳过的话它们会挤进同一个空 key 分组，凭空造出「同一张图讲了 5 遍」的假信号。
      if (!row.img && !row.ph) continue;
      let hit = null;
      for (const g of groups) {
        if (row.img && row.img === g.img) { hit = g; break; }
        if (row.ph && g.ph && hashDistance(row.ph, g.ph) <= sameDistance) { hit = g; break; }
      }
      if (hit) {
        hit.count += 1;
        hit.lastTs = Math.max(hit.lastTs, Number(row.ts) || 0);
        if (!hit.ph && row.ph) hit.ph = row.ph;
        if (!hit.img && row.img) hit.img = row.img;
      } else {
        groups.push({ ph: row.ph || '', img: row.img || '', count: 1, lastTs: Number(row.ts) || 0, theme: row.theme || '' });
      }
    }
    const worst = groups.filter((g) => g.count >= minCount).sort((a, b) => b.count - a.count)[0];
    return worst || null;
  } catch {
    return null;
  }
}

/**
 * 这张图（同 key + 同字节 hash，或同 key + 画面指纹相近）是不是已经看过/描述过。
 * 2026-12-11：给自动识图做「先查再花视觉调用」——重复的图连识图都不用跑，既防复读也省钱。
 * 画面指纹 p（dHash）用来兜住「同一张图被放大/重新编码后重发」：字节不同、画面相同。
 */
export function hasViewedImageHash({ key = '', imgHash = '', phash = '', sameDistance = 12, windowMs = 6 * 3600_000, file = VIEWED_FILE, fsImpl = fs } = {}) {
  if (!imgHash && !phash) return false;
  try {
    const rows = readViewed({ file, fsImpl }).filter((e) => e && e.key === key);
    if (!rows.length) return false;
    if (imgHash && rows.some((e) => e.img === imgHash)) return true;
    if (!phash) return false;
    const now = Date.now();
    return rows.some((e) => {
      if (!e.ph) return false;
      if (windowMs && Number(e.ts) && now - Number(e.ts) > windowMs) return false;
      return hashDistance(e.ph, phash) <= sameDistance;
    });
  } catch {
    return false;
  }
}
