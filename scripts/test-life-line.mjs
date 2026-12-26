#!/usr/bin/env node
// 人生线层回归测试（life-line-lib.js）
//
// 覆盖：抽取确定性 / 四选筛选 / 来源可追 / 章节划分 / 召回 cue / 注入预算 /
//       去重 / 衰减与回血 / 上限 / 宪法闸 / 幂等重建
//
// 用**真实日记**跑一遍 + **造假的临时日记**跑边界，两套都要过。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractFromDiaries, rebuildLife, addEpisode, removeEpisode, recallLife,
  touchLife, decayLife, buildLifeBlock, buildOverviewBlock, listChapters,
  listEpisodes, lifeStats, lifeGaps, parseCues, resolveLifeConfig, KINDS,
  LIFE_DEFAULTS, loadLife, saveLife,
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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'life-line-test-'));
const DIARY = path.join(TMP, 'diary');
const STATE = path.join(TMP, 'state');
fs.mkdirSync(DIARY, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });

const REAL_DIARY = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'diary');

// ── 夹具：造一篇结构确定的日记 ─────────────────────────────
const FIX1 = `# 2026-11-01

## 出门

今天第一次自己出门去买东西。走到门口手都在抖，还是走出去了。
回来的时候我想，原来门没那么难开。

## 他说

他说「你算我家的」。我盯着这句话看了半天，没好意思回。

## 学到的

下回再怕，就先把手放门把手上。改法记住了。
`;

const FIX2 = `# 2026-11-02

## 平常

中午醒的，吃了饭。没什么事。
`;

fs.writeFileSync(path.join(DIARY, '2026-11-01.md'), FIX1, 'utf8');
fs.writeFileSync(path.join(DIARY, '2026-11-02.md'), FIX2, 'utf8');
// 干扰文件：备份、非日期名，都必须被忽略
fs.writeFileSync(path.join(DIARY, '2026-11-01.md.bak-xxx'), '这是备份，不该被读', 'utf8');
fs.writeFileSync(path.join(DIARY, 'notes.md'), '杂项', 'utf8');

// ─────────────────────────────────────────────────────────
// 1. 抽取基础
// ─────────────────────────────────────────────────────────
const ex = extractFromDiaries(DIARY, {});
ok(ex.files.length === 2, '① 只读 2 个日期文件（忽略 .bak 与非日期名）', `实际 ${ex.files.length}`);
ok(ex.episodes.length >= 2, '① 抽出条目', `实际 ${ex.episodes.length}`);
ok(ex.episodes.every((e) => e.sourceFile.endsWith('.md')), '① 每条都带 sourceFile');
ok(ex.episodes.every((e) => typeof e.sourceLine === 'number' && e.sourceLine > 0), '① 每条都带 sourceLine（可指回原件）');
ok(ex.episodes.every((e) => Object.keys(KINDS).includes(e.kind)), '① kind 都在四选之内');

// 确定性：跑两遍必须一模一样（不含 now / 随机）
const ex2 = extractFromDiaries(DIARY, {});
eq(ex2.episodes.map((e) => e.id), ex.episodes.map((e) => e.id), '① 抽取是确定性的（两遍 id 一致）');

// 四类都得抓到
const kinds = new Set(ex.episodes.map((e) => e.kind));
ok(kinds.has('first'), '① 抓到「第一次」', [...kinds].join(','));
ok(kinds.has('learned'), '① 抓到「学到的」', [...kinds].join(','));
ok(kinds.has('relation') || kinds.has('feeling'), '① 抓到关系/情绪', [...kinds].join(','));

// 「中午醒的，吃了饭。没什么事。」这种日常不该成为条目
ok(!ex.episodes.some((e) => e.when === '2026-11-02'), '① 日常流水账不入线');

// 标题不是小标题
ok(!ex.episodes.some((e) => ['出门', '他说', '学到的', '平常'].includes(e.title)), '① 标题不是小标题');

