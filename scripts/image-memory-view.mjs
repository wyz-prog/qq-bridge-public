#!/usr/bin/env node
/**
 * image-memory-view.mjs —— 图片记忆视图（对齐 mem0「关联链 linked_memory_ids」的本地增量落地，2026-12-11）
 *
 * 背景（查证结论，别夸大）：
 *   - 别人发的图 / 主动看图：bridge.js 把画面转述塞进当轮 prompt，看完即散，
 *     shared-journal.jsonl 里「画面内容/转述」0 条，episodic 里也没有看图产物 → 历史补不回来。
 *   - 唯一可恢复的图片记忆：episodic.jsonl 里带 theme 的自主截图事件（4 条），
 *     theme 就是「这张图是什么」的画面语义标签（如「鉴宝视频里的青花瓷」）——这是画面记忆的核心。
 *
 * 定位：从 episodic 事件流水里提炼「图片记忆」，补齐对比表「无关系载体/图记忆」这一项——
 *   ① 存事实不存流水：一条截图事件 = 一条图片记忆（theme + target + ts + 来源）；
 *   ② 关联链：同主题（字面相同或 bigrams 相似≥阈值）的图片互链 linkedIds，对齐 mem0 关联写法；
 *   ③ 时序有效性：每条带 validFrom / lastSeen / staleDays，超阈值标 ·旧；
 *   ④ 按需查询：--query 主题关键词检索，不做全量注入。
 *
 * 红线（来自项目经验，别放宽）：
 *   - 只读：绝不写 episodic.jsonl / shared-journal.jsonl，绝不回灌人格，绝不改注入链；
 *   - 关联只建链、不改源：linkedIds 是本视图算出来的，不写回 episodic；
 *   - 边界诚实：本视图只覆盖「自主截图」这类有 theme 的图片记忆；看图画面描述无落盘，不在覆盖范围；
 *   - 记忆类改动必须有反向用例（脏行/缺字段/非数组/空库/缺 theme/幂等/既有机制不变）。
 *
 * 用法：
 *   node scripts/image-memory-view.mjs                       # 列出全部图片记忆
 *   node scripts/image-memory-view.mjs --query 青花瓷        # 按需检索（含关联链）
 *   node scripts/image-memory-view.mjs --json                # 机器可读输出
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentHash } from './shared-journal.mjs';
import { similarity } from './journal-facts-view.mjs';
import { readViewed, VIEWED_FILE } from '../src/viewed-image-memory-lib.js';

const HOME = process.env.SJ_HOME || process.env.USERPROFILE || process.env.HOME || '/home/user';
const ROOT = process.env.SJ_ROOT || 'D:/qq-bridge';
const EPISODIC = path.join(ROOT, 'state', 'autonomous', 'episodic.jsonl');
const DAY = 24 * 60 * 60 * 1000;
const DEFAULT_STALE_DAYS = 30;
const DEFAULT_SIM = 0.6;
const TOP_N = 10;
const IMAGE_ACTIONS = new Set(['screenshot', 'generate_image', 'read_file']);

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}
const validTs = (e) => { const n = Date.parse(e?.ts); return Number.isFinite(n) && n > 0 ? n : 0; };
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 读 episodic 事件流水（只读，跳过坏行/非对象）。 */
export function readEpisodes({ episodicPath = EPISODIC } = {}) {
  let text;
  try { text = fs.readFileSync(episodicPath, 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e && typeof e === 'object') rows.push(e);
  }
  return rows;
}

/**
 * 读看图记忆（写侧 bridge.js → viewed-images.jsonl，读侧这里——写读成对的另一半）。
 * 把一条看图记录转成与 episodic 截图统一的图片记忆条目；theme 取描述首句，target 记来源会话。
 */
export function readViewedMemories({ now = Date.now(), staleDays = DEFAULT_STALE_DAYS, viewedPath = VIEWED_FILE } = {}) {
  const rows = readViewed({ file: viewedPath });
  return rows.map((e) => {
    const ts = Number(e?.ts) || now;
    return {
      id: String(e?.id || contentHash(String(e?.describe || '') + ts)),
      ts,
      theme: clean(e?.theme || e?.describe || '') || '(无画面描述)',
      target: String(e?.key || ''),
      action: 'viewed',
      actor: 'self',
      scope: String(e?.scope || 'home'),
      source: 'viewed-image',
      via: String(e?.via || ''),
      validFrom: ts,
      lastSeen: ts,
      staleDays: Math.max(0, Math.floor((now - ts) / DAY)),
      stale: now - ts > staleDays * DAY,
      linkedIds: [],
      hash: String(e?.hash || contentHash(String(e?.describe || ''))),
    };
  });
}

/**
 * 从事件流水提炼图片记忆。只收带 theme 的图片类事件（screenshot/generate_image/read_file）。
 * 一条事件 = 一条图片记忆；theme 是画面语义标签，target 是落盘路径，id 用事件自带 id 或内容哈希。
 */
