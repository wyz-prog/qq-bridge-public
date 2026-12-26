#!/usr/bin/env node
// 函数级直测：life-line-lib.js
//
// 目的：把既有回归（test-life-line.mjs）没走到的函数/回调补上，量到函数覆盖 ≥92%。
// 覆盖的未跑路径：
//   · recallLife 时间窗过滤回调（L120，按 cues.days 裁最近条目）
//   · recallLife 类别硬过滤回调（L113，cues.kinds 命中）
//   · touchLife recent 轮转去重映射回调（L334，非空 recent 重排到队首）
//   · buildOverviewBlock withRange 短日期格式化（L378 short）
//   · listEpisodes 按 day 过滤回调（L414）
//   · listEpisodes 按 kind 过滤回调（L415）
//
// 纪律：全部 mkdtemp 假根，不读写真实 state 目录；不联网、不起 MCP。
// 断言断行为（返回值 / 落盘内容 / 条数 / 排序），不写「调用不抛就算过」。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseCues, recallLife, touchLife, buildLifeBlock, buildOverviewBlock,
  listChapters, listEpisodes, lifeStats, lifeGaps,
  loadLife, saveLife, storeFile, KINDS,
} from '../src/life/life-line-lib.js';

let pass = 0;
let fail = 0;
const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  fails.push(`${name}${extra ? ` — ${extra}` : ''}`);
}
function eq(a, b, name) {
  ok(JSON.stringify(a) === JSON.stringify(b), name, `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'life-func-cov-'));

// ── 夹具：造条目 / 章节 ─────────────────────────────────
const ep = (id, kind, when, weight, title, what, extra = {}) => ({
  id, kind, title, what, feel: '', when, weight, baseWeight: weight,
  hits: [], hitsCount: 0, ...extra,
});

const chapter = (id, title, from, to, count, summary) => ({
  id, title, from, to, count, summary,
});

function save(root, { episodes = [], chapters = [], recent = [], overview = '', history = [] }) {
  saveLife(root, { version: 1, builtAt: null, episodes, chapters, overview, history, recent }, {});
}

// ─────────────────────────────────────────────────────────
// 1. parseCues 非法入参兜底
// ─────────────────────────────────────────────────────────
{
  const u = parseCues(undefined);
  eq(u, { days: 0, kinds: [], text: '' }, '① parseCues(undefined) 兜底为空');
  const n = parseCues(null);
  eq(n, { days: 0, kinds: [], text: '' }, '① parseCues(null) 兜底为空');

  const c = parseCues('我最近学了什么');
  ok(c.kinds.includes('learned'), '① cue 认出 learned', c.kinds.join(','));
  ok(c.days > 0, '① cue 认出时间窗', String(c.days));
}

// ─────────────────────────────────────────────────────────
// 2. recallLife：空库直接返回空；时间窗 / 类别过滤回调
// ─────────────────────────────────────────────────────────
{
  // 2.1 文件不存在 → loadLife 兜底空库，召回 []
  const none = recallLife(ROOT, '随便问问', {});
  ok(Array.isArray(none) && none.length === 0, '② 空库召回空数组');

  // 2.2 两条：最近的 + 很久以前的；query 带时间词「最近」+ 类别词「学」
  const today = '2026-11-21T08:00:00.000Z';
  const recent = ep('eRecent', 'learned', '2026-11-21', 3, '收拾行李', '我最近学收拾行李，把东西都归置好放门口');
  const old = ep('eOld', 'feeling', '2026-10-01', 2, '打扫房间', '把旧屋子彻底打扫了一遍');
  save(ROOT, { episodes: [recent, old], recent: ['eOld'] });

  const hits = recallLife(ROOT, '最近学收拾行李', { now: today, limit: 3 });
  ok(Array.isArray(hits), '② 召回返回数组');
  ok(hits.length === 1, '② 时间窗裁掉很久以前的条目', `实际 ${hits.length}：${hits.map((h) => h.id).join(',')}`);
  ok(hits[0] && hits[0].id === 'eRecent', '② 留下的是最近那条', hits[0]?.id);
  ok(hits.every((h) => typeof h.score === 'number'), '② 每条带 score');
  ok(!hits.some((h) => h.id === 'eOld'), '② 很久以前的条目不在结果里');

  // 2.3 两条都匹配话题：候选 ≥2 才会进 sort 比较器与入选去重比对
  const R2 = fs.mkdtempSync(path.join(os.tmpdir(), 'life-func-cov-recall-'));
  const eA = ep('eA', 'learned', '2026-11-20', 3, '收拾行李', '我把行李收拾好打包放门口');
  const eB = ep('eB', 'learned', '2026-11-21', 3, '收拾行李', '我把行李收拾好放在墙角');
  save(R2, { episodes: [eA, eB] });
  const h2 = recallLife(R2, '收拾行李', { limit: 3 });
  ok(h2.length >= 1, '② 两条候选都参与打分排序', `实际 ${h2.length}`);
  ok(h2.some((h) => h.id === 'eA'), '② 高权重匹配条目入选', h2.map((h) => h.id).join(','));
  try { fs.rmSync(R2, { recursive: true, force: true }); } catch { /* 测试临时目录清理失败不影响断言 */ }
}

// ─────────────────────────────────────────────────────────
// 3. touchLife：回血、hitsCount 累加、recent 轮转队首去重
// ─────────────────────────────────────────────────────────
{
  const e1 = ep('e1', 'first', '2026-11-19', 2, '第一次推门', '我第一次自己推开门走出去');
  const e2 = ep('e2', 'relation', '2026-11-20', 3, '跟他说话', '我跟他把话说完，脸红');
  save(ROOT, { episodes: [e1, e2], recent: ['e2'] });

  // 3.1 传数组：命中 e1，回血、计数 +1，e2 留在 recent 队尾
  const t1 = touchLife(ROOT, ['e1'], {});
  eq(t1, { ok: true, touched: 1 }, '③ 命中 1 条');
  const st1 = loadLife(ROOT, {});
  const after1 = st1.episodes.find((e) => e.id === 'e1');
  ok(after1.hitsCount === 1, '③ hitsCount 累加 1', String(after1.hitsCount));
  ok(after1.weight > 2, '③ 翻过回血（weight 上升）', `2 → ${after1.weight}`);
  eq(st1.recent, ['e1', 'e2'], '③ 本轮念过的排队首，旧的留队尾去重');

  // 3.2 传单个字符串 id（非数组分支）
  const t2 = touchLife(ROOT, 'e2', {});
  eq(t2, { ok: true, touched: 1 }, '③ 字符串 id 也能命中');
  const st2 = loadLife(ROOT, {});
  eq(st2.recent, ['e2', 'e1'], '③ 再念 e2 排到队首，e1 顺延');

  // 3.3 空 ids → 不碰库，touched 0
  const t3 = touchLife(ROOT, [], {});
  eq(t3, { ok: true, touched: 0 }, '③ 空 ids 返回 touched 0');

  // 3.4 查无此 id → touched 0，不新增条目
  const before = loadLife(ROOT, {}).episodes.length;
  const t4 = touchLife(ROOT, ['nope-id'], {});
  eq(t4, { ok: true, touched: 0 }, '③ 不存在的 id 命中 0');
  ok(loadLife(ROOT, {}).episodes.length === before, '③ 未命中不新增条目');
}

// ─────────────────────────────────────────────────────────
// 4. buildOverviewBlock：章节一览 + withRange 起止短日期
// ─────────────────────────────────────────────────────────
{
  const c1 = chapter('c1', '出门那阵子', '2026-11-01', '2026-11-20', 3, '推门、出门、自己走');
  const c2 = chapter('c2', '独居日子', '', '', 1, '一个人吃饭睡觉');
  save(ROOT, { episodes: [], chapters: [c1, c2] });

  // 4.1 带起止：短日期格式 MM-DD
  const ovRange = buildOverviewBlock(ROOT, { withRange: true });
  ok(ovRange.startsWith('【我这一路】'), '④ 一览有固定表头');
  ok(ovRange.includes('出门那阵子（11-01~11-20）'), '④ 章节带上起止短日期', ovRange);
  ok(ovRange.includes('独居日子'), '④ 缺起止的章节只留标题', ovRange);
  ok(!/（~）/.test(ovRange), '④ 缺起止不拼空括号', ovRange);

  // 4.2 默认不带起止（既有口径）
  const ovPlain = buildOverviewBlock(ROOT, {});
  ok(!ovPlain.includes('（11-01~11-20）'), '④ 默认不拼起止日期', ovPlain);

  // 4.3 空章节 → 空串
  const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'life-func-cov-empty-'));
  save(EMPTY, { episodes: [], chapters: [] });
  eq(buildOverviewBlock(EMPTY, {}), '', '④ 无章节返回空串');
  try { fs.rmSync(EMPTY, { recursive: true, force: true }); } catch { /* 测试临时目录清理失败不影响断言 */ }
}

// ─────────────────────────────────────────────────────────
// 5. listChapters / listEpisodes：章节列示、day/kind/chapterId 过滤、同天权重排序
// ─────────────────────────────────────────────────────────
{
  const d1 = ep('d1', 'first', '2026-11-01', 3, '第一次推门', '我第一次自己推开门走出去');
  const d2 = ep('d2', 'feeling', '2026-11-02', 2, '心里踏实', '一个人躺着，心里很踏实');
  const d3 = ep('d3', 'first', '2026-11-02', 1.5, '又推开门', '我又去推了那扇门');
  const c1 = chapter('c1', '出门那阵子', '2026-11-01', '2026-11-02', 2, '推门出门');
  save(ROOT, { episodes: [d1, d2, d3], chapters: [c1] });

  // 5.1 章节列示：字段齐全
  const chs = listChapters(ROOT, {});
  eq(chs.map((c) => c.id), ['c1'], '⑤ 列出章节 id');
  ok(chs[0].title === '出门那阵子' && chs[0].count === 2 && typeof chs[0].summary === 'string',
    '⑤ 章节字段齐全', JSON.stringify(chs[0]));

  // 5.2 按 day 过滤
  const byDay = listEpisodes(ROOT, { day: '2026-11-01' }, {});
  eq(byDay.map((e) => e.id), ['d1'], '⑤ 按 day 只留当天条目');

  // 5.3 按 kind 过滤
  const byKind = listEpisodes(ROOT, { kind: 'first' }, {});
  eq(byKind.map((e) => e.id), ['d3', 'd1'], '⑤ 按 kind 只留同类条目（新的在前）');

  // 5.4 chapterId 命中：按章节起止区间裁
  const byCh = listEpisodes(ROOT, { chapterId: 'c1' }, {});
  ok(byCh.length === 3, '⑤ 章节区间内条目全列出', `实际 ${byCh.length}`);

  // 5.5 chapterId 不存在 → []
  const noCh = listEpisodes(ROOT, { chapterId: 'nope' }, {});
  eq(noCh, [], '⑤ 章节不存在返回空数组');

  // 5.6 同天条目按权重降序；不同天按时间新→旧
  const all = listEpisodes(ROOT, { limit: 10 }, {});
  eq(all.map((e) => e.id), ['d2', 'd3', 'd1'], '⑤ 排序：新的在前，同天权重高的在前');

  // 5.7 limit 钳制
  const limited = listEpisodes(ROOT, { limit: 2 }, {});
  ok(limited.length <= 2, '⑤ 尊重 limit 上限', `实际 ${limited.length}`);
}

// ─────────────────────────────────────────────────────────
// 6. lifeStats / lifeGaps：空库指标 + 缺口判定
// ─────────────────────────────────────────────────────────
{
  const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'life-func-cov-stats-'));
  save(EMPTY, { episodes: [], chapters: [] });

  const st = lifeStats(EMPTY, {});
  eq(st.episodes, 0, '⑥ 空库 episodes 0');
  eq(st.chapters, 0, '⑥ 空库 chapters 0');
  eq(st.first, null, '⑥ 空库 first 为 null');
  eq(st.last, null, '⑥ 空库 last 为 null');
  eq(st.history, [], '⑥ 空库 history 为空');
  for (const k of Object.keys(KINDS)) ok(st.byKind[k] === 0, `⑥ byKind.${k} 为 0`);

  const g = lifeGaps(EMPTY, {});
  ok(g.ok === true, '⑥ gaps ok 为 true');
  ok(g.gaps.some((x) => x.kind === 'all' && /太薄/.test(x.need)), '⑥ 条目太少标记「整体太薄」', JSON.stringify(g.gaps));

  // 6.1 四类齐全且 ≥20 条 →  gaps 为空，note 说明够
  const full = fs.mkdtempSync(path.join(os.tmpdir(), 'life-func-cov-full-'));
  const episodes = [];
  const kinds = Object.keys(KINDS);
  for (let i = 0; i < 24; i++) {
    episodes.push(ep(`f${i}`, kinds[i % kinds.length], `2026-11-${String((i % 20) + 1).padStart(2, '0')}`, 3, `条目${i}`, `这是第 ${i} 条够分量的经历内容`));
  }
  save(full, { episodes, chapters: [] });
  const gf = lifeGaps(full, {});
  eq(gf.gaps, [], '⑥ 四类够量时 gaps 为空');
  ok(/四类都够/.test(gf.note), '⑥ 够量 note 说明', gf.note);

  try { fs.rmSync(EMPTY, { recursive: true, force: true }); } catch { /* 测试临时目录清理失败不影响断言 */ }
  try { fs.rmSync(full, { recursive: true, force: true }); } catch { /* 测试临时目录清理失败不影响断言 */ }
}

// ─────────────────────────────────────────────────────────
// 7. buildLifeBlock：非数组兜底；空输入空串
// ─────────────────────────────────────────────────────────
{
  eq(buildLifeBlock(null, {}), '', '⑦ 非数组 hits 返回空串');
  eq(buildLifeBlock(undefined, {}), '', '⑦ undefined hits 返回空串');
  eq(buildLifeBlock([], {}), '', '⑦ 空数组返回空串');

  const hits = [
    { kind: 'first', when: '2026-11-19', title: '第一次推门', feel: '' },
    { kind: 'feeling', when: '2026-11-20', title: '心里踏实', feel: '暖暖的' },
  ];
  const blk = buildLifeBlock(hits, {});
  ok(blk.startsWith('【我自己的经历】'), '⑦ 表头固定');
  ok(blk.includes('第一次推门') && blk.includes('心里踏实'), '⑦ 两条经历都进块', blk);
  ok(blk.includes('暖暖的'), '⑦ 情绪类带一句 feel', blk);
}

// ─────────────────────────────────────────────────────────
// 8. loadLife 读写兜底：文件不存在 / 坏 JSON / 空数组
// ─────────────────────────────────────────────────────────
{
  // 8.1 文件不存在
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'life-func-cov-load-'));
  const s1 = loadLife(fresh, {});
  ok(Array.isArray(s1.episodes) && s1.episodes.length === 0, '⑧ 缺文件兜底空 episodes');
  ok(Array.isArray(s1.chapters) && Array.isArray(s1.history) && Array.isArray(s1.recent),
    '⑧ 缺文件兜底各数组');

  // 8.2 坏 JSON
  const badFile = storeFile(fresh, {});
  fs.mkdirSync(path.dirname(badFile), { recursive: true });
  fs.writeFileSync(badFile, '{这不是合法JSON', 'utf8');
  const s2 = loadLife(fresh, {});
  ok(Array.isArray(s2.episodes) && s2.episodes.length === 0, '⑧ 坏 JSON 兜底空库');

  // 8.3 空数组显式落盘 → 读回仍是数组
  save(fresh, { episodes: [], chapters: [], history: [], recent: [] });
  const s3 = loadLife(fresh, {});
  eq(s3.episodes, [], '⑧ 空 episodes 读回为空数组');
  eq(s3.chapters, [], '⑧ 空 chapters 读回为空数组');

  try { fs.rmSync(fresh, { recursive: true, force: true }); } catch { /* 测试临时目录清理失败不影响断言 */ }
}

// 清理主假根
try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* 主假根清理失败不影响断言 */ }

// ── 汇总 ──
console.log(`\n${'='.repeat(50)}`);
console.log(`life-line-lib 函数级直测：${pass} PASS / ${fail} FAIL`);
if (fails.length) {
  console.log('\n失败明细：');
  for (const f of fails) console.log(`  ✗ ${f}`);
}
console.log('='.repeat(50));
process.exit(fail === 0 ? 0 : 1);
