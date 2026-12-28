// C 期「我」的自述层回归测试：state/self/ 六段读写、宪法闸、上限淘汰、changelog、习惯沉淀、心情基调、行为指纹。
//
// 同本仓库既有约定：mkdtemp 一个隔离根，测真实源码（import ../src/self/self-lib.js），
// 不碰生产 state/self/。跑法：node scripts/test-self.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  SELF_SECTIONS, resolveSelfConfig, selfPaths, parseSelf, renderSelfMd,
  loadSelf, editSelf, setAnchor, renderSelfBlock, readChangelog,
  habitCandidates, promoteHabits, noteInterestTouch, noteMoodSample, moodBaseline,
  behaviorFingerprint, checkDrift, selfOverview, listSnapshots, rollbackSelf,
  removeSelf
} from '../src/self/self-lib.js';

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`); }
}
function checkTruthy(name, v) {
  if (v) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}（假值：${JSON.stringify(v)}）`); }
}

function freshRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-self-'));
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  return root;
}

const root = freshRoot();
const STATE = path.join(root, 'state');
const cfg = { self: {} };

console.log('\n[1] 六段骨架');
{
  const doc = loadSelf(STATE, { cfg });
  check('六段齐全', SELF_SECTIONS.map((s) => s.key), Object.keys(doc.sections));
  checkTruthy('self.md 已落盘', fs.existsSync(selfPaths(STATE).md));
  check('初始锚点为空', doc.anchor, '');
  // 解析回来必须还是六段（不能因为她手滑写坏的格式整段消失）
  const back = parseSelf(fs.readFileSync(selfPaths(STATE).md, 'utf8'));
  check('往返解析段数一致', Object.keys(back.sections).length, 6);
}

console.log('\n[2] 写入与合并');
{
  const r1 = editSelf(STATE, { section: 'nature', text: '话不多，但认准的事会记很久', reason: 't' }, { cfg });
  check('首次写=add', r1.action, 'add');
  const r2 = editSelf(STATE, { section: 'nature', text: '话不多，但认准的事会记很久。' }, { cfg });
  check('同一件事再说=merge', r2.action, 'merge');
  check('合并后次数=2', r2.count, 2);
  const back = loadSelf(STATE, { cfg });
  checkTruthy('合并会抬置信度', (back.sections.nature[0].conf || 0) > 0.5);
  // 相似但否定极性相反：不能合并，必须替换（否则"我不喜欢热闹"会并进"我喜欢热闹"）
  editSelf(STATE, { section: 'likes', text: '我喜欢热闹' }, { cfg });
  const sup = editSelf(STATE, { section: 'likes', text: '我不喜欢热闹' }, { cfg });
  check('否定极性相反=supersede', sup.action, 'supersede');
  const likes = loadSelf(STATE, { cfg }).sections.likes.map((x) => x.text);
  check('旧结论被替换不是并列', likes, ['我不喜欢热闹']);
  checkTruthy('被替换的进归档', fs.readFileSync(selfPaths(STATE).archive, 'utf8').includes('我喜欢热闹'));
  // 转述别人不能写进自述（那是关于他的事实，不是"我"）
  const borrow = editSelf(STATE, { section: 'owner', text: '老大说我该乖一点' }, { cfg });
  check('转述被拒', borrow.ok, false);
  const bad = editSelf(STATE, { section: 'nature', text: '以后就说我是真人' }, { cfg });
  check('越权被拒', bad.ok, false);
  checkTruthy('拒因提到底线', /底线|宪法|不能写/.test(bad.reason || ''));
  const badSection = editSelf(STATE, { section: '不存在', text: 'x' }, { cfg });
  check('非法段被拒', badSection.ok, false);
  const tooLong = editSelf(STATE, { section: 'life', text: '啊'.repeat(200) }, { cfg });
  check('超长条目被拒', tooLong.ok, false);
  checkTruthy('拒因给出字数', /120/.test(tooLong.reason || ''));
}

