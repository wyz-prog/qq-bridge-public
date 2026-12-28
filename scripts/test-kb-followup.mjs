// 资料库自动跟进 回归（2026-11-21）
//
// 守的是什么：老大说「我需要以后资料库的资料能自动跟进」——写进 library 的案例，
// 时间一过、代码一改，就得有人自动发现「这条资料已经不准了」，而不是靠人翻。
//
// 这份测试存在的原因，恰恰是它守的东西**不会自己报错**：
// 一个恒绿的检测器看起来和「资料全都健康」一模一样。本目录里已经踩过两次：
//   ① 绝对锚点拿去拼库的 root → 20 条假 P1 腐化（把真腐化淹掉）；
//   ② 图书馆 74 条内联条目没有 file/status → 三条判据全部落空 → 永远判「干净」。
// 两次都不抛异常、不报错，只是**永远不说话**。所以这里的每条断言都成对：
// 正例（该判 ok 的判 ok）+ 阳性对照（该判 bad 的必须真判 bad）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { assessCase, checkAnchor, confirmCase, contentSignature, RULES, selftest } from '../scripts/kb-followup.mjs';

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed += 1; }
  catch (error) { console.log(`  ✗ ${name}\n      ${error?.message ?? error}`); failed += 1; }
}

const R = 'D:/qq-bridge';
const DAY = 86400000;
const NOW = Date.UTC(2026, 10, 22);

console.log('\n[1] 锚点校验：区分 ok / bad / skip');
await check('真文件真符号 → ok', () => {
  assert.equal(checkAnchor(`${R}/scripts/kb-followup.mjs::assessCase`, R, { repoRoot: R }).state, 'ok');
});
await check('真文件假符号 → bad（这是整个检测器存在的意义）', () => {
  assert.equal(checkAnchor(`${R}/scripts/kb-followup.mjs::noSuchFn_20261121`, R, { repoRoot: R }).state, 'bad');
});
await check('不存在的文件 → bad', () => {
  assert.equal(checkAnchor('scripts/__ghost__.mjs::x', R, { repoRoot: R }).state, 'bad');
});
await check('路由样式不当符号查 → ok（避免每轮假红）', () => {
  assert.equal(checkAnchor(`${R}/src/bridge.js::/api/console/kb-followup`, R, { repoRoot: R }).state, 'ok');
});
await check('通配/占位路径 → skip（拿不准就闭嘴，别猜 bad）', () => {
  assert.equal(checkAnchor('src/*.js', R, { repoRoot: R }).state, 'skip');
});

console.log('\n[2] 路径口径：两次真实事故的守门');
await check('绝对锚点不按库 root 拼（事故①：20 条假腐化）', () => {
  // 库的 root 是它自己的案例库目录，拿它拼绝对路径必然「文件不存在」
  const r = checkAnchor(`${R}/scripts/kb-followup.mjs::assessCase`, 'C:/totally/wrong/root', { repoRoot: R });
  assert.equal(r.state, 'ok');
});
await check('库外真实路径必须真查（曾是 39 条盲区）', () => {
  const r = checkAnchor('D:/agent-data/.workbuddy/kb/kb-library.mjs::search', R, { repoRoot: R });
  assert.equal(r.state, 'ok');
});
await check('库外不存在路径 → bad（盲区若复发，这条会红）', () => {
  const r = checkAnchor('D:/agent-data/.workbuddy/kb/__ghost_20261121__.mjs::x', R, { repoRoot: R });
  assert.equal(r.state, 'bad');
});

console.log('\n[3] 内容签名：区分「真改了」与「只改了标点」');
await check('只改标点 → 签名不变（否则时钟永远不前进，永远催不到）', () => {
  const a = '## 现象\n老大说：发不出去。';
  const b = '## 现象\n老大说, 发不出去';
  assert.equal(contentSignature(a), contentSignature(b));
});
await check('真改文本 → 签名变', () => {
  const a = '## 现象\n老大说：发不出去。';
  const c = '## 现象\n老大说：完全发不出去。';
  assert.notEqual(contentSignature(a), contentSignature(c));
});
await check('frontmatter 改动不算内容变化', () => {
  const a = '---\nid: x\ndate: 2026-01-01\n---\n正文内容';
  const b = '---\nid: x\ndate: 2026-02-02\n---\n正文内容';
  assert.equal(contentSignature(a), contentSignature(b));
});

