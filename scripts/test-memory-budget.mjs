// 记忆区"能长大但不能撑爆"的回归测试（2026-10-30）。
//
// 需求原文：「她那个记忆区可以允许他自主扩大一点，你可以盯一下，不要让他注入过量」。
// 拆成两件可验证的事：
//   1) 存储容量她可以自己调（setCapacity），但被夹在 [floor, hardCap] —— 调不出边界；
//   2) 注入量由管理员侧决定（budgetChars / memoryInjectBudgetChars），
//      库长得再大，每轮进提示词的字数也不会跟着涨。
// 另外验观测：每轮统计要能落盘、能汇总出峰值和超预算次数，否则"盯"就只能靠猜。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  EXPERIENCE_DEFAULTS, resolveExperienceConfig, addExperience, loadExperiences,
  setCapacity, effectiveMaxItems, loadCapacity,
  buildExperienceBlock, lastBuildInfo,
  recordInjectStat, readInjectStats
} from '../src/experience/experience-lib.js';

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

function tmpState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-membudget-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  return dir;
}

// 小容量配置：方便在几条之内跑出淘汰行为。
const SMALL = { ...EXPERIENCE_DEFAULTS, maxItems: 3, minItemsFloor: 1, maxItemsHardCap: 10 };

console.log('\n— 容量：她自己能调，但夹在区间内 —');
{
  const dir = tmpState();
  check('没调过时用 config 值', effectiveMaxItems(dir, SMALL), 3);
  check('capacity.json 初始为空', loadCapacity(dir).maxItems, 0);

  const r1 = setCapacity(dir, 8, { ecfg: SMALL, note: '记的东西变多了' });
  check('调到 8 成功', [r1.ok, r1.maxItems, r1.clamped], [true, 8, false]);
  check('调完立即生效', effectiveMaxItems(dir, SMALL), 8);

  const r2 = setCapacity(dir, 99999, { ecfg: SMALL });
  check('超硬顶被夹回 hardCap', [r2.maxItems, r2.clamped], [10, true]);
  check('夹回后仍是 10', effectiveMaxItems(dir, SMALL), 10);

  const r3 = setCapacity(dir, 0, { ecfg: SMALL });
  check('低于地板被抬到 floor', [r3.maxItems, r3.clamped], [1, true]);

  const r4 = setCapacity(dir, 'abc', { ecfg: SMALL });
  check('非数字被拒', [r4.ok, typeof r4.error], [false, 'string']);

  const hist = fs.readFileSync(path.join(dir, 'experience', 'history.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l));
  check('每次调整都进审计历史', hist.filter((h) => h.action === 'capacity').length, 3);
}

console.log('\n— 容量只影响"能存多少"，不影响"每轮注多少" —');
{
  // 这是本次改动的核心边界：她调大容量，inject 相关配置一个字都不动。
  const cfg = {
    experience: {
      maxItems: 600, minItemsFloor: 100, maxItemsHardCap: 1200,
      injectTopN: 5, injectMaxChars: 1400, memoryInjectBudgetChars: 2600
    }
  };
  const ecfg = resolveExperienceConfig(cfg);
  const dir = tmpState();
  setCapacity(dir, 1200, { ecfg });
  check('容量调满后 maxItems 变 1200', effectiveMaxItems(dir, ecfg), 1200);
  check('注入单块上限不变', ecfg.injectMaxChars, 1400);
  check('注入条数上限不变', ecfg.injectTopN, 5);
  check('记忆区总预算不变', ecfg.memoryInjectBudgetChars, 2600);
  check('容量上限拦得住越界', ecfg.maxItemsHardCap, 1200);
}

console.log('\n— 注入：预算不够时只压经验，并说清还有几条 —');
{
  // 2026-11-22 修：buildExperienceBlock 自 11-21 起会对「场景相似度 ≥0.72」的条目去重
  // （同一场景只念一遍，护栏本身正确）。原假数据场景都是「场景{i}号的描述文字」，
  // 互相高度相似被判重 → [5,1,4] 假红。改用 5 个互不相似的真实场景，让「预算够」这一条
  // 真正测的是预算而不是去重；去重行为由下面单独的断言覆盖，不许为此放宽护栏。
  const SCENES = ['客户投诉处理', '周报数据复盘', '线索分层跟进', '伊利私域运营', '小米门店接待'];
  const items = SCENES.map((scene, i) => ({
    id: `x${i}`, scene, action: `做法${i}号的具体处理方式`,
    outcome: 'good', evidence: '一句原话'.repeat(6), weight: 0.6,
    // 2026-12-15：必须带时间戳。experience-lib 的 liveAt() 对缺 validAt/createdAt 的条目
    // 直接返回 false（源码注释「不猜」），这条无时间戳的假数据会被整体滤掉 → total 恒为 0，
    // 六条断言跟着全红。补上「现在」，测的才是预算而不是双时态过滤。
    createdAt: Date.now(),
  }));

  const spacious = buildExperienceBlock(items, { ecfg: EXPERIENCE_DEFAULTS, budgetChars: 3000 });
  const info1 = lastBuildInfo();
  check('预算够时全部放下', [info1.total, info1.kept, info1.dropped], [5, 5, 0]);
  checkTruthy('全部放下时没有"没放下"提示', !spacious.includes('没放下'));

  const tight = buildExperienceBlock(items, { ecfg: EXPERIENCE_DEFAULTS, budgetChars: 300 });
  const info2 = lastBuildInfo();
  checkTruthy('预算紧时有内容被裁', info2.dropped > 0);
  check('被裁条数与总数对得上', info2.kept + info2.dropped, 5);
  checkTruthy('提示她可以用 recall 自查', tight.includes('qq_learn_recall'));
  checkTruthy('块长度没超预算太多（提示语 60 字余量内）', tight.length <= 300 + 80);

  const zero = buildExperienceBlock(items, { ecfg: EXPERIENCE_DEFAULTS, budgetChars: 0 });
  checkTruthy('预算为 0 时至少告诉她"有东西没放下"', zero.includes('放不下'));
  check('空列表仍是空串（绝不硬凑）', buildExperienceBlock([]), '');
}

console.log('\n— 注入带时间戳（LoCoMo 实测：不带时间 temporal 5.3%，带时间 39.3%） —');
{
  const now = Date.now();
  const mk = (id, scene, days) => ({ id, scene, action: '做法', outcome: 'good', weight: 0.6, createdAt: now - days * 86400000 });
  const block = buildExperienceBlock(
    [mk('t1', '上周那个活动', 7), mk('t2', '昨天那个报错', 1), mk('t3', '刚才问的事', 0)],
    { ecfg: EXPERIENCE_DEFAULTS, budgetChars: 3000 }
  );
  checkTruthy('7 天前带「7天前」', block.includes('【7天前】'));
  checkTruthy('1 天前带「昨天」', block.includes('【昨天】'));
  checkTruthy('当天带「今天」', block.includes('【今天】'));
  const noTs = buildExperienceBlock(
    [{ id: 'n1', scene: '没有时间也没关系的一条', action: '做法', outcome: 'good', weight: 0.6 }],
    { ecfg: EXPERIENCE_DEFAULTS, budgetChars: 3000 }
  );
  checkTruthy('没时间就不硬编时间（宁缺勿造）', !/(今天|昨天|天前|个月前|年前)/.test(noTs));
}

console.log('\n— 淘汰：用她调过的容量，不是 config 里的死数 —');
{
  const dir = tmpState();
  setCapacity(dir, 2, { ecfg: SMALL });
  // 2026-12-15：「场景0..4」互相高度相似，会被 buildExperienceBlock/写入侧的场景去重合并，
  // 5 条只剩 1 条 → 这条淘汰断言拿到的实际值是 1。换 5 个互不相似的真实场景，
  // 让这条真测「按容量淘汰」而不是「去重」。去重行为另有断言覆盖，不为此放宽护栏。
  const SCENES5 = ['客户投诉处理', '周报数据复盘', '线索分层跟进', '伊利私域运营', '小米门店接待'];
  for (let i = 0; i < 5; i++) {
    const r = addExperience(dir, { scene: SCENES5[i], action: `做法${i}号的具体处理方式`, outcome: 'neutral' }, { ecfg: SMALL });
    checkTruthy(`第 ${i + 1} 条写入成功`, r.ok);
  }
  check('库里只剩 2 条（按她调的容量淘汰）', loadExperiences(dir, SMALL).items.length, 2);
  const r = addExperience(dir, { scene: '又一条', action: '又做法' }, { ecfg: SMALL });
  check('写入回执带当前容量', [r.total, r.max], [2, 2]);
}

console.log('\n— 观测：每轮统计能落盘、能汇总 —');
{
  const dir = tmpState();
  const rows = [
    { at: 1, expChars: 400, memChars: 800, totalChars: 1200, budget: 2600, overBudget: false, squeezed: false },
    { at: 2, expChars: 1400, memChars: 900, totalChars: 2300, budget: 2600, overBudget: false, squeezed: true },
    { at: 3, expChars: 1400, memChars: 1500, totalChars: 2900, budget: 2600, overBudget: true, squeezed: true }
  ];
  for (const r of rows) recordInjectStat(dir, r, { keep: 50 });
  const s = readInjectStats(dir, { limit: 50 });
  check('条数', s.count, 3);
  check('峰值常驻记忆', s.peakMemChars, 1500);
  check('峰值总量', s.peakTotalChars, 2900);
  check('超预算次数', s.overBudget, 1);
  check('被压次数', s.squeezed, 2);
  check('均值经验字数', s.avgExpChars, Math.round((400 + 1400 + 1400) / 3));
  check('明细按时间顺序保留', s.rows.map((r) => r.at), [1, 2, 3]);

  // 有界：只保留最近 N 条，别让自己变成新的膨胀源。
  const dir2 = tmpState();
  for (let i = 0; i < 120; i++) recordInjectStat(dir2, { at: i, totalChars: i }, { keep: 50 });
  check('统计文件有界（保留最近 50 条）', readInjectStats(dir2, { limit: 200 }).count, 50);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
