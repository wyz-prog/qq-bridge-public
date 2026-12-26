// 测试模式闸的回归（2026-12-24）：QQ_BRIDGE_NO_CHECKIN_SPAWN=1 时签到域只读戳、不 spawn；
// 不设该变量时仍照常 spawn（证明没拿功能换内存）。
//
// ③ 结构棘轮（同轮加）：光测「现有 5 个域有闸」不够 —— 真正的复发条件是**以后再加第 6 个
// boot 签到调度却忘了加闸**，那种漏法单测是绿的（测的是旧列表）。所以这里直接拿
// src/bridge-stage-02b.js 里真正被 arm 的调度名与「有闸的域」对账：新加一个就红。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCheckinDomains } from '../src/checkin-domains.js';

let pass = 0; let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` ${extra}` : ''}`); }
};

const calls = [];
const logs = [];
const makeDeps = () => ({
  readJsonSafe: () => ({}),          // 一律「今天还没签」→ 不设闸时会真的走到 spawn 分支
  log: (m) => logs.push(String(m)),
  logThrottled: (k, ms, m) => logs.push(String(m)),
  execFile: (file, args, opts, cb) => { calls.push({ file, args }); cb?.(null, '', ''); return { unref() {} }; },
  // 只有 teleagent / doubao 用到，默认不看
  decide: () => ({ run: false, gate: {}, reason: '测试' }),
  stampSaysDone: () => false,
  utc8DayKey: () => '2026-12-24',
  notaskBeforeWindow: () => false,
  msUntilNextDailyWindow: () => 3600_000,
  BOOT_DELAY_MS: 120_000,
  CHECKIN_TICK_MS: 120_000,
  doubaoDecide: () => ({ run: false, gate: {}, reason: '测试' }),
  doubaoClassifyFailure: () => ({ kind: null, cooldownMs: 0 }),
  doubaoStampSaysDone: () => false,
  doubaoUtc8DayKey: () => '2026-12-24',
  doubaoIsVisitBlocked: () => false,
  doubaoMsUntilNextDailyWindow: () => 3600_000,
  DOUBAO_BOOT_DELAY_MS: 60_000,
  DOUBAO_PATROL_MS: 600_000,
  teleagentBanned: () => false,
});

// ① 闸开：谁都不许 spawn
process.env.QQ_BRIDGE_NO_CHECKIN_SPAWN = '1';
calls.length = 0; logs.length = 0;
{
  const d = createCheckinDomains(makeDeps());
  await d.workbuddy.run('测试闸');
  await d.modelscope.run('测试闸');
  await d.dumate.run('测试闸');
  await d.doubao.run('测试闸');
  await d.teleagent.run('测试闸');
  ok('闸开时一个签到子进程都没起', calls.length === 0, JSON.stringify(calls));
  ok('闸开时会留一行说明（不静默）', logs.some((l) => l.includes('QQ_BRIDGE_NO_CHECKIN_SPAWN')), JSON.stringify(logs.slice(0, 3)));
  ok('那行说明带上第一个被拦的域（排查时知道谁先撞的闸）', logs.some((l) => /QQ_BRIDGE_NO_CHECKIN_SPAWN=1：(workbuddy|modelscope|dumate|doubao|teleagent)/.test(l)), JSON.stringify(logs.slice(0, 2)));
  ok('闸开时返回的是「今日戳」而不是抛错', typeof (await d.workbuddy.run('测试闸')) === 'object');
}

// ② 闸关（生产默认）：仍然照常 spawn，功能一点没减
delete process.env.QQ_BRIDGE_NO_CHECKIN_SPAWN;
calls.length = 0;
{
  const d = createCheckinDomains(makeDeps());
  await d.workbuddy.run('生产默认');
  await d.modelscope.run('生产默认');
  await d.dumate.run('生产默认');
  const names = calls.map((c) => String(c.args?.[0] || '').split('/').pop());
  ok('不设变量时 workbuddy 仍会 spawn', names.includes('workbuddy-checkin.mjs'), JSON.stringify(names));
  ok('不设变量时 modelscope --warm 仍会 spawn', calls.some((c) => String(c.args?.[0] || '').includes('modelscope-checkin.mjs') && c.args.includes('--warm')), JSON.stringify(names));
  ok('不设变量时 dumate 仍会 spawn', names.includes('dumate-checkin.mjs'), JSON.stringify(names));
}

// ③ 结构棘轮：bridge-stage-02b 挂的每个 boot 签到调度，要么是「已加闸的域」，要么是「压根不 spawn 的域」
{
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const stage = fs.readFileSync(path.join(ROOT, 'src', 'bridge-stage-02b.js'), 'utf8');
  const armed = [...stage.matchAll(/scope\.(schedule\w*AutoCheckin)\(\)/g)].map((m) => m[1]);
  const GATED = { scheduleTeleagentAutoCheckin: 'teleagent', scheduleDumateAutoCheckin: 'dumate', scheduleWorkbuddyAutoCheckin: 'workbuddy', scheduleDoubaoAutoCheckin: 'doubao' };
  // 灵犀走 HTTP（不 spawn 进程），所以它不需要 spawn 闸；这条断言是在提醒：新增的调度必须归到某一类。
  const NO_SPAWN = new Set(['scheduleLingxiAutoCheckin']);
  const domainSrc = fs.readFileSync(path.join(ROOT, 'src', 'checkin-domains.js'), 'utf8');
  const gateCount = (domainSrc.match(/if \(spawnDisabled\(\)\)/g) || []).length;
  // 审查 3eb9d43 挑出（收高）：下面第一条断言是 armed.every(...)，空数组时恒真 ——
  // stage 一旦改写法（scope.xxxAutoCheckin() 换形态、文件改名），正则扫到 0 个也照样 ✓，是个假绿。
  // 先把「扫得到的个数与集合」钉死，再判归类。
  const known = new Set([...Object.keys(GATED), ...NO_SPAWN]);
  const armedUniq = [...new Set(armed)];
  ok('boot 调度一定扫得到（正则没匹配到就是假绿）', armedUniq.length >= 5,
    `只扫到 ${armedUniq.length} 个：${armedUniq.join(',')}`);
  ok('扫到的调度集合与名册一致（两边不许各走一边）',
    armedUniq.length === known.size && armedUniq.every((n) => known.has(n)),
    `扫到 ${armedUniq.slice().sort().join(',')}；名册 ${[...known].sort().join(',')}`);
  // 先确认正则真匹配到了东西：否则 stage 一改名，下面几条会「空集合全绿」，等于闸自己瞎了。
  ok('bridge-stage-02b 里确实 arm 了 ≥5 个签到调度（防正则空匹配导致后面几条空转）',
    armed.length >= 5, `只匹配到 ${armed.length} 个：${armed.join(',')}`);
  ok('boot 时被 arm 的签到调度都在名册里（新增调度必须显式归类）',
    armed.every((n) => GATED[n] || NO_SPAWN.has(n)),
    `多出来的：${armed.filter((n) => !GATED[n] && !NO_SPAWN.has(n)).join(',')}`);
  ok('每个会 spawn 的 boot 调度，对应域在 checkin-domains 里都有闸',
    Object.entries(GATED).every(([, dom]) => domainSrc.includes(`skipSpawn('${dom}'`)),
    `缺闸的域：${Object.entries(GATED).filter(([, dom]) => !domainSrc.includes(`skipSpawn('${dom}'`)).map(([n]) => n).join(',')}`);
  ok('闸的处数等于会 spawn 的域数（多一个少一个都要重新对账）', gateCount === Object.keys(GATED).length + 1,
    `实测 ${gateCount} 处，期望 ${Object.keys(GATED).length + 1}（4 个 boot 域 + modelscope）`);
  ok('灵犀这条真的不 spawn（否则它也得进闸）',
    !fs.readdirSync(path.join(ROOT, 'src')).filter((f) => /lingxi/i.test(f)).some((f) => /spawn|execFile|msedge|chrome|puppeteer|cdp/.test(fs.readFileSync(path.join(ROOT, 'src', f), 'utf8'))));
}

console.log(fail ? `\n✗ 失败：${pass} 通过 / ${fail} 失败` : `\n✓ 全绿：${pass} 通过 / 0 失败`);
process.exit(fail ? 1 : 0);