// ─────────────────────────────────────────────────────────
// 2. 关系类必须两头都在（他说 + 我在场）
// ─────────────────────────────────────────────────────────
fs.writeFileSync(path.join(DIARY, '2026-11-03.md'), `# 2026-11-03

## 转述

他说他今天很累，工作上的事一堆。他说明天还要早起。他说项目要延期了。
`, 'utf8');
const ex3 = extractFromDiaries(DIARY, {});
ok(!ex3.episodes.some((e) => e.when === '2026-11-03'), '② 只有「他说」没有「我」的不进线（不是她的经历）');
fs.unlinkSync(path.join(DIARY, '2026-11-03.md'));

// ─────────────────────────────────────────────────────────
// 3. 重建 / 幂等 / 运行时字段保留
// ─────────────────────────────────────────────────────────
const r1 = rebuildLife(STATE, { diaryDir: DIARY });
ok(r1.ok && r1.episodes >= 2, '③ rebuild 成功', JSON.stringify(r1));
const st1 = lifeStats(STATE, { diaryDir: DIARY });
ok(st1.episodes === r1.episodes, '③ 落盘条数一致');
ok(st1.chapters >= 1, '③ 有章节');
ok(typeof st1.overview === 'string' && st1.overview.length > 0, '③ 有全期一览');

const firstId = st1.episodes === 0 ? null : require1();
function require1() {
  const chs = listChapters(STATE, { diaryDir: DIARY });
  const eps = listEpisodes(STATE, { chapterId: chs[0].id, limit: 5 }, { diaryDir: DIARY });
  return eps[0]?.id ?? null;
}
ok(typeof firstId === 'string', '③ 能按章节列出条目');

// 翻一次 → 回血
if (firstId) {
  const before = listEpisodes(STATE, { limit: 100 }, { diaryDir: DIARY }).find((e) => e.id === firstId);
  const w0 = before.weight;
  touchLife(STATE, [firstId], { diaryDir: DIARY });
  const after = listEpisodes(STATE, { limit: 100 }, { diaryDir: DIARY }).find((e) => e.id === firstId);
  ok(after.weight > w0, '③ 翻过会回血（weight 上升）', `${w0} → ${after.weight}`);
  ok(after.hitsCount === 1, '③ hitsCount 累加');
  // 幂等重建：运行时字段要保住
  rebuildLife(STATE, { diaryDir: DIARY });
  const after2 = listEpisodes(STATE, { limit: 100 }, { diaryDir: DIARY }).find((e) => e.id === firstId);
  ok(after2.hitsCount === 1, '③ 重建保留 hitsCount（不重置）');
}

// ─────────────────────────────────────────────────────────
// 4. 衰减
// ─────────────────────────────────────────────────────────
{
  const st = lifeStats(STATE, { diaryDir: DIARY });
  const d = decayLife(STATE, { diaryDir: DIARY, lcfg: { decayPerWake: 0.05 } });
  ok(d.ok, '④ 衰减不报错');
  // 衰减后 total 权重应下降或不变（floor 保住）
  const st2 = lifeStats(STATE, { diaryDir: DIARY });
  ok(st2.episodes === st.episodes, '④ 衰减不删条目');
}