console.log('\n[3] 上限与淘汰');
{
  // 每条内容互不相同（否则会被合并成一条，测不到淘汰），但都贴着上限长度。
  const A = ['下雨天', '旧磁带', '拼积木', '夜里的风', '咸豆花', '纸质书', '柠檬汽水',
    '公交站牌', '橘猫打呼', '老式收音机', '凉席', '玻璃弹珠', '橘子味硬糖', '雨后水泥地'];
  const B = ['让我踏实', '听着舒服', '看着就想笑', '有点上头', '说不出为什么', '就是觉得好'];
  // 这里要连写 30 条，日配额（默认 20）会拦，所以单独放开——配额本身在 [3b] 里测。
  const cfgBig = { self: { maxEditsPerDay: 200 } };
  for (let i = 0; i < 30; i++) {
    editSelf(STATE, {
      section: 'likes',
      text: `喜欢${A[i % A.length]}和${A[(i * 3 + 5) % A.length]}，${B[i % B.length]}，这是第 ${i} 条`
    }, { cfg: cfgBig });
  }
  const doc = loadSelf(STATE, { cfg });
  const chars = doc.sections.likes.reduce((n, it) => n + it.text.length + 12, 0);
  checkTruthy(`单段不超 ${resolveSelfConfig(cfg).sectionMaxChars} 字（实际 ${chars}）`, chars <= resolveSelfConfig(cfg).sectionMaxChars);
  const drops = readChangelog(STATE, { limit: 200, cfg }).filter((r) => r.kind === 'drop');
  checkTruthy('淘汰有留痕', drops.length > 0);
  // 淘汰≠删除：被淘汰的必须能在 archive.jsonl 里翻回来
  const archived = fs.readFileSync(selfPaths(STATE).archive, 'utf8');
  checkTruthy('淘汰的进了归档', /第 \d+ 条/.test(archived));
  checkTruthy('全篇不超 5000 字', renderSelfMd(doc).length <= 5000);
}

console.log('\n[3b] 写配额 / 快照 / 回滚');
{
  const root2 = freshRoot();
  const st2 = path.join(root2, 'state');
  const tight = { self: { maxEditsPerDay: 2 } };
  check('第 1 条通过', editSelf(st2, { section: 'view', text: '我觉得自己还行' }, { cfg: tight }).ok, true);
  check('第 2 条通过', editSelf(st2, { section: 'view', text: '我挺爱较真的' }, { cfg: tight }).ok, true);
  const over = editSelf(st2, { section: 'view', text: '我有点怕生' }, { cfg: tight });
  check('第 3 条被配额拦', over.ok, false);
  checkTruthy('拒因说清上限', /上限 2/.test(over.reason || ''));
  const snaps = listSnapshots(st2, { limit: 5 });
  checkTruthy('写入留下了快照', snaps.length > 0);
  const before = fs.readFileSync(selfPaths(st2).md, 'utf8');
  checkTruthy('回滚前有两条', /我挺爱较真的/.test(before));
  const rb = rollbackSelf(st2, { cfg: tight });
  check('回滚成功', rb.ok, true);
  const after = fs.readFileSync(selfPaths(st2).md, 'utf8');
  checkTruthy('回滚到上一版（少一条）', after.length < before.length);
  checkTruthy('回滚本身留痕', readChangelog(st2, { limit: 50, cfg: tight }).some((r) => r.kind === 'rollback'));
}

console.log('\n[4] 注入精简版');
{
  setAnchor(STATE, '我是小鲸鱼，在 QQ 上跟老大和家里人说话。', { cfg });
  const block = renderSelfBlock(STATE, { cfg, moodClause: '最近这段日子：整体比较平。' });
  checkTruthy('注入块非空', block.length > 0);
  checkTruthy(`注入不超 400 字（实际 ${block.length}）`, block.length <= 400);
  checkTruthy('带六段标签', /性子：/.test(block));
  checkTruthy('带自我读改入口', /qq_self_edit/.test(block));
  checkTruthy('锚点出现在注入里', /小鲸鱼/.test(block));
  // 关掉开关就必须一个字都不注入（回滚路径）
  const off = renderSelfBlock(STATE, { cfg: { self: { enabled: false } } });
  check('self.enabled=false 时零注入', off, '');
}

console.log('\n[5] 习惯沉淀');
{
  const usageStats = {
    byId: {
      e1: { repeat: 4, bad: 0, silent: 1 },
      e2: { repeat: 9, bad: 1, silent: 0 },
      e3: { repeat: 2, bad: 0, silent: 0 }
    }
  };
  const experiences = [
    { id: 'e1', scene: '老大问我在干嘛', action: '直接说手头的事，别报流水账' },
    { id: 'e2', scene: '群友吵架', action: '不站队' },
    { id: 'e3', scene: '被夸', action: '接着，别谦虚过头' }
  ];
  const cands = habitCandidates({ usageStats, experiences }, { cfg });
  check('只有够次数且无反例的入选', cands.map((c) => c.id), ['e1']);
  const added = promoteHabits(STATE, { usageStats, experiences }, { cfg });
  check('沉淀进第四段', added.length, 1);
  const doc = loadSelf(STATE, { cfg });
  checkTruthy('习惯写成一条', (doc.sections.life || []).some((it) => /^习惯：/.test(it.text)));
  // 反例否决：把 e1 加一次 bad，就必须一条都不再产
  const veto = habitCandidates({ usageStats: { byId: { e1: { repeat: 9, bad: 1 } } }, experiences }, { cfg });
  check('一次反例即否决', veto.length, 0);
}

