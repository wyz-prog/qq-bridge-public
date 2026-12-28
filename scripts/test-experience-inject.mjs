// 直测 bridge-experience-inject.js（第 70 刀）
// 重点：预算扣减、回流「先判上一轮再记本轮」、指纹 blockSame、失败一律吞掉。
import assert from 'node:assert/strict';
import { createExperienceInject } from '../src/bridge-experience-inject.js';

function makeDeps(over = {}) {
  const calls = [];
  const rec = (name) => (...args) => { calls.push({ name, args }); };
  const deps = {
    STATE_DIR: 'D:/state',
    EPISODE_DIR: 'D:/state/episodes',
    resolveExperienceConfig: () => ({ enabled: true, memoryInjectBudgetChars: 2600 }),
    semanticRecall: async () => [],
    experienceScopeNow: () => 'home',
    syncItemVectors: async () => {},
    resolveFeedbackConfig: () => ({ enabled: true }),
    lastExpInject: new Map(),
    judgeTurn: () => ({ signal: null }),
    recordUsage: rec('recordUsage'),
    decayExperiences: rec('decayExperiences'),
    buildExperienceBlock: (hits) => `[经验${hits.length}条]`,
    lastExpBlock: new Map(),
    lastBuildInfo: () => ({ kept: 3, dropped: 0 }),
    searchEpisodes: () => [],
    recordInjectStat: rec('recordInjectStat'),
    maybeMetabolize: rec('maybeMetabolize'),
    recallNudge: () => '[提醒去查]',
    log: rec('log'),
    ...over
  };
  const h = createExperienceInject(deps);
  return { h, calls, deps };
}

const args = (over = {}) => ({
  key: 'k1',
  st: { recentMessages: [{ text: '上次说的那个', isSelf: false }] },
  cfg: {},
  reason: 'idle',
  memoryLine: 'MEM',
  personaLine: 'PER',
  selfLine: 'SELF',
  learnNudgeLine: '',
  ...over
});