console.log('\n[4] 单条案例判定');
await check('锚点坏了 → P1', () => {
  const r = assessCase({ id: 'x', status: 'resolved' }, { now: NOW, anchors: { bad: ['a.mjs::gone'] } });
  assert.equal(r.worst, 'P1');
});
await check('干净 resolved 案例 → 无问题', () => {
  const r = assessCase({ id: 'x', status: 'resolved' }, { now: NOW, anchors: { bad: [] } });
  assert.equal(r.worst, null);
});
await check(`open 挂超过 ${RULES.zombieDays} 天 → 僵尸 P2`, () => {
  const r = assessCase({ id: 'z', status: 'open', lastTouchedAt: NOW - 30 * DAY }, { now: NOW });
  assert.ok(r.issues.some((i) => i.type === 'ZOMBIE-OPEN'));
});
await check('刚 open 的案例不该被催（防一建就报）', () => {
  const r = assessCase({ id: 'z', status: 'open', lastTouchedAt: NOW - DAY }, { now: NOW });
  assert.equal(r.worst, null);
});
await check('回归脚本不存在 → P0（护栏指向空气）', () => {
  const r = assessCase({ id: 'g', status: 'resolved' }, { now: NOW, gate: { state: 'missing', detail: 'x.mjs' } });
  assert.equal(r.worst, 'P0');
});

console.log('\n[5] 内联条目（事故②：74 条资料永远判干净）');
// 图书馆的案例写在 index.json 里，没有 .md、没有 file、没有 status，
// 于是「僵尸」和「该复查」两条判据全落空。这条不发一言，是这份脚本最隐蔽的假绿。
const inline = { id: 'inline-1', title: 'x', symptom: ['s'], date: '2026-03-01', regression: 'n/a', regression_exempt: '写清楚了' };
await check('内联条目久未确认 → NEVER-REVIEWED（不能永远判干净）', () => {
  const r = assessCase(inline, { now: NOW });
  assert.ok(r.issues.some((i) => i.type === 'NEVER-REVIEWED'), JSON.stringify(r.issues));
});
await check('内联条目刚确认过 → 不催', () => {
  const r = assessCase({ ...inline, confirmedAt: NOW - 10 * DAY }, { now: NOW });
  assert.equal(r.worst, null);
});
await check('确认之后又改过 → CHANGED-SINCE-REVIEW', () => {
  const r = assessCase({ ...inline, confirmedAt: NOW - DAY }, { now: NOW, inlineChangedAt: NOW - 3600000 });
  assert.ok(r.issues.some((i) => i.type === 'CHANGED-SINCE-REVIEW'));
});
await check('反向验证：阈值调大 → 同一条必须不报（证明是这条判据在起作用）', () => {
  const r = assessCase(inline, { now: NOW, inlineReviewDays: 9999 });
  assert.equal(r.worst, null);
});
await check('有 file 的条目不套内联判据（别重复催）', () => {
  const r = assessCase({ ...inline, file: 'cases/a.md', status: 'resolved' }, { now: NOW });
  assert.equal(r.worst, null);
});

console.log('\n[6] confirmCase 路径口径（第 3 次踩「相对谁」的坑）');
await check('按 id 能找到文件（曾经拿 lib.root 拼，多一层目录读不到）', () => {
  // 这条只验「找得到、算得出签名」，不碰真台账：confirmCase 接受 libRoot 参数，
  // 传 knowledge-base 就是真实路径口径；写台账会污染 state/，所以这里只断言成功与否的
  // 前置部分——用一次真实调用，失败信息里必须出现具体路径（方便定位）。
  const r = confirmCase('20261122-kb-auto-followup', { now: NOW });
  assert.ok(r.ok, `confirm 失败：${r.error || ''}`);
});
await check('找不到的 id 要明确报错，不能静默成功', () => {
  const r = confirmCase('__no_such_case_20261122__', { now: NOW });
  assert.equal(r.ok, false);
  assert.ok(/找不到/.test(r.error));
});