export function extractImageMemories(episodes, { now = Date.now(), staleDays = DEFAULT_STALE_DAYS } = {}) {
  const all = Array.isArray(episodes) ? episodes : [];
  const mems = [];
  for (const e of all) {
    const action = String(e?.action || '');
    if (!IMAGE_ACTIONS.has(action)) continue;
    const theme = clean(e?.theme);
    if (!theme) continue; // 没有画面主题 = 不是可用的图片记忆（动作流水不算记忆）
    const ts = validTs(e) || now;
    const id = String(e?.id || contentHash(theme + '|' + ts));
    mems.push({
      id,
      ts,
      theme,
      target: clean(e?.target) || '',
      action,
      actor: 'self',
      scope: 'self:home',
      source: 'autonomous',
      validFrom: ts,
      lastSeen: ts,
      staleDays: Math.max(0, Math.floor((now - ts) / DAY)),
      stale: now - ts > staleDays * DAY,
      linkedIds: [], // 关联链在 linkMemories 里填
      hash: contentHash(theme),
    });
  }
  mems.sort((a, b) => b.ts - a.ts);
  return mems;
}

/**
 * 建关联链：同主题（字面相同 or bigrams 相似度≥阈值）的图片互链 linkedIds。
 * 只在本视图里算，不写回源；这正是 mem0 linked_memory_ids 的轻量版。
 */
export function linkMemories(mems, { sim = DEFAULT_SIM } = {}) {
  const list = Array.isArray(mems) ? mems : [];
  const out = list.map((m) => ({ ...m, linkedIds: [] }));
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      const same = out[i].theme === out[j].theme || similarity(out[i].theme, out[j].theme) >= sim;
      if (same) {
        if (!out[i].linkedIds.includes(out[j].id)) out[i].linkedIds.push(out[j].id);
        if (!out[j].linkedIds.includes(out[i].id)) out[j].linkedIds.push(out[i].id);
      }
    }
  }
  return out;
}

/** 按需查询：主题/路径命中，返回前 topN 条（含关联链）。 */
export function queryImageMemories(mems, q, { topN = TOP_N } = {}) {
  const all = Array.isArray(mems) ? mems : [];
  const needle = String(q ?? '').toLowerCase().trim();
  if (!needle) return all.slice(0, Math.max(1, topN));
  const hit = all.filter((m) =>
    String(m.theme || '').toLowerCase().includes(needle) ||
    String(m.target || '').toLowerCase().includes(needle) ||
    (Array.isArray(m.linkedIds) && m.linkedIds.length > 0 &&
      all.some((x) => m.linkedIds.includes(x.id) && String(x.theme || '').toLowerCase().includes(needle)))
  );
  return hit.slice(0, Math.max(1, topN));
}

export function renderImageMemories(mems) {
  const list = Array.isArray(mems) ? mems : [];
  const lines = [`=== 图片记忆 · ${list.length} 条（自主截图 + 看图记忆，只读不回灌）===`];
  lines.push('来源：episodic 带 theme 的截图事件 + 看图成功后落盘的画面描述（12-11 起）。');
  for (const m of list) {
    const d = new Date(m.validFrom).toISOString().slice(0, 10).replace(/-/g, '.');
    const chain = m.linkedIds.length ? `  ⇄链${m.linkedIds.length}` : '';
    lines.push(`- [${m.action}] ${m.theme}  {${d} · ${m.target ? path.basename(m.target) : '无路径'}${chain}${m.stale ? ' ·旧' : ''}}`);
    if (m.linkedIds.length) lines.push(`    关联: ${m.linkedIds.join(', ')}`);
  }
  return lines.join('\n');
}

function isDirectRun() {
  const a = process.argv[1];
  return Boolean(a && path.resolve(a) === fileURLToPath(import.meta.url));
}

if (isDirectRun()) {
  const asJson = process.argv.includes('--json');
  const staleDays = Math.max(1, Number(arg('--stale-days', String(DEFAULT_STALE_DAYS))) || DEFAULT_STALE_DAYS);
  const qi = process.argv.indexOf('--query');
  const query = qi >= 0 ? process.argv[qi + 1] : null;
  // 双源：自主截图（episodic）+ 看图记忆（viewed-images.jsonl）——写读成对
  let mems = linkMemories([
    ...extractImageMemories(readEpisodes(), { staleDays }),
    ...readViewedMemories({ now: Date.now(), staleDays }),
  ]);
  let label = '全部';
  if (query) { mems = queryImageMemories(mems, query); label = `检索「${query}」`; }
  if (asJson) console.log(JSON.stringify({ label, count: mems.length, memories: mems }, null, 2));
  else { console.log(renderImageMemories(mems)); console.log(`-- ${label}：${mems.length} 条`); }
}

export { EPISODIC, VIEWED_FILE, DEFAULT_STALE_DAYS };