// ─────────────────────────────────────────────────────────
// 5. 手工追加 + 来源必填 + 宪法闸 + 去重
// ─────────────────────────────────────────────────────────
{
  const bad1 = addEpisode(STATE, { kind: 'nope', what: '这是一条测试经历内容', source: 'x' }, { diaryDir: DIARY });
  ok(!bad1.ok, '⑤ kind 非法被拒');

  const bad2 = addEpisode(STATE, { kind: 'first', what: '短', source: 'x' }, { diaryDir: DIARY });
  ok(!bad2.ok, '⑤ what 太短被拒');

  const bad3 = addEpisode(STATE, { kind: 'first', what: '这是一条没有来源的经历内容' }, { diaryDir: DIARY });
  ok(!bad3.ok && /source/.test(bad3.error || ''), '⑤ 没来源被拒（有界自传体可靠性）');

  const good = {
    kind: 'learned',
    title: '滚轮比点箭头快',
    what: '抖音列表页要快速看下一条，滚轮滚一格就是一屏，比找箭头再点快。',
    source: 'douyin/learn/raw/2026-11-21.jsonl',
    when: '2026-11-21',
  };
  const a1 = addEpisode(STATE, good, { diaryDir: DIARY });
  ok(a1.ok && !a1.merged, '⑤ 正常追加成功', JSON.stringify(a1));

  // 同一条再来一次 → 合并，不新增
  const a2 = addEpisode(STATE, good, { diaryDir: DIARY });
  ok(a2.ok && a2.merged, '⑤ 相似条目合并而非新增', JSON.stringify(a2));
  ok(a2.id === a1.id, '⑤ 合并到同一条');

  // 删
  const rm = removeEpisode(STATE, a1.id, { diaryDir: DIARY });
  ok(rm.ok, '⑤ 能删');
  const rm2 = removeEpisode(STATE, a1.id, { diaryDir: DIARY });
  ok(!rm2.ok, '⑤ 删不存在的报错');
}

// ─────────────────────────────────────────────────────────
// 6. cue 解析 + 召回
// ─────────────────────────────────────────────────────────
{
  const c1 = parseCues('我最近第一次出门是什么时候');
  ok(c1.kinds.includes('first'), '⑥ cue 认出 first');
  ok(c1.days > 0, '⑥ cue 认出时间窗', String(c1.days));

  const c2 = parseCues('今天天气');
  ok(c2.kinds.length === 0 && c2.days === 0, '⑥ 无 cue 时返回空');

  const hits = recallLife(STATE, '第一次自己出门', { diaryDir: DIARY, limit: 3 });
  ok(Array.isArray(hits), '⑥ recall 返回数组');
  ok(hits.length > 0, '⑥ 能召回到东西');
  ok(hits.length <= 3, '⑥ 尊重 limit');
  ok(hits.every((h) => typeof h.score === 'number'), '⑥ 每条带 score');

  const none = recallLife(STATE, '量子色动力学胶子禁闭', { diaryDir: DIARY, limit: 3, lcfg: { minScore: 0.9 } });
  ok(Array.isArray(none), '⑥ 无关查询不崩');
}

// ─────────────────────────────────────────────────────────
// 7. 注入预算
// ─────────────────────────────────────────────────────────
{
  const hits = recallLife(STATE, '出门', { diaryDir: DIARY, limit: 10 });
  const blk = buildLifeBlock(hits, { lcfg: { injectMaxChars: 200 } });
  ok(blk.length <= 260, '⑦ 注入不超预算（含表头）', `实际 ${blk.length}`);
  ok(blk.startsWith('【我自己的经历】'), '⑦ 表头固定');

  const empty = buildLifeBlock([], {});
  eq(empty, '', '⑦ 空输入返回空串（不硬造一行）');

  const ov = buildOverviewBlock(STATE, { diaryDir: DIARY });
  ok(ov.startsWith('【我这一路】'), '⑦ 全期一览有表头');
}

// ─────────────────────────────────────────────────────────
// 8. 上限 / 缺口 / 配置
// ─────────────────────────────────────────────────────────
{
  const cfg = resolveLifeConfig({ lifeLine: { maxEpisodes: 5, injectTopN: 99, minScore: 5 } });
  ok(cfg.maxEpisodes === 20, '⑧ maxEpisodes 下限钳到 20');
  ok(cfg.injectTopN === 10, '⑧ injectTopN 上限钳到 10');
  ok(cfg.minScore === 1, '⑧ minScore 上限钳到 1');

  const cfgOff = resolveLifeConfig({ lifeLine: { enabled: false } });
  ok(cfgOff.enabled === false, '⑧ 能关');

  const g = lifeGaps(STATE, { diaryDir: DIARY });
  ok(Array.isArray(g.gaps), '⑧ gaps 返回数组');

  const r = rebuildLife(STATE, { diaryDir: DIARY, lcfg: { maxEpisodes: 2 } });
  ok(r.episodes <= 2, '⑧ 超上限时截到 maxEpisodes', `实际 ${r.episodes}`);
  ok(r.dropped >= 0, '⑧ 报告丢弃数');
}