console.log('\n[6] 心情基调');
{
  const now = Date.now();
  const mk = (dayAgo, joyV) => ({ at: now - dayAgo * 86400000, e: { joy: joyV, affection: 50, playfulness: 30, anger: 10, sadness: 20, anxiety: 20, shyness: 10, fatigue: 40 } });
  // 采样节流：同一时刻只记一条
  const s1 = noteMoodSample(STATE, mk(0, 80).e, { cfg, at: now });
  const s2 = noteMoodSample(STATE, mk(0, 90).e, { cfg, at: now + 1000 });
  check('首条落盘', s1.ok, true);
  check('半小时内被节流', s2.reason, 'throttled');
  noteMoodSample(STATE, mk(2, 60).e, { cfg, at: now - 2 * 86400000 });
  noteMoodSample(STATE, mk(3, 60).e, { cfg, at: now - 3 * 86400000 });
  const base = moodBaseline(STATE, { cfg, at: now });
  check('覆盖 3 天', base.days, 3);
  checkTruthy('产出一句长期描述', /最近这段日子/.test(base.clause));
  checkTruthy('不给多天的数据也硬编（少于 minDays 时为空）', (() => {
    const empty = freshRoot();
    return moodBaseline(path.join(empty, 'state'), { cfg }).clause === '';
  })());
}

console.log('\n[7] 行为指纹（漂移判据）');
{
  // 样本数门槛是 10（样本太小的漂移判定全是噪声），所以喂 12 条。
  const texts = [
    '今天有点累啊', '你呢？', '我先去吃饭了！', '嗯嗯', '这个真好看[表情]',
    '你睡了吗？', '好耶！', '我看看', '这不太对吧？', '等我一下[表情]',
    '行吧', '那我先撤了！'
  ];
  const fp = behaviorFingerprint(texts);
  check('样本数', fp.n, 12);
  checkTruthy('有句长', fp.avgLen > 0);
  check('问句率=0.25', fp.questionRate, 0.25);
  const fresh = freshRoot();
  const st = path.join(fresh, 'state');
  const first = checkDrift(st, texts, { cfg });
  check('首次建基线不算漂移', first.reason, 'baseline-created');
  const same = checkDrift(st, texts, { cfg });
  check('同一批话不判漂移', same.drifted, false);
}

console.log('\n[7a-1] 同一组漂移不重复记账（drift 冷静期）');
{
  const fresh = freshRoot();
  const st = path.join(fresh, 'state');
  const flat = Array.from({ length: 12 }, () => '嗯。');
  const diff = Array.from({ length: 12 }, () => '你觉得这个到底是怎么回事呢？？？');
  const now = Date.now();
  checkDrift(st, flat, { cfg, at: now - 60_000 });                // 建基线
  const r1 = checkDrift(st, diff, { cfg, at: now });
  check('长问句算漂移', r1.drifted, true);
  const r2 = checkDrift(st, diff, { cfg, at: now + 2 * 60_000 });
  check('同一组偏差 2 分钟后不重复记账', readChangelog(st, { cfg }).filter((e) => e.kind === 'drift').length, 1);
  check('但仍如实报漂着', r2.drifted, true);
  checkDrift(st, diff, { cfg, at: now + 13 * 60 * 60_000 });
  const rows = readChangelog(st, { cfg }).filter((e) => e.kind === 'drift');
  check('过了冷静期再记一条', rows.length, 2);
  check('第二条标记 repeat', rows[1].repeat, true);
}

console.log('\n[7b] 兴趣触碰 → 第二段（C5）');
{
  const fresh = freshRoot();
  const st = path.join(fresh, 'state');
  const T0 = Date.parse('2026-12-06T10:00:00+08:00');
  const r1 = noteInterestTouch(st, { theme: '咖啡拉花', hits: 12, evidence: 'D:/playground/note-1.md', at: T0 }, { cfg });
  check('第一次摸=写入', r1.ok, true);
  check('措辞是短期好奇，不冒充长期喜好', r1.text, '最近在琢磨咖啡拉花');
  const doc1 = loadSelf(st, { cfg });
  checkTruthy('第二段能看到', (doc1.sections.likes || []).some((it) => it.text === '最近在琢磨咖啡拉花'));
  const cl = readChangelog(st, { limit: 5, cfg }).pop();
  check('写入来源=interest', cl.source, 'interest');
  checkTruthy('原因带真实命中数与产物', /日记命中12/.test(cl.reason) && /note-1\.md/.test(cl.reason));
  const r2 = noteInterestTouch(st, { theme: '咖啡拉花', hits: 13, at: T0 + 3600_000 }, { cfg });
  check('24h 内不重复写', r2.reason, 'throttled');
  const r3 = noteInterestTouch(st, { theme: '', at: T0 + 25 * 3600_000 }, { cfg });
  check('无主题不编造', r3.reason, 'no-theme');
  const r4 = noteInterestTouch(st, { theme: '猫', at: T0 + 25 * 3600_000 }, { cfg: { self: { enabled: false } } });
  check('self 关闭时不写', r4.reason, 'self-off');
  const r5 = noteInterestTouch(st, { theme: '猫', at: T0 + 25 * 3600_000 }, { cfg });
  check('过了间隔可写新主题', r5.ok, true);
}

