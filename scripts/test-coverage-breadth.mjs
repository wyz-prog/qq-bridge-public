#!/usr/bin/env node
/**
 * test-coverage-breadth.mjs — 覆盖广度棘轮（breadth.tested 只许涨）的判据自测。
 *
 * 判据意图（不变）：
 *   1) 基线说受测文件数比实测多 → 红，且说清"从几降到几"；
 *   2) 基线比实测少 → 广度这一条不红；
 *   3) 老基线没有 breadth 字段 → 不崩（不是工具错），也不误判缩水；
 *   4) 汇总行必须同时打"覆盖广度 X/Y 个 src 文件（Z%）"，只报百分比是乐观来源。
 *
 * 2026-12-19 改造（为什么不再真跑全量）：
 *   原来每个场景都 spawn 一次完整 coverage-gate，也就是每遍都真跑 node --test 全量测试
 *   （本机 ~13 分钟/遍，四个场景叠加 40 分钟以上；CI 的 job timeout 只有 20 分钟，
 *   一旦测试不早退就必然超时）。而且它把「无关的测试红」也算了进来：CI 上 coverage-gate
 *   因为别的测试红先 exit 1，本测试就报「应点名广度缩水」——判据自己变成噪音源。
 *   现在改为给 gate 喂一份已量好的 cur 表（COVERAGE_SNAPSHOT），只走纯判定分支：
 *   毫秒级、零外部依赖，测的仍是同一条关系。真跑全量的责任留给 verify 的主步骤。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, ''));
const ROOT = path.dirname(here);
const real = path.join(ROOT, 'scripts', 'coverage-baseline.json');
const base = JSON.parse(fs.readFileSync(real, 'utf8'));
const tested = base.breadth && base.breadth.tested;
assert.equal(typeof tested, 'number', '真基线应已有 breadth.tested（先跑一次 coverage-gate --update）');

// 假 cur 表：键取自真基线登记的 floors（保证"之前被统计到、这次也加载了"，不触发别的 fail），
// 值统一 100%——本测试只关心广度这一条，别的判据不该让它背锅。
// test-*.js 会被 gate 的 SELF 过滤剔掉，这里同样剔掉，免得数量对不上。
const snapshotFloors = () => {
  const floors = {};
  for (const k of Object.keys(base.floors || {})) {
    if (/^test-.*\.m?js$/.test(k)) continue;
    floors[k] = { line: 100, branch: 100, funcs: 100 };
  }
  return floors;
};
assert.ok(Object.keys(snapshotFloors()).length >= 100, '基线 floors 应有足够多的文件可做样本');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-breadth-'));
const runWith = (patch, { snapshot = true, extraArgs = [] } = {}) => {
  const doc = { ...base, ...patch };
  const p = path.join(tmpDir, `b-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(p, JSON.stringify(doc), 'utf8');
  const env = { ...process.env, COVERAGE_BASELINE: p };
  if (snapshot) {
    const s = path.join(tmpDir, `s-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(s, JSON.stringify({ floors: snapshotFloors() }), 'utf8');
    env.COVERAGE_SNAPSHOT = s;
  }
  const r = spawnSync(process.execPath, ['scripts/coverage-gate.mjs', ...extraArgs], {
    // 2026-12-20：这条自测里有的用例要真跑三批（≈100s 本机 / ≈100s CI），
    // 原来给 120s，加上后来登记进清单的测试就顶到墙上了——超时会被当成「gate 崩了」（status=null），
    // 排查方向全错。留足 300s：真正慢是机器的事，不该伪装成判据失败。
    cwd: ROOT, encoding: 'utf8', env, timeout: 300_000,
  });
  return { status: r.status, signal: r.signal, out: `${r.stdout || ''}${r.stderr || ''}` };
};

// 断言消息压成单行尾部：CI 的 verify 只显示可疑行的第一行，多行输出会被 ⏎ 截掉。
const tail = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(-900);

// 1) 广度缩了：红，且说清"从几降到几"
// 为什么用 +10000 而不是 +5：这个自测要证明的是「基线 > 实际 → 判红」这条关系，
// 不是某个具体差值。差值取不可能达到的量级，关系才是唯一变量。
const shrink = runWith({ breadth: { tested: tested + 10000 } });
assert.equal(shrink.status, 1, `广度缩了应 exit 1，实际 ${shrink.status}（signal=${shrink.signal}）；gate 输出尾：${tail(shrink.out)}`);
assert.match(shrink.out, /受测文件数从 \d+ 降到 \d+/, '应点名广度缩水');

// 2) 广度涨了：不红
const grow = runWith({ breadth: { tested: 1 } });
assert.ok(!/受测文件数从 \d+ 降到 \d+/.test(grow.out), `广度涨了却报了缩水；gate 输出尾：${tail(grow.out)}`);

// 3) 老基线没有 breadth 字段：不崩（不是 exit 2）、不误判缩水
const legacy = runWith({ breadth: undefined });
assert.notEqual(legacy.status, 2, `缺 breadth 字段不该崩成工具错；gate 输出尾：${tail(legacy.out)}`);
assert.ok(!/受测文件数从 \d+ 降到 \d+/.test(legacy.out), `缺 breadth 字段却报了缩水；gate 输出尾：${tail(legacy.out)}`);

// 4) 输出里必须同时出现"受测文件数 / src 总数"——只报百分比就是乐观来源
const normal = runWith({});
assert.equal(normal.status, 0, `基线一致时应 exit 0，实际 ${normal.status}；gate 输出尾：${tail(normal.out)}`);
assert.match(normal.out, /覆盖广度 \d+\/\d+ 个 src 文件（[\d.]+%）/, '汇总行必须打"覆盖广度 X/Y"');

// 5) 护栏：快照不许拿来更新基线（否则等于自己给自己盖章）
const guard = runWith({}, { extraArgs: ['--update'] });
assert.equal(guard.status, 2, `快照 + --update 应 exit 2，实际 ${guard.status}；gate 输出尾：${tail(guard.out)}`);
assert.match(guard.out, /快照只用于判定/, '应明说快照不能更新基线');

// 6) 快照模式不许落盘污染真快照
const curSnap = path.join(ROOT, 'scripts', 'coverage-current.json');
const before = fs.existsSync(curSnap) ? fs.readFileSync(curSnap, 'utf8') : null;
runWith({ breadth: { tested: 1 } });
const after = fs.existsSync(curSnap) ? fs.readFileSync(curSnap, 'utf8') : null;
assert.equal(after, before, '快照模式下不应改写 scripts/coverage-current.json');

// 7) 跌了要落全量明细（CI 只回 900 字符，明细全靠这份文件），但快照模式不许落盘
//    —— 否则自测就把「假数据失败现场」写进 .task-state，变成新的噪音。
import { writeCoverageFailLog } from './lib/coverage-fail-log.mjs';
{
  const dir = path.join(tmpDir, 'faillog');
  const beforeFiles = fs.existsSync(path.join(ROOT, '.task-state'))
    ? fs.readdirSync(path.join(ROOT, '.task-state')).filter((n) => /^coverage-fail-/.test(n)).length
    : 0;
  runWith({ breadth: { tested: tested + 10000 } });
  const afterFiles = fs.existsSync(path.join(ROOT, '.task-state'))
    ? fs.readdirSync(path.join(ROOT, '.task-state')).filter((n) => /^coverage-fail-/.test(n)).length
    : 0;
  assert.equal(afterFiles, beforeFiles, '快照模式下跌了也不许写 .task-state/coverage-fail-*.log');

  const f1 = writeCoverageFailLog(dir, ['第一行', '✗ a.js 行覆盖跌了'], {
    now: new Date('2026-12-20T05:50:39Z'), maxFiles: 2,
  });
  assert.ok(f1 && fs.existsSync(f1), '跌了应能写出明细文件');
  assert.match(fs.readFileSync(f1, 'utf8'), /✗ a\.js 行覆盖跌了/, '明细文件要带失败原文');
  const f2 = writeCoverageFailLog(dir, ['x'], { now: new Date('2026-12-20T06:00:00Z'), maxFiles: 2 });
  const f3 = writeCoverageFailLog(dir, ['x'], { now: new Date('2026-12-20T07:00:00Z'), maxFiles: 2 });
  assert.ok(f2 && f3, '连续三次都该写成功');
  const kept = fs.readdirSync(dir).filter((n) => /^coverage-fail-/.test(n));
  assert.equal(kept.length, 2, `明细文件只留最近 2 份，实际 ${kept.length} 份`);
  assert.equal(writeCoverageFailLog(path.join(dir, 'x', '\u0000bad'), ['y']), null, '写不了要返回 null，不许抛（不影响判据）');
}

// 8) 尺子换了要先说：基线平台/ node 与本轮不同时，输出里得有提醒（不判红，只是别让人误读成退步）
{
  const other = runWith({ atPlatform: 'sunos-sparc', atNode: 'v0.0.0' });
  assert.match(other.out, /基线量于 sunos-sparc/, `基线平台不同应提示，输出尾：${tail(other.out)}`);
  assert.match(other.out, /基线量于 node v0\.0\.0/, `基线 node 不同应提示，输出尾：${tail(other.out)}`);
  const same = runWith({ atPlatform: `${process.platform}-${process.arch}`, atNode: process.version });
  assert.ok(!/基线量于/.test(same.out), `平台与 node 都一致时不该有提醒，输出尾：${tail(same.out)}`);
}

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('coverage 广度棘轮自测通过：缩水判红 / 上涨放行 / 老基线兼容 / 汇总带广度 / 快照不许更新 / 快照不落盘 / 跌了落全量明细且只留最近 2 份');