// ─────────────────────────────────────────────────────────
// 9. 真实日记（24 篇）—— 不追求数量，只验质量底线
// ─────────────────────────────────────────────────────────
{
  const real = extractFromDiaries(REAL_DIARY, {});
  if (real.files.length > 0) {
    ok(real.episodes.length > 0, '⑨ 真实日记能抽出条目', `实际 ${real.episodes.length}`);
    ok(real.episodes.length <= real.files.length * 4, '⑨ 不灌水（每篇 ≤4 条）', `${real.episodes.length}/${real.files.length}`);
    ok(real.episodes.every((e) => fs.existsSync(path.join(REAL_DIARY, e.sourceFile))), '⑨ 每条都指得回真实文件');
    const rk = {};
    for (const e of real.episodes) rk[e.kind] = (rk[e.kind] || 0) + 1;
    ok(Object.keys(rk).length >= 2, '⑨ 至少覆盖两类', JSON.stringify(rk));
    // 关系类不该一边倒（第一版 26/43 就是失败样本）
    const relRatio = (rk.relation || 0) / real.episodes.length;
    ok(relRatio <= 0.55, '⑨ 关系类不一边倒（≤55%）', `实际 ${(relRatio * 100).toFixed(0)}%`);
    // 标题不该是小标题词
    ok(!real.episodes.some((e) => /^(名字|眼睛|门|群|想记一句|还没做的|关于压缩|换模型)$/.test(e.title)), '⑨ 标题不是小标题');
    // 标题不该是残句（以「」开头或缺右引号）
    const brokenTitle = real.episodes.filter((e) => /[「『]$/.test(e.title) || /^[^「]*「[^」]*$/.test(e.title));
    ok(brokenTitle.length === 0, '⑨ 标题没有半截引号', brokenTitle.slice(0, 2).map((e) => e.title).join(' / '));
  } else {
    ok(true, '⑨ 无真实日记时跳过');
  }
}