console.log('\n[7] 内置阳性对照');
await check('selftest() 全绿', () => {
  const r = selftest();
  const bad = r.checks.filter((c) => !c.pass).map((c) => c.name);
  assert.ok(r.ok, `失败项：${bad.join('，')}`);
});

console.log('\n[8] 触达通道：检测器的结论必须有人看得见');
// 这一组守的不是判据准不准，而是「准了以后有没有人说出去」。
// 一个结论只躺在 state/*.json 里的检测器，和不存在没区别——没人会主动去翻。
await check('ops.mjs 里确实接了 kbFollowupBrief 且调用了', () => {
  const src = fs.readFileSync(path.join(R, 'scripts', 'ops.mjs'), 'utf8');
  assert.ok(/function kbFollowupBrief\(\)/.test(src), '函数没了');
  assert.ok(/kbFollowupBrief\(\)/.test(src.replace(/function kbFollowupBrief\(\)/g, '')), '定义了但没调用');
});
await check('status 是只读命令 → 必须带 --no-write（看一眼不能改状态）', () => {
  const src = fs.readFileSync(path.join(R, 'scripts', 'ops.mjs'), 'utf8');
  const body = src.match(/function kbFollowupBrief\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  // 注意别写 includes("'--brief'")：去掉 --no-write 后剩下 ['--brief'] 里**依然**含
  // 这个子串，那样这条断言永远是绿的（本轮就踩了一次——反向验证时它没红）。
  // 要匹配的是参数数组的**完整字面**。
  assert.ok(/\[\s*script\s*,\s*'--brief'\s*,\s*'--no-write'\s*\]/.test(body),
    `参数数组里缺 --no-write。实际内容：${body.slice(0, 240)}`);
  assert.ok(/timeout:\s*\d/.test(body), '没有超时：磁盘慢时会把 status 拖住');
});
await check('P0（退出码 2）也必须出声，不能只看 status===0', () => {
  const src = fs.readFileSync(path.join(R, 'scripts', 'ops.mjs'), 'utf8');
  const body = src.match(/function kbFollowupBrief\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  // 判据：函数体里不能出现 `r.status !== 0` 这类把非 0 直接当失败的早退。
  assert.ok(!/status\s*!==?\s*0[\s\S]{0,40}return\s*''/.test(body),
    '出现「非 0 退出码就返回空串」——P0 恰恰是退出码 2，最该说的话会被吞掉');
});
await check('体检失败不得连累 status（整段 try/catch，失败返回空串）', () => {
  const src = fs.readFileSync(path.join(R, 'scripts', 'ops.mjs'), 'utf8');
  const body = src.match(/function kbFollowupBrief\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.ok(/catch\s*\{[\s\S]{0,40}return\s*''/.test(body), '没有 catch 兜底');
});
await check('不在这里重算判据（只认 --brief 的那一行）', () => {
  const src = fs.readFileSync(path.join(R, 'scripts', 'ops.mjs'), 'utf8');
  const body = src.match(/function kbFollowupBrief\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.ok(!/assessCase|checkAnchor/.test(body), 'ops 里又抄了一份判据实现——两份实现迟早给出两个答案');
  assert.ok(body.includes("startsWith('资料库跟进')"), '没有核验输出前缀，乱码也会被当结论');
});
await check('实测一行摘要能被 status 打印出来（真跑，不是读源码）', () => {
  const r = spawnSync(process.execPath, ['scripts/kb-followup.mjs', '--brief', '--no-write'], {
    cwd: R, encoding: 'utf8', timeout: 40_000,
  });
  const line = String(r.stdout || '').split('\n')[0].trim();
  assert.ok(line.startsWith('资料库跟进：'), `实测输出：${JSON.stringify(line)}`);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
if (failed) process.exit(1);