let n = 0;
const ok = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`); };

await ok('经验开关关掉 → 空串，连召回都不跑', async () => {
  let recalled = 0;
  const { h } = makeDeps({
    resolveExperienceConfig: () => ({ enabled: false }),
    semanticRecall: async () => { recalled += 1; return []; }
  });
  assert.equal(await h(args()), '');
  assert.equal(recalled, 0);
});

await ok('没有命中 → 返回 recallNudge 的提醒', async () => {
  const { h } = makeDeps({ semanticRecall: async () => [] });
  assert.equal(await h(args()), '[提醒去查]');
});

// 2026-12-20：软提示提了 17 次、她 0 次调工具，改成"系统替她查、查到就直给"。
await ok('零命中但翻旧账 → 系统代查，把旧账直给（不是提示她自己查）', async () => {
  // 第一次（正常门槛）零命中，第二次（代查降门槛）有 1 条 —— 模拟真实的两段召回。
  let calls = 0;
  const { h } = makeDeps({
    semanticRecall: async () => { calls += 1; return calls === 1 ? [] : [{ id: 'x1' }]; },
    buildExperienceBlock: (hits) => `[旧账${hits.length}]`,
    recallNudge: async (o) => await o.prefetch()
  });
  const out = await h(args());
  assert.ok(out.includes('[旧账1]'), out);
  assert.ok(out.includes('不是猜的'), out);
});

await ok('代查也没查到 → 退回软提示（不硬编）', async () => {
  const { h } = makeDeps({
    semanticRecall: async () => [],
    recallNudge: async (o) => (await o.prefetch()) || '[提醒去查]'
  });
  assert.equal(await h(args()), '[提醒去查]');
});

await ok('有命中 → 返回经验块，且先扣记忆额度再拼', async () => {
  const { h, calls } = makeDeps({ semanticRecall: async () => [{ id: 'e1', scene: 'home' }] });
  assert.equal(await h(args()), '[经验1条]');
  const decay = calls.find((c) => c.name === 'decayExperiences');
  assert.deepEqual(decay.args[1], ['e1']);
});

await ok('预算 = 2600 - 记忆/人格/自我占用', async () => {
  let seenBudget = null;
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'e1' }],
    buildExperienceBlock: (hits, opt) => { seenBudget = opt.budgetChars; return 'B'; }
  });
  await h(args({ memoryLine: 'x'.repeat(100), personaLine: 'y'.repeat(200), selfLine: 'z'.repeat(300) }));
  assert.equal(seenBudget, 2600 - 600);
});

await ok('记忆占满预算 → room 归零不报负', async () => {
  let seen = null;
  const { h } = makeDeps({
    resolveExperienceConfig: () => ({ enabled: true, memoryInjectBudgetChars: 400 }),
    semanticRecall: async () => [{ id: 'e1' }],
    buildExperienceBlock: (hits, opt) => { seen = opt.budgetChars; return 'B'; }
  });
  await h(args({ memoryLine: 'x'.repeat(500), personaLine: '', selfLine: '' }));
  assert.equal(seen, 0);
});

await ok('预算配 0 会被 falsy 兜底成 2600（不是 200，200 只是 max 下限）', async () => {
  let seen = null;
  const { h } = makeDeps({
    resolveExperienceConfig: () => ({ enabled: true, memoryInjectBudgetChars: 0 }),
    semanticRecall: async () => [{ id: 'e1' }],
    buildExperienceBlock: (hits, opt) => { seen = opt.budgetChars; return 'B'; }
  });
  await h(args({ memoryLine: '', personaLine: '', selfLine: '' }));
  assert.equal(seen, 2600);
});

await ok('回流：上一轮有注入且判出信号 → 记账并删掉上轮记录', async () => {
  const lastExpInject = new Map([['k1', { ids: ['e0'], rounds: 1 }]]);
  const { h, calls } = makeDeps({
    lastExpInject,
    judgeTurn: () => ({ signal: 'used', ids: ['e0'], attribution: 'direct', sim: 0.9, reason: 'x', strict: true }),
    semanticRecall: async () => []
  });
  await h(args());
  const ru = calls.find((c) => c.name === 'recordUsage');
  assert.ok(ru);
  assert.equal(ru.args[1].signal, 'used');
  assert.equal(lastExpInject.has('k1'), false);
});

await ok('回流：判不出信号 → 只累加轮次，不删', async () => {
  const prev = { ids: ['e0'], rounds: 1 };
  const lastExpInject = new Map([['k1', prev]]);
  const { h, calls } = makeDeps({ lastExpInject, judgeTurn: () => ({ signal: null }), semanticRecall: async () => [] });
  await h(args());
  assert.equal(prev.rounds, 2);
  assert.ok(lastExpInject.has('k1'));
  assert.equal(calls.filter((c) => c.name === 'recordUsage').length, 0);
});

await ok('回流：反馈开关关掉 → 根本不判', async () => {
  let judged = 0;
  const lastExpInject = new Map([['k1', { ids: ['e0'] }]]);
  const { h } = makeDeps({ lastExpInject, resolveFeedbackConfig: () => ({ enabled: false }), judgeTurn: () => { judged += 1; return {}; } });
  await h(args());
  assert.equal(judged, 0);
});

await ok('回流抛错 → 吞掉，注入照常', async () => {
  const lastExpInject = new Map([['k1', { ids: ['e0'] }]]);
  const { h } = makeDeps({
    lastExpInject,
    judgeTurn: () => { throw new Error('judge boom'); },
    semanticRecall: async () => [{ id: 'e1' }]
  });
  assert.equal(await h(args()), '[经验1条]');
});

await ok('指纹：同内容两次 → blockSame 为真', async () => {
  const stats = [];
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'e1' }],
    recordInjectStat: (dir, row) => { stats.push(row); }
  });
  await h(args());
  await h(args());
  assert.equal(stats[0].blockSame, false);
  assert.equal(stats[1].blockSame, true);
  assert.ok(stats[0].expBlockHash);
  assert.equal(stats[0].expBlockHash, stats[1].expBlockHash);
});

await ok('指纹：内容变了 → blockSame 为假', async () => {
  let flip = false;
  const stats = [];
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'e1' }],
    buildExperienceBlock: () => { flip = !flip; return flip ? 'A' : 'B'; },
    recordInjectStat: (dir, row) => { stats.push(row); }
  });
  await h(args());
  await h(args());
  assert.equal(stats[1].blockSame, false);
});

await ok('指纹：本轮没块 → 从表里删掉', async () => {
  const lastExpBlock = new Map([['k1', { hash: 'old' }]]);
  const { h } = makeDeps({ lastExpBlock, semanticRecall: async () => [] });
  await h(args());
  assert.equal(lastExpBlock.has('k1'), false);
});

await ok('本轮注入记账：只记 kept 条，且带轮次 0', async () => {
  const lastExpInject = new Map();
  const { h } = makeDeps({
    lastExpInject,
    semanticRecall: async () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    lastBuildInfo: () => ({ kept: 2, dropped: 2 })
  });
  await h(args());
  const rec = lastExpInject.get('k1');
  assert.deepEqual(rec.ids, ['a', 'b']);
  assert.equal(rec.rounds, 0);
});

await ok('kept 为 0 时退回全量（info 不可信就当没挤）', async () => {
  const lastExpInject = new Map();
  const { h } = makeDeps({
    lastExpInject,
    semanticRecall: async () => [{ id: 'a' }, { id: 'b' }],
    lastBuildInfo: () => ({ kept: 0, dropped: 0 })
  });
  await h(args());
  assert.deepEqual(lastExpInject.get('k1').ids, ['a', 'b']);
});

await ok('超预算 → console.warn 一条，内容含两个数', async () => {
  const warns = [];
  const origWarn = console.warn;
  console.warn = (m) => warns.push(m);
  try {
    const { h } = makeDeps({
      resolveExperienceConfig: () => ({ enabled: true, memoryInjectBudgetChars: 200 }),
      semanticRecall: async () => [{ id: 'e1' }],
      buildExperienceBlock: () => 'B'.repeat(500)
    });
    await h(args({ memoryLine: 'x'.repeat(50), personaLine: '', selfLine: '' }));
  } finally {
    console.warn = origWarn;
  }
  assert.equal(warns.length, 1);
  assert.match(warns[0], /\[inject-budget\]/);
});

await ok('观测记录落盘字段齐全（含 recallMs）', async () => {
  const rows = [];
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'e1', scene: 'home' }],
    recordInjectStat: (dir, row) => { rows.push(row); }
  });
  await h(args({ reason: 'idle' }));
  const r = rows[0];
  for (const k of ['at', 'key', 'reason', 'expHits', 'expKept', 'expDropped', 'expIds', 'expChars', 'memChars', 'totalChars', 'budget', 'squeezed', 'overBudget', 'nudge', 'expBlockHash', 'blockSame', 'epShadow', 'recallMs']) {
    assert.ok(k in r, `缺字段 ${k}`);
  }
  assert.equal(r.reason, 'idle');
  assert.deepEqual(r.expIds, ['e1']);
  assert.ok(typeof r.recallMs === 'number');
});

// 分段耗时（2026-12-22 夜）：recallMs 只有一个总数，定位不到"时间花在哪"。
// 这条钉住两件事：① 段都在且是有限数；② 段和不超过总数（多出来的算在写账自己身上）。
// 只钉形状不钉数值——真实毫秒数在单元测试里本来就不稳定，钉数值只会天天假红。
await ok('观测记录带分段耗时 seg，各段是数字且和不超过 recallMs', async () => {
  const rows = [];
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'e1', scene: 'home' }],
    recordInjectStat: (dir, row) => { rows.push(row); }
  });
  await h(args({ reason: 'idle' }));
  const r = rows[0];
  assert.ok(r.seg && typeof r.seg === 'object', '缺 seg');
  for (const k of ['cfg', 'recall', 'decayBlock', 'ep', 'pre']) {
    assert.ok(Number.isFinite(r.seg[k]), `seg.${k} 不是数字`);
    assert.ok(r.seg[k] >= 0, `seg.${k} 不该为负`);
  }
  const sum = Object.values(r.seg).reduce((a, b) => a + b, 0);
  assert.ok(sum <= r.recallMs, `段和 ${sum} 超过了总数 ${r.recallMs}`);
});

await ok('观测记录带事件循环占用 eld，用来分辨"自己慢"还是"没拿到 CPU"', async () => {
  const rows = [];
  const { h } = makeDeps({
    // 真等 15ms：只有跨过一次事件循环迭代，ELU 才会累积读数（纯同步的话两次快照差恒为 0，
    // 那种情况本身也说明这一轮没在等，不可能慢）。这样这条用例才能当单位回归哨用。
    semanticRecall: async () => { await new Promise((r) => setTimeout(r, 15)); return []; },
    recordInjectStat: (dir, row) => { rows.push(row); }
  });
  await h(args({ reason: 'idle' }));
  const r = rows[0];
  assert.ok(r.eld && typeof r.eld === 'object', '缺 eld');
  assert.ok(Number.isFinite(r.eld.activeMs) && r.eld.activeMs >= 0, 'eld.activeMs 不是非负数字');
  assert.ok(Number.isFinite(r.eld.idleMs) && r.eld.idleMs >= 0, 'eld.idleMs 不是非负数字');
  assert.ok(r.eld.util === null || (Number.isFinite(r.eld.util) && r.eld.util >= 0 && r.eld.util <= 1), 'eld.util 既不是 null 也不在 0~1');
  // 单位回归哨（2026-12-22 审查抓到的：ELU 的 active/idle 本来就是毫秒，照直方图的纳秒习惯
  // 再除 1e6 会恒为 0，而只断言「非负」看不出来）。等过 15ms 定时器，两项之和一定 > 0。
  assert.ok(r.eld.activeMs + r.eld.idleMs > 0,
    `eld 两项加起来是 0，说明单位换算错了（activeMs=${r.eld.activeMs} idleMs=${r.eld.idleMs}）`);
});

// 并发安全（2026-12-22 夜，审查提的）：注入是 async 且中间 await 召回，同一进程两次调用会重叠。
// 早先用 monitorEventLoopDelay 单例 + reset 划窗口，后进来的 reset 会清掉先进那次窗内的样本 → 两轮 eld 串。
// 改用 eventLoopUtilization 两次快照相减后，两个重叠调用各拿各的，断言：两轮都能出数、且互不缺失。
await ok('两次重叠注入各自都有 eld，不会互相清空', async () => {
  const rows = [];
  let release;
  const gate = new Promise((res) => { release = res; });
  let calls = 0;
  const { h } = makeDeps({
    semanticRecall: async () => {
      calls += 1;
      if (calls === 1) await gate; // 第一轮卡在召回里，第二轮趁它挂起时进场
      return [];
    },
    recordInjectStat: (dir, row) => { rows.push(row); }
  });
  const first = h(args({ reason: 'idle' }));
  await new Promise((r) => setTimeout(r, 30));
  const second = h(args({ reason: 'idle' }));
  await new Promise((r) => setTimeout(r, 30));
  release();
  await Promise.all([first, second]);
  assert.equal(rows.length, 2, `应当两条账，实际 ${rows.length}`);
  for (const row of rows) {
    assert.ok(row.eld && Number.isFinite(row.eld.activeMs) && row.eld.activeMs >= 0, '重叠时 eld.activeMs 缺失或非法');
  }
});

// 0/0 陷阱（2026-12-22 夜，实测账里见过 util=1 的伪值）：一次事件循环迭代都没发生时，
// Node 把 utilization 算成 active/(active+idle)=0/0=1，读账的人会误以为"循环 100% 在忙"。
// 这种窗口没有比例可言，必须记 null；这条用纯同步召回把窗口做出来。
await ok('没跨过事件循环迭代时 eld.util 记 null，不是 1', async () => {
  const rows = [];
  const { h } = makeDeps({
    semanticRecall: async () => [],
    recordInjectStat: (dir, row) => { rows.push(row); }
  });
  await h(args({ reason: 'idle' }));
  const r = rows[0];
  assert.ok(r.eld && typeof r.eld === 'object', '缺 eld');
  if (r.eld.activeMs + r.eld.idleMs < 5) {
    assert.strictEqual(r.eld.util, null, `窗口不足 5ms 时 util 应为 null（比例是噪声），实际 ${r.eld.util}`);
  }
});

// CPU 账（2026-12-22 夜）：ELU 在"整段没有事件循环迭代"时窗口不可读，而"被别的活占住"恰恰可能是这种。
// cpuUsage 给的是本进程真烧掉的 CPU，与墙钟一减就能把「在算」和「在等/被抢」分开，所以必须落盘。
await ok('观测记录带本进程 CPU 账 cpu（user/sys/wall 三个非负数字）', async () => {
  const rows = [];
  const { h } = makeDeps({
    semanticRecall: async () => [],
    recordInjectStat: (dir, row) => { rows.push(row); }
  });
  await h(args({ reason: 'idle' }));
  const r = rows[0];
  assert.ok(r.cpu && typeof r.cpu === 'object', '缺 cpu');
  for (const k of ['userMs', 'sysMs', 'wallMs']) {
    assert.ok(Number.isFinite(r.cpu[k]) && r.cpu[k] >= 0, `cpu.${k} 不是非负数字：${r.cpu[k]}`);
  }
  // CPU 不可能显著超过墙钟：留 200ms 余量吃掉采样与四舍五入的抖动。
  assert.ok(r.cpu.userMs + r.cpu.sysMs <= r.cpu.wallMs + 200,
    `CPU 合计 ${r.cpu.userMs + r.cpu.sysMs}ms 超过墙钟 ${r.cpu.wallMs}ms，单位多半错了（cpuUsage 是微秒）`);
});

// 「ELU 有时读不出、cpu 一定读得出」（2026-12-22 夜实测）：整段同步忙等时，两次 ELU 快照之间可能一次
// 事件循环迭代都没有（/srv/tmp\cpu-probe.mjs 场景 A 实测 active=0/idle=0/util=null），也可能读得到（本测试
// 前面已跑过多轮断言，实测窗口 24.66ms）——所以 eld 不可单独依赖。cpuUsage 不看迭代，照样报真值。
// 这条钉住：同步忙等段 cpu 必须报出与忙碌相当的占用；谁把 cpu 账删了只留 eld，这里立刻红。
await ok('纯同步忙等段：cpu 必须报出真实占用（eld 读不读得到都不影响结论）', async () => {
  const rows = [];
  const { h } = makeDeps({
    // 2026-12-27：忙等窗口 25ms → 100ms。根因是 process.cpuUsage() 在 Windows 上按系统时钟 tick
    // （约 15.6ms）记账：采样窗口短于一个 tick 时，这段真烧掉的 CPU 可能整段落进同一个 tick，差值就是 0。
    // 最小复现（/srv/tmp\wait-probe2.mjs，各 300 轮）：25ms 窗口有 3 轮 cpu<10ms（最小 0.00），
    // 100ms 窗口 0 轮（最小 63ms）。单跑常碰不到，336 个脚本并发的 coverage 常规批就会把这条打成红。
    // 忙等本身还得真烧 CPU，不能改成 sleep。
    semanticRecall: async () => { const t = performance.now(); while (performance.now() - t < 100) { /* 同步忙等，真烧 CPU */ } return []; },
    recordInjectStat: (dir, row) => { rows.push(row); }
  });
  await h(args({ reason: 'probe' }));
  const r = rows[0];
  assert.ok(Number.isFinite(r.eld.activeMs) && Number.isFinite(r.eld.idleMs), 'eld 读数不是数字');
  assert.ok((r.cpu.userMs + r.cpu.sysMs) >= 10,
    `cpu 应报出 ≥10ms 真实占用，实际 ${r.cpu.userMs + r.cpu.sysMs}（cpu 账失效或单位错）`);
});

await ok('nudge 标记：有学习提示行时为 true', async () => {
  const rows = [];
  const { h } = makeDeps({ semanticRecall: async () => [], recordInjectStat: (d, r) => { rows.push(r); } });
  await h(args({ learnNudgeLine: '该学了' }));
  assert.equal(rows[0].nudge, true);
});

await ok('代谢巡检每轮都跑一次', async () => {
  const { h, calls } = makeDeps({ semanticRecall: async () => [] });
  await h(args());
  assert.equal(calls.filter((c) => c.name === 'maybeMetabolize').length, 1);
});

await ok('EPISODE_INJECT=shadow → 查 episode 库并把结果写进观测', async () => {
  const rows = [];
  const orig = process.env.EPISODE_INJECT;
  process.env.EPISODE_INJECT = 'shadow';
  try {
    const { h } = makeDeps({
      semanticRecall: async () => [],
      searchEpisodes: () => [{ id: 'ep1', score: 0.42, sentence: '原句' }],
      recordInjectStat: (d, r) => { rows.push(r); }
    });
    await h(args());
  } finally {
    if (orig === undefined) delete process.env.EPISODE_INJECT;
    else process.env.EPISODE_INJECT = orig;
  }
  assert.deepEqual(rows[0].epShadow, { id: 'ep1', score: 0.42, gap: null, sentence: '原句' });
});

await ok('shadow 多取一条算 gap（top1−top2），供 episode 闸门标定', async () => {
  const rows = [];
  let seenTop = null;
  let seenMin = null;
  const orig = process.env.EPISODE_INJECT;
  process.env.EPISODE_INJECT = 'shadow';
  try {
    const { h } = makeDeps({
      semanticRecall: async () => [],
      searchEpisodes: (d, q, o = {}) => {
        seenTop = o.top;
        seenMin = o.minScore;
        return [{ id: 'ep1', score: 0.42, sentence: '原句' }, { id: 'ep2', score: 0.3, sentence: '次句' }];
      },
      recordInjectStat: (d, r) => { rows.push(r); }
    });
    await h(args());
  } finally {
    if (orig === undefined) delete process.env.EPISODE_INJECT;
    else process.env.EPISODE_INJECT = orig;
  }
  assert.equal(seenTop, 2);
  assert.equal(seenMin, 0, '间隔必须在不设分阈的前提下算，否则退化成 top1');
  assert.equal(rows[0].epShadow.id, 'ep1');
  assert.equal(rows[0].epShadow.gap, 0.12);
});

await ok('非 shadow 模式 → epShadow 为 null，不查库', async () => {  let searched = 0;
  const rows = [];
  const orig = process.env.EPISODE_INJECT;
  delete process.env.EPISODE_INJECT;
  try {
    const { h } = makeDeps({
      semanticRecall: async () => [],
      searchEpisodes: () => { searched += 1; return []; },
      recordInjectStat: (d, r) => { rows.push(r); }
    });
    await h(args());
  } finally {
    if (orig !== undefined) process.env.EPISODE_INJECT = orig;
  }
  assert.equal(searched, 0);
  assert.equal(rows[0].epShadow, null);
});

await ok('EPISODE_INJECT=on → 真把那句原句拼进返回串，并记账', async () => {
  const rows = [];
  const orig = process.env.EPISODE_INJECT;
  process.env.EPISODE_INJECT = 'on';
  try {
    const { h } = makeDeps({
      semanticRecall: async () => [],
      searchEpisodes: () => [{ id: 'ep1', at: Date.UTC(2026, 11, 17, 3), score: 0.62, sentence: '今天加班到十点才回来' }],
      recordInjectStat: (d, r) => { rows.push(r); }
    });
    const out = await h(args());
    assert.ok(out.includes('翻旧记录'), `没注入原句：${out}`);
    assert.ok(out.includes('今天加班到十点才回来'));
    assert.equal(rows[0].epInjected, true);
    assert.ok(rows[0].epChars > 0);
    assert.equal(rows[0].epShadow.score, 0.62);
  } finally {
    if (orig === undefined) delete process.env.EPISODE_INJECT;
    else process.env.EPISODE_INJECT = orig;
  }
});

await ok('on 模式同 key 10 分钟内不复读同一句', async () => {
  const orig = process.env.EPISODE_INJECT;
  process.env.EPISODE_INJECT = 'on';
  try {
    const { h } = makeDeps({
      semanticRecall: async () => [],
      searchEpisodes: () => [{ id: 'ep2', at: Date.now(), score: 0.9, sentence: '那句话' }]
    });
    const first = await h(args());
    assert.ok(first.includes('翻旧记录'));
    const second = await h(args());
    assert.ok(!second.includes('翻旧记录'), `第二轮不该复读：${second}`);
  } finally {
    if (orig === undefined) delete process.env.EPISODE_INJECT;
    else process.env.EPISODE_INJECT = orig;
  }
});

await ok('原句挤爆预算 → 先丢原句、保住经验块', async () => {
  const rows = [];
  const orig = process.env.EPISODE_INJECT;
  process.env.EPISODE_INJECT = 'on';
  try {
    const { h } = makeDeps({
      resolveExperienceConfig: () => ({ enabled: true, memoryInjectBudgetChars: 200 }),
      semanticRecall: async () => [{ id: 'e1' }],
      searchEpisodes: () => [{ id: 'ep3', at: Date.now(), score: 0.9, sentence: '很长的一句原话' }],
      recordInjectStat: (d, r) => { rows.push(r); }
    });
    const out = await h(args({ memoryLine: 'x'.repeat(250) }));
    assert.ok(out.includes('[经验1条]'), `经验块该保住：${out}`);
    assert.ok(!out.includes('翻旧记录'), `预算紧时不该硬塞原句：${out}`);
    assert.equal(rows[0].epInjected, false);
  } finally {
    if (orig === undefined) delete process.env.EPISODE_INJECT;
    else process.env.EPISODE_INJECT = orig;
  }
});

await ok('召回抛错 → 整块返回空串（绝不让注入挂掉发消息）', async () => {
  const { h } = makeDeps({ semanticRecall: async () => { throw new Error('recall boom'); } });
  assert.equal(await h(args()), '');
});

await ok('衰减抛错 → 吞掉，块照常生成', async () => {
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'e1' }],
    decayExperiences: () => { throw new Error('decay boom'); }
  });
  assert.equal(await h(args()), '[经验1条]');
});

await ok('观测抛错 → 吞掉，块照常返回', async () => {
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'e1' }],
    recordInjectStat: () => { throw new Error('stat boom'); }
  });
  assert.equal(await h(args()), '[经验1条]');
});

await ok('向量保温是后台跑，不阻塞返回值', async () => {
  let resolved = false;
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'e1' }],
    syncItemVectors: () => new Promise(() => { /* 永不 resolve */ })
  });
  const r = await h(args());
  resolved = true;
  assert.equal(r, '[经验1条]');
  assert.equal(resolved, true);
});

await ok('recentMessages 缺失 → 不发召回，走 nudge', async () => {
  let recalled = 0;
  const { h } = makeDeps({ semanticRecall: async () => { recalled += 1; return []; } });
  const r = await h(args({ st: {} }));
  assert.equal(recalled, 0);
  assert.equal(r, '[提醒去查]');
});

await ok('recentMessages 只取最后 5 条、跳过自己说的、按空格拼', async () => {
  let seen = null;
  const { h } = makeDeps({ semanticRecall: async (dir, text) => { seen = text; return []; } });
  const msgs = [
    { text: 'a', isSelf: false }, { text: 'b', isSelf: true }, { text: 'c', isSelf: false },
    { text: 'd', isSelf: false }, { text: 'e', isSelf: false }, { text: 'f', isSelf: false }, { text: 'g', isSelf: false }
  ];
  await h(args({ st: { recentMessages: msgs } }));
  // 取最后 5 条 = c d e f g，去掉 isSelf 的 b（已在窗口外），结果 c d e f g
  assert.equal(seen, 'c d e f g');
});

await ok('消息用 plain 兜底 text 空的情况', async () => {
  let seen = null;
  const { h } = makeDeps({ semanticRecall: async (dir, text) => { seen = text; return []; } });
  await h(args({ st: { recentMessages: [{ plain: 'PLAIN', isSelf: false }] } }));
  assert.equal(seen, 'PLAIN');
});

// 2026-12-20：补两条「吞错」路径。覆盖率棘轮在 CI 上红了一次（该文件 98.27%→97.6%），
// 跌的不是新逻辑没测，是这三个 catch 从来没人走过来过；文件一长，分母变大就跌。
// 这两条把 catch 走一遍，口径是「自己那段失败就吞掉，注入照常」。
await ok('回流配置读崩 → 只吞回流，注入照常返回', async () => {
  const { h } = makeDeps({
    semanticRecall: async () => [{ id: 'h1' }],
    resolveFeedbackConfig: () => { throw new Error('boom'); }
  });
  assert.equal(await h(args()), '[经验1条]');
});

await ok('代查时召回抛错 → 退回软提示，不把异常抛给发消息', async () => {
  let calls = 0;
  const { h } = makeDeps({
    semanticRecall: async () => { calls += 1; if (calls > 1) throw new Error('embed down'); return []; },
    recallNudge: async (o) => (await o.prefetch()) || '[提醒去查]'
  });
  assert.equal(await h(args()), '[提醒去查]');
});

console.log(`\n${n} 条断言全部通过`);