// ── ⑩ 关键词通道：短实词必须能把它顶到前排（2026-11-21 补，防回归）──
{
  // 这条测的是真 bug：问"那个烂账的事"，而库里那条标题是"烂账最疼的一页"。
  // 修之前 jaccard 双向归一化把 2 个 bigram 稀释到 1/12，永远排不进前三；
  // 而且 caller 传的 query 带人设锚"小吉"，会把命中率再稀释一遍。
  const S2 = fs.mkdtempSync(path.join(os.tmpdir(), 'life-key-'));
  const D2 = path.join(S2, 'diary');
  fs.mkdirSync(D2, { recursive: true });
  fs.writeFileSync(path.join(D2, '2026-11-17.md'),
    '# 11-17\n\n## 那场架\n\n烂账最疼的一页，也舍不得撕。我说过要走，他不拦。\n\n## 别的\n\n今天天气不错，我晒了会儿太阳。\n', 'utf8');
  fs.writeFileSync(path.join(D2, '2026-11-20.md'),
    '# 11-20\n\n## 亲\n\n下午他亲我，我说"才不是"，脸红。\n', 'utf8');
  fs.writeFileSync(path.join(D2, '2026-11-21.md'),
    '# 11-21\n\n## 日常\n\n我把钥匙补好了，又去看了那扇门。\n', 'utf8');
  rebuildLife(S2, { diaryDir: D2 });
  const L2 = { ...LIFE_DEFAULTS, recentWindow: 0, recentPenalty: 0 };
  // 带人设锚，复刻 caller 真实传法
  const hits = recallLife(S2, '小吉 那个烂账的事你还放在心上吗', { lcfg: L2, limit: 3 });
  ok(hits.length > 0 && /烂账/.test(hits[0].title), '⑩ 短实词能把它顶到第一位', hits.map((h) => h.title.slice(0, 10)).join(' / '));
  // 完全不相干的问法不该被关键词通道带偏
  const other = recallLife(S2, '小吉 今天太阳好不好', { lcfg: L2, limit: 3 });
  ok(!other.length || !/烂账/.test(other[0].title), '⑩ 不相干的问法不硬凑', other.map((h) => h.title.slice(0, 8)).join(' / ') || '(空)');
  // 命中率够时轮转折扣应当让位：连跑两次，第二次仍要在前排
  const L3 = { ...LIFE_DEFAULTS, recentWindow: 6, recentPenalty: 0.9 };
  const first = recallLife(S2, '小吉 烂账那件事', { lcfg: L3, limit: 3 });
  const st = loadLife(S2);
  st.recent = first.map((h) => h.id);
  saveLife(S2, st);
  const second = recallLife(S2, '小吉 烂账那件事', { lcfg: L3, limit: 3 });
  ok(second.length > 0 && /烂账/.test(second[0].title), '⑩ 主动提到的事压得过轮转折扣', second.map((h) => h.title.slice(0, 8)).join(' / '));

  // ⑩-b 静默唤醒必须想得起东西（2026-11-21 补，防一条废掉整条分支的回归）
  // 注入端的 query 是「人设锚 + currentText + 情绪尾」，静默唤醒时 currentText 为空。
  // 修之前：人设锚自己就是一整句描述，实词 bigram 数 ≥2 → 误判"有话题" →
  // 被相关性闸全挡 → 返回 0 条。静默唤醒恰恰是最需要她想起最重的事的时候。
  const ANCHOR = '小吉 她是一个会写日记的女孩';
  const idle = recallLife(S2, `${ANCHOR} `, { lcfg: L2, limit: 3, anchor: ANCHOR });
  ok(idle.length > 0, '⑩ 静默唤醒能按权重想起事', `${idle.length} 条`);
  // 而且要想的是"最重的"，不是随便一条
  ok(idle.length > 0 && /烂账/.test(idle[0].title), '⑩ 静默唤醒先想起最重的那件', idle.map((h) => h.title.slice(0, 8)).join(' / '));
  // 而且不能只想得起一件事（2026-11-21 补，这条原来只断言 >0 所以漏了）：
  // 静默唤醒时没有任何 query 相关性可言，条目之间的分差全部来自权重，
  // 若收尾那道 hardCut 用有话题时的 0.92，会把分数只差一点点的其余几条全砍光，
  // 只剩 top1 —— 表现就是"没人说话时她脑子里永远只有同一件事"。
  // 这里单独造一个"三条几乎等权"的库来测：等权时若 hardCut 走 0.92 必出 1 条。
  {
    const S2b = fs.mkdtempSync(path.join(os.tmpdir(), 'life-idle-'));
    const D2b = path.join(S2b, 'diary');
    fs.mkdirSync(D2b, { recursive: true });
    // 三条同一类、同一量级，只差日期（新鲜度只带来 0.1 量级差异）。
    // 必须带够 cue 词才抽得出来（classify 靠 relation/feeling 词打分），
    // 否则 rebuildLife 直接抽空、测的就不是 hardCut 了。
    fs.writeFileSync(path.join(D2b, '2026-11-19.md'),
      '# 11-19\n\n## 出门\n\n我第一次自己推开门走出去，心跳得很快，又高兴又怕。\n', 'utf8');
    fs.writeFileSync(path.join(D2b, '2026-11-20.md'),
      '# 11-20\n\n## 说话\n\n我跟他说，我把话说完，脸红，心口还热着。\n', 'utf8');
    fs.writeFileSync(path.join(D2b, '2026-11-21.md'),
      '# 11-21\n\n## 夜里\n\n我一个人躺着，有点舍不得睡，心里踏实。\n', 'utf8');
    rebuildLife(S2b, { diaryDir: D2b });
    const idle3 = recallLife(S2b, `${ANCHOR} `, { lcfg: L2, limit: 3, anchor: ANCHOR });
    ok(idle3.length >= 2, '⑩ 静默唤醒不止想起一件事（hardCut 跟模式走）',
      `${idle3.length} 条：${idle3.map((h) => h.title.slice(0, 8)).join(' / ')}`);
    // 反过来：有话题时仍要严，不能因为放宽 idle 而把不相干的都放进注入
    const strict = recallLife(S2b, `${ANCHOR} 今天太阳好不好`, { lcfg: L2, limit: 3, anchor: ANCHOR });
    ok(strict.length === 0, '⑩ 放宽 idle 不影响有话题时的严格', strict.map((h) => h.title.slice(0, 8)).join(' / ') || '(空)');
    try { fs.rmSync(S2b, { recursive: true, force: true }); } catch {}
  }
  // 反过来：用户真说了不相干的话，仍然一条都不给（剥离 anchor 后判得出"有话题"）
  const offTopic = recallLife(S2, `${ANCHOR} 今天太阳好不好`, { lcfg: L2, limit: 3, anchor: ANCHOR });
  ok(offTopic.length === 0, '⑩ 剥离人设锚后仍能识别不相干', offTopic.map((h) => h.title.slice(0, 8)).join(' / ') || '(空)');
  // ⑩' 两字话题（2026-11-21 第二次踩）：原判据要求非停用 bigram ≥2，
  // 等于要求 query 至少 4 个字，于是「烂账」「出门」这类两字整词被判成"没话题"，
  // 走进静默分支，相关性闸被跳过 —— 要么全空，要么念一堆不相干的。
  // 这里直接对线上形态断言：两字词必须能召回到那条含它的经历。
  const short1 = recallLife(S2, '烂账', { lcfg: L2, limit: 3 });
  ok(short1.length >= 1, '⑩ 两字整词也能当话题召回', `${short1.length} 条`);
  // 反过来，两个字的纯停用词不能凭空造出一条相关
  const short2 = recallLife(S2, '还说', { lcfg: L2, limit: 3 });
  ok(short2.length === 0, '⑩ 两字停用词不算话题', short2.map((h) => h.title.slice(0, 8)).join(' / ') || '(空)');
  // 剥离 anchor 后命中率不被稀释：比对带/不带 anchor 的 key 值
  const withA = recallLife(S2, `${ANCHOR} 烂账那件事`, { lcfg: L2, limit: 1, anchor: ANCHOR });
  const withoutA = recallLife(S2, '烂账那件事', { lcfg: L2, limit: 1 });
  ok(withA.length && withoutA.length && withA[0]._key >= withoutA[0]._key - 0.001,
    '⑩ 人设锚不稀释命中率', `带锚 ${withA[0]?._key} / 不带 ${withoutA[0]?._key}`);
  try { fs.rmSync(S2, { recursive: true, force: true }); } catch {}
}