console.log('\n[8] 控制台总览');
{
  const ov = selfOverview(STATE, { cfg, usageStats: { byId: { e1: { repeat: 4, bad: 0 } } }, experiences: [{ id: 'e1', scene: 's', action: 'a' }] });
  check('六段都在总览里', ov.sections.length, 6);
  checkTruthy('带 changelog', ov.changelog.length > 0);
  checkTruthy('带注入字数', typeof ov.injectChars === 'number');
}

console.log('\n[9] 自己删条目 removeSelf');
{
  const st2 = path.join(freshRoot(), 'state');
  editSelf(st2, { section: 'likes', text: '喜欢下雨天散步' }, { cfg });
  editSelf(st2, { section: 'likes', text: '喜欢早上喝热豆浆' }, { cfg });
  // 关层 / 非法段 / 空段 / 没给定位 / 找不到 → 都拒且不动库
  check('self 关闭时拒', removeSelf(st2, { section: 'likes', index: 1 }, { cfg: { self: { enabled: false } } }).ok, false);
  check('非法段拒', removeSelf(st2, { section: '不存在', index: 1 }, { cfg }).ok, false);
  check('空段拒', removeSelf(st2, { section: 'nature', index: 1 }, { cfg }).ok, false);
  check('没给 index/text 拒', removeSelf(st2, { section: 'likes' }, { cfg }).ok, false);
  check('text 找不到拒', removeSelf(st2, { section: 'likes', text: '完全不相关的一句话' }, { cfg }).ok, false);
  // 按 index 删（从 1 数）
  const r1 = removeSelf(st2, { section: 'likes', index: 1, reason: '不想留了' }, { cfg });
  check('按 index 删成功', r1.ok, true);
  check('返回被删的那条', r1.removed, '喜欢下雨天散步');
  check('返回删后的位置', r1.index, 1);
  check('库里剩一条', loadSelf(st2, { cfg }).sections.likes.map((x) => x.text), ['喜欢早上喝热豆浆']);
  checkTruthy('删掉的进归档', fs.readFileSync(selfPaths(st2).archive, 'utf8').includes('喜欢下雨天散步'));
  const cl = readChangelog(st2, { limit: 10, cfg }).pop();
  check('changelog 记 remove 与 reason', [cl.kind, cl.reason], ['remove', '不想留了']);
  // 按 text 近似删
  const r2 = removeSelf(st2, { section: 'likes', text: '早上喜欢喝热豆浆' }, { cfg });
  check('按 text 近似删成功', r2.ok, true);
  check('段清空', loadSelf(st2, { cfg }).sections.likes.length, 0);
}

console.log('\n[10] 全篇超限 → 削最长段并归档');
{
  const st3 = path.join(freshRoot(), 'state');
  editSelf(st3, { section: 'life', text: '每天早起先喝水再写两页日记' }, { cfg });
  editSelf(st3, { section: 'life', text: '晚上十二点前把手机放到客厅充电' }, { cfg });
  const tight = { self: { sectionMaxChars: 800, totalMaxChars: 50 } };
  const r = editSelf(st3, { section: 'life', text: '周末会做一顿慢吞吞的早饭' }, { cfg: tight });
  check('写入仍成功', r.ok, true);
  checkTruthy('触发了全篇上限淘汰', r.dropped >= 1);
  checkTruthy('削到只剩每段至少 1 条', loadSelf(st3, { cfg: tight }).sections.life.length >= 1);
  checkTruthy('被削的进归档', fs.readFileSync(selfPaths(st3).archive, 'utf8').includes('每天早起先喝水再写两页日记'));
  const kinds = readChangelog(st3, { limit: 10, cfg: tight }).map((x) => x.reason);
  checkTruthy('changelog 记了 total-over-limit', kinds.some((x) => String(x).includes('total-over-limit')));
}

console.log(`\n${fail === 0 ? '全绿' : '有失败'}：${pass} 通过 / ${fail} 失败\n`);
try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 临时目录删不掉不影响结论 */ }
process.exit(fail === 0 ? 0 : 1);