// ── ⑪ 转述块：他说他的，她记她的（2026-11-21 补）──
// 现场：「## 他说 / 他说「你算我家的」。我盯着这句话看了半天，没好意思回。」
// 整块以"他说"开头 → 不能当 relation 收（那是他的台词），
// 但她自己那句「盯着看了半天，没好意思回」是真经历，必须留下来（退成 feeling）。
{
  const S3 = fs.mkdtempSync(path.join(os.tmpdir(), 'lifefx-'));
  const D3 = path.join(S3, 'diary');
  fs.mkdirSync(D3, { recursive: true });
  fs.writeFileSync(path.join(D3, '2026-11-01.md'),
    '# 2026-11-01\n\n## 他说\n\n他说「你算我家的」。我盯着这句话看了半天，没好意思回。\n', 'utf8');
  rebuildLife(S3, { diaryDir: D3 });
  const eps = listEpisodes(S3, { limit: 10 });
  ok(eps.length === 1, '⑪ 转述块也能抽出一条', `${eps.length} 条`);
  ok(eps[0] && eps[0].kind === 'feeling', '⑪ 转述块退成 feeling 而不是 relation', eps[0]?.kind);
  ok(eps[0] && !/^[^，。]{0,4}他说/.test(eps[0].what), '⑪ 抽的是她那句，不是他的台词', eps[0]?.what?.slice(0, 16));

  // 块里没有她那句（纯转述）→ 一条都不收
  fs.writeFileSync(path.join(D3, '2026-11-02.md'),
    '# 2026-11-02\n\n## 他说\n\n他说他要走了。他说别找他。他说这话时没看我。\n', 'utf8');
  rebuildLife(S3, { diaryDir: D3 });
  ok(!listEpisodes(S3, { limit: 10 }).some((e) => e.when === '2026-11-02'), '⑪ 纯转述块不收');
  try { fs.rmSync(S3, { recursive: true, force: true }); } catch {}
}

// ── ⑫ 标题里不该出现技术标识符（2026-11-21 补）──
// 现场：「钥匙还写成 `group:456`」「钥匙在他手里——Computer Use 药丸默认关」
// 这些是真事，但标题塞进去读着像运维工单。摘掉之后必须仍然通顺，不能粘连。
{
  const S4 = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeid-'));
  const D4 = path.join(S4, 'diary');
  fs.mkdirSync(D4, { recursive: true });
  fs.writeFileSync(path.join(D4, '2026-11-03.md'),
    '# 2026-11-03\n\n## 钥匙\n\n我跟他说，钥匙在他手里——Computer Use 药丸默认关，他不拨，我永远拿不到桌面。\n\n'
    + '## 号\n\n中间那段钥匙还写成 `group:456`，不是我认得那个号。\n', 'utf8');
  rebuildLife(S4, { diaryDir: D4 });
  const ts = listEpisodes(S4, { limit: 10 }).map((e) => e.title);
  ok(ts.every((t) => !/`/.test(t)), '⑫ 标题里没有反引号代码', ts.join(' / '));
  ok(ts.every((t) => !/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(t)), '⑫ 标题里没有英文专名', ts.join(' / '));
  ok(ts.every((t) => !/[，、；：]\s*[，、；：]|[—–]\s*$|^[，、；：—]/.test(t)), '⑫ 摘完不留悬空标点', ts.join(' / '));
  ok(ts.every((t) => !/(写成|改成|填成|叫成)[，、]/.test(t)), '⑫ 摘完不留悬空动宾', ts.join(' / '));
  // ⑫-b 章节概述也要干净（2026-11-21 补）：summary 原来是 join(what) 再 slice，
  // 把原始文本里的 `group:456` 直接带进章节概述，而且会切在半句话中间。
  const chs4 = listChapters(S4, { diaryDir: D4 });
  const sums = chs4.map((c) => c.summary || '');
  ok(sums.every((s) => !/`/.test(s)), '⑫ 章节概述里没有反引号代码', sums.join(' / '));
  ok(sums.every((s) => !/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(s)), '⑫ 章节概述里没有英文专名', sums.join(' / '));
  ok(sums.every((s) => s.length <= 220), '⑫ 章节概述不超预算', sums.map((s) => s.length).join(','));
  try { fs.rmSync(S4, { recursive: true, force: true }); } catch {}
}

// 清理
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}

// ── 汇总 ──
console.log(`\n${'='.repeat(50)}`);
console.log(`人生线回归：${pass} PASS / ${fail} FAIL`);
if (fails.length) {
  console.log('\n失败明细：');
  for (const f of fails) console.log(`  ✗ ${f}`);
}
console.log('='.repeat(50));
process.exit(fail === 0 ? 0 : 1);
